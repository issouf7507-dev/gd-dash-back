// L'ADCI importe les fichiers de l'ancien logiciel : devis, interventions, chantiers, factures, contrats, clients, fournisseurs.
// Un Conducteur de travaux n'importe pas les chantiers. Fichier vide en simulation : rien n'est écrit, seul le droit compte.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { Role } from '../generated/prisma/client.ts'
import { hashPassword } from '../lib/password.ts'
import { prisma } from '../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const agents: Partial<Record<'adci' | 'conducteur', ReturnType<typeof request.agent>>> = {}

beforeAll(async () => {
  await prisma.utilisateur.deleteMany()
  const hash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Adèle', nom: 'ADCI', email: 'adci@test.local', role: Role.ADCI, passwordHash: hash } })
  await prisma.utilisateur.create({ data: { prenom: 'Côme', nom: 'COND', email: 'cond@test.local', role: Role.CONDUCTEUR, passwordHash: hash } })
  for (const [k, email] of [['adci', 'adci@test.local'], ['conducteur', 'cond@test.local']] as const) {
    agents[k] = request.agent(app)
    await agents[k].post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)
  }
})
afterAll(() => prisma.$disconnect())

const IMPORTS = ['devis', 'interventions', 'chantiers', 'factures', 'contrats', 'clients', 'fournisseurs']

describe('Droits d’import', () => {
  it.each(IMPORTS)('l’ADCI peut importer : %s', async (quoi) => {
    const r = await agents.adci!.post(`/api/${quoi}/import?simulation=1`).set('content-type', 'application/octet-stream').send(Buffer.alloc(0))
    expect(r.status).not.toBe(403)
    expect(r.status).not.toBe(401)
  })

  it('un conducteur de travaux n’importe pas les chantiers', async () => {
    await agents.conducteur!.post('/api/chantiers/import?simulation=1').set('content-type', 'application/octet-stream').send(Buffer.alloc(0)).expect(403)
  })
})
