// Étape 1 du cahier « gestion intégrée » : immeubles et secteurs (sections 3, 8, 13, 31 ; exigence E02), sur gd_test.
import { cleImmeuble, secteurDuCodePostal, SECTEURS_PAR_DEFAUT, voieNormalisee } from '@gd/shared/immeubles'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, Role, TypeClient } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { attendreRattachement, rattachementAuto } from './auto.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let admin: ReturnType<typeof request.agent>
let ca: ReturnType<typeof request.agent>
let caId = ''
let clientId = ''

const nettoyer = async () => {
  await prisma.auditLog.deleteMany({ where: { entite: 'Immeuble' } })
  await prisma.contratPassage.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.contrat.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.immeuble.deleteMany()
  await prisma.client.deleteMany()
}

const devis = (numero: string, adresse: string, extra: Record<string, unknown> = {}) =>
  prisma.devis.create({ data: { numero, clientId, adresse, descriptif: '', commentaires: '', categorie: Categorie.COUVERTURE, ...extra } })
const intervention = (numero: string, adresse: string, extra: Record<string, unknown> = {}) =>
  prisma.intervention.create({ data: { numero, clientId, adresse, descriptif: '', commentaires: '', categorie: Categorie.COUVERTURE, ...extra } })

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.deleteMany()
  await prisma.utilisateur.create({ data: { prenom: 'Ada', nom: 'ADMIN', email: 'ada@test.local', role: Role.ADMIN, passwordHash: await hashPassword(PASSWORD) } })
  caId = (
    await prisma.utilisateur.create({
      data: { prenom: 'Davis', nom: 'TOURE', email: 'davis@test.local', role: Role.CHARGE_AFFAIRES, passwordHash: await hashPassword(PASSWORD) },
    })
  ).id
  admin = request.agent(app)
  await admin.post('/api/auth/login').send({ email: 'ada@test.local', password: PASSWORD }).expect(200)
  ca = request.agent(app)
  await ca.post('/api/auth/login').send({ email: 'davis@test.local', password: PASSWORD }).expect(200)
  clientId = (await prisma.client.create({ data: { nom: 'ATRIUM GESTION', type: TypeClient.SYNDIC } })).id
})

afterAll(async () => {
  rattachementAuto.actif = false
  await nettoyer()
  await prisma.$disconnect()
})

describe('Adresse normalisée et secteur', () => {
  it('même immeuble malgré l’écriture ; sans n° de voie : pas de clé', () => {
    expect(voieNormalisee('59, Bd Pereire')).toBe('59 boulevard pereire')
    expect(cleImmeuble('59 boulevard PEREIRE 75017 PARIS')).toBe('59 boulevard pereire|75017')
    expect(cleImmeuble('59, Bd Péreire', '75017')).toBe(cleImmeuble('59 boulevard pereire 75017 Paris'))
    expect(cleImmeuble('11 r. La Boétie', '75008')).toBe('11 rue la boetie|75008')
    expect(cleImmeuble('Rue de Rivoli', '75001')).toBeNull()
    expect(cleImmeuble('À compléter, 75009 PARIS')).toBeNull()
    // Un autre n° est un autre immeuble
    expect(cleImmeuble('61 bd Pereire', '75017')).not.toBe(cleImmeuble('59 bd Pereire', '75017'))
  })

  it('secteur par code postal, le code le plus précis l’emporte', () => {
    expect(secteurDuCodePostal('75017', SECTEURS_PAR_DEFAUT)?.code).toBe('PARIS-OUEST')
    expect(secteurDuCodePostal('92300', SECTEURS_PAR_DEFAUT)?.code).toBe('92-NORD')
    expect(secteurDuCodePostal('92100', SECTEURS_PAR_DEFAUT)?.code).toBe('92-SUD')
    expect(secteurDuCodePostal('93400', SECTEURS_PAR_DEFAUT)?.code).toBe('93')
    expect(secteurDuCodePostal('69001', SECTEURS_PAR_DEFAUT)).toBeNull()
  })
})

