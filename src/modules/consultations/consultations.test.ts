// Consultations fournisseurs : brouillon → validation → demande de prix par mail → comparatif → commandes → clôture.
import request from 'supertest'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { env } from '../../config/env.ts'
import { Categorie, Role, TypeClient } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const DOMAINE = '@consultation.test'
type Agent = ReturnType<typeof request.agent>
const agents: Record<string, Agent> = {}
const ids: Record<string, string> = {}
let chantierId = ''
let cfId = ''

async function nettoyer() {
  await prisma.commandeFournisseur.deleteMany({ where: { creeParNom: { endsWith: ' CONS' } } })
  await prisma.consultationFournisseur.deleteMany({ where: { OR: [{ chantier: { numero: { startsWith: 'CCONS-' } } }, { creeParNom: { endsWith: ' CONS' } }] } })
  await prisma.chantier.deleteMany({ where: { numero: { startsWith: 'CCONS-' } } })
  await prisma.client.deleteMany({ where: { nom: 'CLIENT CONSULTATION' } })
  await prisma.fournisseur.deleteMany({ where: { nom: { startsWith: 'CONS ' } } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: DOMAINE } } })
}

beforeAll(async () => {
  await nettoyer()
  const passwordHash = await hashPassword(PASSWORD)
  const comptes: [string, Role, object?][] = [
    ['dir', Role.DIRECTION],
    ['adv', Role.ADCI],
    ['ca', Role.CHARGE_AFFAIRES],
    ['advsansmarges', Role.ADCI, { droits: { accordes: [], retires: ['marges'] } }],
  ]
  for (const [cle, role, extra] of comptes) {
    const u = await prisma.utilisateur.create({ data: { prenom: cle, nom: 'CONS', email: `${cle}${DOMAINE}`, role, passwordHash, ...extra } })
    ids[cle] = u.id
    agents[cle] = request.agent(app)
    await agents[cle].post('/api/auth/login').send({ email: `${cle}${DOMAINE}`, password: PASSWORD }).expect(200)
  }
  const clientId = (await prisma.client.create({ data: { nom: 'CLIENT CONSULTATION', type: TypeClient.SYNDIC } })).id
  chantierId = (
    await prisma.chantier.create({
      data: {
        numero: 'CCONS-1',
        designation: 'Réfection de la couverture',
        devisNumeros: [],
        adresse: '3 rue Essai',
        codePostal: '75011',
        ville: 'Paris',
        clientId,
        categorie: Categorie.COUVERTURE,
        equipes: '',
        budget: { avancement: null, etude: { fournitures: 5000 }, avenants: { fournitures: 500 }, engagement: {}, realise: {} },
      },
    })
  ).id
  ids.negoce = (await prisma.fournisseur.create({ data: { nom: 'CONS Négoce', email: 'devis@negoce.example.com' } })).id
  ids.zinc = (await prisma.fournisseur.create({ data: { nom: 'CONS Zinc', email: 'offres@zinc.example.com' } })).id
  ids.sansmail = (await prisma.fournisseur.create({ data: { nom: 'CONS Sans mail' } })).id
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

const ligne = (id: string, designation: string, quantite: number | null, extra: object = {}) => ({ id, type: 'article', designation, reference: null, quantite, unite: 'u', prix: {}, retenuId: null, ...extra })

describe('consultations fournisseurs', () => {
  it('brouillon : numéro provisoire, prérempli depuis le chantier, contrôles avant validation', async () => {
    await agents.ca.post('/api/consultations').send({ type: 'Chantier', chantierId }).expect(404) // hors de son périmètre
    await agents.adv.post('/api/consultations').send({ type: 'Chantier' }).expect(400)
    const c = (await agents.adv.post('/api/consultations').send({ type: 'Chantier', chantierId }).expect(201)).body.data
    cfId = c.id
    expect(c).toMatchObject({ statut: 'Brouillon', numero: null, objet: 'Réfection de la couverture', adresseLivraison: '3 rue Essai 75011 Paris', acheteur: 'adv CONS', poste: 'Fournitures' })
    expect(c.provisoire).toBeGreaterThan(0)
    expect(c.budget).toEqual({ prevu: 5500, engage: 0, droit: 5500 })
    expect((await agents.advsansmarges.get(`/api/consultations/${cfId}`).expect(200)).body.data.budget).toBeNull()
    await agents.ca.get(`/api/consultations/${cfId}`).expect(404)

    const v = await agents.adv.post(`/api/consultations/${cfId}/valider`).expect(400)
    expect(v.body.error.details.bloquants).toEqual(['Au moins un fournisseur', 'Au moins un article'])
  })

  it('fournisseurs et articles : prix gardés pour les seuls fournisseurs consultés', async () => {
    for (const f of [ids.negoce, ids.zinc, ids.sansmail]) await agents.adv.post(`/api/consultations/${cfId}/participants`).send({ fournisseurId: f }).expect(200)
    await agents.adv.post(`/api/consultations/${cfId}/participants`).send({ fournisseurId: ids.zinc }).expect(409)
    const c = (await agents.adv.get(`/api/consultations/${cfId}`).expect(200)).body.data
    const [n, z] = c.participants
    expect(c.participants.map((p: { nom: string; email: string | null }) => [p.nom, p.email])).toEqual([
      ['CONS Négoce', 'devis@negoce.example.com'],
      ['CONS Zinc', 'offres@zinc.example.com'],
      ['CONS Sans mail', null],
    ])
    const r = (
      await agents.adv
        .patch(`/api/consultations/${cfId}`)
        .send({
          dateReponse: '2020-01-10',
          lignes: [
            { id: 't', type: 'texte', designation: 'Lot zinguerie', reference: 'x', quantite: 3, unite: 'u', prix: { [n.id]: 1 }, retenuId: n.id },
            ligne('a', 'Bande de rive zinc', 10, { prix: { [n.id]: 12, [z.id]: 11, inconnu: 1 } }),
            ligne('b', 'Crochets', 100, { prix: { [n.id]: 0.5 }, retenuId: 'inconnu' }),
          ],
        })
        .expect(200)
    ).body.data
    expect(r.lignes[0]).toMatchObject({ type: 'texte', quantite: null, prix: {}, retenuId: null })
    expect(r.lignes[1].prix).toEqual({ [n.id]: 12, [z.id]: 11 })
    expect(r.lignes[2].retenuId).toBeNull()
  })

  it('validée : numéro CF, un mail par fournisseur sans les prix des autres, retard signalé', async () => {
    const c = (await agents.adv.post(`/api/consultations/${cfId}/valider`).expect(200)).body.data
    expect(c.statut).toBe('En cours')
    expect(c.numero).toMatch(/^CF-\d{7}$/)
    const a = (await agents.adv.get(`/api/consultations/${cfId}/envoi`).expect(200)).body.data
    expect(a.sansMail).toEqual(['CONS Sans mail'])
    expect(a.objet).toBe(`Demande de prix ${c.numero} · Réfection de la couverture`)

    const dossier = await mkdtemp(path.join(os.tmpdir(), 'gd-cons-'))
    Object.assign(env, { ENVOI_MAIL: 'dossier', ENVOI_MAIL_DOSSIER: dossier })
    try {
      const r = (await agents.adv.post(`/api/consultations/${cfId}/envoyer`).send({}).expect(200)).body.data
      expect(r.participants.map((p: { envoyeLe: string | null }) => !!p.envoyeLe)).toEqual([true, true, false])
      expect(r.suivi.at(-1).texte).toBe('Demande de prix envoyée par mail à CONS Négoce, CONS Zinc · sans adresse mail : CONS Sans mail')
      const fichiers = await readdir(dossier)
      expect(fichiers).toHaveLength(2)
      const emls = await Promise.all(fichiers.map((f) => readFile(path.join(dossier, f), 'utf8')))
      expect(emls.some((e) => e.includes('To: devis@negoce.example.com') && !e.includes('zinc.example.com'))).toBe(true)
      for (const e of emls) expect(e).not.toMatch(/12,00|11,00/) // aucun prix dans la demande
      // Déjà envoyée à tous ceux qui ont un mail
      await agents.adv.post(`/api/consultations/${cfId}/envoyer`).send({}).expect(409)
    } finally {
      Object.assign(env, { ENVOI_MAIL: 'off' })
      await rm(dossier, { recursive: true, force: true })
    }
    const liste = (await agents.adv.get('/api/consultations').expect(200)).body.data.find((l: { id: string }) => l.id === cfId)
    expect(liste).toMatchObject({ enRetard: true, nbFournisseurs: 3, nbReponses: 0 })
  })

  it('comparatif → commandes par fournisseur retenu, engagement du budget, puis clôture', async () => {
    let c = (await agents.adv.get(`/api/consultations/${cfId}`).expect(200)).body.data
    const [n, z] = c.participants
    await agents.adv.patch(`/api/consultations/participants/${n.id}`).send({ repondu: true, fraisPort: 20 }).expect(200)
    c = (await agents.adv.patch(`/api/consultations/participants/${z.id}`).send({ repondu: true }).expect(200)).body.data
    expect(c.suivi.at(-1).texte).toBe('Offre reçue de CONS Zinc')
    const g = await agents.adv.post(`/api/consultations/${cfId}/generer`).expect(400)
    expect(g.body.error.details.bloquants).toEqual(['2 article(s) sans offre retenue'])

    const lignes = c.lignes.map((l: { id: string }) => (l.id === 'a' ? { ...l, retenuId: z.id } : l.id === 'b' ? { ...l, retenuId: n.id } : l))
    await agents.adv.patch(`/api/consultations/${cfId}`).send({ lignes }).expect(200)
    c = (await agents.adv.post(`/api/consultations/${cfId}/generer`).expect(200)).body.data
    expect(c.statut).toBe('En commande')
    expect(c.droits.modifier).toBe(false)
    expect(c.commandes.map((k: { fournisseurNom: string; montantHT: number; fraisPort: number }) => [k.fournisseurNom, k.montantHT, k.fraisPort])).toEqual([
      ['CONS Négoce', 50, 20],
      ['CONS Zinc', 110, 0],
    ])
    expect(c.budget).toEqual({ prevu: 5500, engage: 180, droit: 5320 })

    // Retour au comparatif tant que rien n'est envoyé
    c = (await agents.adv.post(`/api/consultations/${cfId}/rouvrir`).expect(200)).body.data
    expect(c).toMatchObject({ statut: 'En cours', commandes: [] })
    c = (await agents.adv.post(`/api/consultations/${cfId}/generer`).expect(200)).body.data

    const k = c.commandes[0]
    expect(k.numero).toMatch(/^BC-\d{7}$/)
    const ap = (await agents.adv.get(`/api/commandes/${k.id}/apercu`).expect(200)).body.data
    expect(ap.html).toContain('Crochets')
    expect(ap.html).not.toContain('Bande de rive') // ligne retenue chez l'autre fournisseur
    const dossier = await mkdtemp(path.join(os.tmpdir(), 'gd-cons-'))
    Object.assign(env, { ENVOI_MAIL: 'dossier', ENVOI_MAIL_DOSSIER: dossier })
    try {
      const cmd = (await agents.adv.post(`/api/commandes/${k.id}/envoyer`).expect(200)).body.data
      expect(cmd).toMatchObject({ statut: 'Commandée', consultation: { id: cfId }, envoi: { par: 'adv CONS' } })
      c = (await agents.adv.get(`/api/consultations/${cfId}`).expect(200)).body.data
      expect(c.commandes[0]).toMatchObject({ statut: 'Commandée', envoyeePar: 'adv CONS' })
      const eml = await readFile(path.join(dossier, (await readdir(dossier))[0]), 'utf8')
      expect(eml).toContain('To: devis@negoce.example.com')
    } finally {
      Object.assign(env, { ENVOI_MAIL: 'off' })
      await rm(dossier, { recursive: true, force: true })
    }
    // Une commande envoyée : plus de retour au comparatif
    expect(c.droits.rouvrir).toBe(false)
    await agents.adv.post(`/api/consultations/${cfId}/rouvrir`).expect(403)
    c = (await agents.adv.post(`/api/consultations/${cfId}/cloturer`).expect(200)).body.data
    expect(c.statut).toBe('Clôturée')
    c = (await agents.adv.post(`/api/consultations/${cfId}/rouvrir`).expect(200)).body.data
    expect(c.statut).toBe('En commande')
    await agents.dir.delete(`/api/consultations/${cfId}`).expect(403) // seul un brouillon se supprime
  })

  it('dupliquer : mêmes fournisseurs et articles, sans prix ni choix ; brouillon supprimable', async () => {
    const d = (await agents.adv.post(`/api/consultations/${cfId}/dupliquer`).expect(201)).body.data
    expect(d).toMatchObject({ statut: 'Brouillon', numero: null, commandes: [] })
    expect(d.participants).toHaveLength(3)
    expect(d.lignes.every((l: { prix: object; retenuId: string | null }) => !Object.keys(l.prix).length && !l.retenuId)).toBe(true)
    expect(d.lignes.map((l: { designation: string }) => l.designation)).toEqual(['Lot zinguerie', 'Bande de rive zinc', 'Crochets'])
    // Stock : sans chantier
    const s = (await agents.adv.post('/api/consultations').send({ type: 'Stock' }).expect(201)).body.data
    expect(s).toMatchObject({ chantier: null, budget: null })
    await agents.ca.delete(`/api/consultations/${s.id}`).expect(404)
    await agents.adv.delete(`/api/consultations/${s.id}`).expect(200)
    await agents.adv.delete(`/api/consultations/${d.id}`).expect(200)
  })
})
