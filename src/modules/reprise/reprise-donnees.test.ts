// Paramètres › Reprise des données, sur la base gd_test : reconnaissance des exports de l'ancien logiciel,
// import des contacts et des règlements en cours, et mode « nouveaux seulement » des autres imports.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role, TypeClient } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { detecterType } from './lecture.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let admin: ReturnType<typeof request.agent>
let adci: ReturnType<typeof request.agent>

const envoyer = (agent: ReturnType<typeof request.agent>, chemin: string, fichier: Buffer) =>
  agent.post(chemin).set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(fichier)

const CONTACTS = classeur([
  ['Désignation', 'Société'],
  ['Marie DURAND', 'ATRIUM GESTION'],
  ['Paul MARTIN', 'Atrium Gestion'],
  ['Déjà là', 'ATRIUM GESTION'],
  ['Marc SOPREMA', 'SOPREMA'],
  ['', 'ATRIUM GESTION'],
  ['Marie DURAND', 'ATRIUM GESTION'],
])

const REGLEMENTS = classeur([
  ['Type', 'N°Facture', 'Désignation', 'Date', 'Délai', 'Échéance', 'Retard', 'Montant Facture', 'Règlements Perçus', 'Reste à Encaisser', 'Client'],
  ['Facture', 'FGD26-00001', 'Toiture', '01/10/26', '30 j', '31/10/26', '40 j', 1000, 300, 700, 'ATRIUM GESTION'],
  ['Facture', 'FGD26-00002', 'Gouttière', '01/10/26', '30 j', '31/10/26', '40 j', 500, 0, 500, 'ATRIUM GESTION'],
  ['Facture', 'FGD26-09999', 'Inconnue', '01/10/26', '30 j', '31/10/26', '40 j', 200, 50, 150, 'ATRIUM GESTION'],
])

const ARTICLES = classeur([
  ['', 'Code', 'Désignation', 'Unité', 'Prix Achat', 'Pamp', 'Stock Général', 'Regroupement'],
  ['', '><', 'A NE PAS SUPPRIMER', 'UN', '0.000', '0.000', '0.000', '><'],
  ['', '0000', '000', '><', '0.000', '0.290', '0.000', '><'],
  ['', 'ART-1', 'TAMPON HERMETIQUE 200', '><', '102.200', '407.600', '-2.000', 'AC'],
  ['', 'ART-2', 'SIPHON PANIER BAS 81B D75', 'un', '141.840', '0.000', '-1.000', 'ac'],
  ['', 'ART-3', 'Crochet de gouttière', 'PCE', '0.295', '0.290', '10', 'MAG'],
  ['', 'ART-2', 'Doublon', 'UN', '1', '1', '1', 'AC'],
])

beforeAll(async () => {
  await prisma.article.deleteMany()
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
  const passwordHash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Ada', nom: 'ADMIN', email: 'ada@test.local', role: Role.ADMIN, passwordHash } })
  await prisma.utilisateur.create({ data: { prenom: 'Kassa', nom: 'ADCI', email: 'adci@test.local', role: Role.ADCI, passwordHash } })
  admin = request.agent(app)
  await admin.post('/api/auth/login').send({ email: 'ada@test.local', password: PASSWORD }).expect(200)
  adci = request.agent(app)
  await adci.post('/api/auth/login').send({ email: 'adci@test.local', password: PASSWORD }).expect(200)

  const client = await prisma.client.create({ data: { nom: 'ATRIUM GESTION', type: TypeClient.SYNDIC, email: 'contact@atrium.fr' } })
  await prisma.contact.create({ data: { clientId: client.id, nom: 'Déjà là' } })
  await prisma.facture.create({
    data: {
      numero: 'FGD26-00001',
      clientId: client.id,
      situation: 'Facture',
      dateFacture: new Date('2026-10-01'),
      montantTTC: 1000,
      statut: 'VALIDEE',
      reglements: { create: { date: new Date('2026-10-15'), montant: 100, mode: 'Virement' } },
    },
  })
  await prisma.facture.create({
    data: { numero: 'FGD26-00002', clientId: client.id, situation: 'Facture', dateFacture: new Date('2026-10-01'), montantTTC: 500, statut: 'VALIDEE' },
  })
})

