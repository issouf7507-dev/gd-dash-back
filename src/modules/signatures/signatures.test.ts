// Signatures des mails : la sienne, sinon le modèle de l'entreprise ; la Direction gère celles des autres et le modèle.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { htmlVersTexte, lireTelephone, modeleSignatureHtml } from '@gd/shared/signatures'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { env } from '../../config/env.ts'
import { Role } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { composerMail } from '../demandes-mail/composer.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const EMAILS = ['dir-signature@test.local', 'adv-signature@test.local']
let direction: ReturnType<typeof request.agent>
let adv: ReturnType<typeof request.agent>

async function nettoyer() {
  await prisma.reglage.deleteMany({ where: { cle: 'mails.signatureDefaut' } })
  await prisma.mailEnvoye.deleteMany({ where: { objet: 'Test signature HTML' } })
  await prisma.auditLog.deleteMany({ where: { user: { email: { in: EMAILS } } } })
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
    await adv.put('/api/signatures/moi').send({ signature: 'x'.repeat(20_001) }).expect(400)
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

describe('signatures HTML (logo, trait bleu)', () => {
  const LOGO = 'https://gestion.holding-gkf.com/mail/logo-gd-couverture.png'

  it('modèle HTML complété (valeurs échappées, téléphone) ; HTML nettoyé ; téléphone validé', async () => {
    await direction.put('/api/signatures/modele').send({ signature: modeleSignatureHtml(LOGO) }).expect(200)
    await adv.put('/api/signatures/moi').send({ signature: null, telephone: '06 12 34 56 78' }).expect(200)
    const r = (await adv.get('/api/signatures').expect(200)).body.data
    expect(r.monTelephone).toBe('06 12 34 56 78')
    expect(r.signature).toContain(`<img src="${LOGO}"`)
    expect(r.signature).toContain('border-left:3px solid #24A7DF')
    expect(r.signature).toContain('Awa Koné')
    expect(r.signature).toContain('href="tel:06 12 34 56 78"')
    expect(htmlVersTexte(r.signature)).toContain('Tél. : 06 12 34 56 78')

    // Ni script, ni gestionnaire d'événement, ni lien javascript:
    await adv
      .put('/api/signatures/moi')
      .send({ signature: '<p onclick="x()">Awa<script>alert(1)</script> <a href="javascript:alert(2)">site</a> <b>ADV</b></p>' })
      .expect(200)
    const propre = (await adv.get('/api/signatures').expect(200)).body.data.maSignature
    expect(propre).toBe('<p>Awa <a>site</a> <b>ADV</b></p>')
    await adv.put('/api/signatures/moi').send({ signature: null, telephone: 'appelez-moi' }).expect(400)
  })

  it('convertit les signatures texte au modèle HTML en reprenant le téléphone ; refusé sans modèle HTML', async () => {
    expect(lireTelephone('Awa Koné\nTél : +33 (0)6.98.76.54.32')).toBe('06 98 76 54 32')
    const awa = await prisma.utilisateur.update({ where: { email: EMAILS[1] }, data: { signatureMail: 'Awa Koné\nADV\n01.23.45.67.89', telephone: null } })
    await adv.post('/api/signatures/convertir').expect(403)
    const c = (await direction.post('/api/signatures/convertir').expect(200)).body.data
    expect(c.convertis).toBeGreaterThanOrEqual(1)
    expect(await prisma.utilisateur.findUnique({ where: { id: awa.id }, select: { signatureMail: true, telephone: true } })).toEqual({ signatureMail: null, telephone: '01 23 45 67 89' })

    await direction.put('/api/signatures/modele').send({ signature: null }).expect(200)
    await direction.post('/api/signatures/convertir').expect(400)
  })

  it('mail envoyé : message, signature HTML et citation ; version texte gardée dans l’historique', async () => {
    const m = composerMail({ corps: 'Bonjour,\n<merci>', signature: { html: '<b>Awa</b>', texte: 'Awa' }, citation: '> question' })
    expect(m.texte).toBe('Bonjour,\n<merci>\n\nAwa\n\n\n> question')
    expect(m.html).toContain('Bonjour,<br>&lt;merci&gt;')
    expect(m.html).toContain('<b>Awa</b>')
    expect(m.html).toContain('&gt; question')

    await direction.put('/api/signatures/modele').send({ signature: modeleSignatureHtml(LOGO) }).expect(200)
    const dossier = await mkdtemp(path.join(tmpdir(), 'gd-signature-'))
    const avant = { ENVOI_MAIL: env.ENVOI_MAIL, ENVOI_MAIL_DOSSIER: env.ENVOI_MAIL_DOSSIER }
    Object.assign(env, { ENVOI_MAIL: 'dossier', ENVOI_MAIL_DOSSIER: dossier })
    try {
      const r = await direction
        .post('/api/demandes-devis/envoyer')
        .send({ a: ['client@exemple.test'], objet: 'Test signature HTML', corps: 'Bonjour,\nVoici notre devis.', signature: true })
        .expect(200)
      expect(r.body.data.corps).toMatch(/^Bonjour,\nVoici notre devis\.\n\nCordialement,\nDiane Martin/)
      const [fichier] = await readdir(dossier)
      const brut = await readFile(path.join(dossier, fichier), 'utf8')
      expect(brut).toContain('multipart/alternative')
      const html = Buffer.from(brut.split('Content-Type: text/html; charset=UTF-8')[1].split('\r\n\r\n')[1].split('--')[0].replace(/\s/g, ''), 'base64').toString('utf8')
      expect(html).toContain(`<img src="${LOGO}"`)
      expect(html).toContain('Voici notre devis.')
    } finally {
      Object.assign(env, avant)
      await rm(dossier, { recursive: true, force: true })
    }
  })
})
