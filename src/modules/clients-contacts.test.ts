// Roadmap 03 « Clients : groupes, agences, contacts » (09/12/2026), sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { Categorie, Role, TypeClient } from '../generated/prisma/client.ts'
import { hashPassword } from '../lib/password.ts'
import { prisma } from '../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let admin: ReturnType<typeof request.agent>
let adci: ReturnType<typeof request.agent>

const nettoyer = async () => {
  await prisma.auditLog.deleteMany()
  await prisma.contrat.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.contact.deleteMany()
  await prisma.agence.deleteMany()
  await prisma.client.updateMany({ data: { groupeId: null } })
  await prisma.client.deleteMany()
}

let n = 0
const mail = (expediteur: string, extra: Record<string, unknown> = {}) =>
  prisma.demandeMail.create({
    data: { messageId: `<cc-${++n}@test>`, recuLe: new Date(), expediteur, objet: 'Demande', corps: '', donnees: {}, anomalies: [], pieces: [], ...extra },
  })
const client = (nom: string, extra: Record<string, unknown> = {}) => prisma.client.create({ data: { nom, type: TypeClient.SYNDIC, ...extra } })

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.deleteMany()
  const hash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Ada', nom: 'ADMIN', email: 'ada@test.local', role: Role.ADMIN, passwordHash: hash } })
  await prisma.utilisateur.create({ data: { prenom: 'Adèle', nom: 'ADCI', email: 'adci@test.local', role: Role.ADCI, passwordHash: hash } })
  admin = request.agent(app)
  await admin.post('/api/auth/login').send({ email: 'ada@test.local', password: PASSWORD }).expect(200)
  adci = request.agent(app)
  await adci.post('/api/auth/login').send({ email: 'adci@test.local', password: PASSWORD }).expect(200)
})
beforeEach(nettoyer)
afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('Client : nouveaux champs', () => {
  it('création complète, valeurs par défaut (délai 45 j, statut Client) et nettoyage', async () => {
    const r = await admin
      .post('/api/clients')
      .send({ nom: 'FONCIA PARIS', type: 'Bailleur / Institution', siret: '123 456 789 00012', domaineEmail: 'Gestion@Foncia.com', remisePct: 5 })
      .expect(201)
    expect(r.body.data).toMatchObject({ statut: 'Client', actif: true, delaiPaiementJours: 45, siret: '12345678900012', domaineEmail: 'foncia.com', remisePct: 5, type: 'Bailleur / Institution' })
  })

  it('SIRET invalide : refusé, message sur le champ', async () => {
    const r = await admin.post('/api/clients').send({ nom: 'X', siret: '123' }).expect(400)
    expect(r.body.error.message).toBe('SIRET : Le SIRET compte 14 chiffres')
  })

  it('statut « Inactif » ↔ actif', async () => {
    const c = await client('LAMY')
    const r = await admin.patch(`/api/clients/${c.id}`).send({ statut: 'Inactif' }).expect(200)
    expect(r.body.data).toMatchObject({ statut: 'Inactif', actif: false })
    const r2 = await admin.patch(`/api/clients/${c.id}`).send({ actif: true }).expect(200)
    expect(r2.body.data).toMatchObject({ statut: 'Client', actif: true })
  })

  it('groupe : un seul niveau, pas soi-même', async () => {
    const foncia = await client('FONCIA')
    const agence = await client('FONCIA DAMREMONT')
    const autre = await client('FONCIA LATOUR')
    await admin.patch(`/api/clients/${agence.id}`).send({ groupeId: foncia.id }).expect(200)
    await admin.patch(`/api/clients/${foncia.id}`).send({ groupeId: foncia.id }).expect(400)
    // FONCIA a des agences : il ne peut pas devenir l'agence d'un autre
    await admin.patch(`/api/clients/${foncia.id}`).send({ groupeId: autre.id }).expect(400)
    // DAMREMONT est une agence : il ne peut pas être un groupe
    await admin.patch(`/api/clients/${autre.id}`).send({ groupeId: agence.id }).expect(400)
  })

  it('groupes proposés par préfixe, puis rattachement validé', async () => {
    const foncia = await client('FONCIA')
    const a = await client('FONCIA DAMREMONT')
    const b = await client('Foncia Latour')
    await client('CABINET DUPONT')
    const p = await admin.get('/api/clients/groupes/propositions').expect(200)
    expect(p.body.data).toEqual([{ groupeId: foncia.id, groupeNom: 'FONCIA', agences: expect.arrayContaining([{ id: a.id, nom: a.nom }, { id: b.id, nom: b.nom }]) }])
    const r = await admin.post('/api/clients/groupes').send({ groupeId: foncia.id, clientIds: [a.id, b.id] }).expect(200)
    expect(r.body.data.rattaches).toBe(2)
    expect((await admin.get('/api/clients/groupes/propositions').expect(200)).body.data).toEqual([])
  })
})