describe('Rattachement des dossiers existants (reprise)', () => {
  it('simulation sans écriture, puis rattachement : un immeuble par adresse, factures comprises', async () => {
    const d1 = await devis('DGD26-1089', '59 bd Pereire', { codePostal: '75017', ville: 'PARIS', latitude: 48.88, longitude: 2.3, chargeAffairesId: caId })
    await devis('DGD26-1090', '59, boulevard PEREIRE 75017 PARIS')
    const i1 = await intervention('INT26-0634', '59 Boulevard Pereire', { codePostal: '75017' })
    await intervention('INT26-0683', '14/16 RUE THEOPHILE LEDUCQ 93500 PANTIN')
    await intervention('INT26-0700', 'À compléter, 75009 PARIS')
    const ch = await prisma.chantier.create({
      data: { numero: 'CHT26-2892', clientId, adresse: '55 rue de Bellechasse', codePostal: '75007', devisNumeros: [], categorie: Categorie.COUVERTURE, equipes: '' },
    })
    await prisma.contrat.create({ data: { numero: 'CT-260036', clientId, chantierId: ch.id } })
    await prisma.facture.create({ data: { numero: 'FGD26-12030', situation: 'SOLDE', dateFacture: new Date('2026-12-08'), montantTTC: 1379.18, interventionId: i1.id, clientId } })

    const sim = await admin.post('/api/immeubles/rattacher?simulation=true').expect(200)
    expect(sim.body.data).toMatchObject({ simulation: true, immeublesACreer: 3, immeublesExistants: 0 })
    expect(sim.body.data.parType.devis).toEqual({ lus: 2, rattaches: 2, imprecis: 0 })
    expect(sim.body.data.parType.interventions).toEqual({ lus: 3, rattaches: 2, imprecis: 1 })
    expect(sim.body.data.imprecis).toEqual([expect.objectContaining({ type: 'interventions', numero: 'INT26-0700' })])
    expect(await prisma.immeuble.count()).toBe(0)

    const r = await admin.post('/api/immeubles/rattacher?simulation=false').expect(200)
    expect(r.body.data.immeublesACreer).toBe(3)
    expect(r.body.data.parType.contrats).toEqual({ lus: 1, rattaches: 1, imprecis: 0 })
    expect(r.body.data.parType.factures).toEqual({ lus: 1, rattaches: 1, imprecis: 0 })

    const pereire = await prisma.immeuble.findUniqueOrThrow({ where: { cle: '59 boulevard pereire|75017' }, include: { secteur: true, devis: true, interventions: true, factures: true } })
    expect(pereire.devis.map((d) => d.numero).sort()).toEqual(['DGD26-1089', 'DGD26-1090'])
    expect(pereire.interventions.map((d) => d.numero)).toEqual(['INT26-0634'])
    expect(pereire.factures.map((f) => f.numero)).toEqual(['FGD26-12030'])
    expect(pereire.secteur?.code).toBe('PARIS-OUEST')
    expect(pereire.latitude).toBe(48.88)
    expect(pereire.clientId).toBe(clientId)
    expect((await prisma.immeuble.findUniqueOrThrow({ where: { cle: '14 16 rue theophile leducq|93500' }, include: { secteur: true } })).secteur?.code).toBe('93')
    expect((await prisma.contrat.findUniqueOrThrow({ where: { numero: 'CT-260036' } })).immeubleId).toBe((await prisma.chantier.findUniqueOrThrow({ where: { id: ch.id } })).immeubleId)

    // Rejouable : rien de nouveau
    const encore = await admin.post('/api/immeubles/rattacher?simulation=false').expect(200)
    expect(encore.body.data.immeublesACreer).toBe(0)
    expect(await prisma.immeuble.count()).toBe(3)
    expect(d1.id).toBeTruthy()
  })
})

