// Demandes de la reprise ADCI (07/12/2026), sur la base gd_test :
// PATCH partiel (un champ absent n'est jamais effacé), dates d'un devis, client et intervention d'une facture,
// rattachement d'un mail à une intervention, liaison automatique facture ↔ intervention.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { Categorie, Role, StatutADCI, TypeClient } from '../generated/prisma/client.ts'
import { hashPassword } from '../lib/password.ts'
import { prisma } from '../lib/prisma.ts'
import { ecritureAutorisee } from './agenda/sync.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let admin: ReturnType<typeof request.agent>
const ids: Record<string, string> = {}

beforeAll(async () => {
  await prisma.contrat.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.fournisseur.deleteMany()
  await prisma.client.deleteMany()
  await prisma.utilisateur.deleteMany()
  await prisma.utilisateur.create({
    data: {
      prenom: 'Ada',
      nom: 'ADMIN',
      email: 'ada@test.local',
      role: Role.ADMIN,
      passwordHash: await hashPassword(PASSWORD),
    },
  })
  admin = request.agent(app)
  await admin.post('/api/auth/login').send({ email: 'ada@test.local', password: PASSWORD }).expect(200)

  const client = (nom: string) =>
    prisma.client.create({
      data: {
        nom,
        type: TypeClient.SYNDIC,
        telephone: '0102030405',
        email: `${nom.toLowerCase()}@test.local`,
      },
    })
  ids.gd = (await client('GD COUVERTURE')).id
  ids.somabi = (await client('SOMABI')).id
  ids.sav = (
    await prisma.chantier.create({
      data: {
        numero: 'SAV2026',
        adresse: 'x',
        clientId: ids.gd,
        categorie: Categorie.COUVERTURE,
        devisNumeros: [],
        equipes: '',
        designation: 'SAV',
        dateDebut: new Date('2026-01-01'),
      },
    })
  ).id
  const intervention = (numero: string, numeroFacture: string | null) =>
    prisma.intervention.create({
      data: {
        numero,
        numeroFacture,
        categorie: Categorie.COUVERTURE,
        clientId: ids.somabi,
        adresse: '1 rue du Test',
        descriptif: 'Fuite',
        commentaires: 'RAS',
        budgetAlloue: 300,
        datePassage: new Date('2026-11-20'),
      },
    })
  ids.int645 = (await intervention('INT26-0645', 'FGD26-11001 / FGD26-11002')).id
  ids.int646 = (await intervention('INT26-0646', 'FGD26-11002')).id
  ids.int647 = (await intervention('INT26-0647', 'FGD26-99999')).id
})

