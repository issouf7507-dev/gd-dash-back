// Profils et habilitations (cahier des charges, section 7 bis), sur la base gd_test :
// fonctions cumulées, habilitations accordées ou retirées, contrôlées par l'API.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role, TypeClient } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const ids: Record<string, string> = {}
let admin: ReturnType<typeof request.agent>

const connecter = async (email: string) => {
  const a = request.agent(app)
  await a.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)
  return a
}

beforeAll(async () => {
  await prisma.exerciceGestion.deleteMany()
  await prisma.client.deleteMany({ where: { nom: { startsWith: 'HABIL ' } } })
  await prisma.auditLog.deleteMany({ where: { entite: 'habilitations' } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@habil.local' } } })
  const hash = await hashPassword(PASSWORD)
  const cree = (prenom: string, role: Role) => prisma.utilisateur.create({ data: { prenom, nom: 'TEST', email: `${prenom.toLowerCase()}@habil.local`, role, passwordHash: hash } })
  ids.admin = (await cree('Ada', Role.ADMIN)).id
  ids.direction = (await cree('Dora', Role.DIRECTION)).id
  ids.adci = (await cree('Alice', Role.ADCI)).id
  admin = await connecter('ada@habil.local')
})

afterAll(async () => {
  await prisma.exerciceGestion.deleteMany()
  await prisma.client.deleteMany({ where: { nom: { startsWith: 'HABIL ' } } })
  await prisma.$disconnect()
})

describe('profils et habilitations', () => {
  it('sans fonction : les habilitations du rôle (rien ne change pour les comptes existants)', async () => {
    const me = (await (await connecter('alice@habil.local')).get('/api/auth/me').expect(200)).body.data
    expect(me.fonctions).toEqual([])
    expect(me.droitsEffectifs).toEqual(['marges', 'couts', 'export', 'archivage', 'affectation'])
    const dora = (await admin.get(`/api/utilisateurs/${ids.direction}`).expect(200)).body.data
    expect(dora.droitsEffectifs).toContain('suppression')
    expect(dora.droitsEffectifs).not.toContain('administration')
  })

  it('fonctions cumulées et ajustements : union des fonctions, puis accordés / retirés, tracés', async () => {
    const r = await admin
      .patch(`/api/utilisateurs/${ids.adci}`)
      .send({ fonctions: ['referent-general', 'responsable-comptabilite'], droits: { accordes: ['suppression'], retires: ['export'] } })
      .expect(200)
    expect(r.body.data.fonctions).toEqual(['referent-general', 'responsable-comptabilite'])
    // référent : affectation, export ; comptabilité : finances, export, archivage ; + suppression ; − export
    expect(r.body.data.droitsEffectifs).toEqual(['finances', 'archivage', 'suppression', 'affectation'])
    const log = await prisma.auditLog.findFirst({ where: { entite: 'habilitations', entiteId: ids.adci } })
    expect(log?.userId).toBe(ids.admin)
    expect(log?.changements).toMatchObject({ avant: { fonctions: null }, apres: { fonctions: ['referent-general', 'responsable-comptabilite'] } })

    await admin.patch(`/api/utilisateurs/${ids.adci}`).send({ droits: { accordes: ['rh'], retires: ['rh'] } }).expect(400)
    await admin.patch(`/api/utilisateurs/${ids.adci}`).send({ fonctions: ['inconnue'] }).expect(400)
  })

  it('suppression définitive : habilitation contrôlée par l’API', async () => {
    const client = await prisma.client.create({ data: { nom: 'HABIL CLIENT', type: TypeClient.SYNDIC } })
    const alice = await connecter('alice@habil.local')
    // Alice a reçu « suppression » au test précédent
    await alice.delete(`/api/clients/${client.id}`).expect(200)

    const autre = await prisma.client.create({ data: { nom: 'HABIL AUTRE', type: TypeClient.SYNDIC } })
    await admin.patch(`/api/utilisateurs/${ids.direction}`).send({ droits: { accordes: [], retires: ['suppression'] } }).expect(200)
    const dora = await connecter('dora@habil.local')
    await dora.delete(`/api/clients/${autre.id}`).expect(403)
  })

  it('gestion : finances exigées, noms des salariés seulement avec l’habilitation RH', async () => {
    const dora = await connecter('dora@habil.local')
    await dora.post('/api/gestion/exercices').send({ annee: 2026 }).expect(201)
    await dora
      .patch('/api/gestion/exercices/2026')
      .send({ salaires: [{ nom: 'DUPONT Jean', type: 'Production', brut: Array(12).fill(2000), charges: Array(12).fill(900), heures: Array(12).fill(151.67) }] })
      .expect(200)

    await admin.patch(`/api/utilisateurs/${ids.direction}`).send({ droits: { accordes: [], retires: ['rh'] } }).expect(200)
    const ex = (await dora.get('/api/gestion/exercices/2026').expect(200)).body.data
    expect(ex.salaires[0]).toMatchObject({ nom: 'Salarié 1', brut: Array(12).fill(2000) })
    await dora.patch('/api/gestion/exercices/2026').send({ salaires: [] }).expect(403)

    // Alice (référent + comptabilité) : finances oui ; mais pas la page Gestion (rôle ADCI) → 403
    const alice = await connecter('alice@habil.local')
    await alice.get('/api/gestion/exercices').expect(403)
    await admin.patch(`/api/utilisateurs/${ids.adci}`).send({ pages: ['gestion', 'factures'] }).expect(200)
    await alice.get('/api/gestion/exercices').expect(200)
    await admin.patch(`/api/utilisateurs/${ids.adci}`).send({ fonctions: ['referent-general'], droits: { accordes: [], retires: [] } }).expect(200)
    await alice.get('/api/gestion/exercices').expect(403)
  })

  it('comptes et habilitations : l’Admin toujours ; un habilité ne se modifie pas lui-même', async () => {
    const dora = await connecter('dora@habil.local')
    await dora.get('/api/utilisateurs').expect(403)
    await admin.patch(`/api/utilisateurs/${ids.direction}`).send({ droits: { accordes: ['administration'], retires: [] } }).expect(200)
    await dora.get('/api/utilisateurs').expect(200)
    await dora.patch(`/api/utilisateurs/${ids.direction}`).send({ droits: { accordes: ['administration', 'rh'], retires: [] } }).expect(403)
    // L'Admin ne peut pas se retirer l'administration
    const ada = (await admin.patch(`/api/utilisateurs/${ids.admin}`).send({ droits: { accordes: [], retires: ['administration'] } }).expect(200)).body.data
    expect(ada.droitsEffectifs).toContain('administration')
  })

  it('annuaire : fonctions visibles de tous', async () => {
    const alice = await connecter('alice@habil.local')
    const a = (await alice.get('/api/utilisateurs/annuaire').expect(200)).body.data
    expect(a.find((u: { id: string }) => u.id === ids.adci).fonctions).toEqual(['referent-general'])
  })
})
