// Bibliothèque des ouvrages, sur la base gd_test : calcul du prix de vente, reprise du classeur ADCI,
// recherche, fiche et masquage des déboursés.
import { calculerOuvrage, type LigneCalcul } from '@gd/shared/ouvrages'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role } from '../../generated/prisma/client.ts'
import { classeurFeuilles } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { detecterType } from '../reprise/lecture.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
type Agent = ReturnType<typeof request.agent>
const agents = {} as Record<'admin' | 'adci' | 'sansPrix' | 'sansPage', Agent>
const EMAILS = ['ouv-admin@test.local', 'ouv-adci@test.local', 'ouv-sansprix@test.local', 'ouv-sanspage@test.local']

const O = ['Référence', 'Désignation', 'Unité', 'Famille', 'Mot clé', 'Coef frais généraux', 'Coef bénéfices', 'Prix de vente', 'Descriptif commercial', "Main d'œuvre - Coef", 'Fournitures - Coef']
const D = ['Réf. ouvrage', 'Hiérarchie', 'Elt', 'Référence', 'Descriptif technique', 'Unité', 'Type', 'Quantité', 'Prix achat']
const VOLIGES = ['BST0005', 'VOLIGES 12X105 (AU METRE)', 'ml', 'BST.', '', 1.6, 1.15, 9.11, 'Voliges en sapin.\nToutes coupes.', 1.3, 1.3]
const DETAIL_VOLIGES = [
  ['BST0005', '1', 'A', 'MO00040', 'MAIN D OEUVRE 2026', 'H', 'MO', 0.1, 34],
  ['BST0005', '2', 'A', '590005', 'VOLIGE SAPIN 12X100', 'M', 'FRE', 1.08, 0.56],
  ['BST0005', '3', 'A', '570100', 'POINTES ACIER', 'P', 'FRE', 0.01, 16.47],
]
const fichier = (ouvrages: (string | number)[][], details: (string | number)[][]) =>
  classeurFeuilles([
    { nom: 'Ouvrages', lignes: [O, ...ouvrages] },
    { nom: 'Décomposition', lignes: [D, ...details] },
  ])
const CLASSEUR = fichier(
  [
    ['><', 'A NE PAS SUPPRIMER', 'UN', '><.', '', 1, 1, 0, '', 1, 1],
    VOLIGES,
    ['DEP1', 'DEPOSE COMPLETE', 'M²', 'DEP.', 'DEPOSE', 1, 1, 87.4, '', 1, 1],
    ['BOUCLE', 'NETTOYAGE', 'ENS', '', '', 1, 1, 34, '', 1, 1],
    ['PRIXFAUX', 'PRIX DIFFERENT', 'UN', 'DIV.', '', 1, 1, 100, '', 1, 1],
    ['VIDE', 'SANS DETAIL', 'UN', 'DIV.', '', 1, 1, 10, '', 1, 1],
    ['TYPE', 'TYPE INCONNU', 'UN', 'DIV.', '', 1, 1, 10, '', 1, 1],
    ['BST0005', 'Doublon', 'ML', 'BST.', '', 1, 1, 1, '', 1, 1],
  ],
  [
    ...DETAIL_VOLIGES,
    ['DEP1', '1', 'T', 'STD', 'Bavette', 'STD', 'FRE', 0, 0],
    ['DEP1', '2', 'O', 'COU1', 'COUVERTURE', 'M²', 'FRE', 2, 43.7],
    ['DEP1', '2.1', 'A', 'MO00040', 'MAIN D OEUVRE', 'H', 'MO', 1, 34],
    ['DEP1', '2.2', 'A', 'TUI', 'TUILE', 'U', 'FRE', 2, 4.85],
    ['BOUCLE', '1', 'O', 'BOUCLE', 'NETTOYAGE', 'ENS', 'FRE', 1, 34],
    ['BOUCLE', '1.1', 'A', 'MO', 'MO', 'H', 'MO', 1, 34],
    ['PRIXFAUX', '1', 'A', 'X', 'X', 'U', 'FRE', 1, 45],
    ['TYPE', '1', 'A', 'X', 'X', 'U', 'ZZZ', 1, 45],
  ],
)
const envoyer = (agent: Agent, contenu: Buffer, simulation = false) =>
  agent.post(`/api/reprise/ouvrages${simulation ? '?simulation=1' : ''}`).set('Content-Type', 'application/octet-stream').send(contenu)