afterAll(async () => {
  // Rien ne reste pour les fichiers de test suivants (factures et mails liés aux clients et interventions)
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.fournisseur.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

describe('PATCH partiel : un champ absent du corps est conservé', () => {
  it('devis : seuls les commentaires changent', async () => {
    const d = await prisma.devis.create({
      data: {
        numero: 'DV26-0001',
        clientId: ids.somabi,
        adresse: '1 rue du Test',
        descriptif: 'Réfection toiture',
        commentaires: 'ancien',
        categorie: Categorie.COUVERTURE,
        montantHT: 1200,
        dateReception: new Date('2026-11-01'),
        statutADCI: StatutADCI.VALIDE,
      },
    })
    await admin.patch(`/api/devis/${d.id}`).send({ commentaires: 'nouveau' }).expect(200)
    const apres = await prisma.devis.findUniqueOrThrow({ where: { id: d.id } })
    expect(apres).toMatchObject({
      commentaires: 'nouveau',
      descriptif: 'Réfection toiture',
      statutADCI: StatutADCI.VALIDE,
      resultat: 'EN_ATTENTE',
    })
    expect(Number(apres.montantHT)).toBe(1200)
    expect(apres.dateReception?.toISOString().slice(0, 10)).toBe('2026-11-01')
  })

  it('devis : la vraie date d’envoi et de réponse sont gardées', async () => {
    const d = await prisma.devis.create({
      data: {
        numero: 'DV26-0002',
        clientId: ids.somabi,
        adresse: 'x',
        descriptif: '',
        commentaires: '',
        categorie: Categorie.COUVERTURE,
        statutADCI: StatutADCI.VALIDE,
      },
    })
    const r = await admin
      .patch(`/api/devis/${d.id}`)
      .send({
        statutADCI: 'Envoyé',
        envoyeLe: '2026-10-03',
        resultat: 'Accepté',
        resultatLe: '2026-10-20',
      })
      .expect(200)
    const apres = await prisma.devis.findUniqueOrThrow({ where: { id: d.id } })
    expect(apres.envoyeLe?.toISOString().slice(0, 10)).toBe('2026-10-03')
    expect(apres.resultatLe?.toISOString().slice(0, 10)).toBe('2026-10-20')
    expect(r.body.data.descriptif).toBe('')
    // Date de réponse corrigée seule, sans changer la réponse
    await admin.patch(`/api/devis/${d.id}`).send({ resultat: 'Accepté', resultatLe: '2026-10-21' }).expect(200)
    expect((await prisma.devis.findUniqueOrThrow({ where: { id: d.id } })).resultatLe?.toISOString().slice(0, 10)).toBe('2026-10-21')
  })

  it('client et fournisseur : téléphone, email et type conservés', async () => {
    await admin.patch(`/api/clients/${ids.somabi}`).send({ adresse: '2 rue Neuve' }).expect(200)
    expect(await prisma.client.findUniqueOrThrow({ where: { id: ids.somabi } })).toMatchObject({
      telephone: '0102030405',
      email: 'somabi@test.local',
      type: TypeClient.SYNDIC,
    })
    const f = await prisma.fournisseur.create({
      data: {
        nom: 'POINT P',
        telephone: '0600000000',
        email: 'pointp@test.local',
      },
    })
    await admin.patch(`/api/fournisseurs/${f.id}`).send({ nom: 'POINT.P' }).expect(200)
    expect(await prisma.fournisseur.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
      nom: 'POINT.P',
      telephone: '0600000000',
      email: 'pointp@test.local',
    })
  })
})

describe('Factures : client et intervention', () => {
  const base = {
    situation: 'SOLDE',
    dateFacture: '2026-11-25',
    montantTTC: 360,
  }

  it('facture d’intervention sans chantier, client repris de l’intervention', async () => {
    const r = await admin
      .post('/api/factures')
      .send({ ...base, numero: 'FGD26-11001', interventionId: ids.int645 })
      .expect(201)
    expect(r.body.data).toMatchObject({
      chantierId: null,
      interventionId: ids.int645,
      interventionNumero: 'INT26-0645',
      clientId: ids.somabi,
      chantierACreer: null,
    })
  })

  it('ni chantier ni intervention : refusé ; intervention inconnue : refusé', async () => {
    const r = await admin
      .post('/api/factures')
      .send({ ...base, numero: 'FGD26-11009' })
      .expect(400)
    expect(JSON.stringify(r.body)).toContain('chantier ou l’intervention')
    await admin
      .post('/api/factures')
      .send({ ...base, numero: 'FGD26-11009', interventionId: 'inconnue' })
      .expect(400)
  })

  it('le client se modifie, et le rattachement à un chantier ne le remplace pas', async () => {
    const r = await admin
      .post('/api/factures')
      .send({ ...base, numero: 'FGD26-11002', chantierId: ids.sav })
      .expect(201)
    expect(r.body.data.clientId).toBe(ids.gd)
    const m = await admin.patch(`/api/factures/${r.body.data.id}`).send({ clientId: ids.somabi }).expect(200)
    expect(m.body.data).toMatchObject({
      clientId: ids.somabi,
      chantierId: ids.sav,
      situation: 'SOLDE',
    })
    // On ne peut pas tout détacher
    await admin.patch(`/api/factures/${r.body.data.id}`).send({ chantierId: null }).expect(400)
  })

  it('montant à zéro accepté (facture annulée par avoir)', async () => {
    await admin
      .post('/api/factures')
      .send({
        ...base,
        numero: 'FGD26-12006',
        montantTTC: 0,
        chantierId: ids.sav,
      })
      .expect(201)
  })

  it('liaison automatique d’après le n° de facture noté sur l’intervention', async () => {
    const sim = await admin.post('/api/factures/relier-interventions?simulation=1').expect(200)
    expect(sim.body.data).toMatchObject({
      simulation: true,
      aRelier: 1,
      dejaReliees: 1,
      introuvables: ['INT26-0647 : FGD26-99999'],
    })
    // FGD26-11002 est citée par deux interventions : reliée à la première, la seconde est signalée
    expect(sim.body.data.conflits).toHaveLength(1)
    expect(
      (
        await prisma.facture.findUniqueOrThrow({
          where: { numero: 'FGD26-11002' },
        })
      ).interventionId,
    ).toBeNull()
    await admin.post('/api/factures/relier-interventions').expect(200)
    expect(
      (
        await prisma.facture.findUniqueOrThrow({
          where: { numero: 'FGD26-11002' },
        })
      ).interventionId,
    ).toBe(ids.int645)
  })
})

describe('Mail rattaché à une intervention', () => {
  it('par numéro, puis plus rien à rattacher', async () => {
    const d = await prisma.demandeMail.create({
      data: {
        messageId: '<int-645@test>',
        recuLe: new Date(),
        expediteur: 'a@b.fr',
        objet: 'Fuite',
        corps: '',
        donnees: {},
        anomalies: [],
        pieces: [],
      },
    })
    const r = await admin.post(`/api/demandes-devis/${d.id}/lier-intervention`).send({ numero: 'INT26-0645' }).expect(200)
    expect(r.body.data).toMatchObject({
      interventionId: ids.int645,
      statut: 'Intervention créée',
    })
    await admin.post(`/api/demandes-devis/${d.id}/lier-intervention`).send({ numero: 'INT26-0645' }).expect(409)
    const lies = await admin.get(`/api/demandes-devis/lies?intervention=${ids.int645}`).expect(200)
    expect(lies.body.data).toMatchObject([{ id: d.id, objet: 'Fuite' }])
    const e = await prisma.demandeMail.create({
      data: {
        messageId: '<int-x@test>',
        recuLe: new Date(),
        expediteur: 'a@b.fr',
        objet: 'x',
        corps: '',
        donnees: {},
        anomalies: [],
        pieces: [],
      },
    })
    const nf = await admin.post(`/api/demandes-devis/${e.id}/lier-intervention`).send({ numero: 'INT26-9999' }).expect(404)
    expect(nf.body.error.message).toContain('INT26-9999')
  })
})

describe('Agenda Google : garde-fou', () => {
  it('une version locale n’écrit pas dans l’agenda', () => {
    expect(ecritureAutorisee('http://localhost:5180')).toBe(false)
    expect(ecritureAutorisee('http://127.0.0.1:5180')).toBe(false)
    expect(ecritureAutorisee('https://gestion.holding-gkf.com')).toBe(true)
  })
})