// Base laissée vide : les autres fichiers de test ne vident pas tous les factures et chantiers avant les clients
afterAll(async () => {
  await prisma.facture.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

describe('reconnaissance des exports', () => {
  it('reconnaît chaque fichier d’après son en-tête', () => {
    expect(detecterType(CONTACTS)).toEqual({ type: 'contacts', lignes: 6 })
    expect(detecterType(REGLEMENTS).type).toBe('reglements')
    expect(detecterType(classeur([['Statut', 'Type', 'N°Facture', 'Désignation', 'Règlement', 'Montant TTC']])).type).toBe('factures')
    expect(detecterType(classeur([['Statut', 'Etat', 'N°Devis', 'Désignation', 'Client']])).type).toBe('devis')
    expect(detecterType(classeur([['Type', 'Code', 'Etat', 'Date Prévisionnelle', 'Client Désignation']])).type).toBe('interventions')
    expect(detecterType(classeur([['Code', 'Désignation', 'Client', 'N° Affaire', 'Démarrage']])).type).toBe('chantiers')
    expect(detecterType(classeur([['Code', 'Raison Sociale', 'Famille', 'Email']])).type).toBe('clients')
    expect(detecterType(classeur([['Nom', 'Prénom']])).type).toBeNull()
  })

  it('est réservée à la direction et aux administrateurs', async () => {
    await envoyer(adci, '/api/reprise/detecter', CONTACTS).expect(403)
    const r = await envoyer(admin, '/api/reprise/detecter', CONTACTS).expect(200)
    expect(r.body.data.type).toBe('contacts')
  })
})

describe('contacts', () => {
  it('simulation : rien n’est écrit, doublons et sociétés absentes signalés', async () => {
    const r = await envoyer(admin, '/api/reprise/contacts?simulation=1', CONTACTS).expect(200)
    expect(r.body.data).toMatchObject({ simulation: true, total: 6, crees: 2, inchanges: 2, ignores: 2 })
    expect(r.body.data.notes[0]).toContain('SOPREMA')
    expect(await prisma.contact.count()).toBe(1)
  })

  it('crée seulement les contacts absents, une seule fois', async () => {
    const r = await envoyer(admin, '/api/reprise/contacts', CONTACTS).expect(200)
    expect(r.body.data.crees).toBe(2)
    const noms = (await prisma.contact.findMany({ orderBy: { nom: 'asc' } })).map((c) => c.nom)
    expect(noms).toEqual(['Déjà là', 'Marie DURAND', 'Paul MARTIN'])
    const encore = await envoyer(admin, '/api/reprise/contacts', CONTACTS).expect(200)
    expect(encore.body.data).toMatchObject({ crees: 0, inchanges: 4 })
    expect(await prisma.contact.count()).toBe(3)
  })
})

describe('règlements en cours', () => {
  it('ajoute la part manquante des règlements perçus, une seule fois', async () => {
    const sim = await envoyer(admin, '/api/reprise/reglements?simulation=1', REGLEMENTS).expect(200)
    expect(sim.body.data).toMatchObject({ crees: 1, inchanges: 1, ignores: 1 })
    expect(sim.body.data.notes[0]).toContain('FGD26-09999')

    await envoyer(admin, '/api/reprise/reglements', REGLEMENTS).expect(200)
    const regles = await prisma.reglement.findMany({ where: { facture: { numero: 'FGD26-00001' } }, orderBy: { createdAt: 'asc' } })
    expect(regles.map((r) => Number(r.montant))).toEqual([100, 200])
    expect(regles[1].mode).toBe('Import')

    const encore = await envoyer(admin, '/api/reprise/reglements', REGLEMENTS).expect(200)
    expect(encore.body.data.crees).toBe(0)
    expect(await prisma.reglement.count()).toBe(2)
  })
})

describe('chargé d’affaires, type et relances repris d’ADCI', () => {
  it('règlements en cours : chargé d’affaires (jamais un nom par défaut), situation et établissement', async () => {
    const fichier = classeur([
      ['Type', 'N°Facture', 'Date', 'Échéance', 'Montant Facture', 'Règlements Perçus', 'Reste à Encaisser', 'Client', "Chargé d'Affaires", 'Établissement'],
      ['Situation N°2', 'FGD26-00001', '01/10/26', '31/10/26', 1000, 300, 700, 'ATRIUM GESTION', 'MALAMINA GANDEGA', 'G.D. COUVERTURE'],
      ['Facture', 'FGD26-00002', '01/10/26', '31/10/26', 500, 0, 500, 'ATRIUM GESTION', 'A NE PAS SUPPRIMER', 'G.D. PEINTURE RAVALEMENT'],
    ])
    const r = await envoyer(admin, '/api/reprise/reglements', fichier).expect(200)
    expect(r.body.data.misAJour).toBe(2)
    const f1 = (await admin.get('/api/factures').expect(200)).body.data.find((f: { numero: string }) => f.numero === 'FGD26-00001')
    expect(f1).toMatchObject({ situation: 'S2', chargeAffairesOrigine: 'MALAMINA GANDEGA', etablissement: 'G.D. COUVERTURE' })
    const f2 = await prisma.facture.findUniqueOrThrow({ where: { numero: 'FGD26-00002' } })
    expect(f2).toMatchObject({ etablissement: 'G.D. PEINTURE RAVALEMENT', infosImport: null })
  })

  it('relances : la dernière relance ADCI de chaque facture est gardée, jamais remplacée par une plus ancienne', async () => {
    const fichier = classeur([
      ['N°Facture', 'Date relance', 'Niveau'],
      ['FGD26-00001', '24/09/26', 'Relance 1'],
      ['FGD26-00001', '10/10/26', '2ème relance'],
      ['FGD26-00002', '12/10/26', ''],
      ['FGD26-07777', '12/10/26', 'R1'],
    ])
    expect(detecterType(fichier).type).toBe('relances')
    const r = await envoyer(admin, '/api/reprise/relances', fichier).expect(200)
    expect(r.body.data).toMatchObject({ misAJour: 2, ignores: 1 })
    expect(r.body.data.notes.join(' ')).toContain('FGD26-07777')
    const liste = (await admin.get('/api/factures').expect(200)).body.data as { numero: string; relanceOrigine: unknown }[]
    expect(liste.find((f) => f.numero === 'FGD26-00001')?.relanceOrigine).toEqual({ date: '2026-10-10', niveau: 'R2' })
    expect(liste.find((f) => f.numero === 'FGD26-00002')?.relanceOrigine).toEqual({ date: '2026-10-12', niveau: null })
    const ancien = classeur([['N°Facture', 'Date relance'], ['FGD26-00001', '01/09/26']])
    expect((await envoyer(admin, '/api/reprise/relances', ancien).expect(200)).body.data).toMatchObject({ misAJour: 0, inchanges: 1 })
  })
})

describe('imports en mode « nouveaux seulement »', () => {
  it('ne complète pas un client existant, crée les absents', async () => {
    const fichier = classeur([
      ['Code', 'Raison Sociale', 'Famille', 'Email'],
      ['CLT1', 'ATRIUM GESTION', 'Organismes et syndicats', 'autre@atrium.fr'],
      ['CLT2', 'NOUVEAU SYNDIC', 'Organismes et syndicats', 'n@s.fr'],
    ])
    const r = await envoyer(admin, '/api/clients/import?nouveaux=1', fichier).expect(200)
    expect(r.body.data).toMatchObject({ crees: 1, misAJour: 0, inchanges: 1 })
    const atrium = await prisma.client.findFirstOrThrow({ where: { nom: 'ATRIUM GESTION' } })
    expect(atrium).toMatchObject({ email: 'contact@atrium.fr', code: null })
  })

  it('ne modifie pas une facture existante', async () => {
    const fichier = classeur([
      ['Statut', 'Type', 'N°Facture', 'Désignation', 'Date', 'Chantier', 'Site', 'Client', 'Règlement', 'Montant HT', 'Montant TTC'],
      ['Soldée', 'Facture', 'FGD26-00002', 'Gouttière', '01/10/26', '', '', 'ATRIUM GESTION', 500, 416.67, 500],
      ['Validée', 'Facture', 'FGD26-00003', 'Faîtage', '02/10/26', '', '', 'ATRIUM GESTION', 0, 100, 120],
    ])
    const r = await envoyer(admin, '/api/factures/import?nouveaux=1', fichier).expect(200)
    expect(r.body.data).toMatchObject({ crees: 1, misAJour: 0, inchanges: 1 })
    const f2 = await prisma.facture.findUniqueOrThrow({ where: { numero: 'FGD26-00002' }, include: { reglements: true } })
    expect(f2.reglements).toHaveLength(0)
  })
})

describe('correspondance des noms ADCI et rapport d’écart', () => {
  it('un nom confirmé par l’Admin fait foi aux imports suivants (vide : personne hors GKF)', async () => {
    const devis = (charge: string) =>
      classeur([
        ['Statut', 'Etat', 'N°Devis', 'Désignation', 'Date', 'Site', 'Client', 'Etablissement', 'Montant HT', "Chargé d'Affaires", 'Conducteur Trx'],
        ['Chiffré', 'ENCOURS', `DGD26-${charge.length}`, 'Toiture', '46366', '1 rue X 75009 Paris', 'ATRIUM GESTION', 'G.D. COUVERTURE', '100', charge, 'A NE PAS SUPPRIMER'],
      ])
    await prisma.correspondanceUtilisateur.deleteMany()
    await prisma.utilisateur.create({ data: { prenom: 'Kassa', nom: 'GANDEGA', email: 'kg@test.local', role: Role.CHARGE_AFFAIRES, passwordHash: 'x' } })
    await envoyer(admin, '/api/devis/import', devis('MALAMINA GANDEGA')).expect(200)
    // Nom inconnu : enregistré, sans utilisateur ; jamais un nom par défaut
    const liste = (await admin.get('/api/reprise/correspondances').expect(200)).body.data as { nomOrigine: string; utilisateurId: string | null; confirme: boolean }[]
    expect(liste.find((c) => c.nomOrigine === 'MALAMINA GANDEGA')).toEqual({ nomOrigine: 'MALAMINA GANDEGA', utilisateurId: null, confirme: false })
    expect(liste.some((c) => c.nomOrigine === 'A NE PAS SUPPRIMER')).toBe(false)
    const d = await prisma.devis.findFirstOrThrow({ where: { numero: 'DGD26-16' } })
    expect(d).toMatchObject({ chargeAffairesId: null, statutOrigine: 'Chiffré', etatOrigine: 'ENCOURS', etablissement: 'G.D. COUVERTURE' })

    const kassa = await prisma.utilisateur.findUniqueOrThrow({ where: { email: 'kg@test.local' } })
    await admin.put('/api/reprise/correspondances').send({ nomOrigine: 'MALAMINA GANDEGA', utilisateurId: kassa.id }).expect(200)
    await adci.put('/api/reprise/correspondances').send({ nomOrigine: 'MALAMINA GANDEGA', utilisateurId: null }).expect(403)
    await envoyer(admin, '/api/devis/import', devis('MALAMINA GANDEGA')).expect(200)
    expect((await prisma.devis.findFirstOrThrow({ where: { numero: 'DGD26-16' } })).chargeAffairesId).toBe(kassa.id)
  })

  it('écart : compte, manquantes et absentes de chaque côté, gardé pour être revu', async () => {
    const fichier = classeur([
      ['Statut', 'Type', 'N°Facture', 'Désignation', 'Date', 'Chantier', 'Site', 'Client', 'Règlement', 'Montant HT', 'Montant TTC'],
      ['Validée', 'Facture', 'FGD26-00002', 'Gouttière', '01/10/26', '', '', 'ATRIUM GESTION', 0, 450, 540],
      ['Validée', 'Facture', 'FGD26-07777', 'Absente', '01/10/26', '', '', 'ATRIUM GESTION', 0, 100, 120],
      ['Annulée', 'Facture', 'FGD26-07778', 'Annulée', '01/10/26', '', '', 'ATRIUM GESTION', 0, 100, 120],
    ])
    // Rapports d'écart d'une session précédente sur la base de test : on part de zéro
    await prisma.reglage.deleteMany({ where: { cle: { startsWith: 'reprise.ecart.' } } })
    const r = (await envoyer(admin, '/api/reprise/ecart', fichier).expect(200)).body.data
    expect(r.type).toBe('factures')
    expect(r.manquantes).toEqual(['FGD26-07777'])
    expect(r.absentes).toEqual(expect.arrayContaining(['FGD26-00001']))
    expect(r.differences).toEqual([{ numero: 'FGD26-00002', champ: 'Montant TTC', adci: '540,00', gkf: '500,00' }])
    expect(r.lignes[0]).toMatchObject({ libelle: 'Factures (hors annulées)', adci: 2 })
    expect(await prisma.facture.findUnique({ where: { numero: 'FGD26-07777' } })).toBeNull()
    expect((await admin.get('/api/reprise/ecart').expect(200)).body.data).toMatchObject([{ type: 'factures' }])
  })
})

describe('Bibliothèque des articles', () => {
  it('reconnaît l’export, écarte les lignes techniques et les doublons, puis met à jour sans recréer', async () => {
    expect(detecterType(ARTICLES).type).toBe('articles')
    const sim = (await envoyer(admin, '/api/reprise/articles?simulation=1', ARTICLES).expect(200)).body.data
    expect(sim).toMatchObject({ simulation: true, crees: 3, misAJour: 0, ignores: 3 })
    expect(await prisma.article.count()).toBe(0)
    await envoyer(adci, '/api/reprise/articles', ARTICLES).expect(403)
    await envoyer(admin, '/api/reprise/articles', ARTICLES).expect(200)
    const a = await prisma.article.findUniqueOrThrow({ where: { code: 'ART-1' } })
    expect({ unite: a.unite, prix: Number(a.prixAchat), pamp: Number(a.pamp), stock: Number(a.stock), regroupement: a.regroupement }).toEqual({ unite: null, prix: 102.2, pamp: 407.6, stock: -2, regroupement: 'AC' })
    expect((await prisma.article.findUniqueOrThrow({ where: { code: 'ART-3' } })).prixAchat.toString()).toBe('0.295')
    expect((await prisma.article.findUniqueOrThrow({ where: { code: 'ART-2' } })).unite).toBe('UN')
    // Nouvelle reprise : prix changé, article ajouté
    const v2 = classeur([
      ['', 'Code', 'Désignation', 'Unité', 'Prix Achat', 'Pamp', 'Stock Général', 'Regroupement'],
      ['', 'ART-1', 'TAMPON HERMETIQUE 200', '><', '110.000', '407.600', '-2.000', 'AC'],
      ['', 'ART-3', 'Crochet de gouttière', 'PCE', '0.295', '0.290', '10', 'MAG'],
      ['', 'ART-4', 'Bande de rive zinc', 'ML', '12.5', '12', '0', 'AC'],
    ])
    const r = (await envoyer(admin, '/api/reprise/articles', v2).expect(200)).body.data
    expect(r).toMatchObject({ crees: 1, misAJour: 1, inchanges: 1 })
    expect(Number((await prisma.article.findUniqueOrThrow({ where: { code: 'ART-1' } })).prixAchat)).toBe(110)
    expect(await prisma.article.count()).toBe(4)
    expect((await admin.get('/api/reprise/etat').expect(200)).body.data.articles).toBe(4)
    // Recherche : mots dans le code ou la désignation, filtre par regroupement
    const l = (await adci.get('/api/articles?q=gouttiere crochet').expect(200)).body.data
    expect(l.articles.map((x: { code: string }) => x.code)).toEqual(['ART-3'])
    const ac = (await adci.get('/api/articles?regroupement=AC').expect(200)).body.data
    expect(ac.total).toBe(3)
    expect(ac.regroupements).toEqual(expect.arrayContaining([{ code: 'MAG', nombre: 1 }]))
    const sugg = (await adci.get('/api/articles?q=ART&limite=2').expect(200)).body.data
    expect(sugg).toMatchObject({ total: 4, parPage: 2, regroupements: [] })
    expect(sugg.articles).toHaveLength(2)
    await prisma.article.deleteMany()
  })
})
