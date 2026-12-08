// Roadmap 01 « Fiabiliser » (08/12/2026), sur la base gd_test :
// - un devis traité n'est plus « À planifier » mais « Sans objet » ;
// - un e-mail invalide est refusé avec un message qui nomme le champ ; un e-mail entouré d'espaces est accepté.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { Categorie, Planification, ResultatDevis, Role, StatutADCI, TypeClient } from '../generated/prisma/client.ts'
import { hashPassword } from '../lib/password.ts'
import { prisma } from '../lib/prisma.ts'
import { alignerPlanification, doitEtreSansObjet } from './devis/planification.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let admin: ReturnType<typeof request.agent>
let clientId = ''

const nettoyer = async () => {
  await prisma.contrat.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.fournisseur.deleteMany()
  await prisma.client.deleteMany()
}

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.deleteMany()
  await prisma.utilisateur.create({
    data: { prenom: 'Ada', nom: 'ADMIN', email: 'ada@test.local', role: Role.ADMIN, passwordHash: await hashPassword(PASSWORD) },
  })
  admin = request.agent(app)
  await admin.post('/api/auth/login').send({ email: 'ada@test.local', password: PASSWORD }).expect(200)
  clientId = (await prisma.client.create({ data: { nom: 'SOMABI', type: TypeClient.SYNDIC } })).id
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

const devis = (numero: string, data: Partial<{ statutADCI: StatutADCI; resultat: ResultatDevis; datePassage: Date; planification: Planification }> = {}) =>
  prisma.devis.create({
    data: { numero, clientId, adresse: 'x', descriptif: '', commentaires: '', categorie: Categorie.COUVERTURE, ...data },
  })

describe('Planification « Sans objet »', () => {
  it('règle : seulement un devis « À planifier » sans date et déjà traité', () => {
    const base = { planification: Planification.A_PLANIFIER, datePassage: null, statutADCI: StatutADCI.NON_TRAITE, resultat: ResultatDevis.EN_ATTENTE }
    expect(doitEtreSansObjet(base)).toBe(false)
    expect(doitEtreSansObjet({ ...base, statutADCI: StatutADCI.VALIDE })).toBe(false)
    expect(doitEtreSansObjet({ ...base, statutADCI: StatutADCI.ENVOYE })).toBe(true)
    expect(doitEtreSansObjet({ ...base, statutADCI: StatutADCI.ANNULE })).toBe(true)
    expect(doitEtreSansObjet({ ...base, resultat: ResultatDevis.ACCEPTE })).toBe(true)
    expect(doitEtreSansObjet({ ...base, statutADCI: StatutADCI.ENVOYE, datePassage: new Date() })).toBe(false)
    expect(doitEtreSansObjet({ ...base, statutADCI: StatutADCI.ENVOYE, planification: Planification.EN_ATTENTE })).toBe(false)
  })

  it('passer un devis en « Envoyé » le sort de « À planifier »', async () => {
    const d = await devis('FB26-0001', { statutADCI: StatutADCI.VALIDE })
    const r = await admin.patch(`/api/devis/${d.id}`).send({ statutADCI: 'Envoyé', envoyeLe: '2026-11-20' }).expect(200)
    expect(r.body.data).toMatchObject({ planification: 'Sans objet', envoyeLe: '2026-11-20' })
  })

  it('un devis non traité reste « À planifier »', async () => {
    const d = await devis('FB26-0002')
    const r = await admin.patch(`/api/devis/${d.id}`).send({ commentaires: 'x' }).expect(200)
    expect(r.body.data.planification).toBe('À planifier')
  })

  it('création d’un devis déjà envoyé : « Sans objet » d’emblée', async () => {
    const r = await admin
      .post('/api/devis')
      .send({ numero: 'FB26-0003', clientId, adresse: 'x', categorie: 'Couverture', statutADCI: 'Envoyé', envoyeLe: '2026-10-01' })
      .expect(201)
    expect(r.body.data.planification).toBe('Sans objet')
  })

  it('reprise groupée : seuls les devis traités sans date changent', async () => {
    const envoye = await devis('FB26-0004', { statutADCI: StatutADCI.ENVOYE })
    const accepte = await devis('FB26-0005', { resultat: ResultatDevis.ACCEPTE })
    const planifie = await devis('FB26-0006', { statutADCI: StatutADCI.ENVOYE, planification: Planification.PLANIFIE, datePassage: new Date('2026-12-01') })
    const aFaire = await devis('FB26-0007')
    await alignerPlanification()
    const etat = async (id: string) => (await prisma.devis.findUniqueOrThrow({ where: { id } })).planification
    expect(await etat(envoye.id)).toBe(Planification.SANS_OBJET)
    expect(await etat(accepte.id)).toBe(Planification.SANS_OBJET)
    expect(await etat(planifie.id)).toBe(Planification.PLANIFIE)
    expect(await etat(aFaire.id)).toBe(Planification.A_PLANIFIER)
  })

  it('une intervention ne peut pas être « Sans objet »', async () => {
    const r = await admin.post('/api/interventions').send({ numero: 'INT26-FB1', clientId, adresse: 'x', categorie: 'Couverture', planification: 'Sans objet' })
    expect(r.status).toBe(400)
  })
})

describe('E-mail du client', () => {
  it('invalide : 400, le message nomme le champ, détail par champ', async () => {
    const r = await admin.patch(`/api/clients/${clientId}`).send({ email: 'pas-un-email', telephone: '0102030405' }).expect(400)
    expect(r.body.error.code).toBe('VALIDATION_ERROR')
    expect(r.body.error.message).toBe('E-mail : Adresse e-mail invalide')
    expect(r.body.error.details.champs).toEqual({ email: 'Adresse e-mail invalide' })
    // Rien n'a été modifié
    expect((await prisma.client.findUniqueOrThrow({ where: { id: clientId } })).telephone).toBeNull()
  })

  it('espaces et majuscules autour : accepté et nettoyé ; vide : effacé', async () => {
    const r = await admin.patch(`/api/clients/${clientId}`).send({ email: '  Contact@Somabi.FR ' }).expect(200)
    expect(r.body.data.email).toBe('contact@somabi.fr')
    const vide = await admin.patch(`/api/clients/${clientId}`).send({ email: '' }).expect(200)
    expect(vide.body.data.email).toBeNull()
  })
})