beforeAll(async () => {
  await prisma.ouvrage.deleteMany()
  await prisma.utilisateur.deleteMany({ where: { email: { in: EMAILS } } })
  const passwordHash = await hashPassword(PASSWORD)
  const base = { prenom: 'Test', nom: 'OUVRAGES', passwordHash }
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[0], role: Role.ADMIN } })
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[1], role: Role.ADCI } })
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[2], role: Role.ADCI, fonctions: ['assistant'] } })
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[3], role: Role.ADCI, pages: ['clients'] } })
  for (const [i, nom] of (['admin', 'adci', 'sansPrix', 'sansPage'] as const).entries()) {
    agents[nom] = request.agent(app)
    await agents[nom].post('/api/auth/login').send({ email: EMAILS[i], password: PASSWORD }).expect(200)
  }
})
afterAll(async () => {
  await prisma.ouvrage.deleteMany()
  await prisma.utilisateur.deleteMany({ where: { email: { in: EMAILS } } })
})

const coefs = { MO: 1, FRE: 1, ENG: 1, LOC: 1, INT: 1, ST: 1, AF: 1 }
const composant = (poste: LigneCalcul['poste'], quantite: number, prixAchat: number): LigneCalcul => ({ nature: 'composant', poste, quantite, prixAchat, lignes: [] })

describe('Calcul d’un ouvrage', () => {
  it('va du sous-détail au prix de vente (BST0005 de l’ADCI)', () => {
    const c = calculerOuvrage([composant('MO', 0.1, 34), composant('FRE', 1.08, 0.56), composant('FRE', 0.01, 16.47)], { coefs: { ...coefs, MO: 1.3, FRE: 1.3 }, coefFraisGeneraux: 1.6, coefBenefices: 1.15 })
    expect(c).toMatchObject({ heures: 0.1, debourseSec: 4.16, fraisDebourse: 1.25, fraisGeneraux: 2.5, prixRevient: 7.91, benefices: 1.19, prixVente: 9.1 })
  })
  it('répartit un sous-ouvrage dans ses postes, multiplié par sa quantité', () => {
    const c = calculerOuvrage([{ nature: 'ouvrage', poste: null, quantite: 1.05, prixAchat: 0, lignes: [composant('MO', 1, 34), composant('FRE', 2, 10)] }], { coefs, coefFraisGeneraux: 1, coefBenefices: 1 })
    expect(c).toMatchObject({ heures: 1.05, debourses: { MO: 35.7, FRE: 21 }, prixVente: 56.7 })
  })
  it('sans déboursé, pas de coefficient global', () => {
    expect(calculerOuvrage([], { coefs, coefFraisGeneraux: 1.6, coefBenefices: 1.15 })).toMatchObject({ prixVente: 0, coefGlobal: null })
  })
})

