// Habilitations exigées (E34) : la Direction choisit les habilitations exigées par catégorie ; l'affectation d'une personne
// dont l'habilitation exigée est expirée (ou absente) est refusée sur les interventions et les chantiers. Rien n'est exigé par défaut.
import { manquesHabilitation, messageManques } from '@gd/shared/habilitations'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role, TypeIntervenant } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const CLE = 'habilitations.exigees'
type Agent = ReturnType<typeof request.agent>
let direction: Agent
let charge: Agent
let conducteur: Agent
const ids: Record<string, string> = {}

const PASSE = new Date('2020-01-31T00:00:00Z')
const FUTUR = new Date('2099-12-31T00:00:00Z')

beforeAll(async () => {
  await prisma.reglage.deleteMany({ where: { cle: CLE } })
  await prisma.notification.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.intervenant.deleteMany()
  await prisma.client.deleteMany()
  await prisma.utilisateur.deleteMany()
  const passwordHash = await hashPassword(PASSWORD)
  const agent = async (prenom: string, role: Role) => {
    await prisma.utilisateur.create({ data: { prenom, nom: 'TEST', email: `${prenom}@test.local`, role, passwordHash } })
    const a = request.agent(app)
    await a.post('/api/auth/login').send({ email: `${prenom}@test.local`, password: PASSWORD }).expect(200)
    return a
  }
  direction = await agent('direction', Role.DIRECTION)
  charge = await agent('charge', Role.CHARGE_AFFAIRES)
  conducteur = await agent('conducteur', Role.CONDUCTEUR)
  ids.client = (await prisma.client.create({ data: { nom: 'Syndic test' } })).id
  const technicien = (nom: string, habilitations: { libelle: string; dateExpiration: Date | null }[], type: TypeIntervenant = TypeIntervenant.INTERNE) =>
    prisma.intervenant.create({ data: { nom, type, specialites: [], habilitations: { create: habilitations } } }).then((t) => t.id)
  ids.expire = await technicien('Expiré', [{ libelle: 'Travail en hauteur', dateExpiration: PASSE }])
  // Renouvelée : l'ancienne est expirée, la nouvelle valable
  ids.valide = await technicien('Valide', [
    { libelle: 'travail en HAUTEUR', dateExpiration: PASSE },
    { libelle: 'Travail en hauteur', dateExpiration: FUTUR },
  ])
  ids.sansDate = await technicien('Sans date', [{ libelle: 'Travail en hauteur', dateExpiration: null }])
  ids.sans = await technicien('Sans habilitation', [])
  ids.sousTraitant = await technicien('Sous-traitant', [], TypeIntervenant.SOUS_TRAITANT)
  ids.bientot = await technicien('Bientôt', [{ libelle: 'Travail en hauteur', dateExpiration: new Date('2098-06-30T00:00:00Z') }])
})

