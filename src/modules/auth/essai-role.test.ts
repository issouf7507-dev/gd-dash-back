// Essai d'un autre rôle par l'Admin (staging) : pages et habilitations du rôle essayé, contrôles de l'API compris ; retour.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { env } from '../../config/env.ts'
import { Role } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const EMAILS = ['essai-admin@test.local', 'essai-adci@test.local']
const admin = request.agent(app)
const adci = request.agent(app)

const nettoyer = async () => {
  await prisma.auditLog.deleteMany({ where: { user: { email: { in: EMAILS } } } })
  await prisma.utilisateur.deleteMany({ where: { email: { in: EMAILS } } })
}
beforeAll(async () => {
  await nettoyer()
  const base = { prenom: 'Test', nom: 'ESSAI', passwordHash: await hashPassword(PASSWORD) }
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[0], role: Role.ADMIN } })
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[1], role: Role.ADCI } })
  await admin.post('/api/auth/login').send({ email: EMAILS[0], password: PASSWORD }).expect(200)
  await adci.post('/api/auth/login').send({ email: EMAILS[1], password: PASSWORD }).expect(200)
})
afterAll(async () => {
  env.ESSAI_ROLE = undefined
  await nettoyer()
})

describe('Essai d’un autre rôle', () => {
  it('applique le rôle essayé à toute l’application, puis revient à l’Admin', async () => {
    expect((await admin.get('/api/auth/me').expect(200)).body.data).toMatchObject({ role: 'Admin', essai: { disponible: true, role: null } })
    await admin.get('/api/utilisateurs').expect(200)

    const me = (await admin.put('/api/auth/essai-role').send({ role: 'ADCI', fonctions: ['assistant'] }).expect(200)).body.data
    expect(me).toMatchObject({ role: 'ADCI', fonctions: ['assistant'], essai: { disponible: true, role: 'ADCI', fonctions: ['assistant'] } })
    expect(me.droitsEffectifs).not.toContain('administration')
    // Les contrôles de l'API suivent le rôle essayé
    await admin.get('/api/utilisateurs').expect(403)
    expect((await admin.get('/api/auth/me').expect(200)).body.data.role).toBe('ADCI')
    // Le compte, lui, reste Admin
    expect((await prisma.utilisateur.findUniqueOrThrow({ where: { email: EMAILS[0] } })).role).toBe(Role.ADMIN)

    expect((await admin.delete('/api/auth/essai-role').expect(200)).body.data).toMatchObject({ role: 'Admin', essai: { role: null } })
    await admin.get('/api/utilisateurs').expect(200)
  })

  it('réservé à l’Admin, et fermé quand l’essai est désactivé (production)', async () => {
    expect((await adci.get('/api/auth/me').expect(200)).body.data.essai).toBeNull()
    await adci.put('/api/auth/essai-role').send({ role: 'Direction' }).expect(403)
    await admin.put('/api/auth/essai-role').send({ role: 'Conducteur de travaux' }).expect(200)
    env.ESSAI_ROLE = 'off'
    // Essai ignoré : l'Admin retrouve son rôle
    expect((await admin.get('/api/auth/me').expect(200)).body.data).toMatchObject({ role: 'Admin', essai: null })
    await admin.put('/api/auth/essai-role').send({ role: 'ADCI' }).expect(403)
    env.ESSAI_ROLE = undefined
    await admin.delete('/api/auth/essai-role').expect(200)
  })
})
