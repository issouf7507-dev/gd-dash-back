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
    expect(lignes.map((l) => l.numero)).toEqual(['FGD26-12004', 'FGD26-12001', 'FGD26-11100', 'AGD26-0091', 'FGD26-09000', 'FGD26-12002'])
    expect(erreurs.map((e) => e.message)).toEqual([
      'FGD26-12004 déjà présente ligne 2 : ligne ignorée',
    ])
    const [chantier, acompte, sav, avoir, annulee, sansMontant] = lignes
    // TTC à 0 dans ADCI : reprise à 0 €, rien à encaisser
    expect(sansMontant).toMatchObject({ montantTTC: 0, regle: 0, situation: 'Facture' })
    // Annulée dans ADCI : reprise comme annulée, sans règlement
    expect(annulee).toMatchObject({ annulee: true, statutOrigine: 'Annulée', regle: 0 })
    expect(chantier).toMatchObject({ annulee: false, statutOrigine: 'Validée', etablissement: 'G.D. COUVERTURE' })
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
    expect(res.body.data).toMatchObject({ simulation: true, total: 7, crees: 6, misAJour: 0, ignores: 1 })
    expect(res.body.data.notes.join(' ')).toContain('aucun chantier n’est créé')
    expect(await prisma.facture.count()).toBe(0)
    expect(await prisma.chantier.count()).toBe(1)
  })

  it('import : factures créées, rattachées à leur chantier s’il existe, sans créer de chantier', async () => {
    const res = await envoyer(adci, '/api/factures/import').expect(200)
    expect(res.body.data).toMatchObject({ simulation: false, crees: 6 })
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
    // L'annulée n'est pas dans la liste (ni dû, ni chiffre d'affaires) : seulement avec ?annulees=1
    expect(f('FGD26-09000')).toBeUndefined()
    const annulees = (await adci.get('/api/factures?annulees=1').expect(200)).body.data as Record<string, unknown>[]
    expect(annulees).toMatchObject([{ numero: 'FGD26-09000', statut: 'Annulée', statutOrigine: 'Annulée', reglements: [] }])
  })

  it('réimport : rien n’est dupliqué, le règlement est celui d’ADCI', async () => {
    const plusRegle = classeur([
      ENTETE,
      ligne({ Statut: 'Soldée', Date: 46000.04, Type: 'Acompte', 'N°Facture': 'FGD26-12001', Client: 'EMILIE VAN DIJK', Règlement: '370.68', 'Montant TTC': '370.68', Chantier: 'CHT26-2995', Échéance: 46030.04 }),
    ])
    const res = await adci.post('/api/factures/import').set('Content-Type', 'application/octet-stream').send(plusRegle).expect(200)
    expect(res.body.data).toMatchObject({ crees: 0, misAJour: 1 })
    const reglements = await prisma.reglement.findMany({ where: { facture: { numero: 'FGD26-12001' } }, orderBy: { createdAt: 'asc' } })
    expect(reglements.map((r) => Number(r.montant))).toEqual([370.68])
    expect(await prisma.facture.count()).toBe(6)

    // Le premier fichier (plus ancien) remettrait le règlement d'alors : seule cette facture change
    const encore = await envoyer(adci, '/api/factures/import?simulation=1').expect(200)
    expect(encore.body.data).toMatchObject({ crees: 0, misAJour: 1, inchanges: 5 })
    expect(encore.body.data.ecarts.reglements).toEqual(['FGD26-12001'])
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

describe('ADCI fait foi à chaque import', () => {
  it('statut, montant, type, règlement, site et annulation repris ; règlements saisis dans GKF gardés', async () => {
    const sav2026 = await prisma.chantier.create({ data: { numero: 'SAV2026', devisNumeros: [], adresse: '21 rue Sainte-Marie', clientId: ids.atrium, categorie: Categorie.COUVERTURE, equipes: '' } })
    const cree = (numero: string, data: Record<string, unknown> = {}) =>
      prisma.facture.create({ data: { numero, situation: 'SOLDE', dateFacture: new Date('2026-11-06'), montantTTC: 2961.34, delaiPaiementJours: 30, statut: 'A_VALIDER', ...data } })
    await cree('FGD26-11022')
    await cree('FGD26-04103', { statut: 'VALIDEE', montantTTC: 38394.43, reglements: { create: { date: new Date('2026-06-01'), montant: 38394.43, mode: 'Import' } } })
    await cree('FGD26-04049', { statut: 'VALIDEE', montantTTC: 9445.12, reglements: { create: { date: new Date('2026-06-01'), montant: 500, mode: 'Virement' } } })
    await cree('FGD26-07034', { statut: 'VALIDEE', montantTTC: 198.13, situation: 'Facture', reglements: { create: { date: new Date('2026-08-12'), montant: 198.13, mode: 'Import' } } })

    const fichier = classeur([
      ENTETE,
      // Validée dans ADCI, échue : émise, pas un brouillon
      ligne({ Statut: 'Validée', Date: 46332, Type: 'Facture', 'N°Facture': 'FGD26-11022', Client: 'CRAUNOT 93260', Site: '29 AVENUE FAIDHERBE 93310 LE PRE ST GERVAIS', Règlement: '0', 'Montant TTC': '1822.67', 'Montant HT': '1656.97', Chantier: 'CHT26-2939', Échéance: 46362 }),
      // Annulée dans ADCI : plus de règlement importé
      ligne({ Statut: 'Annulée', Date: 46140, Type: 'Facture', 'N°Facture': 'FGD26-04103', Client: 'ATRIUM GESTION', 'Montant TTC': '38394.43', Chantier: 'CHT26-2705' }),
      // Acompte expédié, 0 réglé dans ADCI, 500 saisis dans GKF : non modifié, signalé
      ligne({ Statut: 'Expédiée', Date: 46129, Type: 'Acompte', 'N°Facture': 'FGD26-04049', Client: 'CRAUNOT', Règlement: '0', 'Montant TTC': '9445.12', Chantier: 'CHT26-2801' }),
      // Réglée dans GKF par un import, 0 réglé dans ADCI ; chantier SAV26 = SAV2026 ; le site de la facture est gardé
      ligne({ Statut: 'Expédiée', Date: 46216, Type: 'Facture', 'N°Facture': 'FGD26-07034', Client: 'Philippe POSTIC', Site: '39 RUE SAINTE CROIX DE LA BRETONNERIE 75004 PARIS', Règlement: '0', 'Montant TTC': '198.13', Chantier: 'SAV26' }),
      // Nouvelle facture SAV26 : rattachée au chantier SAV2026
      ligne({ Statut: 'Validée', Date: 46216, Type: 'Facture', 'N°Facture': 'FGDP26-11001', Client: 'Philippe POSTIC', Règlement: '0', 'Montant TTC': '120', Chantier: 'SAV26' }),
    ])
    const res = await adci.post('/api/factures/import?nouveaux=0').set('Content-Type', 'application/octet-stream').send(fichier).expect(200)
    expect(res.body.data.ecarts).toMatchObject({
      annulees: ['FGD26-04103'],
      statuts: ['FGD26-11022'],
      montants: ['FGD26-11022'],
      reglements: ['FGD26-04103', 'FGD26-07034'],
      types: ['FGD26-11022', 'FGD26-04103', 'FGD26-04049'],
      conflits: ['FGD26-04049'],
    })
    const liste = (await adci.get('/api/factures').expect(200)).body.data as Record<string, unknown>[]
    const f = (numero: string) => liste.find((x) => x.numero === numero) as Record<string, unknown> & { reglements: { montant: number; mode: string }[] }
    expect(f('FGD26-11022')).toMatchObject({ statut: 'Validée', statutOrigine: 'Validée', montantTTC: 1822.67, montantHT: 1656.97, situation: 'Facture', site: '29 AVENUE FAIDHERBE 93310 LE PRE ST GERVAIS' })
    expect(f('FGD26-04103')).toBeUndefined()
    expect(await prisma.reglement.count({ where: { facture: { numero: 'FGD26-04103' } } })).toBe(0)
    expect(f('FGD26-04049')).toMatchObject({ situation: 'Acompte', statutOrigine: 'Expédiée' })
    expect(f('FGD26-04049').reglements).toMatchObject([{ montant: 500, mode: 'Virement' }])
    expect(f('FGD26-07034')).toMatchObject({ reglements: [], site: '39 RUE SAINTE CROIX DE LA BRETONNERIE 75004 PARIS' })
    expect(f('FGDP26-11001')).toMatchObject({ chantierId: sav2026.id, etablissement: 'G.D. PEINTURE RAVALEMENT' })
  })
})
