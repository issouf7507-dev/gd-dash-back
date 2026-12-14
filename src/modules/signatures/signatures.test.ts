// Signatures des mails : la sienne, sinon le modèle de l'entreprise ; la Direction gère celles des autres et le modèle.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const EMAILS = ['dir-signature@test.local', 'adv-signature@test.local']
let direction: ReturnType<typeof request.agent>
let adv: ReturnType<typeof request.agent>

async function nettoyer() {
  await prisma.reglage.deleteMany({ where: { cle: 'mails.signatureDefaut' } })
  await prisma.utilisateur.deleteMany({ where: { email: { in: EMAILS } } })
}

beforeAll(async () => {
  await nettoyer()
  const passwordHash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Diane', nom: 'Martin', email: EMAILS[0], role: Role.DIRECTION, passwordHash } })
  await prisma.utilisateur.create({ data: { prenom: 'Awa', nom: 'Koné', email: EMAILS[1], role: Role.ADCI, passwordHash } })
  direction = request.agent(app)
  await direction.post('/api/auth/login').send({ email: EMAILS[0], password: PASSWORD }).expect(200)
  adv = request.agent(app)
  await adv.post('/api/auth/login').send({ email: EMAILS[1], password: PASSWORD }).expect(200)
})
afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('signatures des mails', () => {
  it('modèle de l’entreprise par défaut, puis sa propre signature, puis retour au modèle', async () => {
    const r = (await adv.get('/api/signatures').expect(200)).body.data
    expect(r).toMatchObject({ maSignature: null, signature: 'Cordialement,\nAwa Koné\nG.D. Couverture', peutGerer: false })
    expect(r.utilisateurs).toBeUndefined()

    await adv.put('/api/signatures/moi').send({ signature: 'Bien à vous,\r\nAwa — ADV\r\n01 23 45 67 89\r\n\r\n' }).expect(200)
    expect((await adv.get('/api/signatures').expect(200)).body.data).toMatchObject({ maSignature: 'Bien à vous,\nAwa — ADV\n01 23 45 67 89', signature: 'Bien à vous,\nAwa — ADV\n01 23 45 67 89' })

    await adv.put('/api/signatures/moi').send({ signature: '   ' }).expect(200)
    expect((await adv.get('/api/signatures').expect(200)).body.data.maSignature).toBeNull()
    await adv.put('/api/signatures/moi').send({ signature: 'x'.repeat(2001) }).expect(400)
  })

  it('Direction : modèle de l’entreprise et signatures des autres ; refusé à l’ADV', async () => {
    await adv.put('/api/signatures/modele').send({ signature: 'Pirate' }).expect(403)
    await direction.put('/api/signatures/modele').send({ signature: 'Cordialement,\n{prenom} {nom} · {fonction}\nG.D. Couverture · {email}' }).expect(200)
    expect((await adv.get('/api/signatures').expect(200)).body.data.signature).toBe(`Cordialement,\nAwa Koné · ADV\nG.D. Couverture · ${EMAILS[1]}`)

    const liste = (await direction.get('/api/signatures').expect(200)).body.data
    expect(liste.peutGerer).toBe(true)
    const awa = liste.utilisateurs.find((u: { email: string }) => u.email === EMAILS[1])
    expect(awa).toMatchObject({ role: 'ADV', signatureMail: null })

    await adv.put(`/api/signatures/utilisateurs/${awa.id}`).send({ signature: 'non' }).expect(403)
    await direction.put(`/api/signatures/utilisateurs/${awa.id}`).send({ signature: 'Awa Koné\nAdministration des ventes' }).expect(200)
    expect((await adv.get('/api/signatures').expect(200)).body.data.signature).toBe('Awa Koné\nAdministration des ventes')
    await direction.put('/api/signatures/utilisateurs/inconnu').send({ signature: 'x' }).expect(404)

    // Modèle vidé : celui d'origine revient
    await direction.put('/api/signatures/modele').send({ signature: null }).expect(200)
    expect((await direction.get('/api/signatures').expect(200)).body.data.modele).toBe('Cordialement,\n{prenom} {nom}\nG.D. Couverture')
  })
})
