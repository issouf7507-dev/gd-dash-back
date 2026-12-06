// Contrats d'entretien : import du fichier de l'ancien logiciel et rattachement au chantier, sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, Role, TypeClient } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { lireContrats } from './import.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let adci: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
const ids: Record<string, string> = {}

// 46023 = 2026-01-01, 46140 = 2026-04-28
const ENTETE = ['Etat', 'Code', 'Désignation', 'Démarrage', 'Client', "Chargé d'Affaires", 'Métier', 'Etablissement', 'Référence / Objet', 'Chantier', 'Créateur', 'Créé le']
const FICHIER = classeur([
  ENTETE,
  ['Accepté', 'CT-260004', '16 RUE DAVAL 75011 PARIS', 46023.04, 'CABINET IFNOR', 'Davis TOURE', 'ENTRETIEN', 'G.D. COUVERTURE', '', 'CHT26-2729', 'RKONE', 46140.08],
  ['Accepté', 'CT-260005', '', 46023.04, '', '', 'ENTRETIEN', 'G.D. COUVERTURE', '', 'CHT26-2729', '', 46140.08],
  ['Accepté', 'CT-260006', '4 VILLA DES OTAGES 75020 PARIS', 46023.04, 'CENTURY 21', '', 'ENTRETIEN', 'G.D. COUVERTURE', '', 'CHT26-2911', '', ''],
  ['Accepté', '', 'sans code', '', '', '', '', '', '', '', '', ''],
  ['Accepté', 'CT-260004', 'doublon', '', '', '', '', '', '', '', '', ''],
])

beforeAll(async () => {
  await prisma.contrat.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.client.deleteMany()
  await prisma.utilisateur.deleteMany()
  const passwordHash = await hashPassword(PASSWORD)
  const u = (prenom: string, nom: string, role: Role) =>
    prisma.utilisateur.create({ data: { prenom, nom, email: `${prenom.toLowerCase()}@test.local`, role, passwordHash } })
  await u('Kassa', 'GANDEGA', Role.ADCI)
  ids.davis = (await u('Davis', 'TOURE', Role.CHARGE_AFFAIRES)).id
  await u('Hamady', '', Role.CONDUCTEUR)
  ids.ifnor = (await prisma.client.create({ data: { nom: 'Cabinet Ifnor', type: TypeClient.SYNDIC } })).id
  ids.chantier = (
    await prisma.chantier.create({ data: { numero: 'CHT26-2911', devisNumeros: [], adresse: 'x', clientId: ids.ifnor, categorie: Categorie.COUVERTURE, equipes: '' } })
  ).id
  adci = request.agent(app)
  await adci.post('/api/auth/login').send({ email: 'kassa@test.local', password: PASSWORD }).expect(200)
  conducteur = request.agent(app)
  await conducteur.post('/api/auth/login').send({ email: 'hamady@test.local', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await prisma.contrat.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

const envoyer = (agent: ReturnType<typeof request.agent>, chemin: string, fichier = FICHIER) =>
  agent.post(chemin).set('Content-Type', 'application/octet-stream').send(fichier)

describe('lecture du fichier', () => {
  it('lignes, dates, métier et lignes ignorées', () => {
    const { lignes, erreurs } = lireContrats(FICHIER)
    expect(lignes.map((l) => l.numero)).toEqual(['CT-260004', 'CT-260005', 'CT-260006'])
    expect(lignes[0]).toMatchObject({ etat: 'Accepté', adresse: '16 RUE DAVAL 75011 PARIS', client: 'CABINET IFNOR', metier: 'Entretien', chantierCode: 'CHT26-2729', createur: 'RKONE' })
    expect(lignes[0].dateDemarrage?.toISOString().slice(0, 10)).toBe('2026-01-01')
    expect(lignes[1]).toMatchObject({ adresse: null, client: null })
    expect(erreurs.map((e) => e.message)).toEqual(['Code de contrat vide : ligne ignorée', 'CT-260004 déjà présent ligne 2 : ligne ignorée'])
  })
})

describe('/api/contrats', () => {
  it('import refusé aux conducteurs', async () => {
    await envoyer(conducteur, '/api/contrats/import?simulation=1').expect(403)
  })

  it('simulation puis import : rattachés au chantier existant, aucun chantier créé', async () => {
    const sim = (await envoyer(adci, '/api/contrats/import?simulation=1').expect(200)).body.data
    expect(sim).toMatchObject({ simulation: true, total: 5, crees: 3, ignores: 2 })
    expect(await prisma.contrat.count()).toBe(0)

    await envoyer(adci, '/api/contrats/import').expect(200)
    expect(await prisma.chantier.count()).toBe(1)
    const liste = (await adci.get('/api/contrats').expect(200)).body.data as Record<string, unknown>[]
    const c = (n: string) => liste.find((x) => x.numero === n)!
    expect(c('CT-260004')).toMatchObject({ clientId: ids.ifnor, chargeAffairesId: ids.davis, chantierId: null, chantierCode: 'CHT26-2729', dateDemarrage: '2026-01-01' })
    expect(c('CT-260005')).toMatchObject({ clientId: null, adresse: null })
    expect(c('CT-260006')).toMatchObject({ chantierId: ids.chantier })
    // CENTURY 21 absent : créé
    expect(c('CT-260006').clientId).toBeTruthy()
  })

  it('réimport : rien n’est dupliqué ni effacé', async () => {
    await adci.patch(`/api/contrats/${(await prisma.contrat.findUniqueOrThrow({ where: { numero: 'CT-260005' } })).id}`).send({ adresse: '1 rue Saisie' }).expect(200)
    const r = (await envoyer(adci, '/api/contrats/import').expect(200)).body.data
    expect(r).toMatchObject({ crees: 0, misAJour: 0, inchanges: 3 })
    expect((await prisma.contrat.findUniqueOrThrow({ where: { numero: 'CT-260005' } })).adresse).toBe('1 rue Saisie')
  })

  it('créer le chantier cité : il reprend tous les contrats qui l’attendent', async () => {
    const davis = request.agent(app)
    await davis.post('/api/auth/login').send({ email: 'davis@test.local', password: PASSWORD }).expect(200)
    const ch = await davis
      .post('/api/chantiers')
      .send({ numero: 'CHT26-2729', adresse: 'Contrats 2026', clientId: ids.ifnor, categorie: 'Couverture', equipes: '', devisNumeros: [] })
      .expect(201)
    const rattaches = await prisma.contrat.findMany({ where: { chantierId: ch.body.data.id } })
    expect(rattaches.map((c) => c.numero).sort()).toEqual(['CT-260004', 'CT-260005'])
  })

  it('saisie, modification et suppression', async () => {
    const cree = (await adci.post('/api/contrats').send({ numero: 'CT-269999', adresse: '2 rue X', clientId: ids.ifnor }).expect(201)).body.data
    expect(cree).toMatchObject({ etat: 'Accepté', chantierId: null })
    await adci.post('/api/contrats').send({ numero: 'CT-269999' }).expect(409)
    await adci.post('/api/contrats/supprimer').send({ ids: [cree.id] }).expect(403)
    const direction = request.agent(app)
    await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'X', email: 'dir@test.local', role: Role.DIRECTION, passwordHash: await hashPassword(PASSWORD) } })
    await direction.post('/api/auth/login').send({ email: 'dir@test.local', password: PASSWORD }).expect(200)
    expect((await direction.post('/api/contrats/supprimer').send({ ids: [cree.id] }).expect(200)).body.data.count).toBe(1)
  })
})
