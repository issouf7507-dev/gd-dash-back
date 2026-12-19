// Gestion : graphiques (mois clos, résultat, écarts), acomptes de démarrage et import Pennylane, sur la base gd_test.
import { echeancier, situationAcompte } from '@gd/shared/acomptes'
import { calculerTableauDeBord, ecartsCharges, exerciceVide, moisClos, resultatsMensuels } from '@gd/shared/gestion'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { lireClasseur } from '../../lib/xlsx.ts'
import { posteDe } from './pennylane/routes.ts'
import { ecrireClasseur, zip, type Cellule } from '../../lib/xlsx-ecriture.ts'
import { lirePennylane } from './pennylane/lecture.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const EMAILS = ['direction-acomptes@test.local', 'adci-acomptes@test.local']
const ANNEE = 2031
let direction: ReturnType<typeof request.agent>
let adci: ReturnType<typeof request.agent>

const xlsx = (feuilles: Record<string, Cellule[][]>) => ecrireClasseur(Object.entries(feuilles).map(([nom, lignes]) => ({ nom, lignes })))
const envoyer = (url: string, fichier: Buffer) => direction.post(url).set('Content-Type', 'application/octet-stream').send(fichier)

async function nettoyer() {
  await prisma.acompteDemarrage.deleteMany()
  await prisma.importGestion.deleteMany()
  await prisma.classementCompte.deleteMany({ where: { compte: '615' } })
  await prisma.exerciceGestion.deleteMany({ where: { annee: ANNEE } })
  await prisma.utilisateur.deleteMany({ where: { email: { in: EMAILS } } })
}

beforeAll(async () => {
  await nettoyer()
  const passwordHash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'Gestion', email: EMAILS[0], role: Role.DIRECTION, passwordHash } })
  await prisma.utilisateur.create({ data: { prenom: 'Adci', nom: 'Gestion', email: EMAILS[1], role: Role.ADCI, passwordHash } })
  direction = request.agent(app)
  await direction.post('/api/auth/login').send({ email: EMAILS[0], password: PASSWORD }).expect(200)
  adci = request.agent(app)
  await adci.post('/api/auth/login').send({ email: EMAILS[1], password: PASSWORD }).expect(200)
})
afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('calculs', () => {
  it('échéancier au centime près', () => {
    expect(echeancier(3000, '2026-12', 3)).toEqual([
      { mois: '2026-12', montant: 1000 },
      { mois: '2027-01', montant: 1000 },
      { mois: '2027-02', montant: 1000 },
    ])
    for (const [montant, duree] of [
      [1000, 3],
      [100.01, 7],
      [35993.24, 11],
    ] as const) {
      const e = echeancier(montant, '2026-01', duree)
      expect(e.length).toBe(duree)
      expect(Math.round(e.reduce((s, x) => s + x.montant * 100, 0))).toBe(Math.round(montant * 100))
    }
    expect(situationAcompte(3000, echeancier(3000, '2026-12', 3), '2027-01')).toEqual({ dejaVentile: 1000, prevu: 2000, solde: 0, etat: 'Soldé' })
    expect(situationAcompte(1000, [{ mois: '2026-01', montant: 1200 }], '2027-01')).toMatchObject({ solde: -200, etat: 'Surventilé' })
  })

  it('mois clos : le mois en cours est exclu, le résultat nul reste 0', () => {
    const ex = { ...exerciceVide(2026), parametres: { ...exerciceVide(2026).parametres, moisSuivis: 12 } }
    expect(moisClos(ex, new Date(2026, 11, 10))).toBe(11) // décembre en cours : cumul à fin novembre
    expect(moisClos(ex, new Date(2027, 0, 5))).toBe(12)
    expect(moisClos({ ...ex, annee: 2027 }, new Date(2026, 11, 10))).toBe(0)
    const t = calculerTableauDeBord(ex)
    const r = resultatsMensuels(t, 11)
    expect(r[0].realise).toBe(0) // exercice vide : résultat réellement nul
    expect(r[11].realise).toBeNull()
    expect(ecartsCharges(t, [0, 1]).map((l) => l.libelle)).toEqual(['Main-d’œuvre', 'Matériaux', 'Sous-traitance', 'Autres frais', 'Frais généraux'])
  })
})

