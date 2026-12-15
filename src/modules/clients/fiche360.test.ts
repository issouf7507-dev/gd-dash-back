// Fiche client à 360° (E37) : contrats, SAV, mails du client et de ses contacts, compteurs ; droits par module. Base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { BoiteDemande, Categorie, Role, StatutSav, TypeClient } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const NOMS = ['CLIENT 360', 'AUTRE 360']
let direction: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
let restreint: ReturnType<typeof request.agent>
const ids: Record<string, string> = {}

const nettoyer = async () => {
  const clients = { clientId: { in: (await prisma.client.findMany({ where: { nom: { in: NOMS } }, select: { id: true } })).map((c) => c.id) } }
  await prisma.demandeMail.deleteMany({ where: { messageId: { startsWith: '<f360-' } } })
  await prisma.dossierSav.deleteMany({ where: clients })
  await prisma.contratPassage.deleteMany({ where: { contrat: clients } })
  await prisma.contrat.deleteMany({ where: clients })
  await prisma.facture.deleteMany({ where: { numero: { startsWith: 'F360-' } } })
  await prisma.intervention.deleteMany({ where: clients })
  await prisma.chantier.deleteMany({ where: clients })
  await prisma.devis.deleteMany({ where: clients })
  await prisma.contact.deleteMany({ where: clients })
  await prisma.client.deleteMany({ where: { nom: { in: NOMS } } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@f360.test' } } })
}

const mail = (n: number, data: Record<string, unknown> = {}) =>
  prisma.demandeMail.create({
    data: { messageId: `<f360-${n}@test>`, recuLe: new Date(Date.now() - n * 60_000), expediteur: 'x@exemple.fr', objet: `Mail ${n}`, corps: '', donnees: {}, anomalies: [], pieces: [], ...data },
  })

beforeAll(async () => {
  await nettoyer()
  const hash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'F360', email: 'dir@f360.test', role: Role.DIRECTION, passwordHash: hash } })
  await prisma.utilisateur.create({ data: { prenom: 'Cond', nom: 'F360', email: 'cond@f360.test', role: Role.CONDUCTEUR, passwordHash: hash } })
  await prisma.utilisateur.create({ data: { prenom: 'Res', nom: 'F360', email: 'res@f360.test', role: Role.CONDUCTEUR, pages: ['clients'], passwordHash: hash } })

  const c = (ids.client = (await prisma.client.create({ data: { nom: 'CLIENT 360', type: TypeClient.SYNDIC } })).id)
  const autre = (ids.autre = (await prisma.client.create({ data: { nom: 'AUTRE 360', type: TypeClient.SYNDIC } })).id)
  const base = { adresse: '1 rue du Test', categorie: Categorie.COUVERTURE }
  await prisma.devis.create({ data: { ...base, numero: 'D360-1', clientId: c, descriptif: '', commentaires: '' } })
  await prisma.intervention.create({ data: { ...base, numero: 'I360-1', clientId: c, descriptif: '', commentaires: '' } })
  const ch = await prisma.chantier.create({ data: { ...base, numero: 'C360-1', clientId: c, equipes: '', devisNumeros: [] } })
  // Une facture rattachée au client, une autre seulement par son chantier
  await prisma.facture.create({ data: { numero: 'F360-1', situation: '', dateFacture: new Date('2026-12-01'), montantTTC: 100, clientId: c } })
  await prisma.facture.create({ data: { numero: 'F360-2', situation: '', dateFacture: new Date('2026-12-02'), montantTTC: 200, chantierId: ch.id } })
  await prisma.contrat.create({ data: { numero: 'CT360-1', clientId: c, adresse: '1 rue du Test', passages: { create: [{ ordre: 1, montantHT: 150 }] } } })
  await prisma.contrat.create({ data: { numero: 'CT360-2', clientId: autre } })
  const sav = await prisma.dossierSav.create({ data: { numero: 'SAV360-1', objet: 'Fuite', description: '', commentaires: '', clientId: c, chantierId: ch.id } })
  await prisma.dossierSav.create({ data: { numero: 'SAV360-2', objet: 'Gouttière', description: '', commentaires: '', clientId: c, statut: StatutSav.CLOS } })
  const contact = await prisma.contact.create({ data: { clientId: c, nom: 'Paul Gestionnaire', email: 'paul@exemple.fr' } })
  // Mails : reconnu par l'extraction, envoyé par un contact, classé dans un dossier SAV, et un mail d'un autre client
  await mail(1, { donnees: { client: { clientId: c, confiance: 'sûr' } } })
  await mail(2, { contactId: contact.id, boite: BoiteDemande.INTERVENTION })
  await mail(3, { dossierSavId: sav.id, boite: BoiteDemande.SAV })
  await mail(4, { donnees: { client: { clientId: autre, confiance: 'sûr' } } })

  direction = request.agent(app)
  await direction.post('/api/auth/login').send({ email: 'dir@f360.test', password: PASSWORD }).expect(200)
  conducteur = request.agent(app)
  await conducteur.post('/api/auth/login').send({ email: 'cond@f360.test', password: PASSWORD }).expect(200)
  restreint = request.agent(app)
  await restreint.post('/api/auth/login').send({ email: 'res@f360.test', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('Fiche client à 360°', () => {
  it('réunit contrats, SAV, mails et compteurs de toutes les pièces en une requête', async () => {
    const r = await direction.get(`/api/clients/${ids.client}/fiche-360`).expect(200)
    const d = r.body.data
    expect(d.compteurs).toEqual({ devis: 1, interventions: 1, chantiers: 1, factures: 2, contrats: 1, sav: 2, savEnCours: 1, mails: 3 })
    expect(d.contrats).toHaveLength(1)
    expect(d.contrats[0]).toMatchObject({ numero: 'CT360-1', montantHT: 150 })
    expect(d.sav.map((s: { numero: string }) => s.numero).sort()).toEqual(['SAV360-1', 'SAV360-2'])
    expect(d.sav.find((s: { numero: string }) => s.numero === 'SAV360-1')).toMatchObject({ statut: 'Ouvert', chantierNumero: 'C360-1', nbMails: 1 })
    // Du plus récent au plus ancien ; le mail de l'autre client n'y est pas
    expect(d.mails.map((m: { objet: string }) => m.objet)).toEqual(['Mail 1', 'Mail 2', 'Mail 3'])
    expect(d.mails[1]).toMatchObject({ contactNom: 'Paul Gestionnaire', boite: 'Intervention' })
    expect(d.mails[2]).toMatchObject({ boite: 'SAV' })
  })

  it('sans la page Demandes : pas de mails ; sans Interventions ni Demandes : pas de SAV', async () => {
    const c = (await conducteur.get(`/api/clients/${ids.client}/fiche-360`).expect(200)).body.data
    expect(c.mails).toBeNull()
    expect(c.compteurs.mails).toBeNull()
    expect(c.sav).toHaveLength(2)
    const r = (await restreint.get(`/api/clients/${ids.client}/fiche-360`).expect(200)).body.data
    expect(r.sav).toBeNull()
    expect(r.mails).toBeNull()
    expect(r.contrats).toHaveLength(1)
  })

  it('client inconnu : 404 ; non connecté : 401', async () => {
    await direction.get('/api/clients/inconnu/fiche-360').expect(404)
    await request(app).get(`/api/clients/${ids.client}/fiche-360`).expect(401)
  })

  it('n’empêche pas la fiche client classique', async () => {
    const r = await direction.get(`/api/clients/${ids.client}`).expect(200)
    expect(r.body.data.nom).toBe('CLIENT 360')
  })
})
