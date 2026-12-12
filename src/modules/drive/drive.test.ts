// « Joindre depuis le Drive » : liens vers des fichiers du Drive rattachés à un devis (même logique pour interventions et chantiers).
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { env } from '../../config/env.ts'
import { Categorie, Role, TypeClient } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const EMAIL = 'adci-drive@test.local'
const CLIENT = 'CLIENT DRIVE TEST'
let agent: ReturnType<typeof request.agent>
let devisId = ''

async function nettoyer() {
  await prisma.devis.deleteMany({ where: { numero: 'DGD99-DRIVE' } })
  await prisma.client.deleteMany({ where: { nom: CLIENT } })
  await prisma.utilisateur.deleteMany({ where: { email: EMAIL } })
}

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.create({ data: { prenom: 'Kassa', nom: 'Drive', email: EMAIL, role: Role.ADCI, passwordHash: await hashPassword(PASSWORD) } })
  const clientId = (await prisma.client.create({ data: { nom: CLIENT, type: TypeClient.SYNDIC } })).id
  devisId = (await prisma.devis.create({ data: { numero: 'DGD99-DRIVE', clientId, adresse: 'Paris', descriptif: '', commentaires: '', categorie: Categorie.COUVERTURE } })).id
  agent = request.agent(app)
  await agent.post('/api/auth/login').send({ email: EMAIL, password: PASSWORD }).expect(200)
})
afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

const fichier = (n: number) => ({ fichierId: `drive-${n}`, nom: `Plan ${n}.pdf`, typeMime: 'application/pdf', url: `https://drive.google.com/file/d/drive-${n}/view`, icone: 'https://drive-thirdparty.googleusercontent.com/16/type/application/pdf' })

describe('fichiers du Drive', () => {
  it('rattache, ne double pas, retire ; refuse un lien hors Drive et une cible inconnue', async () => {
    // Bouton actif seulement avec l'ID client et la clé d'API Google
    const config = (await agent.get('/api/drive/config').expect(200)).body.data
    expect(config.actif).toBe(!!(env.GOOGLE_DRIVE_CLIENT_ID && env.GOOGLE_DRIVE_CLE_API))
    if (!config.actif) expect(config).toEqual({ actif: false })

    const liste = (await agent.post('/api/drive/fichiers').send({ cible: 'devis', id: devisId, fichiers: [fichier(1), fichier(2)] }).expect(201)).body.data
    expect(liste.map((f: { nom: string }) => f.nom)).toEqual(['Plan 1.pdf', 'Plan 2.pdf'])
    expect(liste[0]).toMatchObject({ par: 'Kassa Drive', url: 'https://drive.google.com/file/d/drive-1/view' })
    // Même fichier choisi une seconde fois : pas de doublon
    expect((await agent.post('/api/drive/fichiers').send({ cible: 'devis', id: devisId, fichiers: [fichier(1)] }).expect(201)).body.data).toHaveLength(2)
    expect((await agent.get(`/api/drive/fichiers?cible=devis&id=${devisId}`).expect(200)).body.data).toHaveLength(2)

    await agent.post('/api/drive/fichiers').send({ cible: 'devis', id: devisId, fichiers: [{ ...fichier(3), url: 'https://exemple.com/x' }] }).expect(400)
    await agent.post('/api/drive/fichiers').send({ cible: 'devis', id: 'inconnu', fichiers: [fichier(3)] }).expect(404)
    await agent.get(`/api/drive/fichiers?cible=facture&id=${devisId}`).expect(400)

    await agent.delete(`/api/drive/fichiers/${liste[0].id}`).expect(200)
    expect((await agent.get(`/api/drive/fichiers?cible=devis&id=${devisId}`).expect(200)).body.data.map((f: { nom: string }) => f.nom)).toEqual(['Plan 2.pdf'])

    // Devis supprimé : ses liens partent avec lui
    await prisma.devis.delete({ where: { id: devisId } })
    expect(await prisma.fichierDrive.count({ where: { devisId } })).toBe(0)
  })
})
