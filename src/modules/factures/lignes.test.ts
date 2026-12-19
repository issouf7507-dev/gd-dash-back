// Lignes de facture et TVA taux par taux (E11) : totaux calculés depuis les lignes, une ligne de TVA par taux,
// situation de chantier ligne par ligne (avancement, reprise de la situation précédente), visa de l'architecte,
// factures sans ligne inchangées. Sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { avancementLigne, erreurLigne, estSituationChantier, totauxLignes } from '@gd/shared/lignes-facture'
import { createApp } from '../../app.ts'
import { Role, StatutFacture, TypeClient } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let direction: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
const ids = { client: '', chantier: '', simple: '', s1: '', s2: '', validee: '' }

const nettoyer = async () => {
  await prisma.facture.deleteMany({ where: { numero: { startsWith: 'FAC-LF' } } })
  await prisma.chantier.deleteMany({ where: { numero: { startsWith: 'CHT-LF' } } })
  await prisma.client.deleteMany({ where: { nom: 'SYNDIC LIGNES' } })
  await prisma.reglage.deleteMany({ where: { cle: 'factures.tauxTvaDefaut' } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@lignes.test' } } })
}

beforeAll(async () => {
  await nettoyer()
  const hash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'Lignes', email: 'dir@lignes.test', role: Role.DIRECTION, passwordHash: hash } })
  await prisma.utilisateur.create({ data: { prenom: 'Cond', nom: 'Lignes', email: 'cond@lignes.test', role: Role.CONDUCTEUR, passwordHash: hash } })
  ids.client = (await prisma.client.create({ data: { nom: 'SYNDIC LIGNES', type: TypeClient.SYNDIC } })).id
  ids.chantier = (
    await prisma.chantier.create({
      data: { numero: 'CHT-LF1', designation: 'Ravalement', devisNumeros: [], adresse: '55 rue de Bellechasse', codePostal: '75007', ville: 'Paris', clientId: ids.client, categorie: 'COUVERTURE', equipes: '', montantMarcheHT: 30000 },
    })
  ).id
  const facture = (numero: string, situation: string, dateFacture: string, statut: StatutFacture = StatutFacture.A_VALIDER) =>
    prisma.facture.create({ data: { numero, chantierId: ids.chantier, clientId: ids.client, situation, dateFacture: new Date(dateFacture), montantTTC: 1234.56, montantHT: 1029, statut } })
  ids.simple = (await facture('FAC-LF1', 'Facture', '2026-11-02')).id
  ids.s1 = (await facture('FAC-LF2', 'S1', '2026-10-31')).id
  ids.s2 = (await facture('FAC-LF3', 'S2', '2026-11-30')).id
  ids.validee = (await facture('FAC-LF4', 'Facture', '2026-11-03', StatutFacture.VALIDEE)).id
  direction = request.agent(app)
  await direction.post('/api/auth/login').send({ email: 'dir@lignes.test', password: PASSWORD }).expect(200)
  conducteur = request.agent(app)
  await conducteur.post('/api/auth/login').send({ email: 'cond@lignes.test', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

const ligne = (designation: string, quantite: number, prixUnitaireHT: number, tauxTVA: number, avancement: { pctCumule?: number; pctPrecedent?: number } = {}) => ({
  designation,
  quantite,
  unite: 'U',
  prixUnitaireHT,
  tauxTVA,
  pctCumule: avancement.pctCumule ?? null,
  pctPrecedent: avancement.pctPrecedent ?? null,
})

describe('Règles communes', () => {
  it('calcule une ligne de TVA par taux, arrondie taux par taux', () => {
    const t = totauxLignes([
      { tauxTVA: 10, montantHT: 149 },
      { tauxTVA: 20, montantHT: 100.05 },
      { tauxTVA: 10, montantHT: 255 },
      { tauxTVA: 5.5, montantHT: 33.33 },
    ])
    expect(t.tva).toEqual([
      { taux: 20, baseHT: 100.05, montantTVA: 20.01 },
      { taux: 10, baseHT: 404, montantTVA: 40.4 },
      { taux: 5.5, baseHT: 33.33, montantTVA: 1.83 },
    ])
    expect(t.montantHT).toBe(537.38)
    expect(t.montantTTC).toBe(599.62)
  })

  it('calcule l’avancement d’une ligne et refuse un % hors bornes', () => {
    expect(avancementLigne({ quantite: 120, prixUnitaireHT: 85, pctPrecedent: 30, pctCumule: 55 })).toEqual({ marche: 10200, dejaFacture: 3060, cumul: 5610, aFacturer: 2550 })
    expect(erreurLigne({ ...ligne('Tuiles', 1, 10, 10), pctCumule: 101, pctPrecedent: 0 })).toMatch(/100 %/)
    expect(erreurLigne({ ...ligne('Tuiles', 1, 10, 10), pctCumule: 20, pctPrecedent: 40 })).toMatch(/avoir/)
    expect(erreurLigne(ligne(' ', 1, 10, 10))).toMatch(/désignation/)
    expect(erreurLigne(ligne('Tuiles', 1, 10, 10))).toBeNull()
    expect(estSituationChantier({ chantierId: 'x', situation: 'S3' })).toBe(true)
    expect(estSituationChantier({ chantierId: 'x', situation: 'Acompte' })).toBe(false)
    expect(estSituationChantier({ chantierId: null, situation: 'S3' })).toBe(false)
  })
})

describe('Lignes d’une facture', () => {
  it('laisse une facture sans ligne telle quelle', async () => {
    const f = (await direction.get(`/api/factures/${ids.simple}`).expect(200)).body.data
    expect(f.lignes).toEqual([])
    expect(f.tva).toEqual([])
    expect(f.montantTTC).toBe(1234.56)
    expect(f.montantHT).toBe(1029)
    expect(f.visaArchitecteLe).toBeNull()
  })

  it('calcule HT, TVA par taux et TTC depuis les lignes', async () => {
    const f = (
      await direction
        .put(`/api/factures/${ids.simple}/lignes`)
        .send({ lignes: [ligne('Déplacement et mise à disposition de couvreur', 1, 149, 10), ligne('Main d’œuvre', 1.5, 170, 10), ligne('Fourniture', 2, 49.9, 20)] })
        .expect(200)
    ).body.data
    expect(f.lignes.map((l: { montantHT: number }) => l.montantHT)).toEqual([149, 255, 99.8])
    expect(f.tva).toEqual([
      { taux: 20, baseHT: 99.8, montantTVA: 19.96 },
      { taux: 10, baseHT: 404, montantTVA: 40.4 },
    ])
    expect(f.montantHT).toBe(503.8)
    expect(f.montantTTC).toBe(564.16)
    // Le montant envoyé par le formulaire est ignoré : il découle des lignes
    const p = (await direction.patch(`/api/factures/${ids.simple}`).send({ montantTTC: 1, delaiPaiementJours: 30 }).expect(200)).body.data
    expect(p.montantTTC).toBe(564.16)
    expect(p.delaiPaiementJours).toBe(30)
    // Liste : les lignes y figurent aussi
    const liste = (await direction.get('/api/factures').expect(200)).body.data
    expect(liste.find((x: { id: string }) => x.id === ids.simple).tva).toHaveLength(2)
  })

  it('refuse une ligne invalide et les lignes d’une facture validée', async () => {
    const r = await direction.put(`/api/factures/${ids.simple}/lignes`).send({ lignes: [ligne('Tuiles', 1, 10, 10, { pctCumule: 20, pctPrecedent: 40 })] }).expect(400)
    expect(r.body.error.message).toMatch(/Ligne 1/)
    await direction.put(`/api/factures/${ids.validee}/lignes`).send({ lignes: [ligne('Tuiles', 1, 10, 10)] }).expect(400)
    await conducteur.put(`/api/factures/${ids.simple}/lignes`).send({ lignes: [] }).expect(403)
  })

  it('retire les lignes : la facture garde ses derniers montants', async () => {
    const f = (await direction.put(`/api/factures/${ids.simple}/lignes`).send({ lignes: [] }).expect(200)).body.data
    expect(f.lignes).toEqual([])
    expect(f.montantTTC).toBe(564.16)
    const p = (await direction.patch(`/api/factures/${ids.simple}`).send({ montantTTC: 600 }).expect(200)).body.data
    expect(p.montantTTC).toBe(600)
  })
})

describe('Situation de chantier ligne par ligne', () => {
  it('facture l’avancement de chaque ligne et reprend la situation précédente', async () => {
    expect((await direction.get(`/api/factures/${ids.s1}/lignes/precedentes`).expect(200)).body.data).toBeNull()
    const s1 = (
      await direction
        .put(`/api/factures/${ids.s1}/lignes`)
        .send({ lignes: [ligne('Couverture zinc', 120, 85, 10, { pctCumule: 30 }), ligne('Isolation', 1, 5000, 5.5, { pctCumule: 50 })] })
        .expect(200)
    ).body.data
    expect(s1.lignes.map((l: { montantHT: number; pctPrecedent: number }) => [l.montantHT, l.pctPrecedent])).toEqual([
      [3060, 0],
      [2500, 0],
    ])
    expect(s1.tva).toEqual([
      { taux: 10, baseHT: 3060, montantTVA: 306 },
      { taux: 5.5, baseHT: 2500, montantTVA: 137.5 },
    ])

    const prec = (await direction.get(`/api/factures/${ids.s2}/lignes/precedentes`).expect(200)).body.data
    expect(prec.numero).toBe('FAC-LF2')
    expect(prec.lignes.map((l: { pctPrecedent: number; pctCumule: number; montantHT: number }) => [l.pctPrecedent, l.pctCumule, l.montantHT])).toEqual([
      [30, 30, 0],
      [50, 50, 0],
    ])
    const lignes = prec.lignes.map((l: Record<string, unknown>, i: number) => ({ ...l, montantHT: undefined, pctCumule: i === 0 ? 55 : 100 }))
    const s2 = (await direction.put(`/api/factures/${ids.s2}/lignes`).send({ lignes }).expect(200)).body.data
    expect(s2.lignes.map((l: { montantHT: number }) => l.montantHT)).toEqual([2550, 2500])
    expect(s2.montantHT).toBe(5050)
    expect(s2.montantTTC).toBe(5050 + 255 + 137.5)
  })

  it('enregistre le visa de l’architecte (date et nom), même sur une facture validée', async () => {
    const f = (await direction.patch(`/api/factures/${ids.s2}`).send({ visaArchitecteLe: '2026-12-05', visaArchitecteNom: 'Cabinet Moreau' }).expect(200)).body.data
    expect(f.visaArchitecteLe).toBe('2026-12-05')
    expect(f.visaArchitecteNom).toBe('Cabinet Moreau')
    const v = (await direction.patch(`/api/factures/${ids.validee}`).send({ visaArchitecteLe: '2026-12-06', visaArchitecteNom: 'X' }).expect(200)).body.data
    expect(v.visaArchitecteNom).toBe('X')
    const efface = (await direction.patch(`/api/factures/${ids.s2}`).send({ visaArchitecteLe: null, visaArchitecteNom: '' }).expect(200)).body.data
    expect(efface.visaArchitecteLe).toBeNull()
    expect(efface.visaArchitecteNom).toBeNull()
  })
})

describe('Réglage du taux par défaut', () => {
  it('vaut 20 % et se règle par la Direction', async () => {
    expect((await conducteur.get('/api/factures/lignes/reglages').expect(200)).body.data).toEqual({ 'factures.tauxTvaDefaut': 20 })
    await conducteur.patch('/api/factures/lignes/reglages').send({ 'factures.tauxTvaDefaut': 10 }).expect(403)
    expect((await direction.patch('/api/factures/lignes/reglages').send({ 'factures.tauxTvaDefaut': 10 }).expect(200)).body.data).toEqual({ 'factures.tauxTvaDefaut': 10 })
  })
})