afterAll(async () => {
  await prisma.reglage.deleteMany({ where: { cle: CLE } })
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.intervenant.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

let n = 0
const intervention = (extra: object = {}) => ({
  numero: `INT-HAB-${++n}`,
  categorie: 'Couverture',
  clientId: ids.client,
  adresse: '1 rue',
  heuresPrevues: 2,
  ...extra,
})
const chantier = (extra: object = {}) => ({
  numero: `CHT-HAB-${++n}`,
  adresse: '1 rue',
  clientId: ids.client,
  categorie: 'Couverture',
  type: 'Petit chantier',
  heuresPrevues: 40,
  ...extra,
})

describe('habilitations exigées : calcul', () => {
  it('absente, expirée, valable (sans accents ni majuscules, renouvellement, sans date d’expiration)', () => {
    const h = [
      { libelle: 'Électrique', dateExpiration: '2026-01-01' },
      { libelle: 'CACES', dateExpiration: null },
    ]
    expect(manquesHabilitation(['electrique', 'Caces', 'Cordiste'], h, '2026-06-01')).toEqual([
      { libelle: 'electrique', motif: 'expiree', dateExpiration: '2026-01-01' },
      { libelle: 'Cordiste', motif: 'absente', dateExpiration: null },
    ])
    expect(manquesHabilitation(['Électrique'], h, '2026-01-01')).toEqual([])
    expect(messageManques('Jean', manquesHabilitation(['Électrique'], h, '2026-06-01'))).toBe('Jean : habilitation « Électrique » expirée le 01/01/2026')
  })
})

describe('habilitations exigées : réglage et affectation', () => {
  it('par défaut rien n’est exigé : l’existant ne change pas', async () => {
    expect((await charge.get('/api/intervenants/habilitations-exigees').expect(200)).body.data).toEqual({ categories: {}, sousTraitants: false })
    const i = (await direction.post('/api/interventions').send(intervention({ technicienId: ids.expire })).expect(201)).body.data
    ids.ancienne = i.id
    await direction.post('/api/chantiers').send(chantier({ technicienId: ids.expire })).expect(201)
  })

  it('seules la Direction et l’Admin règlent les habilitations exigées', async () => {
    const url = '/api/intervenants/habilitations-exigees'
    await charge.put(url).send({ categories: { Couverture: ['Travail en hauteur'] }, sousTraitants: false }).expect(403)
    await direction.put(url).send({ categories: { Inconnue: ['X'] }, sousTraitants: false }).expect(400)
    const r = (await direction.put(url).send({ categories: { Couverture: ['Travail en hauteur', 'travail en hauteur'], Plomberie: [] }, sousTraitants: false }).expect(200)).body.data
    expect(r).toEqual({ categories: { Couverture: ['Travail en hauteur'] }, sousTraitants: false })
    expect(await prisma.auditLog.count({ where: { entite: 'reglage', entiteId: CLE } })).toBeGreaterThan(0)
  })

  it('intervention : technicien à l’habilitation expirée refusé avec un message clair', async () => {
    const r = await conducteur.post('/api/interventions').send(intervention({ technicienId: ids.expire })).expect(400)
    expect(r.body.error.message).toContain('Affectation refusée')
    expect(r.body.error.message).toContain('Expiré : habilitation « Travail en hauteur » expirée le 31/01/2020')
    expect(r.body.error.details.habilitations).toMatchObject([{ intervenantId: ids.expire, responsable: true }])
    // Dans l'équipe aussi, et sans habilitation du tout
    const e = await conducteur.post('/api/interventions').send(intervention({ technicienId: ids.valide, equipeIds: [ids.sans] })).expect(400)
    expect(e.body.error.message).toContain('Sans habilitation : habilitation « Travail en hauteur » absente de sa fiche')
    expect(e.body.error.details.habilitations).toMatchObject([{ intervenantId: ids.sans, responsable: false }])
    expect(await prisma.intervention.count({ where: { numero: { startsWith: 'INT-HAB' } } })).toBe(1)
  })

  it('intervention : habilitation valable, sans date d’expiration, sous-traitant ou autre catégorie : acceptée', async () => {
    await conducteur.post('/api/interventions').send(intervention({ technicienId: ids.valide, equipeIds: [ids.sansDate, ids.sousTraitant] })).expect(201)
    await conducteur.post('/api/interventions').send(intervention({ categorie: 'Plomberie', technicienId: ids.expire })).expect(201)
  })

  it('l’habilitation doit valoir à la date du passage', async () => {
    await conducteur.post('/api/interventions').send(intervention({ technicienId: ids.bientot, datePassage: '2098-06-30' })).expect(201)
    await conducteur.post('/api/interventions').send(intervention({ technicienId: ids.bientot, datePassage: '2098-07-01' })).expect(400)
  })

  it('modification : refus à l’arrivée d’une personne, pas pour ce qui était déjà affecté', async () => {
    // Intervention affectée avant le réglage : on peut toujours la modifier
    await conducteur.patch(`/api/interventions/${ids.ancienne}`).send({ descriptif: 'Précision', technicienId: ids.expire }).expect(200)
    // Mais pas y ajouter quelqu'un dont l'habilitation est expirée
    await conducteur.patch(`/api/interventions/${ids.ancienne}`).send({ equipeIds: [ids.sans] }).expect(400)
    await conducteur.patch(`/api/interventions/${ids.ancienne}`).send({ technicienId: ids.valide, equipeIds: [ids.expire] }).expect(200)
    // Nouvelle date : toute l'équipe est contrôlée
    await conducteur.patch(`/api/interventions/${ids.ancienne}`).send({ datePassage: '2099-01-01' }).expect(400)
    const i = (await conducteur.patch(`/api/interventions/${ids.ancienne}`).send({ equipeIds: [], datePassage: '2099-01-01' }).expect(200)).body.data
    expect(i).toMatchObject({ technicienId: ids.valide, equipeIds: [] })
  })

  it('chantier : équipe à l’habilitation expirée refusée à la création et en modification', async () => {
    const r = await charge.post('/api/chantiers').send(chantier({ technicienId: ids.valide, equipeIds: [ids.expire] })).expect(400)
    expect(r.body.error.message).toContain('Expiré : habilitation « Travail en hauteur » expirée le 31/01/2020')
    const c = (await charge.post('/api/chantiers').send(chantier({ technicienId: ids.valide, equipeIds: [ids.sansDate] })).expect(201)).body.data
    await charge.patch(`/api/chantiers/${c.id}`).send({ equipeIds: [ids.sansDate, ids.expire] }).expect(400)
    // Fin de chantier après l'expiration : refus
    await charge.patch(`/api/chantiers/${c.id}`).send({ equipeIds: [ids.bientot], dateDebut: '2098-06-01', dateFin: '2098-07-15' }).expect(400)
    await charge.patch(`/api/chantiers/${c.id}`).send({ equipeIds: [ids.bientot], dateDebut: '2098-06-01', dateFin: '2098-06-30' }).expect(200)
  })

  it('contrôle avant enregistrement pour les formulaires', async () => {
    const r = (await charge.post('/api/intervenants/controle-habilitations').send({ categorie: 'Couverture', date: null, ids: [ids.expire, ids.valide, ids.sans] }).expect(200)).body.data
    expect(r.refus.map((x: { nom: string }) => x.nom).sort()).toEqual(['Expiré', 'Sans habilitation'])
    const p = (await charge.post('/api/intervenants/controle-habilitations').send({ categorie: 'Plomberie', ids: [ids.expire] }).expect(200)).body.data
    expect(p.refus).toEqual([])
  })

  it('sous-traitants contrôlés si la Direction le demande', async () => {
    await direction.put('/api/intervenants/habilitations-exigees').send({ categories: { Couverture: ['Travail en hauteur'] }, sousTraitants: true }).expect(200)
    await conducteur.post('/api/interventions').send(intervention({ technicienId: ids.sousTraitant })).expect(400)
  })
})
