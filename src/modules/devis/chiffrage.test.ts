// Chiffrage d'un devis, sur la base gd_test : calcul, enregistrement, montant du devis, verrou et masquage.
import { classeur } from '../../lib/classeur-test.ts'
import { calculerDevis, DOSSIER_DEVIS_VIDE, finValidite, MODELE_DEVIS_DEFAUT, REGLAGE_MODELE_DEVIS, type LigneDevis } from '@gd/shared/devis-chiffrage'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role, StatutADCI } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { dossierPiecesLignes } from './pieces-lignes.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
type Agent = ReturnType<typeof request.agent>
const agents = {} as Record<'admin' | 'adci' | 'sansPrix' | 'affaires', Agent>
const EMAILS = ['chf-admin@test.local', 'chf-adci@test.local', 'chf-sansprix@test.local', 'chf-affaires@test.local']
const NUMERO = 'TEST-CHIFFRAGE-1'
let id: string
let clientId: string

const nettoyer = async () => {
  await prisma.devis.deleteMany({ where: { numero: NUMERO } })
  await prisma.client.deleteMany({ where: { nom: 'CLIENT CHIFFRAGE' } })
  await prisma.auditLog.deleteMany({ where: { user: { email: { in: EMAILS } } } })
  await prisma.utilisateur.deleteMany({ where: { email: { in: EMAILS } } })
  await prisma.reglage.deleteMany({ where: { cle: REGLAGE_MODELE_DEVIS } })
}
beforeAll(async () => {
  await nettoyer()
  const passwordHash = await hashPassword(PASSWORD)
  const base = { prenom: 'Test', nom: 'CHIFFRAGE', passwordHash }
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[0], role: Role.ADMIN } })
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[1], role: Role.ADCI } })
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[2], role: Role.ADCI, fonctions: ['assistant'] } })
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[3], role: Role.CHARGE_AFFAIRES } })
  for (const [i, nom] of (['admin', 'adci', 'sansPrix', 'affaires'] as const).entries()) {
    agents[nom] = request.agent(app)
    await agents[nom].post('/api/auth/login').send({ email: EMAILS[i], password: PASSWORD }).expect(200)
  }
  clientId = (await prisma.client.create({ data: { nom: 'CLIENT CHIFFRAGE', adresse: '1 rue du Test', codePostal: '75006', ville: 'PARIS' } })).id
  id = (await prisma.devis.create({ data: { numero: NUMERO, categorie: 'COUVERTURE', clientId, adresse: '132 rue de Rennes', descriptif: 'Courette', commentaires: '' } })).id
})
afterAll(nettoyer)

const ligne = (v: Partial<LigneDevis> & { detail?: unknown } = {}) => ({ type: 'ligne' as const, reference: null, descriptif: 'Travaux', unite: 'U', quantite: 1, heures: 0, debourse: 0, prixForce: null, tauxTVA: 10, detail: null, ...v })
const titre = (descriptif: string) => ligne({ type: 'titre', descriptif })
const COEFS = { coefFraisGeneraux: 2.15, coefMarge: 1.2 }
// Prix unitaires et sous-totaux relevés sur un devis de l'ADCI
const COURETTE = [
  titre('Travaux de réparation dans la courette.'),
  ligne({ heures: 2, debourse: 68 }),
  ligne({ heures: 2, debourse: 68 }),
  ligne({ reference: 'CHA0060', quantite: 5, heures: 2, debourse: 110.2 }),
  ligne({ quantite: 5, heures: 0.4, debourse: 32.283 }),
  ligne({ heures: 0, debourse: 230.7 }),
  ligne({ heures: 1, debourse: 50.3 }),
]
const saisie = (v: object = {}) => ({ objet: 'Réparation de la courette', references: 'OS 12', date: '2027-01-04', validiteMois: 3, introduction: 'Bonjour', conditions: 'Conditions', ...COEFS, lignes: COURETTE, majLe: null, ...v })
const lire = async (a: Agent = agents.adci) => (await a.get(`/api/devis-chiffrage/${id}`).expect(200)).body.data

