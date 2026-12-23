// Appli terrain : code PIN donné par le bureau, blocage après 5 codes faux, journée du technicien (codes d'accès le jour
// même seulement), pointages et photos idempotents, clôture → rapport reçu au bureau + heures pointées, coupure d'accès.
// Sur la base gd_test.
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, Planification, Role, TypeClient, TypeIntervenant } from '../../generated/prisma/client.ts'
import { chiffrer } from '../../lib/chiffrement.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { effacerMedias, jourParis } from './routes.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let direction: ReturnType<typeof request.agent>
const ids = { client: '', tech: '', autre: '', immeuble: '', auj: '', futur: '', autreInt: '' }
const fichiers: string[] = []

const jour = (n: number) => new Date(Date.parse(`${jourParis()}T00:00:00Z`) + n * 86_400_000)

const nettoyer = async () => {
  const m = await prisma.mediaTerrain.findMany({ where: { intervention: { numero: { startsWith: 'INT-TER' } } }, select: { fichier: true } })
  fichiers.push(...m.map((x) => x.fichier))
  await prisma.notification.deleteMany({ where: { type: 'rapport-terrain', titre: { contains: 'INT-TER' } } })
  await prisma.intervention.deleteMany({ where: { numero: { startsWith: 'INT-TER' } } })
  await prisma.immeuble.deleteMany({ where: { cle: 'terrain test|75008' } })
  await prisma.intervenant.deleteMany({ where: { nom: { startsWith: 'TECH TERRAIN' } } })
  await prisma.client.deleteMany({ where: { nom: 'SYNDIC TERRAIN' } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@terrain.test' } } })
}

const intervention = (numero: string, datePassage: Date, technicienId = ids.tech) =>
  prisma.intervention.create({
    data: { numero, categorie: Categorie.COUVERTURE, clientId: ids.client, adresse: '11 rue La Boétie', codePostal: '75008', ville: 'Paris', descriptif: 'Fissures mur pignon', commentaires: '', technicienId, datePassage, planification: Planification.PLANIFIE, immeubleId: ids.immeuble },
  })

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'Terrain', email: 'dir@terrain.test', role: Role.DIRECTION, passwordHash: await hashPassword(PASSWORD) } })
  await prisma.utilisateur.create({ data: { prenom: 'Assistante', nom: 'Terrain', email: 'adci@terrain.test', role: Role.ADCI, passwordHash: await hashPassword(PASSWORD) } })
  direction = request.agent(app)
  await direction.post('/api/auth/login').send({ email: 'dir@terrain.test', password: PASSWORD }).expect(200)
  ids.client = (await prisma.client.create({ data: { nom: 'SYNDIC TERRAIN', type: TypeClient.SYNDIC, delaiPaiementJours: 30 } })).id
  ids.tech = (await prisma.intervenant.create({ data: { nom: 'TECH TERRAIN ADAMA', pseudo: 'Adama G', specialites: [] } })).id
  ids.autre = (await prisma.intervenant.create({ data: { nom: 'TECH TERRAIN DK', type: TypeIntervenant.SOUS_TRAITANT, specialites: [] } })).id
  ids.immeuble = (await prisma.immeuble.create({ data: { cle: 'terrain test|75008', adresse: '11 rue La Boétie', codePostal: '75008', codesAcces: chiffrer('Digicode 4521B'), gardien: 'M. Martin 06 00 00 00 00', accesToiture: 'Trappe 6e étage' } })).id
  ids.auj = (await intervention('INT-TER1', jour(0))).id
  ids.futur = (await intervention('INT-TER2', jour(5))).id
  ids.autreInt = (await intervention('INT-TER3', jour(0), ids.autre)).id
})

afterAll(async () => {
  await nettoyer()
  await effacerMedias(fichiers)
  await prisma.$disconnect()
})

