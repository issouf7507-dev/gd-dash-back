// Service après-vente : boîte SAV des mails, dossiers SAV (n°, statuts, mails et interventions rattachés), sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { BoiteDemande, Categorie, Role, StatutDemande, TypeClient } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { boiteDe } from '../demandes-mail/extract.ts'
import { ecrireClasseur } from '../../lib/xlsx-ecriture.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let direction: ReturnType<typeof request.agent>
let ca: ReturnType<typeof request.agent>
let clientId = ''
const annee = String(new Date().getFullYear()).slice(2)

const nettoyer = async () => {
  await prisma.demandeMail.deleteMany({ where: { messageId: { startsWith: '<sav-' } } })
  await prisma.intervention.deleteMany({ where: { numero: { startsWith: 'INT-SAV' } } })
  await prisma.dossierSav.deleteMany()
  await prisma.client.deleteMany({ where: { nom: { in: ['CLIENT SAV', 'SYNDIC IMPORT SAV'] } } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@sav.test' } } })
}

const mail = (n: number, objet = 'Fuite toujours présente') =>
  prisma.demandeMail.create({
    data: { messageId: `<sav-${n}@test>`, recuLe: new Date(), expediteur: 'syndic@exemple.fr', objet, corps: '', donnees: {}, anomalies: [], pieces: [], boite: BoiteDemande.SAV },
  })

beforeAll(async () => {
  await nettoyer()
  const hash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'SAV', email: 'dir@sav.test', role: Role.DIRECTION, passwordHash: hash } })
  await prisma.utilisateur.create({ data: { prenom: 'Ca', nom: 'SAV', email: 'ca@sav.test', role: Role.CHARGE_AFFAIRES, passwordHash: hash } })
  clientId = (await prisma.client.create({ data: { nom: 'CLIENT SAV', type: TypeClient.SYNDIC } })).id
  direction = request.agent(app)
  await direction.post('/api/auth/login').send({ email: 'dir@sav.test', password: PASSWORD }).expect(200)
  ca = request.agent(app)
  await ca.post('/api/auth/login').send({ email: 'ca@sav.test', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('Boîte SAV', () => {
  it('range les réclamations sur des travaux faits, pas les simples demandes', () => {
    expect(boiteDe('SAV - 12 rue des Lilas\nBonjour, la gouttière fuit')).toBe('SAV')
    expect(boiteDe('Toiture 3 rue Foch\nSuite à vos travaux de couverture, la fuite est toujours présente dans le salon')).toBe('SAV')
    expect(boiteDe('Infiltration\nNous faisons jouer la garantie de parfait achèvement')).toBe('SAV')
    expect(boiteDe('Bonjour, fuite importante dans la cage d’escalier, merci de passer au plus vite')).toBe('Intervention')
    // Le sigle dans le texte (publicité, signature de fournisseur) ne suffit pas
    expect(boiteDe('Offres de fin d’année\nSAV/maintenance pour un suivi expert')).not.toBe('SAV')
  })
})

describe('Dossiers SAV', () => {
  it('ouvre un dossier à partir d’un mail, numéroté dans l’année, et rattache le mail', async () => {
    const m = await mail(1)
    const r = await direction
      .post(`/api/demandes-devis/${m.id}/creer-sav`)
      .send({ objet: 'Fuite après réfection', clientId, adresse: '3 rue Foch', categorie: 'Couverture', priseEnCharge: 'Sous garantie' })
      .expect(201)
    expect(r.body.data).toMatchObject({ numero: `SAV${annee}-0001`, statut: 'Ouvert', priseEnCharge: 'Sous garantie', clientNom: 'CLIENT SAV', nbMails: 1 })
    const apres = await prisma.demandeMail.findUniqueOrThrow({ where: { id: m.id } })
    expect(apres).toMatchObject({ statut: StatutDemande.SAV_RATTACHE, dossierSavId: r.body.data.id })
    // Le mail traité ne peut plus ouvrir un second dossier
    await direction.post(`/api/demandes-devis/${m.id}/creer-sav`).send({ objet: 'Encore' }).expect(409)

    // Relance du client : rattachée au même dossier
    const m2 = await mail(2, 'RE: Fuite toujours présente')
    await direction.post(`/api/demandes-devis/${m2.id}/lier-sav`).send({ dossierSavId: r.body.data.id }).expect(200)
    const fiche = await direction.get(`/api/sav/${r.body.data.id}`).expect(200)
    expect(fiche.body.data.mails.map((x: { objet: string }) => x.objet)).toEqual(['Fuite toujours présente', 'RE: Fuite toujours présente'])

    // Dossier suivant
    const r2 = await direction.post('/api/sav').send({ objet: 'Tuile déplacée' }).expect(201)
    expect(r2.body.data.numero).toBe(`SAV${annee}-0002`)
    expect((await direction.get('/api/sav/prochain-numero').expect(200)).body.data.numero).toBe(`SAV${annee}-0003`)
  })

  it('suit le statut : intervention créée → Planifié, Résolu → date de clôture, réouverture', async () => {
    const d = (await direction.post('/api/sav').send({ objet: 'Velux qui fuit', clientId, adresse: '5 rue Nollet', categorie: 'Couverture' }).expect(201)).body.data
    const i = await direction
      .post('/api/interventions')
      .send({ numero: 'INT-SAV-1', categorie: 'Couverture', clientId, adresse: '5 rue Nollet', heuresPrevues: 2, typeIntervention: 'SAV', dossierSavId: d.id })
      .expect(201)
    expect(i.body.data.dossierSavId).toBe(d.id)
    let fiche = (await direction.get(`/api/sav/${d.id}`).expect(200)).body.data
    expect(fiche).toMatchObject({ statut: 'Planifié', nbInterventions: 1 })
    expect(fiche.interventions[0]).toMatchObject({ numero: 'INT-SAV-1', planification: 'À planifier' })

    fiche = (await direction.patch(`/api/sav/${d.id}`).send({ statut: 'Résolu', priseEnCharge: 'Facturable' }).expect(200)).body.data
    expect(fiche.closLe).not.toBeNull()
    expect(fiche.priseEnCharge).toBe('Facturable')
    fiche = (await direction.patch(`/api/sav/${d.id}`).send({ statut: 'Ouvert' }).expect(200)).body.data
    expect(fiche.closLe).toBeNull()

    // Intervention existante rattachée par son n°
    await prisma.intervention.create({ data: { numero: 'INT-SAV-2', categorie: Categorie.COUVERTURE, clientId, adresse: 'x', descriptif: '', commentaires: '' } })
    const lie = await direction.post(`/api/sav/${d.id}/interventions`).send({ numero: 'int-sav-2' }).expect(200)
    expect(lie.body.data).toMatchObject({ nbInterventions: 2, statut: 'Planifié' })
  })

  it('suppression réservée à la Direction : les mails reviennent à traiter', async () => {
    const m = await mail(3)
    const d = (await direction.post(`/api/demandes-devis/${m.id}/creer-sav`).send({ objet: 'À supprimer' }).expect(201)).body.data
    await ca.delete(`/api/sav/${d.id}`).expect(403)
    await direction.delete(`/api/sav/${d.id}`).expect(200)
    expect(await prisma.demandeMail.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ statut: StatutDemande.A_TRAITER, dossierSavId: null })
  })

  it('compte les mails SAV à traiter pour la pastille du menu', async () => {
    await mail(4)
    const etat = await direction.get('/api/demandes-devis/etat').expect(200)
    expect(etat.body.data.aTraiterSav).toBeGreaterThanOrEqual(1)
  })
})

describe('Import Excel des SAV', () => {
  const fichier = () =>
    ecrireClasseur([
      {
        nom: 'SAV',
        lignes: [
          ['Liste des SAV 2026'],
          ['N° SAV', 'Date', 'Client', 'Adresse', 'Objet', 'Statut', 'Garantie', 'Commentaires'],
          ['SAV26-0101', new Date('2026-03-02'), 'SYNDIC IMPORT SAV', '4 rue Lepic 75018 Paris', 'Fuite chéneau', 'Clôturé', 'Sous garantie', 'Chéneau ressoudé'],
          [null, new Date('2026-05-10'), 'CLIENT SAV', '8 rue Myrha', 'Tuiles déplacées', 'En cours', 'Facturable', ''],
          [null, null, null, null, null, 'Ouvert', null, null],
        ],
      },
    ])
  const envoyer = (simulation: boolean) =>
    direction
      .post(`/api/sav/import${simulation ? '?simulation=1' : ''}`)
      .set('Content-Type', 'application/octet-stream')
      .send(fichier())

  it('aperçu puis import : n° gardé ou attribué, statut et garantie lus, client absent créé, réimport sans doublon', async () => {
    const apercu = (await envoyer(true).expect(200)).body.data
    expect(apercu).toMatchObject({ simulation: true, crees: 2, ignores: 1 })
    expect(await prisma.dossierSav.count({ where: { numero: 'SAV26-0101' } })).toBe(0)

    const r = (await envoyer(false).expect(200)).body.data
    expect(r).toMatchObject({ crees: 2, misAJour: 0 })
    const importe = await prisma.dossierSav.findUniqueOrThrow({ where: { numero: 'SAV26-0101' }, include: { client: true } })
    expect(importe).toMatchObject({ statut: 'CLOS', priseEnCharge: 'GARANTIE', adresse: '4 rue Lepic 75018 Paris', commentaires: 'Chéneau ressoudé' })
    expect(importe.client?.nom).toBe('SYNDIC IMPORT SAV')
    expect(importe.closLe).not.toBeNull()
    const sansNumero = await prisma.dossierSav.findFirstOrThrow({ where: { objet: 'Tuiles déplacées' } })
    expect(sansNumero).toMatchObject({ statut: 'PLANIFIE', priseEnCharge: 'FACTURABLE', clientId })
    expect(sansNumero.numero).toMatch(/^SAV26-\d{4}$/)

    // Réimport : le n° est complété, la ligne sans n° reconnue
    const encore = (await envoyer(false).expect(200)).body.data
    expect(encore).toMatchObject({ crees: 0, misAJour: 1, inchanges: 1 })
    await ca.post('/api/sav/import').set('Content-Type', 'application/octet-stream').send(fichier()).expect(403)
  })
})
