// Factures de vente et d'achat d'un chantier : lecture de PDF, Excel et CSV, rattachement, fichier gardé.
import { readdir } from 'node:fs/promises'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { env } from '../../config/env.ts'
import { Role } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { lireCsv } from '../../lib/csv.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { lireDocument, lireFacture, lireMontant } from './lecture.ts'
import { assembler, corrigerEncodage } from './pdf-lignes.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let charge: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
const ids: Record<string, string> = {}

/** PDF minimal d'une page avec des lignes de texte (polices standard) */
function pdf(lignes: string[]): Buffer {
  const flux = `BT /F1 11 Tf 50 800 Td 14 TL ${lignes.map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) '`).join(' ')} ET`
  const objets = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(flux, 'latin1')} >>\nstream\n${flux}\nendstream`,
  ]
  let corps = '%PDF-1.4\n'
  const positions: number[] = []
  objets.forEach((o, i) => {
    positions.push(Buffer.byteLength(corps, 'latin1'))
    corps += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = Buffer.byteLength(corps, 'latin1')
  corps += `xref\n0 ${objets.length + 1}\n0000000000 65535 f \n${positions.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}`
  corps += `trailer\n<< /Size ${objets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(corps, 'latin1')
}

const FACTURE_PDF = pdf([
  'POINT P NANTERRE',
  '12 avenue des Materiaux 92000 Nanterre',
  'FACTURE N° FA-2026-1187',
  'Date : 14/11/2026',
  'Echeance : 14/12/2026',
  'Objet : Zinc et crochets pour CHT26-T001',
  'Total HT 1 250,00 EUR',
  'TVA 20 % 250,00',
  'Total TTC 1 500,00',
])

beforeAll(async () => {
  await prisma.factureAchat.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.client.deleteMany()
  await prisma.fournisseur.deleteMany()
  await prisma.utilisateur.deleteMany()
  const passwordHash = await hashPassword(PASSWORD)
  const chargeId = (await prisma.utilisateur.create({ data: { prenom: 'Charge', nom: 'TEST', email: 'charge@test.local', role: Role.CHARGE_AFFAIRES, passwordHash } })).id
  await prisma.utilisateur.create({ data: { prenom: 'Cond', nom: 'TEST', email: 'cond@test.local', role: Role.CONDUCTEUR, passwordHash } })
  charge = request.agent(app)
  await charge.post('/api/auth/login').send({ email: 'charge@test.local', password: PASSWORD }).expect(200)
  conducteur = request.agent(app)
  await conducteur.post('/api/auth/login').send({ email: 'cond@test.local', password: PASSWORD }).expect(200)
  const client = await prisma.client.create({ data: { nom: 'Syndic test' } })
  ids.chantier = (await prisma.chantier.create({ data: { numero: 'CHT-F1', devisNumeros: [], adresse: '1 rue', clientId: client.id, categorie: 'COUVERTURE', equipes: '', chargeAffairesId: chargeId } })).id
  ids.pointP = (await prisma.fournisseur.create({ data: { nom: 'POINT P', famille: 'NEGOCE MATERIAUX' } })).id
})

afterAll(async () => {
  await prisma.factureAchat.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.client.deleteMany()
  await prisma.fournisseur.deleteMany()
  await prisma.$disconnect()
})

const lire = (agent: ReturnType<typeof request.agent>, nom: string, contenu: Buffer) =>
  agent.post('/api/factures/lire').set('Content-Type', 'application/octet-stream').set('X-Nom-Fichier', encodeURIComponent(nom)).send(contenu)

describe('lecture des factures', () => {
  it('montants à la française', () => {
    expect(lireMontant('1 234,56 €')).toBe(1234.56)
    expect(lireMontant('1.234,56')).toBe(1234.56)
    expect(lireMontant('1,234.56')).toBe(1234.56)
    expect(lireMontant('-12,5')).toBe(-12.5)
    expect(lireMontant('abc')).toBeNull()
  })

  it('PDF : numéro, dates, totaux, fournisseur, poste', async () => {
    const l = await lireFacture(FACTURE_PDF, 'facture.pdf')
    expect(l).toMatchObject({ format: 'PDF', mode: 'document' })
    expect(l.factures[0]).toMatchObject({
      tiers: 'POINT P NANTERRE',
      numero: 'FA-2026-1187',
      date: '2026-11-14',
      echeance: '2026-12-14',
      montantHT: 1250,
      montantTVA: 250,
      montantTTC: 1500,
      poste: 'Fournitures',
    })
  })

  it('facture de vente mise en page : situation reconnue, TVA recalculée si incohérente', () => {
    const f = lireDocument('G.D. COUVERTURE\nFacture n° FV26-0042 du 02/12/2026\nSituation de travaux n° 3\nTotal HT : 10 000,00\nTVA 10 %\nNet à payer : 11 000,00')
    expect(f).toMatchObject({ numero: 'FV26-0042', date: '2026-12-02', situation: 'S3', montantHT: 10000, montantTVA: 1000, montantTTC: 11000 })
  })

  it('CSV point-virgule, Windows-1252, une facture par ligne ; ligne de total ignorée', async () => {
    const csv = Buffer.from('Fournisseur;N° facture;Date;Libellé;Montant HT;TVA;Montant TTC\r\nLOXAM;L-778;03/11/2026;"Location nacelle; 3 jours";600,00;120,00;720,00\r\nINTERIM 92;I-55;10/11/2026;Équipe semaine 45;1 400,00;280,00;1 680,00\r\nTotal;;;;2 000,00;400,00;2 400,00\r\n', 'latin1')
    expect(lireCsv(csv)[1].cellules[3]).toBe('Location nacelle; 3 jours')
    const l = await lireFacture(csv, 'releve.csv')
    expect(l).toMatchObject({ format: 'CSV', mode: 'tableau' })
    expect(l.factures).toHaveLength(2)
    expect(l.factures[0]).toMatchObject({ tiers: 'LOXAM', numero: 'L-778', date: '2026-11-03', montantTTC: 720, poste: 'Locations' })
    expect(l.factures[1]).toMatchObject({ tiers: 'INTERIM 92', libelle: 'Équipe semaine 45', poste: 'Intérimaires', montantHT: 1400 })
  })

  it('Excel : facture mise en page (libellés et valeurs dans des cellules)', async () => {
    const xlsx = classeur([['SOUS-TRAITANCE DUPONT'], ['Facture N°', 'ST-0091'], ['Date', '20/11/2026'], ['Total HT', 4000], ['TVA', 800], ['Total TTC', 4800]])
    const l = await lireFacture(xlsx, 'facture.xlsx')
    expect(l).toMatchObject({ format: 'Excel', mode: 'document' })
    expect(l.factures[0]).toMatchObject({ numero: 'ST-0091', date: '2026-11-20', montantHT: 4000, montantTTC: 4800, poste: 'Sous-traitances' })
  })
})

// Mises en page reprises de vraies factures de négoces (texte tel que reconstitué ligne par ligne depuis le PDF)
describe('factures de négoces : lecture détaillée', () => {
  it('lignes reconstituées : colonnes séparées, mots d’une colonne gardés ensemble, accents Mac corrigés', () => {
    const m = (x: number, y: number, texte: string, largeur = texte.length * 5) => ({ x, y, largeur, hauteur: 9, texte })
    expect(assembler([m(40, 700, 'TOTAL'), m(68, 700, 'H.T.'), m(300, 701, '315,93€'), m(40, 720, 'FACTURE'), m(78, 720, '13535738')])).toBe('FACTURE 13535738\nTOTAL H.T.  315,93€')
    expect(corrigerEncodage('…CH…ANCE : 06.11.2026')).toBe('ÉCHÉANCE : 06.11.2026')
    expect(corrigerEncodage('Notre rÈfÈrence')).toBe('Notre référence')
    expect(corrigerEncodage('Déjà correct…')).toBe('Déjà correct…')
  })

  it('totaux en tableau, libellé et montant sur la ligne suivante, échéance au talon, articles et frais', () => {
    const f = lireDocument(
      [
        'LARIVIERE',
        'FACTURE  13535738',
        'S.A.S AU CAPITAL DE 5 679 440 EUROS',
        'SARL  GD COUVERTURE',
        'Angers, le 30/11/2026',
        'QUANTITE  DESIGNATION DES ARTICLES  UNITE  MONTANT H.T.  T',
        'BON 323334  DU 18/11/2026',
        'n°Cde du Client : BC-2611106 /Cde :LE DREAN',
        '12,000  099475  CARTOUCHE SUPER GAZ 60G  10,50  1 PIECE  126,00  01',
        '33,000  059968  HF TUILE DOUBLE HP20 FLAMME RUSTIQUE  3 504,03  1000PCE  115,63  01',
        '1,000  166547  MEMBRANE ETANX COAT - BIDON 1KG  42,34  1 PIECE  42,34  01',
        'Total Eco contribution REP :  0,20',
        'FRAIS DE GESTION  F.G  7,99',
        '\f',
        'Tonnage livré :  0,15',
        'T  Taux  Base  Montant T.V.A  TOTAL H.T.',
        '291,96€',
        '01  20,00  291,96  58,39',
        'T.V.A.  58,39€',
        'TOTAL T.T.C A REGLER  350,35€',
        'NOS TRAITES SONT À ÉCHÉANCE DU DERNIER JOUR OUVRÉ DU MOIS.',
        'Joindre ce papillon à votre règlement  Paiement - Domiciliation  Echéance  Traite  Montant',
        'L.C.R',
        'RIB  30004  31/12/2026  350,35€',
      ].join('\n'),
      { nomFichier: '1058727.2149864_E_FAC_13535738_00983.pdf' },
    )
    expect(f).toMatchObject({ tiers: 'LARIVIERE', numero: '13535738', date: '2026-11-30', echeance: '2026-12-31', montantHT: 291.96, montantTVA: 58.39, montantTTC: 350.35, poste: 'Fournitures' })
    expect(f.detail).toMatchObject({ sommeLignes: 291.96, references: { commande: 'BC-2611106', bonLivraison: '323334' } })
    expect(f.detail?.lignes).toEqual([
      { reference: '099475', designation: 'CARTOUCHE SUPER GAZ 60G', quantite: 12, prixUnitaire: 10.5, montantHT: 126 },
      { reference: '059968', designation: 'HF TUILE DOUBLE HP20 FLAMME RUSTIQUE', quantite: 33, prixUnitaire: 3504.03, montantHT: 115.63 },
      { reference: '166547', designation: 'MEMBRANE ETANX COAT - BIDON 1KG', quantite: 1, prixUnitaire: 42.34, montantHT: 42.34 },
      { reference: null, designation: 'FRAIS DE GESTION', quantite: null, prixUnitaire: null, montantHT: 7.99 },
    ])
    expect(f.detail?.sources.montantHT).toContain('291,96€')
  })

  it('numéro sous « FACTURE N° », TVA après son taux, facture déjà réglée par acompte', () => {
    const f = lireDocument(
      [
        'FACTURE N°  Num client  533  Cpte tiers  41110007',
        '2026 017295  GD COUVERTURE',
        'Date facture :  05/11/2026  1/2',
        'Pos.  Art.  Description  Qté.  Larg.  Haut.  Ep.  M²/Pce  Prix/Pce  Prix/Total',
        '001  184  VERRE ARME GM 6mm (maille 25x25) *  3  340  1650  6  0,56  33,04  99,12',
        'Total commande  99,12',
        'Surcharge Energétique : 61.3 Kg à 0.15  9,20',
        'Les biens vendus resteront la propriété de Reverchon jusqu’au paiement intégral du prix.',
        '\f',
        'ÉCHÉANCE : 06.11.2026',
        'MOYENS DE PAIEMENT: Chèque  TOTAL H.T.  108,32  EUR',
        'T.V.A. 20.00 %  21,66  EUR',
        'TOTAL T.T.C.  129,98  EUR',
        'Acompte du 02/11/2026 (CB Web)  -129.98  EUR',
        'Montant à régler  0,00  EUR',
      ].join('\n'),
      { nomFichier: '2026_017295.pdf' },
    )
    expect(f).toMatchObject({ tiers: 'Reverchon', numero: '2026 017295', date: '2026-11-05', echeance: '2026-11-06', montantHT: 108.32, montantTVA: 21.66, montantTTC: 129.98 })
    expect(f.detail).toMatchObject({ sommeLignes: 108.32, dejaRegle: 129.98, resteARegler: 0 })
  })

  it('numéro sur la ligne sous « FACTURE », société au capital, chantier et commande en référence', () => {
    const f = lireDocument(
      [
        'FACTURE',
        'N°  26144702  Du  10/11/2026',
        'SOPREMA SAS  Page  1',
        'N° TVA CLIENT  FR44521984203',
        'Référence  Désignation  Quantité  Prix Unit. HT  Montant HT',
        'BL N°27417814 du 06/11/2026 - Délai demandé - 06/11/2026 - G D COUVERTURE',
        '- V/Réf: BC-2611051/CHT26-2924',
        '00033983  ALSAN 500 - 5 kg  5,000  kg  24,030  14  120,15',
        'TVA : 1',
        'C. TVA  Base T.V.A  Taux  Montant T.V.A  TOTAL  EUR',
        'Poids Brut  23,410  kg  1  120,15  20,00  24,03  Total H.T.  120,15  EUR',
        'T.V.A.  24,03  EUR',
        'Total T.T.C.  144,18  EUR',
        'R/fac LCR Directe 30 jrs FDM/15 - Echéance 15/01/2027',
        'SOPREMA SAS au capital de 50 000 000€ 314527557 RCS Strasbourg',
      ].join('\n'),
    )
    expect(f).toMatchObject({ tiers: 'SOPREMA', numero: '26144702', date: '2026-11-10', echeance: '2027-01-15', montantHT: 120.15, montantTVA: 24.03, montantTTC: 144.18 })
    expect(f.detail?.references).toEqual({ commande: 'BC-2611051', chantier: 'CHT26-2924', bonLivraison: '27417814' })
    expect(f.detail?.lignes).toEqual([{ reference: '00033983', designation: 'ALSAN 500 - 5 kg', quantite: 5, prixUnitaire: 24.03, montantHT: 120.15 }])
  })

  it('numéro sans libellé pris dans le nom du fichier ; fournisseur de la bibliothèque reconnu ; taux de TVA ignoré', () => {
    const f = lireDocument(
      [
        '468259  GD COUVERTURE',
        '611017254  1  11  26  Du  30/11/26',
        'CODE  DESIGNATION  UN  QUANTITE FACTURÉE  PRIX UNITAIRE  MONTANT',
        'V/REF  :  BC-2611192  CHANTIER  :  CHT26-2713',
        '0217648  ZINC CHATIERE 1/2 RONDE BOUT ROND  NAT 220003841  UN  3,000  21,83  65,49  1',
        'REGLEMENT AU PLUS TARD LE 15/01/27  BANQUE : LCL',
        'MT HT  65,49',
        'TAUX TVA  20,00',
        'MT TVA  13,10',
        'TOTAL TTC  78,59  EUR',
        'RABONI IDF - Siège Social : 69 boulevard de la République',
      ].join('\n'),
      { nomFichier: '611017254_631330648.pdf', tiersConnus: ['POINT P', 'Raboni'] },
    )
    expect(f).toMatchObject({ tiers: 'Raboni', numero: '611017254', date: '2026-11-30', echeance: '2027-01-15', montantHT: 65.49, montantTVA: 13.1, montantTTC: 78.59 })
    expect(f.detail?.references).toMatchObject({ commande: 'BC-2611192', chantier: 'CHT26-2713' })
    expect(f.detail?.lignes[0]).toMatchObject({ reference: '0217648', quantite: 3, prixUnitaire: 21.83, montantHT: 65.49 })
    // Sans bibliothèque : le nom vient de la mention légale
    expect(lireDocument('RABONI IDF - Siège Social : 69 boulevard de la République\nMT HT  10,00').tiers).toBe('RABONI IDF')
  })
})

describe('rattachement au chantier', () => {
  it('achat : lu, rapproché du fournisseur, rattaché avec son fichier ; doublon refusé ; suppression du fichier', async () => {
    expect((await lire(conducteur, 'facture.pdf', FACTURE_PDF)).status).toBe(403)
    const l = (await lire(charge, 'Facture Point P.pdf', FACTURE_PDF).expect(200)).body.data
    expect(l.factures[0]).toMatchObject({ fournisseurId: ids.pointP, fournisseurNom: 'POINT P', montantTTC: 1500 })
    expect(l.fichierNom).toBe('Facture Point P.pdf')
    const f = l.factures[0]
    const corps = { chantierId: ids.chantier, fournisseurId: f.fournisseurId, fournisseurNom: f.fournisseurNom, numero: f.numero, dateFacture: f.date, dateEcheance: f.echeance, libelle: f.libelle, poste: f.poste, montantHT: f.montantHT, montantTVA: f.montantTVA, montantTTC: f.montantTTC, fichier: l.fichier, fichierNom: l.fichierNom }
    const cree = (await charge.post('/api/factures-achat').send(corps).expect(201)).body.data
    expect(cree).toMatchObject({ numero: 'FA-2026-1187', poste: 'Fournitures', fichierNom: 'Facture Point P.pdf', payee: false })
    const r = await charge.post('/api/factures-achat').send(corps)
    expect(r.status).toBe(409)
    const fichier = await charge.get(`/api/factures-achat/${cree.id}/fichier`).expect(200)
    expect(fichier.headers['content-type']).toMatch(/pdf/)
    // Modification partielle : le reste ne bouge pas
    expect((await charge.patch(`/api/factures-achat/${cree.id}`).send({ payee: true }).expect(200)).body.data).toMatchObject({ payee: true, poste: 'Fournitures', montantTTC: 1500 })
    const liste = (await charge.get(`/api/factures-achat?chantierId=${ids.chantier}`).expect(200)).body.data
    expect(liste).toHaveLength(1)
    // Un fichier inventé est refusé
    await charge.post('/api/factures-achat').send({ ...corps, numero: 'X', fichier: '../../etc/passwd' }).expect(400)
    const avant = (await readdir(env.FACTURES_STOCKAGE)).length
    await charge.delete(`/api/factures-achat/${cree.id}`).expect(200)
    expect((await readdir(env.FACTURES_STOCKAGE)).length).toBe(avant - 1)
  })

  it('vente : lue puis enregistrée avec son fichier et son HT ; modification partielle sans perte du statut', async () => {
    const pdfVente = pdf(['G.D. COUVERTURE', 'Facture n° FV26-0042', 'Date : 02/12/2026', 'Situation n° 2', 'Total HT 10 000,00', 'TVA 10 % 1 000,00', 'Net a payer 11 000,00'])
    const l = (await lire(charge, 'FV26-0042.pdf', pdfVente).expect(200)).body.data
    const f = l.factures[0]
    expect(f).toMatchObject({ numero: 'FV26-0042', situation: 'S2', montantTTC: 11000 })
    const v = (
      await charge
        .post('/api/factures')
        .send({ numero: f.numero, chantierId: ids.chantier, situation: f.situation, dateFacture: f.date, montantTTC: f.montantTTC, montantHT: f.montantHT, statut: 'Validée', fichier: l.fichier, fichierNom: l.fichierNom })
        .expect(201)
    ).body.data
    expect(v).toMatchObject({ montantHT: 10000, fichierNom: 'FV26-0042.pdf', statut: 'Validée' })
    expect((await charge.patch(`/api/factures/${v.id}`).send({ delaiPaiementJours: 30 }).expect(200)).body.data).toMatchObject({ statut: 'Validée', delaiPaiementJours: 30 })
    await charge.get(`/api/factures/${v.id}/fichier`).expect(200)
  })

  it('format refusé', async () => {
    const r = await lire(charge, 'photo.png', Buffer.from('xx'))
    expect(r.status).toBe(400)
  })
})