describe('Appli terrain', () => {
  let pin = ''
  let identifiant = ''
  const tel = request.agent(app)

  it('le bureau donne un identifiant et un code PIN (affiché une fois)', async () => {
    const r = await direction.post(`/api/intervenants/${ids.tech}/acces-terrain`).send({}).expect(200)
    expect(r.body.data.identifiant).toBe('adama.g')
    expect(r.body.data.pin).toMatch(/^\d{6}$/)
    expect(r.body.data.actif).toBe(true)
    pin = r.body.data.pin
    identifiant = r.body.data.identifiant
    const fiche = await direction.get(`/api/intervenants/${ids.tech}/fiche`).expect(200)
    expect(fiche.body.data.terrain).toMatchObject({ identifiant: 'adama.g', actif: true })
    expect(JSON.stringify(fiche.body)).not.toContain('argon2')
  })

  it('refuse un code faux, bloque au 5e, puis accepte le bon code après déblocage', async () => {
    const faux = pin === '000000' ? '111111' : '000000'
    for (let n = 0; n < 4; n++) await tel.post('/api/terrain/connexion').send({ identifiant, pin: faux }).expect(401)
    await tel.post('/api/terrain/connexion').send({ identifiant, pin: faux }).expect(401)
    const bloque = await tel.post('/api/terrain/connexion').send({ identifiant, pin }).expect(429)
    expect(bloque.body.error.message).toMatch(/réessayez dans/)
    await prisma.intervenant.update({ where: { id: ids.tech }, data: { pinBloqueJusqua: null } })
    const r = await tel.post('/api/terrain/connexion').send({ identifiant: 'ADAMA.G', pin }).expect(200)
    expect(r.body.data.nom).toBe('TECH TERRAIN ADAMA')
    await request(app).get('/api/terrain/journee').expect(401)
  })

  it('journée : ses interventions seulement, codes d’accès le jour même et pas pour J+5', async () => {
    const r = await tel.get('/api/terrain/journee').expect(200)
    const nums = r.body.data.interventions.map((i: { numero: string }) => i.numero)
    expect(nums).toEqual(['INT-TER1', 'INT-TER2'])
    const [auj, futur] = r.body.data.interventions
    expect(auj.acces).toMatchObject({ codes: 'Digicode 4521B', gardien: 'M. Martin 06 00 00 00 00', toiture: 'Trappe 6e étage' })
    expect(futur.acces).toMatchObject({ codes: null, codesPlusTard: true })
    expect(auj.historique).toEqual([])
    await tel.post(`/api/terrain/interventions/${ids.autreInt}/acces-affiches`).send({ id: randomUUID(), le: new Date().toISOString() }).expect(404)
    const action = randomUUID()
    await tel.post(`/api/terrain/interventions/${ids.auj}/acces-affiches`).send({ id: action, le: new Date().toISOString() }).expect(200)
    await tel.post(`/api/terrain/interventions/${ids.auj}/acces-affiches`).send({ id: action, le: new Date().toISOString() }).expect(200)
    expect(await prisma.auditLog.count({ where: { entite: 'Immeuble', entiteId: ids.immeuble, action: 'AFFICHAGE' } })).toBe(1)
  })

  it('pointages et photos : renvoyés deux fois, enregistrés une fois', async () => {
    const arrivee = { id: randomUUID(), interventionId: ids.auj, type: 'Arrivée', horodatage: new Date(Date.now() - 3 * 3600_000).toISOString(), latitude: 48.87, longitude: 2.31 }
    await tel.post('/api/terrain/pointages').send(arrivee).expect(201)
    const bis = await tel.post('/api/terrain/pointages').send(arrivee).expect(200)
    expect(bis.body.data.deja).toBe(true)
    await tel.post('/api/terrain/pointages').send({ ...arrivee, id: randomUUID(), interventionId: ids.autreInt }).expect(404)
    await tel.post('/api/terrain/pointages').send({ id: randomUUID(), interventionId: ids.auj, type: 'Départ', horodatage: new Date(Date.now() - 30 * 60_000).toISOString() }).expect(201)

    const photo = { id: randomUUID(), interventionId: ids.auj, type: 'Photo', etape: 'Avant', commentaire: 'fissure solin', prisLe: new Date().toISOString() }
    const envoyer = (m: object, type = 'image/jpeg', corps = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])) =>
      tel.post('/api/terrain/medias').set('Content-Type', type).set('X-Media', encodeURIComponent(JSON.stringify(m))).send(corps)
    const p1 = await envoyer(photo).expect(201)
    expect(p1.body.data).toMatchObject({ type: 'Photo', etape: 'Avant', commentaire: 'fissure solin' })
    await envoyer(photo).expect(200)
    expect(await prisma.mediaTerrain.count({ where: { interventionId: ids.auj } })).toBe(1)
    await envoyer({ ...photo, id: randomUUID() }, 'application/pdf').expect(400)
    await tel.patch(`/api/terrain/medias/${photo.id}`).send({ etape: 'Constat', commentaire: 'fissure du solin' }).expect(200)
    const sig = { id: randomUUID(), interventionId: ids.auj, type: 'Signature', prisLe: new Date().toISOString() }
    await envoyer(sig, 'image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47])).expect(201)
    ;(globalThis as Record<string, unknown>).signatureId = sig.id
  })

  it('clôture : rapport reçu au bureau, heures pointées, assistante prévenue ; idempotente', async () => {
    const cloture = {
      id: randomUUID(),
      sections: { constat: 'Fissures sur le mur pignon', travaux: 'Rebouchage au mortier', preconisations: '' },
      issue: 'Devis à faire',
      signataire: 'Gardien M. Martin',
      signeLe: new Date().toISOString(),
      signatureId: (globalThis as Record<string, unknown>).signatureId,
      cloturee: new Date().toISOString(),
    }
    await tel.post(`/api/terrain/interventions/${ids.futur}/cloture`).send({ ...cloture, id: randomUUID(), sections: { constat: '', travaux: ' ', preconisations: '' } }).expect(400)
    const r = await tel.post(`/api/terrain/interventions/${ids.auj}/cloture`).send(cloture).expect(201)
    await tel.post(`/api/terrain/interventions/${ids.auj}/cloture`).send(cloture).expect(200)
    await tel.post(`/api/terrain/interventions/${ids.auj}/cloture`).send({ ...cloture, id: randomUUID() }).expect(409)

    const rapport = await prisma.rapportIntervention.findUniqueOrThrow({ where: { id: r.body.data.rapportId } })
    expect(rapport.texteOrigine).toBe('Constat : Fissures sur le mur pignon\n\nTravaux réalisés : Rebouchage au mortier')
    const heures = await prisma.heureTechnicien.findMany({ where: { interventionId: ids.auj } })
    expect(heures.map((h) => Number(h.heures))).toEqual([2.5])
    expect(await prisma.notification.count({ where: { type: 'rapport-terrain', titre: 'Rapport reçu : INT-TER1' } })).toBeGreaterThanOrEqual(1)

    // Bureau : file des rapports reçus avec le contenu terrain
    const file = await direction.get('/api/rapports').expect(200)
    const ligne = file.body.data.find((x: { interventionNumero: string }) => x.interventionNumero === 'INT-TER1')
    expect(ligne.terrain).toMatchObject({ auteur: 'Adama G', issue: 'Devis à faire', heures: 2.5, signataire: 'Gardien M. Martin', manques: [] })
    expect(ligne.terrain.medias).toHaveLength(2)
    const photoId = ligne.terrain.medias.find((m: { type: string }) => m.type === 'Photo').id
    await direction.get(`/api/rapports/medias/${photoId}`).expect(200).expect('Content-Type', 'image/jpeg')

    // Après clôture : plus de codes d'accès, photo verrouillée
    const j = await tel.get('/api/terrain/journee').expect(200)
    expect(j.body.data.interventions[0]).toMatchObject({ acces: { codes: null }, cloture: { parTerrain: true } })
    await tel.delete(`/api/terrain/medias/${photoId}`).expect(409)
  })

  it('un nouveau code ou une coupure déconnecte le téléphone', async () => {
    await direction.post(`/api/intervenants/${ids.tech}/acces-terrain`).send({}).expect(200)
    await tel.get('/api/terrain/journee').expect(401)
    const r = await direction.post(`/api/intervenants/${ids.autre}/acces-terrain`).send({ identifiant: 'dk.cordiste' }).expect(200)
    const st = request.agent(app)
    await st.post('/api/terrain/connexion').send({ identifiant: 'dk.cordiste', pin: r.body.data.pin }).expect(200)
    const j = await st.get('/api/terrain/journee').expect(200)
    expect(j.body.data.technicien.type).toBe('Sous-traitant')
    expect(j.body.data.interventions.map((i: { numero: string }) => i.numero)).toEqual(['INT-TER3'])
    await direction.post(`/api/intervenants/${ids.tech}/acces-terrain`).send({ identifiant: 'dk.cordiste' }).expect(409)
    await direction.delete(`/api/intervenants/${ids.autre}/acces-terrain`).expect(200)
    await st.get('/api/terrain/journee').expect(401)
  })
})