describe('Reprise et consultation', () => {
  it('reconnaît le classeur, simule sans écrire, puis importe avec le sous-détail', async () => {
    expect(detecterType(CLASSEUR).type).toBe('ouvrages')
    const sim = (await envoyer(agents.admin, CLASSEUR, true).expect(200)).body.data
    expect(sim).toMatchObject({ simulation: true, crees: 4, misAJour: 0, ignores: 4 })
    expect(sim.erreurs.map((e: { message: string }) => e.message).join('\n')).toMatch(/VIDE : aucune ligne[\s\S]*TYPE : type « ZZZ » inconnu[\s\S]*BST0005 déjà présent/)
    expect(await prisma.ouvrage.count()).toBe(0)
    await envoyer(agents.adci, CLASSEUR).expect(403)
    await envoyer(agents.admin, CLASSEUR).expect(200)
    const o = await prisma.ouvrage.findUniqueOrThrow({ where: { code: 'BST0005' }, include: { lignes: true } })
    expect({ unite: o.unite, pv: Number(o.prixVente), ds: Number(o.debourseSec), mo: Number(o.coefMO), eng: Number(o.coefENG), lignes: o.lignes.length, v: o.aVerifier }).toEqual({ unite: 'ML', pv: 9.1, ds: 4.16, mo: 1.3, eng: 1, lignes: 3, v: null })
    expect(o.descriptif).toBe('Voliges en sapin.\nToutes coupes.')
    expect((await prisma.ouvrage.findMany({ where: { aVerifier: { not: null } }, orderBy: { code: 'asc' } })).map((x) => x.code)).toEqual(['BOUCLE', 'PRIXFAUX'])
    expect((await agents.admin.get('/api/reprise/etat').expect(200)).body.data.ouvrages).toBe(4)
  })

  it('refaite à l’identique ne change rien ; une fiche modifiée est reprise en entier, sans doubler ses lignes', async () => {
    expect((await envoyer(agents.admin, CLASSEUR).expect(200)).body.data).toMatchObject({ crees: 0, misAJour: 0, inchanges: 4 })
    const id = (await prisma.ouvrage.findUniqueOrThrow({ where: { code: 'BST0005' } })).id
    const v2 = fichier([VOLIGES], [['BST0005', '1', 'A', 'MO00040', 'MAIN D OEUVRE 2026', 'H', 'MO', 0.1, 40], ...DETAIL_VOLIGES.slice(1)])
    expect((await envoyer(agents.admin, v2).expect(200)).body.data).toMatchObject({ crees: 0, misAJour: 1, inchanges: 0 })
    const o = await prisma.ouvrage.findUniqueOrThrow({ where: { code: 'BST0005' }, include: { lignes: true } })
    expect({ id: o.id, ds: Number(o.debourseSec), lignes: o.lignes.length }).toEqual({ id, ds: 4.76, lignes: 3 })
    expect(await prisma.ouvrage.count()).toBe(4)
  })

  it('cherche par mots, famille et ouvrages à vérifier', async () => {
    const liste = async (p: string) => (await agents.adci.get(`/api/ouvrages?${p}`).expect(200)).body.data
    expect((await liste('q=12x105 voliges')).ouvrages.map((o: { code: string }) => o.code)).toEqual(['BST0005'])
    expect((await liste('famille=DEP.')).total).toBe(1)
    expect((await liste('famille=sans')).ouvrages[0].code).toBe('BOUCLE')
    // BST0005 s'y ajoute : son sous-détail a changé, pas le prix de l'ADCI
    expect(await liste('verifier=1')).toMatchObject({ total: 3, aVerifier: 3 })
  })

  it('donne la fiche avec ses sous-ouvrages et le calcul', async () => {
    const id = (await prisma.ouvrage.findUniqueOrThrow({ where: { code: 'DEP1' } })).id
    const o = (await agents.adci.get(`/api/ouvrages/${id}`).expect(200)).body.data
    expect(o.lignes).toHaveLength(2)
    expect(o.lignes[0]).toMatchObject({ nature: 'texte', designation: 'Bavette', montant: 0 })
    expect(o.lignes[1]).toMatchObject({ nature: 'ouvrage', quantite: 2, prix: 43.7, montant: 87.4 })
    expect(o.lignes[1].lignes.map((l: { reference: string }) => l.reference)).toEqual(['MO00040', 'TUI'])
    expect(o.calcul).toMatchObject({ debourses: { MO: 68, FRE: 19.4 }, prixVente: 87.4 })
    await agents.adci.get('/api/ouvrages/inconnu').expect(404)
  })

  it('masque déboursés, prix et coefficients sans l’habilitation, et ferme la page sans l’accès aux devis', async () => {
    const id = (await prisma.ouvrage.findUniqueOrThrow({ where: { code: 'DEP1' } })).id
    const o = (await agents.sansPrix.get(`/api/ouvrages/${id}`).expect(200)).body.data
    expect(o).toMatchObject({ prixVente: 87.4, debourseSec: null, calcul: null, coefficients: null })
    expect(o.lignes[1].lignes[0]).toMatchObject({ quantite: 1, prix: null, montant: null })
    expect((await agents.sansPrix.get('/api/ouvrages').expect(200)).body.data.ouvrages.every((x: { debourseSec: unknown }) => x.debourseSec === null)).toBe(true)
    await agents.sansPage.get('/api/ouvrages').expect(403)
    await request(app).get('/api/ouvrages').expect(401)
  })
})