describe('Agences et contacts', () => {
  it('un syndic a plusieurs agences, chacune un seul contact principal', async () => {
    const c = await client('ATRIUM GESTION')
    const nord = (await admin.post(`/api/clients/${c.id}/agences`).send({ nom: 'Agence Nord' }).expect(201)).body.data
    const sud = (await admin.post(`/api/clients/${c.id}/agences`).send({ nom: 'Agence Sud' }).expect(201)).body.data
    await admin.post(`/api/clients/${c.id}/agences`).send({ nom: 'Agence Nord' }).expect(409)

    const p1 = (await admin.post(`/api/clients/${c.id}/contacts`).send({ nom: 'Julie MARTIN', agenceId: nord.id, principal: true }).expect(201)).body.data
    const p2 = (await admin.post(`/api/clients/${c.id}/contacts`).send({ nom: 'Marc DURAND', agenceId: nord.id, principal: true }).expect(201)).body.data
    const s1 = (await admin.post(`/api/clients/${c.id}/contacts`).send({ nom: 'Léa PETIT', agenceId: sud.id, principal: true, fonction: 'Comptabilité' }).expect(201)).body.data
    expect(s1.fonction).toBe('Comptabilité')

    const liste = (await admin.get(`/api/clients/${c.id}/contacts`).expect(200)).body.data as { id: string; principal: boolean }[]
    const principal = (id: string) => liste.find((x) => x.id === id)!.principal
    expect([principal(p1.id), principal(p2.id), principal(s1.id)]).toEqual([false, true, true])
  })

  it('agence d’un autre client : refusée', async () => {
    const a = await client('A')
    const b = await client('B')
    const agB = (await admin.post(`/api/clients/${b.id}/agences`).send({ nom: 'Agence B' }).expect(201)).body.data
    await admin.post(`/api/clients/${a.id}/contacts`).send({ nom: 'X', agenceId: agB.id }).expect(400)
  })

  it('un mail d’un gestionnaire connu est rattaché à son contact, donc à son client', async () => {
    const c = await client('ORALIA')
    const avant = await mail('Julie Martin <j.martin@oralia.fr>')
    const contact = (await admin.post(`/api/clients/${c.id}/contacts`).send({ nom: 'Julie MARTIN', email: 'J.Martin@oralia.fr' }).expect(201)).body.data
    // Mail reçu avant la fiche contact : rattaché à sa création
    expect((await prisma.demandeMail.findUniqueOrThrow({ where: { id: avant.id } })).contactId).toBe(contact.id)
    const fiche = (await admin.get(`/api/contacts/${contact.id}`).expect(200)).body.data
    expect(fiche.stats.demandes).toBe(1)
    expect(fiche.mails[0]).toMatchObject({ id: avant.id, statut: 'À traiter', boite: 'Devis' })
  })

  it('a quitté l’agence : inactif, le remplaçant devient principal', async () => {
    const c = await client('CITYA')
    const ag = (await admin.post(`/api/clients/${c.id}/agences`).send({ nom: 'Citya Paris 15' }).expect(201)).body.data
    const part = (await admin.post(`/api/clients/${c.id}/contacts`).send({ nom: 'Partant', agenceId: ag.id, principal: true }).expect(201)).body.data
    const autre = await client('AUTRE')
    const etranger = (await admin.post(`/api/clients/${autre.id}/contacts`).send({ nom: 'Étranger' }).expect(201)).body.data
    await admin.post(`/api/contacts/${part.id}/quitter`).send({ remplacantId: etranger.id }).expect(400)
    const rempl = (await admin.post(`/api/clients/${c.id}/contacts`).send({ nom: 'Remplaçant' }).expect(201)).body.data
    const r = await admin.post(`/api/contacts/${part.id}/quitter`).send({ remplacantId: rempl.id, le: '2026-12-01' }).expect(200)
    expect(r.body.data).toMatchObject({ actif: false, principal: false, aQuitteLe: '2026-12-01', remplacantId: rempl.id })
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: rempl.id } })).toMatchObject({ principal: true, agenceId: ag.id })
  })
})

