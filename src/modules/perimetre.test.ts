// Chargé d'affaires : il ne voit que les dossiers qui le concernent (listes et donc totaux de l'accueil), sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { Categorie, Role, TypeClient } from '../generated/prisma/client.ts'
import { hashPassword } from '../lib/password.ts'
import { prisma } from '../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const ids: Record<string, string> = {}
let admin: ReturnType<typeof request.agent>
let moi: ReturnType<typeof request.agent>

const nettoyer = async () => {
  await prisma.contrat.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.observation.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.client.deleteMany()
}

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.deleteMany()
  const hash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Ada', nom: 'ADMIN', email: 'ada@perimetre.test', role: Role.ADMIN, passwordHash: hash } })
  ids.moi = (await prisma.utilisateur.create({ data: { prenom: 'Moi', nom: 'CA', email: 'moi@perimetre.test', role: Role.CHARGE_AFFAIRES, passwordHash: hash } })).id
  ids.autre = (await prisma.utilisateur.create({ data: { prenom: 'Autre', nom: 'CA', email: 'autre@perimetre.test', role: Role.CHARGE_AFFAIRES, passwordHash: hash } })).id
  const clientId = (await prisma.client.create({ data: { nom: 'CLIENT', type: TypeClient.SYNDIC } })).id
  const base = { clientId, adresse: 'x', categorie: Categorie.COUVERTURE }

  // Les miens : chargé d'affaires d'un devis, conducteur d'un autre ; chantier ; facture du chantier ; intervention de mon devis
  ids.devisCA = (await prisma.devis.create({ data: { ...base, numero: 'D-MOI-1', descriptif: '', commentaires: '', chargeAffairesId: ids.moi } })).id
  ids.devisCT = (await prisma.devis.create({ data: { ...base, numero: 'D-MOI-2', descriptif: '', commentaires: '', conducteurId: ids.moi } })).id
  await prisma.devis.create({ data: { ...base, numero: 'D-AUTRE', descriptif: '', commentaires: '', chargeAffairesId: ids.autre } })
  ids.chantier = (await prisma.chantier.create({ data: { ...base, numero: 'CHT-MOI', equipes: '', devisNumeros: [], chargeAffairesId: ids.moi } })).id
  ids.chantierAutre = (await prisma.chantier.create({ data: { ...base, numero: 'CHT-AUTRE', equipes: '', devisNumeros: [], chargeAffairesId: ids.autre } })).id
  await prisma.facture.create({ data: { numero: 'F-MOI', situation: '', dateFacture: new Date('2026-12-01'), montantTTC: 1200, chantierId: ids.chantier, clientId } })
  await prisma.facture.create({ data: { numero: 'F-AUTRE', situation: '', dateFacture: new Date('2026-12-01'), montantTTC: 9999, chantierId: ids.chantierAutre, clientId } })
  await prisma.intervention.create({ data: { ...base, numero: 'INT-MOI', descriptif: '', commentaires: '', devisId: ids.devisCA } })
  await prisma.intervention.create({ data: { ...base, numero: 'INT-AUTRE', descriptif: '', commentaires: '' } })

  admin = request.agent(app)
  await admin.post('/api/auth/login').send({ email: 'ada@perimetre.test', password: PASSWORD }).expect(200)
  moi = request.agent(app)
  await moi.post('/api/auth/login').send({ email: 'moi@perimetre.test', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

const numeros = (r: request.Response) => (r.body.data as { numero: string }[]).map((x) => x.numero).sort()

describe('Chargé d’affaires : seulement ses dossiers', () => {
  it('devis dont il est chargé d’affaires ou conducteur', async () => {
    expect(numeros(await moi.get('/api/devis').expect(200))).toEqual(['D-MOI-1', 'D-MOI-2'])
    const autre = await prisma.devis.findUniqueOrThrow({ where: { numero: 'D-AUTRE' } })
    await moi.get(`/api/devis/${autre.id}`).expect(404)
    await moi.get(`/api/devis/${ids.devisCA}`).expect(200)
  })

  it('chantiers, factures (donc le solde) et interventions qui en dépendent', async () => {
    expect(numeros(await moi.get('/api/chantiers').expect(200))).toEqual(['CHT-MOI'])
    const factures = await moi.get('/api/factures').expect(200)
    expect(numeros(factures)).toEqual(['F-MOI'])
    expect((factures.body.data as { montantTTC: number }[]).reduce((s, f) => s + f.montantTTC, 0)).toBe(1200)
    expect(numeros(await moi.get('/api/interventions').expect(200))).toEqual(['INT-MOI'])
  })

  it('les autres rôles voient tout ; les numéros pris restent tous connus', async () => {
    expect(numeros(await admin.get('/api/devis').expect(200))).toHaveLength(3)
    expect(numeros(await admin.get('/api/factures').expect(200))).toEqual(['F-AUTRE', 'F-MOI'])
    const n = (await moi.get('/api/numeros').expect(200)).body.data
    expect(n.chantiers.sort()).toEqual(['CHT-AUTRE', 'CHT-MOI'])
    expect(n.factures).toHaveLength(2)
  })
})
