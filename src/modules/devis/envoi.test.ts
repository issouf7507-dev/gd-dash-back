// Envoi d'un devis par mail, sur la base gd_test : contrôle du PDF, envoi, passage à « Envoyé », échec et double envoi.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { env } from '../../config/env.ts'
import { Role, StatutADCI } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { dossierPiecesLignes } from './pieces-lignes.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const agent = request.agent(app)
const EMAIL = 'envoi-adci@test.local'
const NUMERO = 'TEST-ENVOI-0001'
let id: string
let mails: string

/** Petit PDF d'une page, une ligne de texte par élément */
function pdf(...lignes: string[]) {
  const flux = `BT /F1 12 Tf 50 700 Td 14 TL ${lignes.map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) Tj T*`).join(' ')} ET`
  const objets = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${Buffer.byteLength(flux, 'latin1')}>>stream\n${flux}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
  ]
  let s = '%PDF-1.4\n'
  const positions = objets.map((o, i) => {
    const p = Buffer.byteLength(s, 'latin1')
    s += `${i + 1} 0 obj${o}endobj\n`
    return p
  })
  const xref = Buffer.byteLength(s, 'latin1')
  s += `xref\n0 6\n0000000000 65535 f \n${positions.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(s, 'latin1')
}
const BON = pdf(`Devis ${NUMERO}`, 'Montant HT 1 000,00', 'Montant TTC 1 100,00')
const deposer = (f: Buffer) => agent.post(`/api/devis-envoi/${id}/pdf`).set('Content-Type', 'application/pdf').send(f)
const mail = (pdfId: string) => ({ pdfId, a: [' Client@Exemple.fr '], cc: ['copie@exemple.fr'], objet: 'Votre devis', corps: 'Bonjour,\n\nCi-joint.' })
const envoyer = (pdfId: string) => agent.post(`/api/devis-envoi/${id}`).send(mail(pdfId))

const nettoyer = async () => {
  await prisma.devis.deleteMany({ where: { numero: NUMERO } })
  await prisma.client.deleteMany({ where: { nom: 'CLIENT ENVOI' } })
  await prisma.utilisateur.deleteMany({ where: { email: EMAIL } })
}
beforeAll(async () => {
  mails = await mkdtemp(path.join(os.tmpdir(), 'gd-devis-mails-'))
  await nettoyer()
  await prisma.utilisateur.create({ data: { prenom: 'Test', nom: 'ENVOI', email: EMAIL, role: Role.ADCI, passwordHash: await hashPassword(PASSWORD) } })
  await agent.post('/api/auth/login').send({ email: EMAIL, password: PASSWORD }).expect(200)
  const client = await prisma.client.create({ data: { nom: 'CLIENT ENVOI', email: 'client@exemple.fr' } })
  const d = await prisma.devis.create({
    data: {
      numero: NUMERO,
      categorie: 'COUVERTURE',
      clientId: client.id,
      adresse: '1 rue du Test',
      descriptif: '',
      commentaires: '',
      montantHT: 1000,
      chiffrage: { create: { objet: 'Toiture', date: new Date('2027-01-04'), introduction: '', conditions: '', coefFraisGeneraux: 1, coefMarge: 1, lignes: { create: { ordre: 0, descriptif: 'Travaux', quantite: 1, debourse: 1000 } } } },
    },
  })
  id = d.id
})
afterAll(async () => {
  Object.assign(env, { ENVOI_MAIL: 'off' })
  await nettoyer()
  await rm(mails, { recursive: true, force: true })
})

