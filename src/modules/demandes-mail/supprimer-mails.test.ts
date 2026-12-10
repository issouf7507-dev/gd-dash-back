// Suppression des mails indésirables : réservée à la Direction et aux Admin,
// pièces jointes effacées, et jamais réimportés par la relève.
import { access, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role, StatutDemande } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { eml } from '../import-mail/exemples.ts'
import { sourceDossier } from '../import-mail/sources/dossier.ts'
import { dossierStockage, relever } from './service.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const EMAILS = ['direction-suppr@test.local', 'adci-suppr@test.local']
const IDS = ['pub-suppr@spam-test.fr', 'demande-suppr@syndic-test.fr', 'traite-suppr@syndic-test.fr']
const MESSAGE_IDS = IDS.map((id) => `<${id}>`)
const de = 'Expéditeur <expediteur@spam-test.fr>'
const a = 'contact@gdcouverture.fr'

const mails = () => ({
  'pub.eml': eml({ messageId: IDS[0], date: new Date('2026-12-01T10:00:00Z'), de, a, objet: 'Demande de devis : promotion exceptionnelle', texte: 'Merci de nous envoyer un devis pour la toiture du 3 rue Haute.', pdf: { nom: 'Promo.pdf', lignes: ['Promotion'] } }),
  'demande.eml': eml({ messageId: IDS[1], date: new Date('2026-12-02T10:00:00Z'), de, a, objet: 'Demande de devis fuite toiture 12 rue des Lilas', texte: 'Bonjour, merci de nous envoyer un devis pour la fuite en toiture au 12 rue des Lilas 75010 Paris.' }),
  'traite.eml': eml({ messageId: IDS[2], date: new Date('2026-12-03T10:00:00Z'), de, a, objet: 'Demande de devis ravalement 3 rue Haute', texte: 'Bonjour, merci de nous envoyer un devis pour le ravalement du 3 rue Haute 75011 Paris.' }),
})

async function relire() {
  const dossier = await mkdtemp(path.join(os.tmpdir(), 'gd-suppr-mails-'))
  for (const [nom, contenu] of Object.entries(mails())) await writeFile(path.join(dossier, nom), contenu)
  return relever(sourceDossier(dossier))
}

const nettoyer = async () => {
  await prisma.demandeMail.deleteMany({ where: { messageId: { in: MESSAGE_IDS } } })
  await prisma.mailSupprime.deleteMany({ where: { messageId: { in: MESSAGE_IDS } } })
  await prisma.utilisateur.deleteMany({ where: { email: { in: EMAILS } } })
}

describe('suppression des mails indésirables', () => {
  let direction: ReturnType<typeof request.agent>
  let adci: ReturnType<typeof request.agent>

  beforeAll(async () => {
    await nettoyer()
    await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'Test', email: EMAILS[0], role: Role.DIRECTION, passwordHash: await hashPassword(PASSWORD) } })
    await prisma.utilisateur.create({ data: { prenom: 'Adci', nom: 'Test', email: EMAILS[1], role: Role.ADCI, passwordHash: await hashPassword(PASSWORD) } })
    direction = request.agent(app)
    await direction.post('/api/auth/login').send({ email: EMAILS[0], password: PASSWORD }).expect(200)
    adci = request.agent(app)
    await adci.post('/api/auth/login').send({ email: EMAILS[1], password: PASSWORD }).expect(200)
  })
  afterAll(async () => {
    await nettoyer()
    await prisma.$disconnect()
  })

  it('supprime le mail et ses pièces jointes, garde les mails traités, et la relève ne le réimporte pas', async () => {
    await relire()
    const [pub, demande, traite] = await Promise.all(MESSAGE_IDS.map((messageId) => prisma.demandeMail.findUniqueOrThrow({ where: { messageId } })))
    const pieces = pub.pieces as { fichier: string }[]
    expect(pieces.length).toBe(1)
    await prisma.demandeMail.update({ where: { id: traite.id }, data: { statut: StatutDemande.DEVIS_CREE } })

    // Réservé à la Direction et aux Admin, même pour qui gère les mails
    await adci.post('/api/demandes-devis/supprimer').send({ ids: [pub.id] }).expect(403)
    await direction.post('/api/demandes-devis/supprimer').send({ ids: [] }).expect(400)

    const r = (await direction.post('/api/demandes-devis/supprimer').send({ ids: [pub.id, traite.id] }).expect(200)).body.data
    expect(r).toEqual({ supprimes: 1, gardes: [{ id: traite.id, objet: traite.objet }] })
    expect(await prisma.demandeMail.findUnique({ where: { id: pub.id } })).toBeNull()
    expect(await prisma.demandeMail.findUnique({ where: { id: traite.id } })).not.toBeNull()
    expect(await prisma.demandeMail.findUnique({ where: { id: demande.id } })).not.toBeNull()
    await expect(access(path.join(dossierStockage(), pieces[0].fichier))).rejects.toThrow()
    expect(await prisma.mailSupprime.findUniqueOrThrow({ where: { messageId: pub.messageId } })).toMatchObject({ objet: pub.objet })

    // Le mail est toujours dans la boîte Outlook : la relève suivante le saute
    const etat = await relire()
    expect(etat.dernierResultat).toEqual({ 'déjà traitée': 3 })
    expect(await prisma.demandeMail.findUnique({ where: { messageId: pub.messageId } })).toBeNull()
    expect((await direction.get('/api/demandes-devis').expect(200)).body.data.some((d: { id: string }) => d.id === pub.id)).toBe(false)
  })
})
