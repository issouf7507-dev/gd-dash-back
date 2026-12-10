// Cahier des charges « gestion intégrée », section 7 (lot 0, corrections bloquantes de l'API), sur la base gd_test.
// Complète reprise.test.ts (PATCH partiel des devis, client des factures, liens) et fiabiliser.test.ts (badge, e-mail) :
// - PATCH partiel des interventions et des contrats ;
// - dates d'envoi et de réponse d'un devis modifiables, jamais forcées à la date du jour ;
// - chantier d'une facture remis à vide ;
// - même enveloppe { data } pour une liste et pour une fiche.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { Categorie, Role, TypeClient } from '../generated/prisma/client.ts'
import { hashPassword } from '../lib/password.ts'
import { prisma } from '../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let admin: ReturnType<typeof request.agent>
let clientId = ''

const nettoyer = async () => {
  await prisma.contratPassage.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.contrat.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.client.deleteMany()
}

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.deleteMany()
  await prisma.utilisateur.create({
    data: { prenom: 'Ada', nom: 'ADMIN', email: 'ada@test.local', role: Role.ADMIN, passwordHash: await hashPassword(PASSWORD) },
  })
  admin = request.agent(app)
  await admin.post('/api/auth/login').send({ email: 'ada@test.local', password: PASSWORD }).expect(200)
  clientId = (await prisma.client.create({ data: { nom: 'ATRIUM GESTION', type: TypeClient.SYNDIC } })).id
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('PATCH partiel : interventions et contrats', () => {
  it('intervention : seul le champ envoyé change', async () => {
    const i = await prisma.intervention.create({
      data: {
        numero: 'INT26-0580',
        categorie: Categorie.COUVERTURE,
        clientId,
        adresse: '11 rue La Boétie 75008',
        descriptif: 'Recherche de fuite',
        commentaires: 'Accès par la cour',
        heuresPrevues: 3,
        numeroFacture: 'FGD26-12030',
      },
    })
    const r = await admin.patch(`/api/interventions/${i.id}`).send({ commentaires: 'Gardien prévenu' }).expect(200)
    expect(r.body.data).toMatchObject({ commentaires: 'Gardien prévenu', descriptif: 'Recherche de fuite', heuresPrevues: 3, numeroFacture: 'FGD26-12030', clientId })
    const base = await prisma.intervention.findUniqueOrThrow({ where: { id: i.id } })
    expect(base.adresse).toBe('11 rue La Boétie 75008')
    expect(Number(base.heuresPrevues)).toBe(3)
  })

  it('contrat : seul le champ envoyé change', async () => {
    const c = await admin
      .post('/api/contrats')
      .send({ numero: 'CT-260036', adresse: '6 rue Beethoven 75016', clientId, metier: 'Couverture', nombrePassages: 2, dureeMois: 36, dateDemarrage: '2026-01-15' })
      .expect(201)
    const r = await admin.patch(`/api/contrats/${c.body.data.id}`).send({ commentaires: 'Passage au printemps' }).expect(200)
    expect(r.body.data).toMatchObject({ commentaires: 'Passage au printemps', adresse: '6 rue Beethoven 75016', clientId, metier: 'Couverture', nombrePassages: 2, dureeMois: 36 })
    expect(r.body.data.dateDemarrage).toContain('2026-01-15')
  })
})

describe('Devis : dates d’envoi et de réponse', () => {
  it('modifiables, et un PATCH sans date ne les remet pas à la date du jour', async () => {
    const d = await prisma.devis.create({
      data: { numero: 'DGD26-0682', clientId, adresse: '59 bd Pereire', descriptif: '', commentaires: '', categorie: Categorie.COUVERTURE },
    })
    await admin.patch(`/api/devis/${d.id}`).send({ envoyeLe: '2026-10-02', resultat: 'Accepté', resultatLe: '2026-10-20' }).expect(200)
    await admin.patch(`/api/devis/${d.id}`).send({ commentaires: 'Relancé par téléphone' }).expect(200)
    const r = await admin.patch(`/api/devis/${d.id}`).send({ envoyeLe: '2026-10-05', resultatLe: '2026-10-21' }).expect(200)
    expect(r.body.data.envoyeLe).toContain('2026-10-05')
    expect(r.body.data.resultatLe).toContain('2026-10-21')
    expect(r.body.data.resultat).toBe('Accepté')
  })
})

describe('Factures : chantier remis à vide', () => {
  it('possible si la facture garde une intervention ; refusé si elle n’a plus de rattachement', async () => {
    const ch = await prisma.chantier.create({ data: { numero: 'CHT26-2892', clientId, adresse: '55 rue de Bellechasse', devisNumeros: [], categorie: Categorie.COUVERTURE, equipes: '' } })
    const i = await prisma.intervention.create({
      data: { numero: 'INT26-0634', categorie: Categorie.COUVERTURE, clientId, adresse: '59 bd Pereire', descriptif: '', commentaires: '' },
    })
    const f = await admin
      .post('/api/factures')
      .send({ numero: 'FGD26-12031', situation: 'SOLDE', dateFacture: '2026-12-08', montantTTC: 1379.18, chantierId: ch.id, interventionId: i.id })
      .expect(201)
    const r = await admin.patch(`/api/factures/${f.body.data.id}`).send({ chantierId: null }).expect(200)
    expect(r.body.data).toMatchObject({ chantierId: null, interventionId: i.id, clientId })
    await admin.patch(`/api/factures/${f.body.data.id}`).send({ interventionId: null }).expect(400)
  })
})

describe('Format des réponses', () => {
  it('liste et fiche dans la même enveloppe { data }', async () => {
    for (const ressource of ['devis', 'interventions', 'contrats', 'factures']) {
      const liste = await admin.get(`/api/${ressource}`).expect(200)
      const tableau = Array.isArray(liste.body.data) ? liste.body.data : liste.body.data?.items
      expect(Array.isArray(tableau), ressource).toBe(true)
      expect(tableau.length, ressource).toBeGreaterThan(0)
      const fiche = await admin.get(`/api/${ressource}/${tableau[0].id}`).expect(200)
      expect(fiche.body.data?.id, ressource).toBe(tableau[0].id)
      await admin.get(`/api/${ressource}/inconnu`).expect(404)
    }
  })
})