describe('Envoi d’un devis par mail', () => {
  it('attend la validation de la Direction', async () => {
    expect((await agent.get(`/api/devis-envoi/${id}`).expect(200)).body.data).toMatchObject({ parServeur: false, empechement: expect.stringMatching(/validé/), mail: { a: 'client@exemple.fr' } })
    await deposer(BON).expect(409)
    await prisma.devis.update({ where: { id }, data: { statutADCI: StatutADCI.VALIDE } })
  })

  it('n’accepte que le PDF de ce devis, validé et au bon total', async () => {
    const refus = async (f: Buffer, motif: RegExp) => expect((await deposer(f).expect(400)).body.error.message).toMatch(motif)
    await refus(Buffer.from('bonjour'), /pas un PDF/)
    await refus(pdf('Devis TEST-ENVOI-0002', 'Montant TTC 1 100,00'), /pas celui/)
    await refus(pdf(`Devis ${NUMERO}-2`, 'Montant TTC 1 100,00'), /pas celui/)
    await refus(pdf(`Devis ${NUMERO}`, 'Montant TTC 990,00'), /total/)
    await refus(pdf(`Devis ${NUMERO} PROJET non validé, ne pas envoyer`, 'Montant TTC 1 100,00'), /projet/)
    expect(await prisma.devisPdf.count({ where: { devisId: id } })).toBe(0)
  })

  it('n’envoie rien si l’envoi est désactivé, ni ne change le devis si le mail échoue', async () => {
    const p = (await deposer(BON).expect(201)).body.data
    await envoyer(p.id).expect(409)
    Object.assign(env, { ENVOI_MAIL: 'dossier', ENVOI_MAIL_DOSSIER: '/dev/null/impossible' })
    expect((await envoyer(p.id).expect(502)).body.error.message).toMatch(/pas parti/)
    expect(await prisma.devis.findUniqueOrThrow({ where: { id } })).toMatchObject({ statutADCI: StatutADCI.VALIDE, envoyeLe: null })
    expect(await prisma.devisPdf.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ envoyeLe: null })
  })

  it('envoie le PDF joint, passe le devis à « Envoyé » et garde le PDF ; pas de double envoi', async () => {
    Object.assign(env, { ENVOI_MAIL: 'dossier', ENVOI_MAIL_DOSSIER: mails })
    // Un nouveau dépôt remplace celui qui n'est pas parti
    const p = (await deposer(BON).expect(201)).body.data
    expect(await prisma.devisPdf.count({ where: { devisId: id } })).toBe(1)
    const reponses = await Promise.all([envoyer(p.id), envoyer(p.id)])
    expect(reponses.map((r) => r.status).sort()).toEqual([200, 409])
    const d = reponses.find((r) => r.status === 200)!.body.data
    expect(d.statutADCI).toBe('Envoyé')
    expect(d.envoyeLe).toBeTruthy()
    expect(d.suivi).toHaveLength(1)
    expect(d.suivi[0]).toMatchObject({ type: 'Envoyé au client', email: 'client@exemple.fr', statutEnvoi: 'envoyé' })
    const fichiers = await readdir(mails)
    expect(fichiers).toHaveLength(1)
    const eml = await readFile(path.join(mails, fichiers[0]), 'utf8')
    expect(eml).toContain('To: client@exemple.fr')
    expect(eml).toContain('Cc: copie@exemple.fr')
    expect(eml).toContain('Content-Type: application/pdf')
    const { envoyes } = (await agent.get(`/api/devis-envoi/${id}`).expect(200)).body.data
    expect(envoyes).toMatchObject([{ destinataires: ['client@exemple.fr', 'copie@exemple.fr'] }])
    const lu = await agent.get(`/api/devis-envoi/pdf/${envoyes[0].id}`).expect(200)
    expect(lu.headers['content-type']).toBe('application/pdf')
    expect(lu.body.equals(BON)).toBe(true)
  })

  it('note un nouvel envoi sans changer la date du premier', async () => {
    const avant = await prisma.devis.findUniqueOrThrow({ where: { id } })
    const p = (await deposer(BON).expect(201)).body.data
    const d = (await envoyer(p.id).expect(200)).body.data
    expect(d.suivi).toHaveLength(2)
    expect(d.suivi[1].commentaire).toMatch(/^Nouvel envoi/)
    expect((await prisma.devis.findUniqueOrThrow({ where: { id } })).envoyeLe).toEqual(avant.envoyeLe)
  })

  it('joint d’autres fichiers au mail, en plus du devis', async () => {
    const plan = (await agent.post(`/api/devis-envoi/${id}/piece`).set('X-Nom-Fichier', encodeURIComponent('Plan toiture.dwg')).set('Content-Type', 'application/octet-stream').send(Buffer.from('plan')).expect(201)).body.data
    expect(plan).toMatchObject({ nom: 'Plan toiture.dwg', taille: 4 })
    await agent.post(`/api/devis-envoi/${id}/piece`).set('X-Nom-Fichier', 'virus.exe').set('Content-Type', 'application/octet-stream').send(Buffer.from('x')).expect(400)
    const p = (await deposer(BON).expect(201)).body.data
    await agent.post(`/api/devis-envoi/${id}`).send({ ...mail(p.id), pieces: ['inconnue'] }).expect(404)
    const d = (await agent.post(`/api/devis-envoi/${id}`).send({ ...mail(p.id), pieces: [plan.id] }).expect(200)).body.data
    expect(d.suivi.at(-1).commentaire).toContain('Plan toiture.dwg')
    const fichiers = await readdir(mails)
    const emls = await Promise.all(fichiers.map((f) => readFile(path.join(mails, f), 'utf8')))
    const nomCode = Buffer.from('Plan toiture.dwg').toString('base64')
    expect(emls.some((e) => e.includes('Content-Type: application/pdf') && e.includes(nomCode))).toBe(true)
    const f = await prisma.pieceLigneDevis.findUniqueOrThrow({ where: { id: plan.id } })
    await rm(path.join(dossierPiecesLignes(), f.fichier), { force: true })
    await prisma.pieceLigneDevis.delete({ where: { id: plan.id } })
  })
})
