// « Mes tâches » (cahier des charges, section 7 bis), sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, Prisma, Role, TypeClient } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const ids: Record<string, string> = {}
const agents: Record<string, ReturnType<typeof request.agent>> = {}

const nettoyer = async () => {
  await prisma.tache.deleteMany()
  await prisma.notification.deleteMany({ where: { type: 'tache' } })
  await prisma.intervention.deleteMany({ where: { numero: { startsWith: 'INT-TCH' } } })
  await prisma.client.deleteMany({ where: { nom: 'TACHES CLIENT' } })
  await prisma.intervenant.deleteMany({ where: { nom: 'TECH TACHES' } })
}

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@taches.local' } } })
  // D'autres comptes de la base de test peuvent être responsables planning : la règle ne désigne que s'il n'y en a qu'un
  await prisma.utilisateur.updateMany({ where: { fonctions: { array_contains: 'responsable-planning' } }, data: { fonctions: Prisma.DbNull } })
  const hash = await hashPassword(PASSWORD)
  const cree = async (cle: string, role: Role, fonctions?: string[]) => {
    ids[cle] = (await prisma.utilisateur.create({ data: { prenom: cle, nom: 'TEST', email: `${cle}@taches.local`, role, passwordHash: hash, ...(fonctions && { fonctions }) } })).id
    agents[cle] = request.agent(app)
    await agents[cle].post('/api/auth/login').send({ email: `${cle}@taches.local`, password: PASSWORD }).expect(200)
  }
  await cree('referent', Role.ADCI, ['referent-general'])
  await cree('planning', Role.CONDUCTEUR, ['responsable-planning'])
  await cree('tech', Role.CONDUCTEUR, ['technicien-depannage'])
  await cree('autre', Role.CONDUCTEUR, ['technicien-chantier'])
  ids.client = (await prisma.client.create({ data: { nom: 'TACHES CLIENT', type: TypeClient.SYNDIC } })).id
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('Mes tâches', () => {
  it('création, affectation par le référent, notification, référence et historique', async () => {
    const r = await agents.referent
      .post('/api/taches')
      .send({ intitule: 'Rappeler le syndic', responsableId: ids.tech, priorite: 'Urgente', echeance: '2026-12-15' })
      .expect(201)
    const t = r.body.data
    expect(t.reference).toMatch(/^TCH\d{2}-00001$/)
    expect(t).toMatchObject({ statut: 'Affectée', priorite: 'Urgente', echeance: '2026-12-15', demandeurId: ids.referent, responsableId: ids.tech })
    expect(t.historique.map((e: { type: string }) => e.type)).toEqual(['creation'])
    expect(await prisma.notification.count({ where: { utilisateurId: ids.tech, type: 'tache' } })).toBe(1)
    ids.t1 = t.id

    // Le technicien la voit dans ses tâches, pas l'autre ; l'autre ne l'ouvre pas
    expect((await agents.tech.get('/api/taches').expect(200)).body.data.map((x: { id: string }) => x.id)).toEqual([ids.t1])
    expect((await agents.autre.get('/api/taches').expect(200)).body.data).toEqual([])
    await agents.autre.get(`/api/taches/${ids.t1}`).expect(404)
    await agents.tech.get('/api/taches?vue=toutes').expect(403)
    expect((await agents.referent.get('/api/taches?vue=toutes').expect(200)).body.data).toHaveLength(1)
    expect((await agents.tech.get('/api/taches/compteur').expect(200)).body.data).toEqual({ miennes: 1, aAffecter: 0 })
  })

  it('sans habilitation : on ne crée que pour soi, on n’affecte ni ne contrôle', async () => {
    await agents.tech.post('/api/taches').send({ intitule: 'Pour un autre', responsableId: ids.autre }).expect(403)
    const pourMoi = (await agents.tech.post('/api/taches').send({ intitule: 'Commander des tuiles', responsableId: ids.tech }).expect(201)).body.data
    expect(pourMoi.statut).toBe('Affectée')
    await agents.tech.patch(`/api/taches/${ids.t1}`).send({ priorite: 'Faible' }).expect(403)
    await agents.tech.patch(`/api/taches/${ids.t1}`).send({ statut: 'Validée' }).expect(403)
  })

  it('statuts : prise en charge, blocage avec motif (référents prévenus), contrôle', async () => {
    await agents.tech.patch(`/api/taches/${ids.t1}`).send({ statut: 'En cours' }).expect(200)
    await agents.tech.patch(`/api/taches/${ids.t1}`).send({ statut: 'Bloquée' }).expect(400)
    const b = (await agents.tech.patch(`/api/taches/${ids.t1}`).send({ statut: 'Bloquée', blocageMotif: 'Accès', commentaire: 'Pas de code portail' }).expect(200)).body.data
    expect(b).toMatchObject({ statut: 'Bloquée', blocageMotif: 'Accès' })
    expect(await prisma.notification.count({ where: { utilisateurId: ids.referent, type: 'tache', titre: { startsWith: 'Tâche bloquée' } } })).toBe(1)

    await agents.tech.patch(`/api/taches/${ids.t1}`).send({ statut: 'À contrôler' }).expect(200)
    const c = (await agents.referent.patch(`/api/taches/${ids.t1}`).send({ statut: 'À corriger', commentaire: 'Photo manquante' }).expect(200)).body.data
    expect(c.blocageMotif).toBeNull()
    const v = (await agents.referent.patch(`/api/taches/${ids.t1}`).send({ statut: 'Validée' }).expect(200)).body.data
    expect(v.termineeLe).not.toBeNull()
    expect(v.historique.map((e: { type: string; apres: string | null }) => `${e.type}:${e.apres ?? ''}`)).toEqual([
      'creation:',
      'statut:En cours',
      'blocage:Bloquée',
      'statut:À contrôler',
      'statut:À corriger',
      'statut:Validée',
    ])
    expect(v.historique[2].texte).toBe('Accès : Pas de code portail')
    // Close : plus dans les tâches ouvertes
    expect((await agents.tech.get('/api/taches').expect(200)).body.data.map((x: { id: string }) => x.id)).not.toContain(ids.t1)
    expect((await agents.tech.get('/api/taches?closes=1').expect(200)).body.data.map((x: { id: string }) => x.id)).toContain(ids.t1)
  })

  it('réaffectation tracée ; associé : voit la tâche et change son statut', async () => {
    const t = (await agents.referent.post('/api/taches').send({ intitule: 'Préparer le rapport', associes: [ids.autre] }).expect(201)).body.data
    expect(t.statut).toBe('À affecter')
    expect((await agents.referent.get('/api/taches/compteur').expect(200)).body.data.aAffecter).toBe(1)
    const a = (await agents.referent.patch(`/api/taches/${t.id}`).send({ responsableId: ids.tech, commentaire: 'Congés de Marc' }).expect(200)).body.data
    expect(a.statut).toBe('Affectée')
    expect(a.historique.at(-1)).toMatchObject({ type: 'affectation', avant: null, apres: 'tech TEST', texte: 'Congés de Marc' })
    await agents.autre.patch(`/api/taches/${t.id}`).send({ statut: 'En cours' }).expect(200)
    await agents.autre.post(`/api/taches/${t.id}/commentaires`).send({ texte: 'Commencé' }).expect(200)
  })

  it('règle « Affecter les ressources » : une tâche par intervention à programmer, close quand elle est planifiée', async () => {
    const admin = request.agent(app)
    const hash = await hashPassword(PASSWORD)
    await prisma.utilisateur.create({ data: { prenom: 'Ada', nom: 'TEST', email: 'ada@taches.local', role: Role.ADMIN, passwordHash: hash } })
    await admin.post('/api/auth/login').send({ email: 'ada@taches.local', password: PASSWORD }).expect(200)
    const tech = await prisma.intervenant.create({ data: { nom: 'TECH TACHES', type: 'INTERNE', specialites: [] } })

    const i = (
      await admin
        .post('/api/interventions')
        .send({ numero: 'INT-TCH-01', clientId: ids.client, adresse: '1 rue Test', categorie: 'Couverture', descriptif: 'Fuite', commentaires: '', heuresPrevues: 2 })
        .expect(201)
    ).body.data
    const auto = await prisma.tache.findMany({ where: { regle: 'intervention.affectation', dossierId: i.id } })
    expect(auto).toHaveLength(1)
    // Seul responsable planning : désigné d'office
    expect(auto[0]).toMatchObject({ statut: 'AFFECTEE', responsableId: ids.planning, dossierNumero: 'INT-TCH-01', module: 'intervention' })
    await agents.planning.patch(`/api/taches/${auto[0].id}`).send({ statut: 'Terminée' }).expect(409)

    // Une modification sans date ni technicien : pas de doublon
    await admin.patch(`/api/interventions/${i.id}`).send({ descriptif: 'Fuite importante' }).expect(200)
    expect(await prisma.tache.count({ where: { regle: 'intervention.affectation', dossierId: i.id } })).toBe(1)

    await admin.patch(`/api/interventions/${i.id}`).send({ datePassage: '2026-12-20', technicienId: tech.id }).expect(200)
    expect((await prisma.tache.findUniqueOrThrow({ where: { id: auto[0].id } })).statut).toBe('TERMINEE')

    // Date retirée : une nouvelle tâche ; intervention supprimée : annulée
    await admin.patch(`/api/interventions/${i.id}`).send({ datePassage: null }).expect(200)
    const nouvelle = await prisma.tache.findFirstOrThrow({ where: { regle: 'intervention.affectation', dossierId: i.id, statut: 'AFFECTEE' } })
    await admin.delete(`/api/interventions/${i.id}`).expect(200)
    expect((await prisma.tache.findUniqueOrThrow({ where: { id: nouvelle.id } })).statut).toBe('ANNULEE')
    await prisma.intervenant.delete({ where: { id: tech.id } })
  })

  it('rattrapage des règles sur les dossiers existants, sans doublon', async () => {
    await prisma.intervention.createMany({
      data: [
        { numero: 'INT-TCH-10', clientId: ids.client, adresse: 'a', categorie: Categorie.COUVERTURE, descriptif: '', commentaires: '' },
        { numero: 'INT-TCH-11', clientId: ids.client, adresse: 'b', categorie: Categorie.COUVERTURE, descriptif: '', commentaires: '', statutADCI: 'FACTURE' },
      ],
    })
    await agents.tech.post('/api/taches/regles/synchroniser').expect(403)
    const r1 = (await agents.referent.post('/api/taches/regles/synchroniser').expect(200)).body.data
    const r2 = (await agents.referent.post('/api/taches/regles/synchroniser').expect(200)).body.data
    const i10 = await prisma.intervention.findUniqueOrThrow({ where: { numero: 'INT-TCH-10' } })
    expect(await prisma.tache.count({ where: { dossierId: i10.id } })).toBe(1)
    expect(r1.creees).toBeGreaterThanOrEqual(1)
    expect(r2.creees).toBe(0)
    const i11 = await prisma.intervention.findUniqueOrThrow({ where: { numero: 'INT-TCH-11' } })
    expect(await prisma.tache.count({ where: { dossierId: i11.id } })).toBe(0)
  })
})
