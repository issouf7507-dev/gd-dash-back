// Commandes fournisseurs : brouillon → validation → envoi, relance, confirmation → BL (reliquat, livrée) → clôture.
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
const DOMAINE = '@commande.test'
type Agent = ReturnType<typeof request.agent>
const agents: Record<string, Agent> = {}
const ids: Record<string, string> = {}
let chantierId = ''
let bcId = ''

async function nettoyer() {
  await prisma.commandeFournisseur.deleteMany({ where: { creeParNom: { endsWith: ' CMD' } } })
  await prisma.chantier.deleteMany({ where: { numero: { startsWith: 'CCMD-' } } })
  await prisma.client.deleteMany({ where: { nom: 'CLIENT COMMANDE' } })
  await prisma.fournisseur.deleteMany({ where: { nom: { startsWith: 'CMD ' } } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: DOMAINE } } })
}

/** Le mail écrit dans un dossier temporaire par l'action */
async function avecMails<T>(action: () => Promise<T>) {
  const dossier = await mkdtemp(path.join(os.tmpdir(), 'gd-cmd-'))
  Object.assign(env, { ENVOI_MAIL: 'dossier', ENVOI_MAIL_DOSSIER: dossier })
  try {
    const r = await action()
    const emls = await Promise.all((await readdir(dossier)).map((f) => readFile(path.join(dossier, f), 'utf8')))
    return { r, emls }
  } finally {
    Object.assign(env, { ENVOI_MAIL: 'off' })
    await rm(dossier, { recursive: true, force: true })
  }
}