describe('acomptes de démarrage', () => {
  it('modèle Excel relu par l’import', async () => {
    const res = await direction.get('/api/gestion/acomptes/modele').buffer(true).parse((r, cb) => {
      const parts: Buffer[] = []
      r.on('data', (c: Buffer) => parts.push(c))
      r.on('end', () => cb(null, Buffer.concat(parts)))
    })
    expect(res.status).toBe(200)
    const feuilles = lireClasseur(res.body as Buffer)
    expect(feuilles[0].lignes[0].cellules).toEqual(['Facture', 'Chantier', 'Date facture', 'Montant HT', 'Début ventilation', 'Durée (mois)'])
    await adci.get('/api/gestion/acomptes').expect(403)
  })

  it('nouvel acompte : échéancier, validation du CA, pas de doublon au réimport', async () => {
    const fichier = xlsx({
      'Nouveaux acomptes': [
        ['Facture', 'Chantier', 'Date facture', 'Montant HT', 'Début ventilation', 'Durée (mois)'],
        ['fgd31-00001', 'CHT31-0001', new Date(Date.UTC(ANNEE, 10, 20)), 3000, new Date(Date.UTC(ANNEE, 11, 1)), 3],
        ['FGD31-00002', null, null, 1000, '01/2031', 3],
        ['FGD31-00003', null, null, 500, null, 2], // ni début ni date : refusé
      ],
    })
    const apercu = (await envoyer('/api/gestion/acomptes/import?simulation=1&fichier=nouveaux.xlsx', fichier).expect(200)).body.data
    expect(apercu).toMatchObject({ mode: 'nouveaux', aCreer: 2, dejaPresents: 0, ignores: 1, totaux: { montantHT: 4000, prevu: 4000, historique: 0 } })
    expect(apercu.apercu[0].echeances.map((e: { montant: number }) => e.montant)).toEqual([1000, 1000, 1000])
    expect(apercu.apercu[1].echeances.map((e: { montant: number }) => e.montant)).toEqual([333.33, 333.33, 333.34])
    expect(await prisma.acompteDemarrage.count()).toBe(0)

    await envoyer('/api/gestion/acomptes/import?fichier=nouveaux.xlsx', fichier).expect(200)
    const again = (await envoyer('/api/gestion/acomptes/import?simulation=1&fichier=nouveaux.xlsx', fichier).expect(200)).body.data
    expect(again).toMatchObject({ aCreer: 0, dejaPresents: 2 })
    expect(again.dejaImporte).not.toBeNull()
    await envoyer('/api/gestion/acomptes/import?fichier=nouveaux.xlsx', fichier).expect(200)
    expect(await prisma.acompteDemarrage.count()).toBe(2)

    // À valider : aucun impact sur le CA tant que la validation n'est pas faite
    const impact = async () => (await direction.get(`/api/gestion/acomptes/impact?annee=${ANNEE}`).expect(200)).body.data
    expect((await impact()).integre[11]).toBe(0)
    expect((await impact()).aValider[11]).toBe(1000)
    const a = await prisma.acompteDemarrage.findUniqueOrThrow({ where: { facture: 'FGD31-00001' } })
    await direction.post(`/api/gestion/acomptes/${a.id}/valider`).send({ decision: 'Intégré au CA' }).expect(200)
    expect((await impact()).integre[11]).toBe(1000)
    // L'échéancier suit les mois suivants (janvier, février de l'année d'après)
    expect((await direction.get(`/api/gestion/acomptes/impact?annee=${ANNEE + 1}`).expect(200)).body.data.integre.slice(0, 2)).toEqual([1000, 1000])
  })

  it('export ADCI sans durée : refusé sans réglage, durée par défaut sinon (début = mois de la facture)', async () => {
    const fichier = xlsx({
      Export: [
        ['', 'Statut', 'Type', 'N°Facture', 'Désignation', 'Date', 'Site', 'Client', 'Service', 'Montant HT', 'Montant TTC', 'Règlement', 'Chantier', 'Activité'],
        ['', 'Soldée', 'Acompte', 'FGD32-00001', 'Réparation', new Date(Date.UTC(ANNEE + 1, 2, 15)), 'Paris', 'FODEGI', 'COUVERTURE', 900, 990, 990, 'CHT32-0001', 'COUVERTURE REPARATION'],
        ['', 'Validée', 'Acompte', 'FGD32-00002', 'Rénovation', new Date(Date.UTC(ANNEE + 1, 3, 2)), 'Paris', 'CORRAZE', 'COUVERTURE', 300, 330, 0, 'CHT32-0002', 'COUVERTURE RENOVATION'],
      ],
    })
    const sans = (await envoyer('/api/gestion/acomptes/import?simulation=1&fichier=export.xlsx', fichier).expect(200)).body.data
    expect(sans).toMatchObject({ mode: 'nouveaux', aCreer: 0, ignores: 2 })
    const avec = (await envoyer('/api/gestion/acomptes/import?simulation=1&duree=3&fichier=export.xlsx', fichier).expect(200)).body.data
    expect(avec).toMatchObject({ aCreer: 2, ignores: 0, dureeParDefaut: 2, totaux: { montantHT: 1200 } })
    expect(avec.apercu[0].echeances.map((e: { mois: string; montant: number }) => [e.mois, e.montant])).toEqual([
      [`${ANNEE + 1}-03`, 300],
      [`${ANNEE + 1}-04`, 300],
      [`${ANNEE + 1}-05`, 300],
    ])
    // Durée hors bornes : ignorée
    expect((await envoyer('/api/gestion/acomptes/import?simulation=1&duree=0&fichier=export.xlsx', fichier).expect(200)).body.data.ignores).toBe(2)
  })

  it('période saisie après import : échéancier recalculé, CA réparti sur la période une fois validé', async () => {
    const fichier = xlsx({
      Export: [
        ['', 'Statut', 'Type', 'N°Facture', 'Date', 'Montant HT', 'Chantier'],
        ['', 'Validée', 'Acompte', 'FGD33-00001', new Date(Date.UTC(ANNEE + 2, 0, 10)), 900, 'CHT33-0001'],
      ],
    })
    await envoyer('/api/gestion/acomptes/import?duree=1&fichier=periode.xlsx', fichier).expect(200)
    const a = await prisma.acompteDemarrage.findUniqueOrThrow({ where: { facture: 'FGD33-00001' } })
    // Démarrage en mars sur 3 mois
    const maj = (await direction.put(`/api/gestion/acomptes/${a.id}/periode`).send({ debut: `${ANNEE + 2}-03`, duree: 3 }).expect(200)).body.data
    expect(maj).toMatchObject({ debut: `${ANNEE + 2}-03`, duree: 3, solde: 0 })
    expect(maj.echeances.map((e: { mois: string; montant: number }) => [e.mois, e.montant])).toEqual([
      [`${ANNEE + 2}-03`, 300],
      [`${ANNEE + 2}-04`, 300],
      [`${ANNEE + 2}-05`, 300],
    ])
    const impact = async () => (await direction.get(`/api/gestion/acomptes/impact?annee=${ANNEE + 2}`).expect(200)).body.data
    expect((await impact()).integre.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0])
    await direction.post(`/api/gestion/acomptes/${a.id}/valider`).send({ decision: 'Intégré au CA' }).expect(200)
    expect((await impact()).integre.slice(0, 6)).toEqual([0, 0, 300, 300, 300, 0])
    // Validé : période figée
    await direction.put(`/api/gestion/acomptes/${a.id}/periode`).send({ debut: `${ANNEE + 2}-04`, duree: 2 }).expect(409)
    await direction.put(`/api/gestion/acomptes/${a.id}/periode`).send({ debut: '2033-13', duree: 2 }).expect(400)
  })

  it('reprise : statut Repris, quotes-parts historiques sans impact, correction tracée', async () => {
    const fichier = xlsx({
      'Acomptes auto': [
        ['Facture', 'Chantier', 'Montant HT', 'Anomalie'],
        ['FGD25-11002', 'CHT25-0100', 1000, 'Voir la facture source'],
        ['FGD26-01022', 'CHT26-0200', 900, null],
        ['FGD26-01022', 'CHT26-0200', 900, null], // doublon dans la feuille
      ],
      'Détail reprise acomptes': [
        ['Facture', 'Mois', 'Quote-part'],
        ['FGD25-11002', 'sept.-25', 600],
        ['FGD25-11002', 'oct.-25', 600],
        ['FGD26-01022', '01/2025', 300],
        ['FGD26-01022', '02/2025', 300],
        ['FGD26-01022', '01/2040', 300],
      ],
    })
    const apercu = (await envoyer('/api/gestion/acomptes/import?simulation=1&fichier=reprise.xlsx', fichier).expect(200)).body.data
    expect(apercu).toMatchObject({ mode: 'reprise', aCreer: 2, doublons: [{ facture: 'FGD26-01022', lignes: [3, 4] }] })
    const surventile = apercu.apercu.find((x: { facture: string }) => x.facture === 'FGD25-11002')
    expect(surventile).toMatchObject({ statut: 'Repris', solde: -200, etat: 'Surventilé', anomalies: ['Voir la facture source'] })
    await envoyer('/api/gestion/acomptes/import?fichier=reprise.xlsx', fichier).expect(200)

    const liste = (await direction.get('/api/gestion/acomptes').expect(200)).body.data
    expect(liste.indicateurs).toMatchObject({ repris: 2, aValider: 1 })
    const repris = liste.acomptes.find((x: { facture: string }) => x.facture === 'FGD26-01022')
    expect(repris.echeances.map((e: { origine: string }) => e.origine)).toEqual(['Historique', 'Historique', 'Prévue'])
    // Repris : visible dans l'échéancier, sans impact sur le CA
    expect((await direction.get('/api/gestion/acomptes/impact?annee=2040').expect(200)).body.data).toMatchObject({ integre: Array(12).fill(0), repris: [300, ...Array(11).fill(0)] })

    // Correction avec motif : historique gardé
    const e = repris.echeances[2]
    await direction.patch(`/api/gestion/acomptes/echeances/${e.id}`).send({ montant: 250 }).expect(400)
    const corrige = (await direction.patch(`/api/gestion/acomptes/echeances/${e.id}`).send({ montant: 250, motif: 'Avoir partiel sur la facture' }).expect(200)).body.data
    expect(corrige.echeances[2]).toMatchObject({ montant: 250, corrections: [{ ancien: 300, nouveau: 250, motif: 'Avoir partiel sur la facture', par: 'Dir Gestion' }] })
    expect(corrige.solde).toBe(50)
    await direction.delete(`/api/gestion/acomptes/${repris.id}`).expect(409)
  })

  it('classeur Tableau de bord : acomptes repris à l’import, chaque quote-part comptée une fois', async () => {
    const titre = (t: string) => [t]
    const fichier = xlsx({
      Prévisions: [['Cellules à saisir ----->', null, ANNEE]],
      Suivi: [['Cellules à saisir ----->', null, ANNEE]],
      'Acomptes auto': [
        titre('Acomptes de démarrage à ventiler'),
        [],
        ['N° facture', 'Chantier', 'Date de facture', 'Début travaux', 'Durée (mois)', 'Montant HT à ventiler', 'Contrôle'],
        ['FGD30-01001', 'CHT30-0001', null, null, 3, 1200, null],
        ['FGD30-01002', 'CHT30-0002', null, null, 2, 900, 'Antériorité à vérifier'],
      ],
      'Échéancier auto': [
        ['N° facture', 'Chantier', 'Début travaux', 'Durée', 'Montant HT', `janv.-${ANNEE % 100}`, `févr.-${ANNEE % 100}`, `mars-${ANNEE % 100}`],
        ['FGD30-01001', 'CHT30-0001', null, 3, 1200, 400, 400, 400],
        ['FGD30-01002', 'CHT30-0002', null, 2, 900, 0, 0, 450],
      ],
      'Ajustements acomptes': [
        ['N° facture', 'Chantier', 'Mois', 'Ajustement HT', 'Motif'],
        ['FGD30-01001', 'CHT30-0001', `févr.-${ANNEE % 100}`, -100, 'Décalage'],
        ['FGD30-01001', 'CHT30-0001', `mars-${ANNEE % 100}`, 100, 'Décalage'],
      ],
      'Détail reprise acomptes': [
        ['Facture', 'Chantier', 'Mois', 'Montant HT', 'Type de ligne'],
        ['FGD30-01001', 'CHT30-0001', `déc.-${(ANNEE - 1) % 100}`, 1200, 'Émission'],
        ['FGD30-01001', 'CHT30-0001', `janv.-${ANNEE % 100}`, 400, 'Ventilé'],
        ['FGD30-01002', 'CHT30-0002', `déc.-${(ANNEE - 1) % 100}`, 450, 'Ventilé'],
        ['FGD30-01002', 'CHT30-0002', `mars-${ANNEE % 100}`, 450, 'Prévu'],
        ['FGD30-01002', 'CHT30-0002', `déc.-${(ANNEE - 1) % 100}`, 900, 'Émission archive'],
        ['Évitez toute double saisie'],
      ],
    })
    const envoi = (q: string) => direction.post(`/api/gestion/import${q}`).set('Content-Type', 'application/octet-stream').set('X-Nom-Fichier', 'TDB.xlsx').send(fichier)
    const avant = await prisma.acompteDemarrage.count()
    const sim = (await envoi('?simulation=1').expect(200)).body.data
    expect(sim).toMatchObject({ annee: ANNEE, acomptes: { aCreer: 2, ignores: 0, doublons: 0, totaux: { montantHT: 2100 } } })
    expect(sim.acomptes.totaux.historique + sim.acomptes.totaux.prevu).toBe(2100)
    expect(await prisma.acompteDemarrage.count()).toBe(avant)

    await envoi('').expect(200)
    const a1 = await prisma.acompteDemarrage.findUniqueOrThrow({ where: { facture: 'FGD30-01001' }, include: { echeances: { orderBy: { mois: 'asc' } } } })
    expect(a1).toMatchObject({ statut: 'REPRIS', chantier: 'CHT30-0001', dureeMois: 3 })
    expect(a1.echeances.map((e) => Number(e.montant))).toEqual([400, 300, 500])
    const a2 = await prisma.acompteDemarrage.findUniqueOrThrow({ where: { facture: 'FGD30-01002' }, include: { echeances: { orderBy: { mois: 'asc' } } } })
    expect(a2.echeances.map((e) => [e.mois.toISOString().slice(0, 7), Number(e.montant)])).toEqual([
      [`${ANNEE - 1}-12`, 450],
      [`${ANNEE}-03`, 450],
    ])
    expect(a2.anomalies).toEqual(['Antériorité à vérifier'])
    // Repris : démarrage et nombre de mois d'amortissement saisis dans la fiche, mois passés en historique
    const p2 = (await direction.put(`/api/gestion/acomptes/${a2.id}/periode`).send({ debut: '2020-11', duree: 2 }).expect(200)).body.data
    expect(p2).toMatchObject({ statut: 'Repris', debut: '2020-11', duree: 2 })
    expect(p2.echeances.map((e: { mois: string; montant: number; origine: string }) => [e.mois, e.montant, e.origine])).toEqual([
      ['2020-11', 450, 'Historique'],
      ['2020-12', 450, 'Historique'],
    ])
    // Site du chantier : chantier portant le numéro, sinon facture d'acompte (site ADCI)
    const client = await prisma.client.create({ data: { nom: 'CLIENT SITE ACOMPTE' } })
    const ch = await prisma.chantier.create({
      data: { clientId: client.id, numero: 'CHT30-0001', adresse: '12 rue de la Paix', codePostal: '75002', ville: 'Paris', categorie: 'COUVERTURE', equipes: '', devisNumeros: [] },
    })
    const fa = await prisma.facture.create({
      data: { numero: 'FGD30-01002', clientId: client.id, situation: 'Acompte', dateFacture: new Date('2030-12-01'), montantTTC: 1080, infosImport: { site: '3 av. Foch, 75116 Paris' } },
    })
    const registre = (await direction.get('/api/gestion/acomptes').expect(200)).body.data.acomptes as { facture: string; site: string | null; id: string }[]
    expect(registre.find((x) => x.facture === 'FGD30-01001')?.site).toBe('12 rue de la Paix, 75002 Paris')
    expect(registre.find((x) => x.facture === 'FGD30-01002')?.site).toBe('3 av. Foch, 75116 Paris')
    expect((await direction.get(`/api/gestion/acomptes/${a1.id}`).expect(200)).body.data.site).toBe('12 rue de la Paix, 75002 Paris')
    await prisma.facture.delete({ where: { id: fa.id } })
    await prisma.chantier.delete({ where: { id: ch.id } })
    await prisma.client.delete({ where: { id: client.id } })
    // Réimport : rien de recréé
    expect((await envoi('').expect(200)).body.data.acomptes).toMatchObject({ aCreer: 0, dejaPresents: 2 })
    // Classeur sans feuilles d'acomptes : pas de bloc acomptes
    const sans = xlsx({ Prévisions: [['Cellules à saisir ----->', null, ANNEE]], Suivi: [['Cellules à saisir ----->', null, ANNEE]] })
    expect((await direction.post('/api/gestion/import?simulation=1').set('Content-Type', 'application/octet-stream').send(sans).expect(200)).body.data.acomptes).toBeNull()
    await prisma.exerciceGestion.deleteMany({ where: { annee: ANNEE } })
  })
})