describe('Calcul d’un devis', () => {
  it('retrouve les prix d’un devis de l’ADCI : déboursé × 2,15 × 1,20', () => {
    const c = calculerDevis(COURETTE, COEFS)
    expect(c.lignes.slice(1, 5).map((l) => [l.numero, l.prixUnitaire, l.montant])).toEqual([
      ['1.1', 175.44, 175.44],
      ['1.2', 175.44, 175.44],
      ['1.3', 284.32, 1421.6],
      ['1.4', 83.29, 416.45],
    ])
    expect(c.lignes[0].montant).toBe(c.totaux.montantHT)
  })
  it('garde un prix saisi, sépare les taux de TVA et calcule la marge', () => {
    const c = calculerDevis([ligne({ debourse: 100, prixForce: 200 }), titre('A'), ligne({ quantite: 2, debourse: 100, tauxTVA: 20 })], COEFS)
    expect(c.lignes.map((l) => l.numero)).toEqual(['1', '2', '2.1'])
    expect(c.totaux).toEqual({ montantHT: 716, montantTVA: 123.2, montantTTC: 839.2, tva: [{ taux: 20, baseHT: 516, montantTVA: 103.2 }, { taux: 10, baseHT: 200, montantTVA: 20 }] })
    expect(c.rentabilite).toMatchObject({ debourse: 300, prixRevient: 645, benefice: 71 })
  })
})

// Devis complet : deux niveaux de titres, notes, TVA à 10 % et 5,5 %
const t = (type: 'sousTitre' | 'note', descriptif: string) => ligne({ type, descriptif })
const p = (quantite: number, prixForce: number, tauxTVA = 10) => ligne({ quantite, prixForce, tauxTVA })
const TERRASSE = [
  titre("Réfection de l'étanchéité de la terrasse"),
  t('sousTitre', 'Installation'), p(1, 877.5), p(1, 431.17),
  t('sousTitre', 'Travaux de dépose'), p(12, 93.45), p(12, 81.03), p(12, 30.21), p(16, 46.14), p(2, 85.5), p(3, 770.87),
  t('sousTitre', 'Travaux de réfection'), p(12, 43.29, 5.5), p(12, 83.52, 5.5), p(12, 73.5), p(16, 60.34), p(2, 180.07), p(2, 30.08), p(1, 614.7), p(16, 66.2), p(12, 232.17), p(12, 209.31), p(16, 45.49), p(16, 38.3),
  t('sousTitre', 'Travaux divers'), p(1, 440.95), t('note', 'NOTA :\nEntretien à prévoir.'), t('note', 'NOTA :\nTerrasse à débarrasser.'),
]

describe('Devis à deux niveaux et deux taux', () => {
  const c = calculerDevis(TERRASSE, COEFS)
  it('retrouve les totaux, la TVA par taux et les sous-totaux', () => {
    expect(c.totaux).toEqual({ montantHT: 19529.51, montantTVA: 1884.47, montantTTC: 21413.98, tva: [{ taux: 10, baseHT: 18007.79, montantTVA: 1800.78 }, { taux: 5.5, baseHT: 1521.72, montantTVA: 83.69 }] })
    expect(TERRASSE.flatMap((l, i) => (['titre', 'sousTitre'].includes(l.type) ? [[c.lignes[i].numero, c.lignes[i].montant]] : []))).toEqual([['1', 19529.51], ['1.1', 1308.67], ['1.2', 5678.13], ['1.3', 12101.76], ['1.4', 440.95]])
  })
  it('numérote sur trois niveaux, notes comprises', () => {
    expect(c.lignes.slice(-3).map((l) => l.numero)).toEqual(['1.4.1', '1.4.2', '1.4.3'])
    expect(c.lignes[23].numero).toBe('1.3.12')
  })
  it('calcule la fin de validité', () => {
    expect(finValidite('2026-12-24', 3)).toBe('2027-03-24')
    expect(finValidite('2026-11-30', 3)).toBe('2027-02-28')
  })
})