beforeAll(async () => {
  await nettoyer()
  const passwordHash = await hashPassword(PASSWORD)
  const comptes: [string, Role][] = [
    ['adv', Role.ADCI],
    ['ca', Role.CHARGE_AFFAIRES],
  ]
  for (const [cle, role] of comptes) {
    const u = await prisma.utilisateur.create({ data: { prenom: cle, nom: 'CMD', email: `${cle}${DOMAINE}`, role, passwordHash } })
    ids[cle] = u.id
    agents[cle] = request.agent(app)
    await agents[cle].post('/api/auth/login').send({ email: `${cle}${DOMAINE}`, password: PASSWORD }).expect(200)
  }
  const clientId = (await prisma.client.create({ data: { nom: 'CLIENT COMMANDE', type: TypeClient.SYNDIC } })).id
  chantierId = (
    await prisma.chantier.create({
      data: {
        numero: 'CCMD-1',
        designation: 'Zinguerie',
        devisNumeros: [],
        adresse: '5 rue Essai',
        codePostal: '75010',
        clientId,
        categorie: Categorie.COUVERTURE,
        equipes: '',
        budget: { avancement: null, etude: { fournitures: 1000 }, avenants: {}, engagement: {}, realise: {} },
      },
    })
  ).id
  ids.negoce = (await prisma.fournisseur.create({ data: { nom: 'CMD Négoce', email: 'achats@negoce.example.com' } })).id
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

const article = (id: string, designation: string, quantite: number, prixUnitaire: number | null, remise: number | null = null) => ({
  id,
  type: 'article',
  designation,
  reference: null,
  quantite,
  unite: 'u',
  prixUnitaire,
  remise,
})

describe('commandes fournisseurs', () => {
  it('brouillon : contrôles, montant avec remise, puis validation BC', async () => {
    await agents.ca.post('/api/commandes').send({ type: 'Chantier', chantierId }).expect(404)
    const c = (await agents.adv.post('/api/commandes').send({ type: 'Chantier', chantierId }).expect(201)).body.data
    bcId = c.id
    expect(c).toMatchObject({ statut: 'Brouillon', numero: null, objet: 'Zinguerie', adresseLivraison: '5 rue Essai 75010' })
    const v = await agents.adv.post(`/api/commandes/${bcId}/valider`).expect(400)
    expect(v.body.error.details.bloquants).toEqual(['Fournisseur', 'Au moins un article'])

    const r = (
      await agents.adv
        .patch(`/api/commandes/${bcId}`)
        .send({
          fournisseurId: ids.negoce,
          contact: 'M. Martin',
          fraisPort: 15,
          dateLivraison: '2020-02-01',
          lignes: [article('a', 'Bande de rive', 10, 20, 10), article('b', 'Crochets', 100, 0.5), { ...article('t', 'Livraison matin', 3, 9), type: 'texte' }],
        })
        .expect(200)
    ).body.data
    expect(r.montantHT).toBe(230) // 10 × 20 − 10 % + 100 × 0,5
    expect(r.lignes[2]).toMatchObject({ type: 'texte', quantite: null, prixUnitaire: null })
    expect(r.budget).toEqual({ prevu: 1000, engage: 0, droit: 1000 }) // un brouillon n'engage rien

    const ok = (await agents.adv.post(`/api/commandes/${bcId}/valider`).expect(200)).body.data
    expect(ok.statut).toBe('Commandée')
    expect(ok.numero).toMatch(/^BC-\d{7}$/)
    expect(ok.dateCommande).toBe(new Date().toISOString().slice(0, 10))
    expect(ok.budget).toEqual({ prevu: 1000, engage: 245, droit: 755 })
  })

  it('envoi, modification à renvoyer, relance, confirmation', async () => {
    await agents.adv.post(`/api/commandes/${bcId}/relancer`).send({}).expect(403) // pas encore envoyée
    const { r, emls } = await avecMails(() => agents.adv.post(`/api/commandes/${bcId}/envoyer`).expect(200))
    expect(r.body.data.envoi).toMatchObject({ par: 'adv CMD', aRenvoyer: false })
    expect(emls).toHaveLength(1)
    expect(emls[0]).toContain('To: achats@negoce.example.com')

    const m = (await agents.adv.patch(`/api/commandes/${bcId}`).send({ mentions: 'Livraison sur palette' }).expect(200)).body.data
    expect(m.envoi.aRenvoyer).toBe(true)
    expect(m.suivi.at(-1).texte).toBe('Commande modifiée après envoi : à renvoyer au fournisseur')
    await agents.adv.patch(`/api/commandes/${bcId}`).send({ fournisseurId: null }).expect(409)

    const rel = await avecMails(() => agents.adv.post(`/api/commandes/${bcId}/relancer`).send({ message: 'Urgent : chantier bloqué' }).expect(200))
    expect(rel.r.body.data.envoi.relances).toBe(1)
    expect(rel.emls[0]).toContain('Urgent : chantier bloqu')

    const conf = (await agents.adv.post(`/api/commandes/${bcId}/confirmer`).expect(200)).body.data
    expect(conf.statut).toBe('Confirmée')
    const liste = (await agents.adv.get('/api/commandes').expect(200)).body.data.find((l: { id: string }) => l.id === bcId)
    expect(liste).toMatchObject({ enRetard: true, envoyee: true, montantHT: 245, tauxLivraison: 0 })
  })

  it('bons de livraison : reliquat puis livrée, lignes figées, clôture et réouverture', async () => {
    const rel = (await agents.adv.post(`/api/commandes/${bcId}/livraisons`).send({ numeroBL: 'BL-1', date: '2020-02-01', lignes: [{ ligneId: 'a', quantite: 10 }, { ligneId: 'b', quantite: 40 }] }).expect(200)).body.data
    expect(rel.statut).toBe('Reliquat')
    expect(rel.droits).toMatchObject({ modifier: false, annuler: false })
    await agents.adv.patch(`/api/commandes/${bcId}`).send({ objet: 'Autre' }).expect(403)
    await agents.adv.post(`/api/commandes/${bcId}/livraisons`).send({ numeroBL: 'BL-0', date: '2020-02-01', lignes: [{ ligneId: 'inconnue', quantite: 3 }] }).expect(400)
    const liste = (await agents.adv.get('/api/commandes').expect(200)).body.data.find((l: { id: string }) => l.id === bcId)
    expect(liste.tauxLivraison).toBeCloseTo(200 / 230)

    const liv = (await agents.adv.post(`/api/commandes/${bcId}/livraisons`).send({ numeroBL: 'BL-2', date: '2020-02-03', lignes: [{ ligneId: 'b', quantite: 60 }] }).expect(200)).body.data
    expect(liv.statut).toBe('Livrée')
    expect(liv.suivi.at(-1).texte).toBe('Bon de livraison BL-2 saisi (1 ligne(s)) · commande livrée en totalité')
    // BL supprimé : retour en reliquat
    const sans = (await agents.adv.delete(`/api/commandes/livraisons/${liv.livraisons[1].id}`).expect(200)).body.data
    expect(sans.statut).toBe('Reliquat')
    const clo = (await agents.adv.post(`/api/commandes/${bcId}/cloturer`).expect(200)).body.data
    expect(clo.statut).toBe('Clôturée')
    expect(clo.suivi.at(-1).texte).toBe('Commande clôturée sans livraison complète (reliquat)')
    expect((await agents.adv.post(`/api/commandes/${bcId}/retablir`).expect(200)).body.data.statut).toBe('Reliquat')
    await agents.adv.delete(`/api/commandes/${bcId}`).expect(403)
  })

  it('annulation avec motif (n’engage plus le budget), duplication, stock', async () => {
    const d = (await agents.adv.post(`/api/commandes/${bcId}/dupliquer`).expect(201)).body.data
    expect(d).toMatchObject({ statut: 'Brouillon', numero: null, livraisons: [], montantHT: 230, fournisseur: { nom: 'CMD Négoce' } })
    expect(d.envoi.le).toBeNull()
    await agents.adv.post(`/api/commandes/${d.id}/valider`).expect(200)
    await agents.adv.post(`/api/commandes/${d.id}/annuler`).send({}).expect(400)
    const an = (await agents.adv.post(`/api/commandes/${d.id}/annuler`).send({ motif: 'Doublon' }).expect(200)).body.data
    expect(an.statut).toBe('Annulée')
    expect(an.budget.engage).toBe(245) // seule la première commande engage
    expect((await agents.adv.post(`/api/commandes/${d.id}/retablir`).expect(200)).body.data.statut).toBe('Commandée')

    const s = (await agents.adv.post('/api/commandes').send({ type: 'Stock', fournisseurId: ids.negoce }).expect(201)).body.data
    expect(s).toMatchObject({ chantier: null, budget: null, fournisseur: { nom: 'CMD Négoce' } })
    await agents.adv.delete(`/api/commandes/${s.id}`).expect(200)
  })
})
