// Import de la liste des factures clients de l'ancien logiciel, sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, Role, TypeClient } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { lireFacturesVente } from './import.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let adci: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
const ids: Record<string, string> = {}

// Numéros de série Excel : 46358 = 2026-12-02, 46388 = 2027-01-01, 46000 = 2025-12-09, 46030 = 2026-01-08
const ENTETE = ['', 'Statut', 'Statut PA', 'Date', 'Type', 'N°Facture', 'Client', 'Site', 'Désignation', "Chargé d'Affaires", 'Conducteur Trx', 'Désignation Chantier', 'Etablissement', 'Service', 'Affaire', 'Montant HT', 'Règlement', 'Montant TTC', 'Chantier', 'Créé le', 'Créateur', 'N° Avoir', 'N° Engagement', 'Échéance', 'Référence/Objet', 'Activité', 'N° Marché']
const ligne = (v: Partial<Record<string, string | number>>) => ENTETE.map((h) => v[h] ?? '')
const FICHIER = classeur([
  ENTETE,
  // Chantier existant
  ligne({ Statut: 'Validée', Date: 46358.04, Type: 'Facture', 'N°Facture': 'FGD26-12004', Client: 'ATRIUM GESTION', Site: '11 rue X 75010 Paris', Désignation: 'Réparation par bandes', 'Montant HT': '1629.23', Règlement: '0', 'Montant TTC': '1792.15', Chantier: 'CHT26-2979', Échéance: 46388.04, Activité: 'COUVERTURE REPARATION' }),
  // Chantier absent : rien n'est créé, la facture garde de quoi le créer
  ligne({ Statut: 'Expédiée', Date: 46000.04, Type: 'Acompte', 'N°Facture': 'FGD26-12001', Client: 'EMILIE VAN DIJK ', Site: '18 RUE LA BRUYERE 75009 PARIS', Désignation: 'SUPPRESSION DU TUYAU', "Chargé d'Affaires": 'M TRAORE', 'Conducteur Trx': 'HAMADY TRAORE', 'Désignation Chantier': 'SUPPRESSION DU TUYAU DE CHAUFFAGE EN FAÇADE', 'Montant HT': '336.98', Règlement: '100', 'Montant TTC': '370.68', Chantier: 'CHT26-2995', Échéance: 46030.04, Activité: 'PLOMBERIE RENOVATION' }),
  // SAV soldée
  ligne({ Statut: 'Soldée', Date: 46000.04, Type: 'Facture', 'N°Facture': 'FGD26-11100', Client: 'SOGESTHO LES LILAS', Désignation: 'REMISE EN SERVICE DE LA CHAUDIÈRE', 'Montant HT': '247.5', Règlement: '0', 'Montant TTC': '297', Chantier: 'SAV26', Échéance: 46030.04 }),
  // Avoir (montant négatif) soldé
  ligne({ Statut: 'Soldée', Date: 46000.04, Type: 'Avoir', 'N°Facture': 'AGD26-0091', Client: 'ATRIUM GESTION', 'Montant HT': '-149', Règlement: '163.9', 'Montant TTC': '-163.9', Chantier: 'SAV26', Échéance: 46030.04 }),
  // Ignorées : annulée, à 0 €, doublon
  ligne({ Statut: 'Annulée', Date: 46000.04, 'N°Facture': 'FGD26-09000', Client: 'X', 'Montant TTC': '100' }),
  ligne({ Statut: 'Validée', Date: 46000.04, 'N°Facture': 'FGD26-12002', Client: 'A NE PAS SUPPRIMER', 'Montant TTC': '0', Chantier: 'SAV2026' }),
  ligne({ Statut: 'Validée', Date: 46000.04, 'N°Facture': 'FGD26-12004', Client: 'ATRIUM GESTION', 'Montant TTC': '5' }),
])

