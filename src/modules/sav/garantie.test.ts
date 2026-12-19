// Alerte « garantie possible » (section 28, exigence E32) : travaux de GD encore sous garantie à l'immeuble ou à l'adresse, sur gd_test.
import { ajouterMois, garantieEnCours, garantiesEnCours } from '@gd/shared/garanties'
import { today } from '@gd/shared/dates'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, Role, StatutChantier, StatutFacture, TypeClient } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { alerteGarantie, CLE_DUREES_GARANTIE } from './garantie.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let direction: ReturnType<typeof request.agent>
let ca: ReturnType<typeof request.agent>
let clientId = ''
let immeubleId = ''
const ADRESSE = '77 rue de la Garantie'
const CP = '75011'
const jour = today()
const ilYa = (mois: number) => new Date(`${ajouterMois(jour, -mois)}T00:00:00Z`)

const nettoyer = async () => {
  await prisma.facture.deleteMany({ where: { numero: { startsWith: 'FGAR-' } } })
  await prisma.intervention.deleteMany({ where: { numero: { startsWith: 'IGAR-' } } })
  await prisma.chantier.deleteMany({ where: { numero: { startsWith: 'CGAR-' } } })
  await prisma.immeuble.deleteMany({ where: { cle: { contains: 'garantie' } } })
  await prisma.reglage.deleteMany({ where: { cle: CLE_DUREES_GARANTIE } })
  await prisma.client.deleteMany({ where: { nom: 'CLIENT GARANTIE' } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@garantie.test' } } })
}

const chantier = (numero: string, extra: Record<string, unknown> = {}) =>
  prisma.chantier.create({ data: { numero, devisNumeros: [], adresse: ADRESSE, codePostal: CP, clientId, categorie: Categorie.COUVERTURE, equipes: '', ...extra } })
const facture = (numero: string, dateFacture: Date, extra: Record<string, unknown> = {}) =>
  prisma.facture.create({ data: { numero, situation: 'SOLDE', dateFacture, montantTTC: 1000, statut: StatutFacture.VALIDEE, clientId, ...extra } })

beforeAll(async () => {
  await nettoyer()
  const hash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'GAR', email: 'dir@garantie.test', role: Role.DIRECTION, passwordHash: hash } })
  await prisma.utilisateur.create({ data: { prenom: 'Ca', nom: 'GAR', email: 'ca@garantie.test', role: Role.CHARGE_AFFAIRES, passwordHash: hash } })
  clientId = (await prisma.client.create({ data: { nom: 'CLIENT GARANTIE', type: TypeClient.SYNDIC } })).id
  immeubleId = (await prisma.immeuble.create({ data: { cle: `77 rue de la garantie|${CP}`, adresse: ADRESSE, codePostal: CP } })).id
  direction = request.agent(app)
  await direction.post('/api/auth/login').send({ email: 'dir@garantie.test', password: PASSWORD }).expect(200)
  ca = request.agent(app)
  await ca.post('/api/auth/login').send({ email: 'ca@garantie.test', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('Garantie en cours', () => {
  it('les trois garanties courent en même temps ; la décennale reste annoncée pendant la biennale', () => {
    expect(garantiesEnCours('2026-03-01', '2026-12-15')).toEqual([
      { garantie: 'Parfait achèvement', jusquAu: '2027-03-01' },
      { garantie: 'Biennale', jusquAu: '2028-03-01' },
      { garantie: 'Décennale', jusquAu: '2036-03-01' },
    ])
    // Remarque de recette : couverture finie le 21/03/2025, infiltration en toiture → décennale jusqu'en 2035
    expect(garantiesEnCours('2025-03-21', '2026-12-16')).toEqual([
      { garantie: 'Biennale', jusquAu: '2027-03-21' },
      { garantie: 'Décennale', jusquAu: '2035-03-21' },
    ])
    expect(garantieEnCours('2025-03-21', '2026-12-16')).toEqual({ garantie: 'Décennale', jusquAu: '2035-03-21' })
    expect(garantieEnCours('2018-01-10', '2026-12-15')).toEqual({ garantie: 'Décennale', jusquAu: '2028-01-10' })
    expect(garantieEnCours('2016-12-15', '2026-12-15')).toBeNull()
    expect(garantieEnCours('2027-01-01', '2026-12-15')).toBeNull()
    expect(ajouterMois('2024-01-31', 1)).toBe('2024-02-29')
  })
})

describe('Alerte « garantie possible »', () => {
  it('signale un immeuble travaillé il y a moins de 10 ans, avec les travaux concernés', async () => {
    const ancien = await chantier('CGAR-1', { immeubleId, statut: StatutChantier.TERMINE, dateFin: ilYa(60), designation: 'Réfection couverture' })
    await chantier('CGAR-2', { immeubleId, statut: StatutChantier.TERMINE, dateFin: ilYa(130) }) // décennale échue
    await chantier('CGAR-3', { immeubleId, statut: StatutChantier.ANNULE, dateFin: ilYa(5) }) // annulé
    await chantier('CGAR-4', { immeubleId, statut: StatutChantier.EN_COURS }) // pas fini : garanties pas démarrées
    await facture('FGAR-1', ilYa(59), { chantierId: ancien.id, immeubleId }) // couverte par son chantier
    await facture('FGAR-2', ilYa(3), { immeubleId, statut: StatutFacture.ANNULEE })
    await facture('FGAR-3', ilYa(3), { immeubleId, statut: StatutFacture.A_VALIDER })

    const a = await alerteGarantie({ immeubleId })
    expect(a.garantiePossible).toBe(true)
    expect(a.garantie).toBe('Décennale')
    expect(a.immeubleId).toBe(immeubleId)
    expect(a.travaux).toEqual([
      expect.objectContaining({ type: 'Chantier', numero: 'CGAR-1', libelle: 'Réfection couverture', origineDate: 'Fin de chantier', dateReference: ajouterMois(jour, -60), garantie: 'Décennale' }),
    ])

    // Par la fiche immeuble (API)
    const r = await direction.get(`/api/immeubles/${immeubleId}/garantie`).expect(200)
    expect(r.body.data).toMatchObject({ garantiePossible: true, garantie: 'Décennale', travaux: [{ numero: 'CGAR-1' }] })
  })

  it('rapproche par adresse normalisée quand le dossier n’a pas d’immeuble, et indique toutes les garanties en cours', async () => {
    // Intervention facturée il y a 6 mois, sans immeuble, écrite autrement
    const i = await prisma.intervention.create({ data: { numero: 'IGAR-1', clientId, adresse: '77, Rue de la GARANTIE 75011 PARIS', descriptif: '', commentaires: '', categorie: Categorie.COUVERTURE } })
    await facture('FGAR-4', ilYa(6), { interventionId: i.id })
    // Chantier sans immeuble, terminé sans date de fin : compté depuis sa dernière facture
    const c = await chantier('CGAR-5', { statut: StatutChantier.TERMINE, adresse: '77 r. de la garantie', codePostal: CP })
    await facture('FGAR-5', ilYa(18), { chantierId: c.id })

    // Mail SAV / demande d'intervention : adresse lue, pas d'immeuble connu
    const r = await ca.get('/api/sav/garantie').query({ adresse: '77 rue de la Garantie, 75011 Paris' }).expect(200)
    const a = r.body.data
    expect(a.garantiePossible).toBe(true)
    expect(a.garantie).toBe('Décennale')
    expect(a.garanties.map((g: { garantie: string }) => g.garantie)).toEqual(['Parfait achèvement', 'Biennale', 'Décennale'])
    expect(a.immeubleId).toBe(immeubleId)
    const noms = (t: { garanties: { garantie: string }[] }) => t.garanties.map((g) => g.garantie).join(' + ')
    expect(a.travaux.map((t: { numero: string; garanties: { garantie: string }[]; origineDate: string }) => [t.numero, noms(t), t.origineDate])).toEqual([
      ['FGAR-4', 'Parfait achèvement + Biennale + Décennale', 'Facture'],
      ['CGAR-5', 'Biennale + Décennale', 'Dernière facture du chantier'],
      ['CGAR-1', 'Décennale', 'Fin de chantier'],
    ])
  })

  it('suit le chantier d’origine du dossier SAV même à une autre adresse ; rien sans travaux récents', async () => {
    const c = await chantier('CGAR-6', { adresse: '1 place Ailleurs', codePostal: '93100', statut: StatutChantier.TERMINE, dateFin: ilYa(2) })
    const a = await alerteGarantie({ chantierId: c.id, adresse: '1 place Ailleurs', codePostal: '93100' })
    expect(a).toMatchObject({ garantiePossible: true, garantie: 'Décennale', travaux: [{ numero: 'CGAR-6' }] })
    expect(a.garanties.map((g) => g.garantie)).toEqual(['Parfait achèvement', 'Biennale', 'Décennale'])

    const rien = await direction.get('/api/sav/garantie').query({ adresse: '12 avenue Sans Travaux', codePostal: '75012' }).expect(200)
    expect(rien.body.data).toMatchObject({ garantiePossible: false, garantie: null, travaux: [] })
    // Adresse trop imprécise (sans n° de voie) : pas de rapprochement
    await direction.get('/api/sav/garantie').query({ adresse: 'rue de la Garantie', codePostal: CP }).expect(200).then((x) => expect(x.body.data.garantiePossible).toBe(false))
  })

  it('durées réglables par la Direction', async () => {
    await ca.put('/api/sav/garantie/reglages').send({ parfaitAchevement: 12, biennale: 24, decennale: 120 }).expect(403)
    await direction.put('/api/sav/garantie/reglages').send({ parfaitAchevement: 24, biennale: 12, decennale: 120 }).expect(400)
    await direction.put('/api/sav/garantie/reglages').send({ parfaitAchevement: 12, biennale: 24, decennale: 48 }).expect(200)
    // Décennale ramenée à 4 ans : le chantier fini il y a 5 ans n'est plus couvert
    const a = await alerteGarantie({ immeubleId })
    expect(a.travaux.map((t) => t.numero)).not.toContain('CGAR-1')
    expect((await direction.get('/api/sav/garantie/reglages').expect(200)).body.data).toEqual({ parfaitAchevement: 12, biennale: 24, decennale: 48 })
  })
})
