// Roadmap 02 « Devis : rôles et origine » (08/12/2026), sur la base gd_test :
// chargé d'affaires, origine de la demande, devis demandé à la suite d'une intervention.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { Categorie, Role, TypeClient } from '../generated/prisma/client.ts'
import { hashPassword } from '../lib/password.ts'
import { prisma } from '../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let admin: ReturnType<typeof request.agent>
const ids: Record<string, string> = {}

const nettoyer = async () => {
  await prisma.contrat.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.fournisseur.deleteMany()
  await prisma.client.deleteMany()
}

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.deleteMany()
  const hash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Ada', nom: 'ADMIN', email: 'ada@test.local', role: Role.ADMIN, passwordHash: hash } })
  ids.ca = (await prisma.utilisateur.create({ data: { prenom: 'Kassa', nom: 'GANDEGA', email: 'kg@test.local', role: Role.CHARGE_AFFAIRES, passwordHash: hash } })).id
  ids.ct = (await prisma.utilisateur.create({ data: { prenom: 'Coco', nom: 'CONDUC', email: 'ct@test.local', role: Role.CONDUCTEUR, passwordHash: hash } })).id
  admin = request.agent(app)
  await admin.post('/api/auth/login').send({ email: 'ada@test.local', password: PASSWORD }).expect(200)
  ids.client = (await prisma.client.create({ data: { nom: 'CENTURY 21', type: TypeClient.SYNDIC } })).id
  ids.intervention = (
    await prisma.intervention.create({
      data: { numero: 'INT26-R01', clientId: ids.client, adresse: '10 rue Joanes', categorie: Categorie.COUVERTURE, descriptif: '', commentaires: '' },
    })
  ).id
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

const nouveau = (numero: string, extra: Record<string, unknown> = {}) =>
  admin.post('/api/devis').send({ numero, clientId: ids.client, adresse: '10 rue Joanes', categorie: 'Couverture', ...extra })