describe('Contacts proposés', () => {
  it('expéditeurs du domaine d’un client, pas encore contacts ; domaine partagé : le client des devis en premier', async () => {
    const atrium = await client('ATRIUM', { domaineEmail: 'atrium.fr' })
    const ifnor = await client('IFNOR', { domaineEmail: 'atrium.fr' })
    await client('PARTICULIER', { domaineEmail: 'gmail.com' })
    const devis = await prisma.devis.create({ data: { numero: 'CC26-1', clientId: ifnor.id, adresse: 'x', categorie: Categorie.COUVERTURE, descriptif: '', commentaires: '' } })
    await mail('Paul Roux <p.roux@atrium.fr>', { devisId: devis.id })
    await mail('p.roux@atrium.fr')
    await mail('Connu <connu@atrium.fr>')
    await mail('Toto <toto@gmail.com>')
    await admin.post(`/api/clients/${atrium.id}/contacts`).send({ nom: 'Connu', email: 'connu@atrium.fr' }).expect(201)

    const r = await admin.get('/api/contacts/suggestions').expect(200)
    expect(r.body.data).toEqual([{ email: 'p.roux@atrium.fr', nom: 'Paul Roux', nbMails: 2, dernierMail: expect.any(String), clientIds: [ifnor.id, atrium.id] }])
    expect((await admin.get(`/api/contacts/suggestions?clientId=${atrium.id}`).expect(200)).body.data).toHaveLength(1)
  })
})

describe('Fusion de clients', () => {
  it('déplace tous les dossiers, complète la fiche, supprime le doublon, journalise', async () => {
    const garde = await client('SERGIC', { telephone: '0102030405' })
    const doublon = await client('SERGIC SAS', { email: 'contact@sergic.com', siret: '12345678900012', code: 'CLT00042' })
    const membre = await client('SERGIC NORD', { groupeId: doublon.id })
    const base = { adresse: 'x', categorie: Categorie.COUVERTURE, descriptif: '', commentaires: '', clientId: doublon.id }
    await prisma.devis.create({ data: { numero: 'F-D1', ...base } })
    await prisma.intervention.create({ data: { numero: 'F-I1', ...base } })
    await prisma.chantier.create({ data: { numero: 'F-C1', devisNumeros: [], clientId: doublon.id, adresse: 'x', categorie: Categorie.COUVERTURE, equipes: '' } })
    await prisma.facture.create({ data: { numero: 'F-F1', clientId: doublon.id, situation: 'Situation 1', dateFacture: new Date(), montantTTC: 120 } })
    const agG = await prisma.agence.create({ data: { clientId: garde.id, nom: 'Paris' } })
    const agD = await prisma.agence.create({ data: { clientId: doublon.id, nom: 'paris' } })
    const agD2 = await prisma.agence.create({ data: { clientId: doublon.id, nom: 'Lyon' } })
    const ct = await prisma.contact.create({ data: { clientId: doublon.id, agenceId: agD.id, nom: 'Gestionnaire', principal: true } })

    await adci.post('/api/clients/fusionner').send({ garderId: garde.id, fusionnerIds: [doublon.id] }).expect(403)
    await admin.post('/api/clients/fusionner').send({ garderId: garde.id, fusionnerIds: [garde.id] }).expect(400)

    const avant = await Promise.all([prisma.devis.count(), prisma.intervention.count(), prisma.chantier.count(), prisma.facture.count()])
    const r = await admin.post('/api/clients/fusionner').send({ garderId: garde.id, fusionnerIds: [doublon.id] }).expect(200)
    expect(r.body.data.client).toMatchObject({ telephone: '0102030405', email: 'contact@sergic.com', siret: '12345678900012', code: 'CLT00042' })
    expect(r.body.data.deplaces).toMatchObject({ devis: 1, interventions: 1, chantiers: 1, factures: 1, contacts: 1, agences: 2, agencesDeGroupe: 1 })

    // Rien n'est perdu : mêmes totaux, tout chez le client gardé
    expect(await Promise.all([prisma.devis.count(), prisma.intervention.count(), prisma.chantier.count(), prisma.facture.count()])).toEqual(avant)
    for (const m of [prisma.devis, prisma.intervention, prisma.chantier, prisma.facture] as unknown as { count: (a: object) => Promise<number> }[])
      expect(await m.count({ where: { clientId: doublon.id } })).toBe(0)
    expect(await prisma.client.findUnique({ where: { id: doublon.id } })).toBeNull()
    expect(await prisma.client.findUniqueOrThrow({ where: { id: membre.id } })).toMatchObject({ groupeId: garde.id })
    // Agence de même nom fusionnée, l'autre déplacée ; le contact suit
    expect(await prisma.agence.findUnique({ where: { id: agD.id } })).toBeNull()
    expect(await prisma.agence.findUniqueOrThrow({ where: { id: agD2.id } })).toMatchObject({ clientId: garde.id })
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: ct.id } })).toMatchObject({ clientId: garde.id, agenceId: agG.id })
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entite: 'Client', entiteId: garde.id } })
    expect(log).toMatchObject({ action: 'fusion', changements: expect.objectContaining({ fusionnes: [expect.objectContaining({ id: doublon.id })] }) })
  })
})