describe('import Pennylane', () => {
  it('604500000 Holding GKF en frais généraux malgré la règle 604 → sous-traitance (grille de départ)', async () => {
    const grille = await prisma.classementCompte.findMany({ select: { compte: true, poste: true } })
    expect(posteDe('604500000', grille)).toBe('FRAIS_GENERAUX')
    // Même compte écrit avec moins de zéros de fin dans l'export
    expect(posteDe('6045000', grille)).toBe('FRAIS_GENERAUX')
    // Les autres comptes 604… restent en sous-traitance
    expect(posteDe('604000000', grille)).toBe('SOUS_TRAITANCE')
    expect(posteDe('604510000', grille)).toBe('SOUS_TRAITANCE')
    expect(posteDe('628800000', grille)).toBe('FRAIS_GENERAUX')
  })

  it('export natif Pennylane : relations Target avant Id, « N° de compte », colonnes N-1, comptes à 10 chiffres', async () => {
    // Disposition exacte de « Balance mensuelle » exportée par Pennylane (texte en ligne, pas de sharedStrings)
    const c = (ref: string, v: string | number) =>
      typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`
    const ligne = (n: number, valeurs: (string | number)[]) =>
      `<row r="${n}">${valeurs.map((v, i) => c(`${String.fromCharCode(65 + i)}${n}`, v)).join('')}</row>`
    const feuille = [
      ['N° de compte', 'Libellé de compte', 'Solde', 'Solde N-1', 'Octobre 2031', 'Octobre 2030', 'Novembre 2031', 'Novembre 2030'],
      ['6045000000', 'Management fees', 3000, 2500, 1500, 1200, 1500, 1300],
      ['6040400000', 'Sous traitance - Couverture', 900, 800, 400, 300, 500, 500],
      ['421SDUPONT', 'DUPONT JEAN', -10, 0, -10, 0, 0, 0],
    ]
      .map((v, i) => ligne(i + 1, v))
      .join('')
    const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    const fichier = zip([
      { nom: 'xl/worksheets/sheet1.xml', contenu: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><worksheet ${ns}><sheetData>${feuille}</sheetData></worksheet>`) },
      { nom: 'xl/workbook.xml', contenu: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><workbook ${ns}><sheets><sheet sheetId="1" name="Balance ventilée" r:id="rId1"></sheet></sheets></workbook>`) },
      {
        nom: 'xl/_rels/workbook.xml.rels',
        contenu: Buffer.from(
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="worksheets/sheet1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Id="rId1"/></Relationships>',
        ),
      },
    ])
    const l = lirePennylane(fichier)
    expect(l.feuille).toBe('Balance ventilée')
    expect(l.disposition).toBe('colonnesMois')
    expect(l.axes).toEqual([])
    expect(l.moisDisponibles).toEqual(['2031-10', '2031-11'])
    expect(l.lignes.filter((x) => x.mois === '2031-11').map((x) => [x.compte, x.montant])).toEqual([
      ['6045000000', 1500],
      ['6040400000', 500],
      ['421SDUPONT', 0],
    ])
    // Comptes à 10 chiffres classés comme leurs équivalents à 9 chiffres de la grille
    const grille = await prisma.classementCompte.findMany({ select: { compte: true, poste: true } })
    expect(posteDe('6045000000', grille)).toBe('FRAIS_GENERAUX')
    expect(posteDe('6040400000', grille)).toBe('SOUS_TRAITANCE')
  })

  const balance = (fg: number) =>
    xlsx({
      Balance: [
        ['Balance ventilée novembre 2031'],
        ['Numéro de compte', 'Libellé', 'Débit', 'Crédit', 'Axe chantier', 'Tiers'],
        ['60', 'Achats', 750, 0, null, null],
        ['601000', 'Achats matières', 500, 0, 'CHT31-0001', 'POINT P'],
        ['604000', 'Prestations · avoir', 0, 250, null, 'SOUS-TRAITANT SA'],
        ['628800', 'Autres charges extérieures', fg, 0, null, null],
        ['615000', 'Entretien', 300, 0, null, null],
        ['706000', 'Prestations de services', 0, 5000, null, null],
        ['Total', null, 2000, 5250, null, null],
      ],
    })

  it('aperçu, comptes à classer, report dans le tableau de bord et remplacement du mois', async () => {
    const url = (opts: string) => `/api/gestion/pennylane/import?mois=${ANNEE}-11&fichier=balance.xlsx${opts}`
    const apercu = (await envoyer(url('&simulation=1'), balance(1200)).expect(200)).body.data
    expect(apercu.totaux).toMatchObject({ 'Matériaux': 500, 'Sous-traitance': -250, 'Frais généraux': 1200, 'Hors suivi': -5000 })
    expect(apercu.aClasser).toEqual([{ compte: '615000', libelle: 'Entretien', montant: 300, lignes: 1 }])
    expect(apercu.avoirs).toBe(2)
    expect(apercu.ignorees.map((x: { raison: string }) => x.raison)).toEqual(['Total ou sous-total', 'Sous-total : le détail des comptes est compté'])
    expect(apercu.apercu.find((l: { compte: string }) => l.compte === '601000')).toMatchObject({ tiers: 'POINT P', axes: { 'Axe chantier': 'CHT31-0001' } })

    // Validation refusée : compte à classer, puis année absente
    await envoyer(url(''), balance(1200)).expect(409)
    await direction.put('/api/gestion/pennylane/classement').send({ lignes: [{ compte: '615', poste: 'Autres frais' }] }).expect(200)
    await envoyer(url(''), balance(1200)).expect(404)
    await direction.post('/api/gestion/exercices').send({ annee: ANNEE }).expect(201)
    await envoyer(url(''), balance(1200)).expect(200)

    const ex = async () => (await direction.get(`/api/gestion/exercices/${ANNEE}`).expect(200)).body.data
    const e1 = await ex()
    expect(e1.realise[10]).toMatchObject({ materiaux: 500, sousTraitance: -250, autresFrais: 300 })
    expect(e1.fraisGeneraux.find((c: { compte: string }) => c.compte === '628800').realise[10]).toBe(1200)

    // Même fichier : rien à remplacer
    expect((await envoyer(url('&simulation=1'), balance(1200)).expect(200)).body.data.dejaIntegre).toBe(true)
    await envoyer(url(''), balance(1200)).expect(409)

    // Export corrigé : montants remplacés et écarts par poste
    const corrige = (await envoyer(url('&simulation=1'), balance(1350)).expect(200)).body.data
    expect(corrige.remplace).not.toBeNull()
    expect(corrige.comparaison.find((c: { compte: string }) => c.compte === '628800')).toMatchObject({ precedent: 1200, nouveau: 1350, ecart: 150 })
    expect(corrige.remplacements.find((r: { poste: string }) => r.poste === 'Frais généraux')).toMatchObject({ actuel: 1200, nouveau: 1350, ecart: 150 })
    await envoyer(url(''), balance(1350)).expect(200)
    const e2 = await ex()
    expect(e2.fraisGeneraux.filter((c: { compte: string }) => c.compte === '628800').length).toBe(1)
    expect(e2.fraisGeneraux.find((c: { compte: string }) => c.compte === '628800').realise[10]).toBe(1350)
    const imports = (await direction.get('/api/gestion/pennylane/imports').expect(200)).body.data
    expect(imports.map((i: { remplaceLe: string | null }) => i.remplaceLe === null)).toEqual([true, false])
  })
})