describe('Enregistrement', () => {
  it('propose le modèle, puis enregistre les lignes et le montant du devis', async () => {
    expect(await lire()).toMatchObject({ chiffrage: null, verrou: null, modele: MODELE_DEVIS_DEFAUT, devis: { valide: false, clientAdresse: '1 rue du Test\n75006 PARIS' } })
    const r = (await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie()).expect(200)).body.data
    const attendu = calculerDevis(COURETTE, COEFS).totaux
    expect(r.fiche.chiffrage.totaux).toEqual(attendu)
    expect(r.devis.montantHT).toBe(attendu.montantHT)
    expect(r.fiche.chiffrage.lignes).toHaveLength(7)
    // Premier enregistrement refait depuis un autre écran, puis version dépassée
    await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie()).expect(409)
    const maj = saisie({ majLe: r.fiche.chiffrage.majLe, lignes: [ligne({ debourse: 100, detail: [{ id: 'x', nature: 'composant', poste: 'MO', reference: null, designation: 'MO', unite: 'H', quantite: 1, prix: 34, montant: 34, lignes: [] }] })] })
    const r2 = (await agents.adci.put(`/api/devis-chiffrage/${id}`).send(maj).expect(200)).body.data
    expect(r2.devis.montantHT).toBe(258)
    expect(r2.fiche.chiffrage.lignes[0].detail[0].designation).toBe('MO')
    await agents.adci.put(`/api/devis-chiffrage/${id}`).send(maj).expect(409)
    expect(await prisma.devisLigne.count({ where: { chiffrage: { devisId: id } } })).toBe(1)
  })

  it('garde les sous-titres et les notes, sans prix', async () => {
    const majLe = (await lire()).chiffrage.majLe
    const v = saisie({ majLe, lignes: [...TERRASSE.slice(0, -1), ligne({ type: 'note', descriptif: 'NOTA', quantite: 5, prixForce: 99 })] })
    const f = (await agents.adci.put(`/api/devis-chiffrage/${id}`).send(v).expect(200)).body.data.fiche.chiffrage
    expect(f).toMatchObject({ references: 'OS 12', validiteMois: 3, totaux: { montantTTC: 21413.98 } })
    expect(f.lignes.at(-1)).toMatchObject({ type: 'note', numero: '1.4.3', quantite: 0, montant: 0 })
    expect(f.lignes[1]).toMatchObject({ type: 'sousTitre', montant: 1308.67 })
    await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe: f.majLe, lignes: [ligne({ debourse: 100 })] })).expect(200)
  })

  it('sans ligne chiffrée, le devis n’a pas de montant', async () => {
    const majLe = (await lire()).chiffrage.majLe
    const r = (await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe, lignes: [titre('A chiffrer')] })).expect(200)).body.data
    expect(r.devis.montantHT).toBeNull()
    // Textes seuls : un montant saisi sur la fiche est accepté, et gardé quand les textes changent
    await agents.adci.patch(`/api/devis/${id}`).send({ montantHT: 500 }).expect(200)
    const t = (await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe: r.fiche.chiffrage.majLe, lignes: [] })).expect(200)).body.data
    expect(t.devis.montantHT).toBe(500)
    await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe: t.fiche.chiffrage.majLe, lignes: [ligne({ debourse: 100 })] })).expect(200)
  })

  it('lit un classeur Excel sans rien enregistrer, et complète les ouvrages connus', async () => {
    await prisma.ouvrage.deleteMany({ where: { code: 'XLS-1' } })
    await prisma.ouvrage.create({ data: { code: 'XLS-1', designation: 'Ouvrage connu', descriptif: '', prixVente: 0, debourseSec: 50, heures: 0.5, empreinte: '' } as never })
    const f = classeur([['N°', 'Référence', 'Désignation', 'U', 'Qté'], ['1', '', 'Lot', '', ''], ['1.1', 'xls-1', 'Du fichier', 'M2', 3]])
    const lireF = (a: typeof agents.adci) => a.post('/api/devis-chiffrage/lire-excel').set('Content-Type', 'application/octet-stream').send(f)
    const r = (await lireF(agents.adci).expect(200)).body.data
    expect(r.lignes[1]).toMatchObject({ niveau: 2, reference: 'xls-1', descriptif: 'Du fichier', quantite: 3, debourse: 50, heures: 0.5, prixForce: null })
    await prisma.ouvrage.deleteMany({ where: { code: 'XLS-1' } })
  })

  it('propose les lignes des autres devis, et les remet aux prix du jour', async () => {
    await prisma.ouvrage.deleteMany({ where: { code: 'PCE-1' } })
    await prisma.ouvrage.create({ data: { code: 'PCE-1', designation: 'Connu', descriptif: '', debourseSec: 80, heures: 1 } })
    const chercher = async (q: string, sauf = '') => (await agents.adci.get('/api/devis-chiffrage/pieces').query({ q, sauf }).expect(200)).body.data
    expect(await chercher('chiffrage-1 rennes courette')).toMatchObject([{ id, numero: NUMERO, client: 'CLIENT CHIFFRAGE', nbLignes: 1 }])
    expect(await chercher('chiffrage-1 introuvable')).toEqual([])
    expect(await chercher('chiffrage-1', id)).toEqual([])
    await agents.sansPrix.get('/api/devis-chiffrage/pieces').expect(403)
    const lignes = [ligne({ reference: 'PCE-1', descriptif: 'Texte du devis', quantite: 3, debourse: 50, prixForce: 90 }), ligne({ prixForce: 40 })]
    const r = (await agents.adci.post('/api/devis-chiffrage/actualiser-lignes').send({ lignes }).expect(200)).body.data
    expect(r.connus).toBe(1)
    expect(r.lignes).toMatchObject([{ descriptif: 'Texte du devis', quantite: 3, debourse: 80, heures: 1, prixForce: null }, { prixForce: 40, debourse: 0 }])
    await prisma.ouvrage.deleteMany({ where: { code: 'PCE-1' } })
  })

  it('garde les niveaux des phases et les sauts de page', async () => {
    const majLe = (await lire()).chiffrage.majLe
    const lignes = [
      { ...titre('Lot'), niveau: 1 },
      { ...t('sousTitre', 'Bâtiment A'), niveau: 2 },
      { ...t('sousTitre', 'Dépose'), niveau: 3 },
      { ...ligne({ debourse: 100 }), niveau: 4 },
      { ...t('sousTitre', 'Bâtiment B'), niveau: 2, sautPage: true },
      { ...ligne({ debourse: 100 }), niveau: 2 },
    ]
    const c = (await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe, lignes })).expect(200)).body.data.fiche.chiffrage
    expect(c.lignes.map((l: { numero: string; niveau: number; sautPage: boolean }) => [l.numero, l.niveau, l.sautPage])).toEqual([
      ['1', 1, false], ['1.1', 2, false], ['1.1.1', 3, false], ['1.1.1.1', 4, false], ['1.2', 2, true], ['1.3', 2, false],
    ])
    expect(c.lignes[0].montant).toBe(516)
    await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe: c.majLe, lignes: [ligne({ debourse: 100 })] })).expect(200)
  })

  it('joint des fichiers aux lignes : dépôt, enregistrement, relecture et téléchargement', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a0e0c1b10000000049454e44ae426082', 'hex')
    const depot = (a: Agent, nom: string, corps: Buffer) => a.post('/api/devis-chiffrage/fichiers-ligne').set('X-Nom-Fichier', encodeURIComponent(nom)).set('Content-Type', 'application/octet-stream').send(corps)
    const photo = (await depot(agents.adci, 'Toiture côté rue.png', png).expect(201)).body.data
    expect(photo).toMatchObject({ nom: 'Toiture côté rue.png', type: 'image/png', taille: png.length })
    // Format refusé, et rôle qui ne chiffre pas
    await depot(agents.adci, 'script.exe', png).expect(400)
    await depot(agents.affaires, 'photo.png', png).expect(403)

    const majLe = (await lire()).chiffrage.majLe
    // Un identifiant inconnu est retiré ; le nom vient de la base, pas du navigateur
    const lignes = [ligne({ debourse: 100, pieces: [{ ...photo, nom: 'autre.png' }, { id: 'inconnu', nom: 'x.png', type: 'image/png', taille: 1 }] })]
    const c = (await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe, lignes })).expect(200)).body.data.fiche.chiffrage
    expect(c.lignes[0].pieces).toEqual([photo])
    expect((await lire()).chiffrage.lignes[0].pieces).toEqual([photo])

    const f = await agents.adci.get(`/api/devis-chiffrage/fichiers-ligne/${photo.id}`).expect(200)
    expect(f.headers['content-type']).toBe('image/png')
    expect(Buffer.compare(f.body as Buffer, png)).toBe(0)
    await agents.adci.get('/api/devis-chiffrage/fichiers-ligne/inconnu').expect(404)

    const p = await prisma.pieceLigneDevis.findUniqueOrThrow({ where: { id: photo.id } })
    await rm(path.join(dossierPiecesLignes(), p.fichier), { force: true })
    await prisma.pieceLigneDevis.delete({ where: { id: photo.id } })
    await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe: c.majLe, lignes: [ligne({ debourse: 100 })] })).expect(200)
  })

  it('garde le dossier (marché, financier, contacts, dates clés) et ignore les contacts d’un autre client', async () => {
    const { clientId } = await prisma.devis.findUniqueOrThrow({ where: { id } })
    const autre = await prisma.client.create({ data: { nom: 'Autre client du dossier' } })
    const [a, b, c] = await Promise.all([clientId, clientId, autre.id].map((cl, i) => prisma.contact.create({ data: { clientId: cl, nom: `Contact ${i}`, email: `contact${i}@exemple.fr` } })))
    const dossier = { ...DOSSIER_DEVIS_VIDE, numeroMarche: 'M-1', reglement: '30 jours', contacts: [b.id, c.id, a.id], remiseOffre: '2027-02-01', remiseOffreHeure: '12:00' }
    const majLe = (await lire()).chiffrage.majLe
    const lignes = [ligne({ debourse: 100 })]
    const r = (await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe, lignes, dossier })).expect(200)).body.data.fiche
    expect(r.chiffrage.dossier).toEqual({ ...dossier, contacts: [b.id, a.id] })
    expect(r.devis.contact).toEqual({ nom: 'Contact 1', email: 'contact1@exemple.fr' })
    expect((await agents.adci.get(`/api/devis-envoi/${id}`).expect(200)).body.data.mail.a).toBe('contact1@exemple.fr')
    // Sans dossier dans la demande (page ouverte avant la mise à jour) : il est gardé
    const r2 = (await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe: r.chiffrage.majLe, lignes })).expect(200)).body.data.fiche
    expect(r2.chiffrage.dossier.numeroMarche).toBe('M-1')
    await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe: r2.chiffrage.majLe, lignes, dossier: { ...dossier, remiseOffreHeure: '25:00' } })).expect(400)
    await prisma.contact.deleteMany({ where: { id: { in: [a.id, b.id, c.id] } } })
    await prisma.client.delete({ where: { id: autre.id } })
  })

  it('refuse une ligne sans texte, un taux de TVA inconnu et une quantité négative', async () => {
    const majLe = (await lire()).chiffrage.majLe
    for (const l of [ligne({ descriptif: ' ' }), ligne({ tauxTVA: 7 }), ligne({ quantite: -1 })]) await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe, lignes: [l] })).expect(400)
  })

  it('le montant ne se change plus dans le formulaire du devis', async () => {
    await agents.adci.patch(`/api/devis/${id}`).send({ montantHT: 999 }).expect(409)
    const d = (await agents.adci.patch(`/api/devis/${id}`).send({ montantHT: 258, commentaires: 'ok' }).expect(200)).body.data
    expect(d).toMatchObject({ montantHT: 258, commentaires: 'ok' })
  })

  it('masque déboursés, coefficients et marge sans l’habilitation, et interdit la modification', async () => {
    const f = await lire(agents.sansPrix)
    expect(f).toMatchObject({ modele: null, chiffrage: { coefficients: null, rentabilite: null, totaux: { montantHT: 258 } } })
    expect(f.chiffrage.lignes[0]).toMatchObject({ prixUnitaire: 258, montant: 258, debourse: null, prixForce: null, detail: null })
    expect(f.verrou).toMatch(/habilitation/)
    await agents.sansPrix.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe: f.chiffrage.majLe })).expect(409)
    // Chargé d'affaires : seulement ses devis
    await agents.affaires.get(`/api/devis-chiffrage/${id}`).expect(404)
  })

  it('reste modifiable à toutes les étapes : en attente, validé, envoyé', async () => {
    let majLe = (await lire()).chiffrage.majLe
    for (const statutADCI of [StatutADCI.EN_ATTENTE_VALIDATION, StatutADCI.VALIDE, StatutADCI.ENVOYE]) {
      await prisma.devis.update({ where: { id }, data: { statutADCI } })
      majLe = (await agents.adci.put(`/api/devis-chiffrage/${id}`).send(saisie({ majLe })).expect(200)).body.data.fiche.chiffrage.majLe
    }
    expect(await lire()).toMatchObject({ devis: { valide: true }, verrou: null })
    expect((await prisma.devis.findUniqueOrThrow({ where: { id } })).statutADCI).toBe(StatutADCI.ENVOYE)
  })

  it('modèle : réglé par la Direction ou l’Admin', async () => {
    expect((await agents.adci.get('/api/devis-chiffrage/modele').expect(200)).body.data).toEqual(MODELE_DEVIS_DEFAUT)
    expect((await agents.sansPrix.get('/api/devis-chiffrage/modele').expect(200)).body.data).toBeNull()
    const m = { ...MODELE_DEVIS_DEFAUT, coefMarge: 1.25 }
    await agents.adci.put('/api/devis-chiffrage/modele').send(m).expect(403)
    await agents.admin.put('/api/devis-chiffrage/modele').send(m).expect(200)
    expect((await lire()).modele.coefMarge).toBe(1.25)
  })
})