beforeAll(async () => {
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
  ids.kassa = (await u('Kassa', 'GANDEGA', Role.ADCI)).id
  ids.davis = (await u('Davis', 'TOURE', Role.CHARGE_AFFAIRES)).id
  ids.hamady = (await u('Hamady', '', Role.CONDUCTEUR)).id
  ids.atrium = (await prisma.client.create({ data: { nom: 'Atrium Gestion', type: TypeClient.SYNDIC } })).id
  ids.chantier = (
    await prisma.chantier.create({
      data: { numero: 'CHT26-2979', devisNumeros: [], adresse: '11 rue X', clientId: ids.atrium, categorie: Categorie.COUVERTURE, equipes: '' },
    })
  ).id
  adci = request.agent(app)
  await adci.post('/api/auth/login').send({ email: 'kassa@test.local', password: PASSWORD }).expect(200)
  conducteur = request.agent(app)
  await conducteur.post('/api/auth/login').send({ email: 'hamady@test.local', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await prisma.facture.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

const envoyer = (agent: ReturnType<typeof request.agent>, chemin: string) =>
  agent.post(chemin).set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(FICHIER)

describe('lecture du fichier', () => {
  it('situation, règlement, délai et infos du chantier à créer', () => {
    const { lignes, erreurs } = lireFacturesVente(FICHIER)
    expect(lignes.map((l) => l.numero)).toEqual(['FGD26-12004', 'FGD26-12001', 'FGD26-11100', 'AGD26-0091'])
    expect(erreurs.map((e) => e.message)).toEqual([
      'FGD26-09000 : facture annulée, non importée',
      'FGD26-12002 : montant TTC nul ou absent',
      'FGD26-12004 déjà présente ligne 2 : ligne ignorée',
    ])
    const [chantier, acompte, sav, avoir] = lignes
    expect(chantier).toMatchObject({ situation: 'Facture', montantTTC: 1792.15, regle: 0, delaiPaiementJours: 30, chantierCode: 'CHT26-2979' })
    expect(acompte).toMatchObject({ situation: 'Acompte', regle: 100, client: 'EMILIE VAN DIJK' })
    expect(acompte.infos).toMatchObject({ designation: 'SUPPRESSION DU TUYAU DE CHAUFFAGE EN FAÇADE', chargeAffaires: 'M TRAORE', conducteur: 'HAMADY TRAORE', categorie: 'Plomberie' })
    expect(sav).toMatchObject({ regle: 297, chantierCode: 'SAV26' })
    // Les SAV regroupent plusieurs travaux : la désignation de la facture est gardée
    expect(sav.infos.designation).toBe('REMISE EN SERVICE DE LA CHAUDIÈRE')
    expect(avoir).toMatchObject({ situation: 'Avoir', montantTTC: -163.9, regle: -163.9 })
  })
})

describe('POST /api/factures/import', () => {
  it('est refusé aux conducteurs', async () => {
    await envoyer(conducteur, '/api/factures/import?simulation=1').expect(403)
  })

  it('simulation : rien n’est écrit', async () => {
    const res = await envoyer(adci, '/api/factures/import?simulation=1').expect(200)
    expect(res.body.data).toMatchObject({ simulation: true, total: 7, crees: 4, misAJour: 0, ignores: 3 })
    expect(res.body.data.notes.join(' ')).toContain('aucun chantier n’est créé')
    expect(await prisma.facture.count()).toBe(0)
    expect(await prisma.chantier.count()).toBe(1)
  })

  it('import : factures créées, rattachées à leur chantier s’il existe, sans créer de chantier', async () => {
    const res = await envoyer(adci, '/api/factures/import').expect(200)
    expect(res.body.data).toMatchObject({ simulation: false, crees: 4 })
    expect(await prisma.chantier.count()).toBe(1)

    const liste = (await adci.get('/api/factures').expect(200)).body.data as Record<string, unknown>[]
    const f = (numero: string) => liste.find((x) => x.numero === numero) as Record<string, unknown> & { reglements: { montant: number }[] }
    expect(f('FGD26-12004')).toMatchObject({ chantierId: ids.chantier, clientId: ids.atrium, chantierACreer: null, statut: 'Validée' })
    // Client absent : créé ; chantier absent : la facture propose de le créer
    const acompte = f('FGD26-12001')
    expect(acompte.chantierId).toBeNull()
    expect(acompte.clientId).toBeTruthy()
    expect(acompte.chantierACreer).toMatchObject({ code: 'CHT26-2995', site: '18 RUE LA BRUYERE 75009 PARIS', categorie: 'Plomberie' })
    expect(acompte.reglements.map((r) => r.montant)).toEqual([100])
    expect(f('FGD26-11100').reglements.map((r) => r.montant)).toEqual([297])
    expect(f('AGD26-0091')).toMatchObject({ montantTTC: -163.9, situation: 'Avoir', clientId: ids.atrium })
  })

  it('réimport : rien n’est dupliqué, le règlement est complété', async () => {
    const plusRegle = classeur([
      ENTETE,
      ligne({ Statut: 'Soldée', Date: 46000.04, Type: 'Acompte', 'N°Facture': 'FGD26-12001', Client: 'EMILIE VAN DIJK', Règlement: '370.68', 'Montant TTC': '370.68', Chantier: 'CHT26-2995', Échéance: 46030.04 }),
    ])
    const res = await adci.post('/api/factures/import').set('Content-Type', 'application/octet-stream').send(plusRegle).expect(200)
    expect(res.body.data).toMatchObject({ crees: 0, misAJour: 1 })
    const reglements = await prisma.reglement.findMany({ where: { facture: { numero: 'FGD26-12001' } }, orderBy: { createdAt: 'asc' } })
    expect(reglements.map((r) => Number(r.montant))).toEqual([100, 270.68])
    expect(await prisma.facture.count()).toBe(4)

    const encore = await envoyer(adci, '/api/factures/import?simulation=1').expect(200)
    expect(encore.body.data).toMatchObject({ crees: 0, misAJour: 0, inchanges: 4 })
  })

  it('créer le chantier depuis la facture : il reprend ses factures, celles du même code et pas les autres SAV', async () => {
    const acompte = await prisma.facture.findUniqueOrThrow({ where: { numero: 'FGD26-12001' } })
    const davis = request.agent(app)
    await davis.post('/api/auth/login').send({ email: 'davis@test.local', password: PASSWORD }).expect(200)
    const res = await davis
      .post('/api/chantiers')
      .send({ numero: 'CHT26-2995', adresse: '18 RUE LA BRUYERE', clientId: acompte.clientId, categorie: 'Plomberie', equipes: '', devisNumeros: [] })
      .expect(201)
    const chantierId = res.body.data.id as string
    expect((await prisma.facture.findUniqueOrThrow({ where: { numero: 'FGD26-12001' } })).chantierId).toBe(chantierId)

    // Une facture SAV n'est rattachée que si on la désigne
    const sav = await prisma.facture.findUniqueOrThrow({ where: { numero: 'FGD26-11100' } })
    const res2 = await davis
      .post('/api/chantiers')
      .send({ numero: 'CHTP26-0001', adresse: 'Les Lilas', clientId: sav.clientId, categorie: 'Plomberie', equipes: '', devisNumeros: [], factureIds: [sav.id] })
      .expect(201)
    expect((await prisma.facture.findUniqueOrThrow({ where: { numero: 'FGD26-11100' } })).chantierId).toBe(res2.body.data.id)
    expect((await prisma.facture.findUniqueOrThrow({ where: { numero: 'AGD26-0091' } })).chantierId).toBeNull()
  })
})