describe('Fiche immeuble', () => {
  it('liste et fiche avec ses dossiers ; codes d’accès chiffrés, affichage journalisé', async () => {
    const liste = await admin.get('/api/immeubles').expect(200)
    const pereire = (liste.body.data as { id: string; adresse: string; dossiers: Record<string, number> }[]).find((i) => i.adresse.includes('Pereire'))!
    expect(pereire.dossiers).toMatchObject({ devis: 2, interventions: 1, factures: 1 })

    await admin.patch(`/api/immeubles/${pereire.id}`).send({ codesAcces: 'Digicode 4589B, badge chez le gardien', gardien: 'M. Diallo', typeCouverture: 'Zinc' }).expect(200)
    const brut = await prisma.immeuble.findUniqueOrThrow({ where: { id: pereire.id } })
    expect(brut.codesAcces).toMatch(/^v1:/)
    expect(brut.codesAcces).not.toContain('4589B')

    const fiche = await admin.get(`/api/immeubles/${pereire.id}`).expect(200)
    expect(fiche.body.data).toMatchObject({ aCodesAcces: true, gardien: 'M. Diallo', typeCouverture: 'Zinc' })
    expect(fiche.body.data.codesAcces).toBeUndefined()
    expect(fiche.body.data.devis).toHaveLength(2)

    const acces = await admin.post(`/api/immeubles/${pereire.id}/acces`).expect(200)
    expect(acces.body.data.codesAcces).toBe('Digicode 4589B, badge chez le gardien')
    const journal = await admin.get(`/api/immeubles/${pereire.id}/journal`).expect(200)
    expect(journal.body.data.map((l: { action: string }) => l.action)).toEqual(['AFFICHAGE', 'UPDATE'])
  })

  it('secteur choisi à la main, puis retour au calcul ; la liste des secteurs recalcule les autres', async () => {
    const pereire = await prisma.immeuble.findUniqueOrThrow({ where: { cle: '59 boulevard pereire|75017' } })
    const nord = await prisma.secteur.findUniqueOrThrow({ where: { code: 'PARIS-NORD' } })
    const r = await admin.patch(`/api/immeubles/${pereire.id}`).send({ secteurId: nord.id }).expect(200)
    expect(r.body.data).toMatchObject({ secteurManuel: true, secteur: { code: 'PARIS-NORD' } })

    // 75017 déplacé dans un nouveau secteur : l'immeuble au secteur manuel ne bouge pas
    const secteurs = (await admin.get('/api/immeubles/secteurs').expect(200)).body.data as { code: string; libelle: string; codesPostaux: string[] }[]
    const nouveaux = [...secteurs.map(({ code, libelle, codesPostaux }) => ({ code, libelle, codesPostaux: codesPostaux.filter((c) => c !== '75017') })), { code: 'PARIS-17', libelle: 'Paris 17e', codesPostaux: ['75017'] }]
    await admin.put('/api/immeubles/secteurs').send({ secteurs: nouveaux }).expect(200)
    expect((await prisma.immeuble.findUniqueOrThrow({ where: { id: pereire.id }, include: { secteur: true } })).secteur?.code).toBe('PARIS-NORD')

    const auto = await admin.patch(`/api/immeubles/${pereire.id}`).send({ secteurId: null, secteurAuto: true }).expect(200)
    expect(auto.body.data).toMatchObject({ secteurManuel: false, secteur: { code: 'PARIS-17' } })
    // Secteurs d'origine remis
    await admin.put('/api/immeubles/secteurs').send({ secteurs: SECTEURS_PAR_DEFAUT }).expect(200)
  })

  it('fusion de deux immeubles : dossiers déplacés, champs complétés, tracé', async () => {
    const a = await prisma.immeuble.findUniqueOrThrow({ where: { cle: '59 boulevard pereire|75017' } })
    const b = await prisma.immeuble.create({ data: { cle: '59 61 boulevard pereire|75017', adresse: '59-61 bd Pereire', codePostal: '75017', nom: 'Résidence Pereire' } })
    await devis('DGD26-1100', '59-61 bd Pereire 75017', { immeubleId: b.id })
    await admin.post(`/api/immeubles/${a.id}/fusionner`).send({ sourceId: a.id }).expect(400)
    const r = await admin.post(`/api/immeubles/${a.id}/fusionner`).send({ sourceId: b.id }).expect(200)
    expect(r.body.data.nom).toBe('Résidence Pereire')
    expect(await prisma.immeuble.findUnique({ where: { id: b.id } })).toBeNull()
    expect((await prisma.devis.findUniqueOrThrow({ where: { numero: 'DGD26-1100' } })).immeubleId).toBe(a.id)
  })

  it('chargé d’affaires : seulement les immeubles de ses dossiers', async () => {
    const liste = (await ca.get('/api/immeubles').expect(200)).body.data as { adresse: string; dossiers: Record<string, number> }[]
    expect(liste.map((i) => i.adresse)).toEqual(['59 bd Pereire'])
    expect(liste[0].dossiers.devis).toBe(1)
    const autre = await prisma.immeuble.findUniqueOrThrow({ where: { cle: '55 rue de bellechasse|75007' } })
    await ca.get(`/api/immeubles/${autre.id}`).expect(404)
    await ca.post(`/api/immeubles/${autre.id}/acces`).expect(404)
    await ca.post('/api/immeubles/rattacher').expect(403)
  })
})

describe('Rattachement automatique après écriture', () => {
  it('création et changement d’adresse d’un devis', async () => {
    rattachementAuto.actif = true
    const r = await admin
      .post('/api/devis')
      .send({ numero: 'DGD26-1200', clientId, adresse: '16 bd de Magenta', codePostal: '75010', ville: 'PARIS', categorie: 'Couverture', descriptif: 'Fuite' })
      .expect(201)
    await attendreRattachement()
    const d = await prisma.devis.findUniqueOrThrow({ where: { id: r.body.data.id }, include: { immeuble: { include: { secteur: true } } } })
    expect(d.immeuble?.cle).toBe('16 boulevard de magenta|75010')
    expect(d.immeuble?.secteur?.code).toBe('PARIS-NORD')

    await admin.patch(`/api/devis/${d.id}`).send({ adresse: '59 bd Pereire', codePostal: '75017' }).expect(200)
    await attendreRattachement()
    expect((await prisma.devis.findUniqueOrThrow({ where: { id: d.id }, include: { immeuble: true } })).immeuble?.cle).toBe('59 boulevard pereire|75017')
    rattachementAuto.actif = false
  })
})