describe('Création et modification', () => {
  const ligne = (v: object) => ({ nature: 'composant', poste: 'FRE', reference: null, designation: 'Tuile', unite: 'U', quantite: 1, prixAchat: 10, lignes: [], ...v })
  const saisie = (v: object = {}) => ({
    code: 'GKF-1',
    designation: 'Ouvrage GKF',
    unite: 'm²',
    famille: 'div.',
    motCle: '',
    descriptif: 'Texte',
    coefs: { ...coefs, MO: 1.3, FRE: 1.3 },
    coefFraisGeneraux: 1.6,
    coefBenefices: 1.15,
    lignes: [ligne({ poste: 'MO', designation: 'MO', quantite: 0.5, prixAchat: 34 }), ligne({ quantite: 2 })],
    ...v,
  })
  const parCode = (code: string) => prisma.ouvrage.findUniqueOrThrow({ where: { code }, include: { lignes: { orderBy: { ordre: 'asc' } } } })

  it('crée un ouvrage et recalcule son prix ; code déjà pris et saisie incomplète refusés', async () => {
    const o = (await agents.adci.post('/api/ouvrages').send(saisie()).expect(201)).body.data
    // 17 + 20 = 37 ; frais 11,10 ; FG 22,20 ; revient 70,30 ; bénéfices 10,55 (arrondi)
    expect(o).toMatchObject({ code: 'GKF-1', unite: 'M²', famille: 'DIV.', motCle: null, heures: 0.5, debourseSec: 37, prixVente: 80.85, aVerifier: null, modification: { par: 'Test OUVRAGES' } })
    await agents.adci.post('/api/ouvrages').send(saisie({ code: 'gkf-1' })).expect(409)
    await agents.adci.post('/api/ouvrages').send(saisie({ code: 'GKF-2', lignes: [ligne({ poste: null })] })).expect(400)
    await agents.adci.post('/api/ouvrages').send(saisie({ code: 'GKF-2', coefBenefices: 0 })).expect(400)
    expect(await prisma.ouvrage.count({ where: { code: 'GKF-2' } })).toBe(0)
  })

  it('modifie le sous-détail, avec un sous-ouvrage ; refuse une version dépassée et un ouvrage qui se contient', async () => {
    const id = (await parCode('GKF-1')).id
    const avant = (await agents.adci.get(`/api/ouvrages/${id}`).expect(200)).body.data
    const sous = ligne({ nature: 'ouvrage', poste: null, reference: 'BST0005', designation: 'VOLIGES', quantite: 3, prixAchat: 99, lignes: [ligne({ quantite: 2 })] })
    const v = saisie({ lignes: [ligne({ nature: 'texte', designation: 'Bavette', quantite: 5 }), sous], coefs, coefFraisGeneraux: 1, coefBenefices: 1, majLe: avant.majLe })
    const o = (await agents.adci.put(`/api/ouvrages/${id}`).send(v).expect(200)).body.data
    expect(o).toMatchObject({ debourseSec: 60, prixVente: 60, heures: 0 })
    expect(o.lignes[1]).toMatchObject({ quantite: 3, prix: 20, montant: 60 })
    expect((await parCode('GKF-1')).lignes).toHaveLength(3)
    await agents.adci.put(`/api/ouvrages/${id}`).send(v).expect(409)
    const boucle = ligne({ nature: 'ouvrage', poste: null, reference: 'X', lignes: [ligne({ nature: 'ouvrage', poste: null, reference: 'gkf-1' })] })
    const r = await agents.adci.put(`/api/ouvrages/${id}`).send({ ...v, majLe: o.majLe, lignes: [boucle] }).expect(400)
    expect(r.body.error.message).toMatch(/se contenir lui-même/)
    expect((await parCode('GKF-1')).lignes).toHaveLength(3)
    await agents.adci.put('/api/ouvrages/inconnu').send({ ...v, code: 'ZZZ', majLe: o.majLe }).expect(404)
    await agents.adci.put(`/api/ouvrages/${id}`).send({ ...v, code: 'DEP1', majLe: o.majLe }).expect(409)
  })

  it('garde le signalement tant que l’ouvrage n’est pas déclaré vérifié', async () => {
    const id = (await parCode('PRIXFAUX')).id
    const lire = async () => (await agents.adci.get(`/api/ouvrages/${id}`).expect(200)).body.data
    const v = saisie({ code: 'PRIXFAUX', majLe: (await lire()).majLe })
    expect((await agents.adci.put(`/api/ouvrages/${id}`).send(v).expect(200)).body.data.aVerifier).toMatch(/contre 100,00/)
    const { majLe } = await lire()
    expect((await agents.adci.put(`/api/ouvrages/${id}`).send({ ...v, majLe, verifie: true }).expect(200)).body.data.aVerifier).toBeNull()
  })

  it('une nouvelle reprise de l’ADCI n’écrase pas un ouvrage modifié dans GKF', async () => {
    const r = (await envoyer(agents.admin, fichier([['PRIXFAUX', 'VERSION ADCI', 'UN', 'DIV.', '', 1, 1, 45, '', 1, 1]], [['PRIXFAUX', '1', 'A', 'X', 'X', 'U', 'FRE', 1, 45]])).expect(200)).body.data
    expect(r).toMatchObject({ misAJour: 0, inchanges: 1 })
    expect(r.notes.join(' ')).toMatch(/version GKF est gardée \(PRIXFAUX\)/)
    expect((await parCode('PRIXFAUX')).designation).toBe('Ouvrage GKF')
  })

  it('propose les ressources déjà utilisées ; tout est réservé à l’habilitation « Coûts »', async () => {
    const a = (await agents.adci.get('/api/ouvrages/aide').expect(200)).body.data
    expect(a.ressources.length).toBeGreaterThan(0)
    expect(a.ressources.every((x: { poste: string }) => x.poste !== 'FRE')).toBe(true)
    expect(a.coefficients.coefs.MO).toBeGreaterThan(0)
    await agents.sansPrix.get('/api/ouvrages/aide').expect(403)
    await agents.sansPrix.post('/api/ouvrages').send(saisie({ code: 'GKF-3' })).expect(403)
    await agents.sansPrix.put(`/api/ouvrages/${(await parCode('GKF-1')).id}`).send(saisie()).expect(403)
  })
})
