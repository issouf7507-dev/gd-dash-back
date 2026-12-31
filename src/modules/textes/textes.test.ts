// Bibliothèque des textes types : reprise de Solutions BTP (HTML converti en texte simple), lecture par les chiffreurs.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
type Agent = ReturnType<typeof request.agent>
const agents = {} as Record<'admin' | 'adci', Agent>
const EMAILS = ['tx-admin@test.local', 'tx-adci@test.local']

const nettoyer = async () => {
  await prisma.texteModele.deleteMany()
  await prisma.auditLog.deleteMany({ where: { user: { email: { in: EMAILS } } } })
  await prisma.utilisateur.deleteMany({ where: { email: { in: EMAILS } } })
}
beforeAll(async () => {
  await nettoyer()
  const base = { prenom: 'Test', nom: 'TEXTES', passwordHash: await hashPassword(PASSWORD) }
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[0], role: Role.ADMIN } })
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[1], role: Role.ADCI } })
  for (const [i, nom] of (['admin', 'adci'] as const).entries()) {
    agents[nom] = request.agent(app)
    await agents[nom].post('/api/auth/login').send({ email: EMAILS[i], password: PASSWORD }).expect(200)
  }
})
afterAll(nettoyer)

const FICHIER = [
  ['Code', 'Désignation', 'Contenu'],
  ['><', '', ''],
  ['CHAUD001', 'NOTA ARRET CHAUDIERE', '<p><span style="font-size: 8pt;">Nota :&nbsp;arrêt de la chaudière</span><br/>pendant l’intervention</p>'],
  ['VIDE', 'NOTA VIDE', '<p></p>'],
  ['chaud001', 'Doublon', '<p>x</p>'],
]
const importer = async (f: string[][], simulation = false) =>
  (await agents.admin.post(`/api/reprise/textes${simulation ? '?simulation=1' : ''}`).set('Content-Type', 'application/octet-stream').send(classeur(f)).expect(200)).body.data

describe('Bibliothèque des textes', () => {
  it('reconnaît le fichier, reprend le texte sans la mise en forme, puis met à jour', async () => {
    expect((await agents.admin.post('/api/reprise/detecter').set('Content-Type', 'application/octet-stream').send(classeur(FICHIER)).expect(200)).body.data.type).toBe('textes')
    expect(await importer(FICHIER, true)).toMatchObject({ crees: 1, ignores: 2 })
    expect(await prisma.texteModele.count()).toBe(0)
    expect(await importer(FICHIER)).toMatchObject({ crees: 1, misAJour: 0 })
    const [t] = (await agents.adci.get('/api/textes').expect(200)).body.data
    expect(t).toMatchObject({ code: 'CHAUD001', designation: 'NOTA ARRET CHAUDIERE', contenu: 'Nota : arrêt de la chaudière\npendant l’intervention' })
    expect(await importer(FICHIER)).toMatchObject({ crees: 0, misAJour: 0, inchanges: 1 })
    const change = FICHIER.map((l) => (l[0] === 'CHAUD001' ? [l[0], l[1], '<p>Nouveau texte</p>'] : l))
    expect(await importer(change)).toMatchObject({ misAJour: 1 })
    expect((await prisma.texteModele.findUniqueOrThrow({ where: { code: 'CHAUD001' } })).contenu).toBe('Nouveau texte')
    // Reprise réservée à l'administration
    await agents.adci.post('/api/reprise/textes').set('Content-Type', 'application/octet-stream').send(classeur(FICHIER)).expect(403)
  })
})