describe('Devis : chargé d’affaires et origine', () => {
  it('création avec chargé d’affaires et origine, relus tels quels', async () => {
    const r = await nouveau('DR26-0001', { chargeAffairesId: ids.ca, origine: 'Téléphone' }).expect(201)
    expect(r.body.data).toMatchObject({ chargeAffairesId: ids.ca, origine: 'Téléphone', interventionOrigineId: null })
  })

  it('PATCH du chargé d’affaires seul : l’origine est gardée ; null le retire', async () => {
    const d = (await nouveau('DR26-0002', { origine: 'Visite commerciale' }).expect(201)).body.data
    const r = await admin.patch(`/api/devis/${d.id}`).send({ chargeAffairesId: ids.ca }).expect(200)
    expect(r.body.data).toMatchObject({ chargeAffairesId: ids.ca, origine: 'Visite commerciale' })
    const retire = await admin.patch(`/api/devis/${d.id}`).send({ chargeAffairesId: null }).expect(200)
    expect(retire.body.data.chargeAffairesId).toBeNull()
  })

  it('devis demandé depuis une intervention : origine « Suite à intervention » par défaut', async () => {
    const r = await nouveau('DR26-0003', { interventionOrigineId: ids.intervention }).expect(201)
    expect(r.body.data).toMatchObject({ origine: 'Suite à intervention', interventionOrigineId: ids.intervention })
  })

  it('le chargé d’affaires est prévenu, avec le n° de l’intervention d’origine', async () => {
    await prisma.notification.deleteMany()
    const d = (await nouveau('DR26-0007', { interventionOrigineId: ids.intervention, chargeAffairesId: ids.ca }).expect(201)).body.data
    const n = await prisma.notification.findMany({ where: { utilisateurId: ids.ca } })
    expect(n).toHaveLength(1)
    expect(n[0]).toMatchObject({ type: 'devis-confie', titre: 'Devis DR26-0007 : vous êtes chargé d’affaires', lien: `/devis/${d.id}` })
    expect(n[0]!.texte).toContain('INT26-R01')
    // Un PATCH qui ne change pas le chargé d'affaires ne renvoie rien
    await admin.patch(`/api/devis/${d.id}`).send({ commentaires: 'vu' }).expect(200)
    expect(await prisma.notification.count({ where: { utilisateurId: ids.ca } })).toBe(1)
  })

  it('le conducteur de travaux est prévenu à sa désignation (création et modification), une seule fois', async () => {
    await prisma.notification.deleteMany()
    const d = (await nouveau('DR26-0008', { conducteurId: ids.ct }).expect(201)).body.data
    expect(await prisma.notification.findMany({ where: { utilisateurId: ids.ct } })).toMatchObject([{ titre: 'Devis DR26-0008 : vous êtes conducteur de travaux' }])
    await admin.patch(`/api/devis/${d.id}`).send({ conducteurId: ids.ct, commentaires: 'x' }).expect(200)
    expect(await prisma.notification.count({ where: { utilisateurId: ids.ct } })).toBe(1)
    // Désigné chargé d'affaires après coup sur un autre devis : prévenu en modification
    const autre = (await nouveau('DR26-0009').expect(201)).body.data
    await admin.patch(`/api/devis/${autre.id}`).send({ conducteurId: ids.ct, chargeAffairesId: ids.ca }).expect(200)
    expect(await prisma.notification.count({ where: { utilisateurId: ids.ct } })).toBe(2)
    expect(await prisma.notification.count({ where: { utilisateurId: ids.ca } })).toBe(1)
  })

  it('plage horaire du passage : enregistrée, contrôlée, et retirée avec la date', async () => {
    const d = (await nouveau('DR26-0010', { datePassage: '2026-12-14', heureDebut: '08:00', heureFin: '10:30' }).expect(201)).body.data
    expect(d).toMatchObject({ datePassage: '2026-12-14', heureDebut: '08:00', heureFin: '10:30' })
    await nouveau('DR26-0011', { datePassage: '2026-12-14', heureDebut: '10:00', heureFin: '09:00' }).expect(400)
    await nouveau('DR26-0012', { datePassage: '2026-12-14', heureDebut: '25:00' }).expect(400)
    await admin.patch(`/api/devis/${d.id}`).send({ heureFin: '07:00' }).expect(400)
    const sans = await admin.patch(`/api/devis/${d.id}`).send({ datePassage: null }).expect(200)
    expect(sans.body.data).toMatchObject({ datePassage: null, heureDebut: null, heureFin: null })
  })

  it('Suivi : les personnes choisies sont prévenues, l’auteur compris s’il se choisit', async () => {
    await prisma.notification.deleteMany()
    const moi = await prisma.utilisateur.findUniqueOrThrow({ where: { email: 'ada@test.local' } })
    const d = (await nouveau('DR26-0013', { notifier: [moi.id, ids.ca], messageNotification: 'À regarder' }).expect(201)).body.data
    const n = await prisma.notification.findMany({ where: { type: 'devis-suivi' }, orderBy: { utilisateurId: 'asc' } })
    expect(n.map((x) => x.utilisateurId).sort()).toEqual([moi.id, ids.ca].sort())
    expect(n[0]).toMatchObject({ titre: 'Nouveau devis DR26-0013', texte: 'À regarder', lien: `/devis/${d.id}` })
    await admin.patch(`/api/devis/${d.id}`).send({ notifier: [ids.ct] }).expect(200)
    // Technicien et adresse libre : mail seulement (pas de compte), acceptés ; adresse invalide refusée
    const tech = await prisma.intervenant.create({ data: { nom: 'TECH SUIVI', email: 'tech@suivi.test', specialites: [] } })
    await admin.patch(`/api/devis/${d.id}`).send({ notifierIntervenants: [tech.id], notifierEmails: ['Client@Exemple.test'] }).expect(200)
    await admin.patch(`/api/devis/${d.id}`).send({ notifierEmails: ['pas-un-mail'] }).expect(400)
    await prisma.intervenant.delete({ where: { id: tech.id } })
    expect(await prisma.notification.findFirst({ where: { utilisateurId: ids.ct, type: 'devis-suivi' } })).toMatchObject({ titre: 'Devis DR26-0013 mis à jour' })
  })

  it('origine inconnue ou responsable inexistant : refusé', async () => {
    await nouveau('DR26-0004', { origine: 'Pigeon voyageur' }).expect(400)
    const r = await nouveau('DR26-0005', { chargeAffairesId: 'inexistant' }).expect(400)
    expect(r.body.error.message).toMatch(/introuvable/)
  })

  it('supprimer l’intervention d’origine garde le devis', async () => {
    const interv = await prisma.intervention.create({
      data: { numero: 'INT26-R02', clientId: ids.client, adresse: 'x', categorie: Categorie.COUVERTURE, descriptif: '', commentaires: '' },
    })
    const d = (await nouveau('DR26-0006', { interventionOrigineId: interv.id }).expect(201)).body.data
    await prisma.intervention.delete({ where: { id: interv.id } })
    const apres = await prisma.devis.findUniqueOrThrow({ where: { id: d.id } })
    expect(apres).toMatchObject({ interventionOrigineId: null, origine: 'SUITE_INTERVENTION' })
  })
})
