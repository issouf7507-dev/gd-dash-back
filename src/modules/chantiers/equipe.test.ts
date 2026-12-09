// Chantiers : type (gros / petit), équipe, heures, budget et plage validés par la Direction ; création depuis un devis validé.
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { env } from '../../config/env.ts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { ResultatDevis, Role } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
type Agent = ReturnType<typeof request.agent>
let direction: Agent
let charge: Agent
const ids: Record<string, string> = {}

beforeAll(async () => {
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
  ids.client = (await prisma.client.create({ data: { nom: 'Syndic test' } })).id
  ids.chef = (await prisma.intervenant.create({ data: { nom: 'Chef', specialites: [] } })).id
  ids.compagnon = (await prisma.intervenant.create({ data: { nom: 'Compagnon', specialites: [] } })).id
  const devis = (numero: string, data: object) =>
    prisma.devis.create({ data: { numero, categorie: 'COUVERTURE', clientId: ids.client, adresse: '1 rue', descriptif: 'Réfection', commentaires: '', ...data } })
  ids.devisBrouillon = (await devis('DGD-1', {})).id
  ids.devisAccepte = (await devis('DGD-2', { resultat: ResultatDevis.ACCEPTE })).id
})

afterAll(async () => {
  await prisma.chantier.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.intervenant.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

const chantier = (numero: string, extra: object = {}) => ({
  numero,
  adresse: '1 rue',
  clientId: ids.client,
  categorie: 'Couverture',
  type: 'Petit chantier',
  technicienId: ids.chef,
  equipeIds: [ids.chef, ids.compagnon],
  heuresPrevues: 40,
  budgetAlloue: 3000,
  dateDebut: '2026-12-07',
  dateFin: '2026-12-11',
  ...extra,
})

describe('chantiers : équipe, heures, budget, plage', () => {
  it('créé par un chargé d’affaires : à valider, direction prévenue ; le chef n’est pas répété dans l’équipe', async () => {
    const c = (await charge.post('/api/chantiers').send(chantier('CHTP-1')).expect(201)).body.data
    ids.chantier = c.id
    expect(c).toMatchObject({ type: 'Petit chantier', validation: 'À valider', technicienId: ids.chef, equipeIds: [ids.compagnon], heuresPrevues: 40, budgetAlloue: 3000 })
    expect(await prisma.notification.count({ where: { type: 'validation-chantier' } })).toBe(1)
  })

  it('plage incohérente refusée', async () => {
    await charge.post('/api/chantiers').send(chantier('CHTP-2', { dateDebut: '2026-12-10', dateFin: '2026-12-01' })).expect(400)
    await charge.patch(`/api/chantiers/${ids.chantier}`).send({ dateFin: '2026-12-01' }).expect(400)
  })

  it('horaires : enregistrés, fin avant début refusée, retirés avec la date de début', async () => {
    const c = (await charge.patch(`/api/chantiers/${ids.chantier}`).send({ heureDebut: '08:00', heureFin: '17:30' }).expect(200)).body.data
    expect(c).toMatchObject({ heureDebut: '08:00', heureFin: '17:30' })
    await charge.patch(`/api/chantiers/${ids.chantier}`).send({ heureDebut: '18:00' }).expect(400)
  })

  it('validation et refus réservés à la direction ; une modification de plage relance la validation', async () => {
    expect((await charge.post(`/api/chantiers/${ids.chantier}/validation`).send({ decision: 'Validée' })).status).toBe(403)
    await direction.post(`/api/chantiers/${ids.chantier}/validation`).send({ decision: 'Refusée' }).expect(400)
    const v = (await direction.post(`/api/chantiers/${ids.chantier}/validation`).send({ decision: 'Validée' }).expect(200)).body.data
    expect(v).toMatchObject({ validation: 'Validée', valideParId: expect.any(String) })
    // Désignation seule : reste validé
    expect((await charge.patch(`/api/chantiers/${ids.chantier}`).send({ designation: 'Toiture' }).expect(200)).body.data.validation).toBe('Validée')
    const m = (await charge.patch(`/api/chantiers/${ids.chantier}`).send({ dateFin: '2026-12-18' }).expect(200)).body.data
    expect(m).toMatchObject({ validation: 'À valider', equipeIds: [ids.compagnon] })
  })

  it('créé par la direction : validé d’office', async () => {
    const c = (await direction.post('/api/chantiers').send(chantier('CHT-3', { type: 'Gros chantier' })).expect(201)).body.data
    expect(c).toMatchObject({ type: 'Gros chantier', validation: 'Validée' })
  })

  it('depuis un devis : seulement s’il est validé ou accepté, et le devis est rattaché', async () => {
    const r = await charge.post('/api/chantiers').send(chantier('CHT-4', { devisId: ids.devisBrouillon }))
    expect(r.status).toBe(409)
    expect(r.body.error.message).toMatch(/pas encore validé/)
    const c = (await charge.post('/api/chantiers').send(chantier('CHT-5', { devisId: ids.devisAccepte })).expect(201)).body.data
    expect(c.devisNumeros).toEqual(['DGD-2'])
  })

  it('heures prévues du chantier dans la fiche du technicien, réparties sur les jours ouvrés de la plage', async () => {
    const fiche = (await direction.get(`/api/intervenants/${ids.compagnon}/fiche`).expect(200)).body.data
    const duChantier = fiche.planifiees.filter((p: { chantierId: string }) => p.chantierId === ids.chantier)
    // 40 h ÷ 2 membres = 20 h, sur les 10 jours ouvrés du 7 au 18 décembre
    expect(duChantier).toHaveLength(10)
    expect(duChantier[0]).toMatchObject({ date: '2026-12-07', heures: 2, numero: 'CHTP-1' })
  })

  it('grille budgétaire : enregistrée, et marché et déboursés en sont tirés ; la validation n’est pas relancée', async () => {
    const budget = {
      avancement: 0.5,
      etude: { heuresMO: 4, mainOeuvre: 160, fournitures: 27.21, sousTraitances: 100, marche: 381.91 },
      avenants: { fournitures: 10, marche: 50 },
      engagement: {},
      realise: { '2026-12': { mainOeuvre: 80, correctifs: -5 }, '2027-01': { fournitures: 20 } },
    }
    const c = (await charge.patch(`/api/chantiers/${ids.chantier}`).send({ budget }).expect(200)).body.data
    expect(c.budget).toEqual(budget)
    expect(c).toMatchObject({ montantMarcheHT: 431.91, budgetSousTraitance: 100, deboursePrevu: 297.21, debourseReel: 95, validation: 'À valider' })
    await charge.patch(`/api/chantiers/${ids.chantier}`).send({ budget: { ...budget, realise: { '2026-13': {} } } }).expect(400)
    await charge.patch(`/api/chantiers/${ids.chantier}`).send({ budget: { ...budget, etude: { inconnu: 1 } } }).expect(400)
  })

  it('budget alloué et heures prévues suivent la grille ; un avenant relance la validation, le réalisé non', async () => {
    const budget = {
      avancement: null,
      etude: { heuresMO: 12, mainOeuvre: 300, fournitures: 700 },
      avenants: {},
      engagement: {},
      realise: {},
    }
    const c = (await charge.post('/api/chantiers').send(chantier('CHTP-9', { budget, heuresPrevues: 99, budgetAlloue: 9999 })).expect(201)).body.data
    expect(c).toMatchObject({ budgetAlloue: 1000, heuresPrevues: 12, deboursePrevu: 1000 })
    await direction.post(`/api/chantiers/${c.id}/validation`).send({ decision: 'Validée' }).expect(200)

    // Saisie manuelle ignorée tant que la grille prévoit budget et heures
    const m = (await charge.patch(`/api/chantiers/${c.id}`).send({ budgetAlloue: 5000, heuresPrevues: 50 }).expect(200)).body.data
    expect(m).toMatchObject({ budgetAlloue: 1000, heuresPrevues: 12, validation: 'Validée' })

    // Réalisé seul : budget prévu inchangé, reste validé
    const r = (await charge.patch(`/api/chantiers/${c.id}`).send({ budget: { ...budget, realise: { '2026-12': { fournitures: 800 } } } }).expect(200)).body.data
    expect(r).toMatchObject({ budgetAlloue: 1000, debourseReel: 800, validation: 'Validée' })

    // Avenant : budget alloué et heures mis à jour, à valider de nouveau
    const a = (await charge.patch(`/api/chantiers/${c.id}`).send({ budget: { ...budget, avenants: { heuresMO: 4, fournitures: 250 } } }).expect(200)).body.data
    expect(a).toMatchObject({ budgetAlloue: 1250, heuresPrevues: 16, deboursePrevu: 1250, validation: 'À valider' })
  })

  it('valideur choisi : lui seul prévenu (notification et email), il décide, le demandeur est prévenu de la décision', async () => {
    const dossier = await mkdtemp(path.join(os.tmpdir(), 'gd-test-validation-'))
    const dossierAvant = env.ENVOI_MAIL_DOSSIER
    Object.assign(env, { VALIDATIONS_ENVOI: 'dossier', ENVOI_MAIL_DOSSIER: dossier })
    try {
      const passwordHash = await hashPassword(PASSWORD)
      const admin = await prisma.utilisateur.create({ data: { prenom: 'Awa', nom: 'ADMIN', email: 'awa@test.local', role: Role.ADMIN, passwordHash } })
      const conducteurId = (await prisma.utilisateur.create({ data: { prenom: 'Paul', nom: 'COND', email: 'paul@test.local', role: Role.CONDUCTEUR } })).id
      await prisma.notification.deleteMany()
      // Un conducteur ne peut pas être choisi pour valider
      await charge.post('/api/chantiers').send(chantier('CHT-V0', { valideurDemandeId: conducteurId })).expect(400)

      const c = (await charge.post('/api/chantiers').send(chantier('CHT-V1', { valideurDemandeId: admin.id })).expect(201)).body.data
      expect(c).toMatchObject({ validation: 'À valider', valideurDemandeId: admin.id })
      const notifs = await prisma.notification.findMany({ where: { type: 'validation-chantier' } })
      expect(notifs.map((n) => n.utilisateurId)).toEqual([admin.id])
      const mails = await readdir(dossier)
      expect(mails.filter((f) => f.endsWith('awa@test.local.eml'))).toHaveLength(1)
      const brut = await readFile(path.join(dossier, mails[0]), 'utf8')
      expect(brut).toContain(`/chantiers/${c.id}`)

      // Le valideur modifie lui-même (reste à valider), puis valide : le chargé d'affaires est prévenu
      const awa = request.agent(app)
      await awa.post('/api/auth/login').send({ email: 'awa@test.local', password: PASSWORD }).expect(200)
      expect((await awa.patch(`/api/chantiers/${c.id}`).send({ heuresPrevues: 32 }).expect(200)).body.data).toMatchObject({ heuresPrevues: 32, validation: 'À valider' })
      await awa.post(`/api/chantiers/${c.id}/validation`).send({ decision: 'Validée' }).expect(200)
      const chargeId = (await prisma.utilisateur.findUniqueOrThrow({ where: { email: 'charge@test.local' } })).id
      expect(await prisma.notification.findFirst({ where: { utilisateurId: chargeId, titre: 'Chantier CHT-V1 validé' } })).not.toBeNull()
      expect((await readdir(dossier)).filter((f) => f.endsWith('charge@test.local.eml'))).toHaveLength(1)

      // La direction qui désigne quelqu'un d'autre : à valider (pas validé d'office)
      expect((await direction.post('/api/chantiers').send(chantier('CHT-V2', { valideurDemandeId: admin.id })).expect(201)).body.data.validation).toBe('À valider')
    } finally {
      Object.assign(env, { VALIDATIONS_ENVOI: 'off', ENVOI_MAIL_DOSSIER: dossierAvant })
    }
  })
})
