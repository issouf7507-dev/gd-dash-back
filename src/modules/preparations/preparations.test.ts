// Préparation des travaux : bureau → avis du référent → validation par un superviseur, contrôles bloquants, déboursé habilité.
import request from 'supertest'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { env } from '../../config/env.ts'
import { Categorie, Role, TypeClient, TypeIntervenant } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const DOMAINE = '@preparation.test'
type Agent = ReturnType<typeof request.agent>
const agents: Record<string, Agent> = {}
const ids: Record<string, string> = {}
let chantierId = ''
let prepId = ''

async function nettoyer() {
  await prisma.preparationChantier.deleteMany({ where: { chantier: { numero: { startsWith: 'CPREP-' } } } })
  await prisma.chantier.deleteMany({ where: { numero: { startsWith: 'CPREP-' } } })
  await prisma.immeuble.deleteMany({ where: { cle: { startsWith: 'prep-test|' } } })
  await prisma.habilitationTechnicien.deleteMany({ where: { intervenant: { nom: { startsWith: 'PREP ' } } } })
  await prisma.intervenant.deleteMany({ where: { nom: { startsWith: 'PREP ' } } })
  await prisma.client.deleteMany({ where: { nom: 'CLIENT PREPARATION' } })
  await prisma.fournisseur.deleteMany({ where: { nom: { startsWith: 'PREP ' } } })
  await prisma.notification.deleteMany({ where: { utilisateur: { email: { endsWith: DOMAINE } } } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: DOMAINE } } })
}

beforeAll(async () => {
  await nettoyer()
  const passwordHash = await hashPassword(PASSWORD)
  const comptes: [string, Role, object?][] = [
    ['dir', Role.DIRECTION],
    ['adv', Role.ADCI],
    ['ca', Role.CHARGE_AFFAIRES],
    ['cond', Role.CONDUCTEUR],
    ['advsansmarges', Role.ADCI, { droits: { accordes: [], retires: ['marges'] } }],
  ]
  for (const [cle, role, extra] of comptes) {
    const u = await prisma.utilisateur.create({ data: { prenom: cle, nom: 'PREP', email: `${cle}${DOMAINE}`, role, passwordHash, ...extra } })
    ids[cle] = u.id
    agents[cle] = request.agent(app)
    await agents[cle].post('/api/auth/login').send({ email: `${cle}${DOMAINE}`, password: PASSWORD }).expect(200)
  }
  const clientId = (await prisma.client.create({ data: { nom: 'CLIENT PREPARATION', type: TypeClient.SYNDIC } })).id
  const immeuble = await prisma.immeuble.create({ data: { cle: 'prep-test|75012', adresse: '12 rue Exemple', codePostal: '75012', gardien: 'M. Exemple', accesToiture: 'Clé de la terrasse chez le gardien', codesAcces: 'Porte A 1234' } })
  // Chantier hors du périmètre du chargé d'affaires (il n'en est ni chargé ni conducteur)
  chantierId = (
    await prisma.chantier.create({ data: { numero: 'CPREP-1', devisNumeros: ['DGD-1'], adresse: '12 rue Exemple', codePostal: '75012', clientId, categorie: Categorie.COUVERTURE, equipes: '', immeubleId: immeuble.id } })
  ).id
  ids.lea = (await prisma.intervenant.create({ data: { nom: 'PREP Léa', type: TypeIntervenant.INTERNE, specialites: [] } })).id
  ids.sami = (await prisma.intervenant.create({ data: { nom: 'PREP Sami', type: TypeIntervenant.INTERNE, specialites: [] } })).id
  await prisma.habilitationTechnicien.create({ data: { intervenantId: ids.sami, libelle: 'Travaux sur cordes' } })
  ids.toits = (await prisma.intervenant.create({ data: { nom: 'PREP Toits', type: TypeIntervenant.SOUS_TRAITANT, societe: 'Toits Démo', specialites: [] } })).id
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('préparation des travaux', () => {
  it('ouverte par le bureau, préremplie depuis l’immeuble, sans jamais exposer les codes', async () => {
    await agents.ca.post('/api/preparations').send({ chantierId }).expect(404) // hors de son périmètre
    const r = (await agents.adv.post('/api/preparations').send({ chantierId }).expect(200)).body.data
    prepId = r.id
    expect(r).toMatchObject({ statut: 'Brouillon', contactSite: 'M. Exemple', accesTexte: 'Clé de la terrasse chez le gardien', immeuble: { aDesCodes: true } })
    expect(JSON.stringify(r)).not.toContain('1234')
    expect(r.bloquants).toContain('Accès et contact à confirmer')
    await agents.adv.post('/api/preparations').send({ chantierId }).expect(409)
    expect((await agents.adv.get(`/api/preparations/chantier/${chantierId}`).expect(200)).body.data).toMatchObject({ id: prepId, statut: 'Brouillon' })
  })

  it('refuse un code dans le parcours d’accès', async () => {
    await agents.adv
      .patch(`/api/preparations/${prepId}`)
      .send({ parcoursAcces: [{ repere: 'Bâtiment A', mode: 'Digicode 45821' }] })
      .expect(400)
    await agents.adv
      .patch(`/api/preparations/${prepId}`)
      .send({ parcoursAcces: [{ repere: 'Bâtiment A', mode: 'Digicode' }, { repere: '', mode: '' }, { repere: 'Sas', mode: 'Badge à la loge' }], accesConfirme: true, typeActivite: 'Réparation' })
      .expect(200)
      .then((r) => expect(r.body.data.parcoursAcces).toEqual([{ repere: 'Bâtiment A', mode: 'Digicode' }, { repere: 'Sas', mode: 'Badge à la loge' }]))
  })

  it('sollicite le référent (date exigée) ; le référent voit la fiche hors de son périmètre et est notifié', async () => {
    await agents.adv.patch(`/api/preparations/${prepId}`).send({ referentId: ids.ca }).expect(200)
    await agents.adv.post(`/api/preparations/${prepId}/solliciter`).expect(400)
    await agents.adv.patch(`/api/preparations/${prepId}`).send({ reponseAttendueLe: '2027-01-08', propositionBureau: 'Léa et Sami sur deux jours.' }).expect(200)
    const r = (await agents.adv.post(`/api/preparations/${prepId}/solliciter`).expect(200)).body.data
    expect(r.statut).toBe('Avis demandé')
    expect(r.suivi.at(-1).texte).toContain('réponse attendue le 08/01/2027')
    const n = await prisma.notification.findFirst({ where: { utilisateurId: ids.ca, type: 'preparation' } })
    expect(n?.lien).toBe(`/chantiers/preparations/${prepId}`)
    expect((await agents.ca.get(`/api/preparations/${prepId}`).expect(200)).body.data.droits).toMatchObject({ modifier: true, transmettre: true, valider: false })
    expect((await agents.ca.get('/api/preparations').expect(200)).body.data.map((l: { id: string }) => l.id)).toContain(prepId)
  })

  it('relance par mail : bureau seulement, tant que l’avis est attendu, notée au fil de suivi', async () => {
    expect((await agents.adv.get(`/api/preparations/${prepId}`).expect(200)).body.data.droits.relancer).toBe(true)
    expect((await agents.ca.get(`/api/preparations/${prepId}`).expect(200)).body.data.droits.relancer).toBe(false) // le référent ne se relance pas
    await agents.ca.post(`/api/preparations/${prepId}/relancer`).send({}).expect(403)
    const r = (await agents.adv.post(`/api/preparations/${prepId}/relancer`).send({ message: 'Le client attend la date.' }).expect(200)).body.data
    expect(r.statut).toBe('Avis demandé')
    expect(r.suivi.at(-1).texte).toBe('Relance envoyée par mail à ca PREP : Le client attend la date.')
    expect(await prisma.notification.count({ where: { utilisateurId: ids.ca, titre: { startsWith: 'Relance' } } })).toBe(1)
  })

  it('photos et documents : ajout, lecture réservée à la fiche, suppression', async () => {
    const envoyer = (agent: Agent, nom: string, contenu: Buffer) =>
      agent.post(`/api/preparations/${prepId}/pieces`).set('Content-Type', 'application/octet-stream').set('X-Nom-Fichier', encodeURIComponent(nom)).send(contenu)
    await envoyer(agents.adv, 'script.exe', Buffer.from('x')).expect(400)
    const r = (await envoyer(agents.ca, 'Plan toiture.pdf', Buffer.from('%PDF-1.4 plan')).expect(200)).body.data
    expect(r.pieces).toEqual([expect.objectContaining({ nom: 'Plan toiture.pdf', type: 'application/pdf', taille: 13, ajouteePar: 'ca PREP' })])
    const pieceId = r.pieces[0].id
    const lu = await agents.adv.get(`/api/preparations/pieces/${pieceId}`).expect(200)
    expect(lu.headers['content-type']).toContain('application/pdf')
    expect(lu.body.toString()).toContain('%PDF-1.4 plan')
    const autre = await prisma.utilisateur.create({ data: { prenom: 'autre', nom: 'PREP', email: `autre${DOMAINE}`, role: Role.CHARGE_AFFAIRES, passwordHash: await hashPassword(PASSWORD) } })
    const intrus = request.agent(app)
    await intrus.post('/api/auth/login').send({ email: autre.email, password: PASSWORD }).expect(200)
    await intrus.get(`/api/preparations/pieces/${pieceId}`).expect(404) // fiche hors de son périmètre
    await intrus.delete(`/api/preparations/pieces/${pieceId}`).expect(404)
    expect((await agents.adv.delete(`/api/preparations/pieces/${pieceId}`).expect(200)).body.data.pieces).toEqual([])
  })

  it('photos : commentaire, cases de diffusion et ordre', async () => {
    const envoyer = (nom: string) =>
      agents.adv.post(`/api/preparations/${prepId}/pieces`).set('Content-Type', 'application/octet-stream').set('X-Nom-Fichier', encodeURIComponent(nom)).send(Buffer.from('img'))
    await envoyer('gouttiere.jpg').expect(200)
    const [a, b] = (await envoyer('solin.jpg').expect(200)).body.data.pieces
    expect([a.nom, b.nom, a.diffuserEquipe, a.commentaire]).toEqual(['gouttiere.jpg', 'solin.jpg', false, null])
    const m = (await agents.ca.patch(`/api/preparations/pieces/${b.id}`).send({ commentaire: ' Solin · priorité 1 ', diffuserEquipe: true }).expect(200)).body.data.pieces[1]
    expect(m).toMatchObject({ commentaire: 'Solin · priorité 1', diffuserEquipe: true, diffuserSousTraitant: false })
    await agents.adv.put(`/api/preparations/${prepId}/pieces/ordre`).send({ ids: [b.id] }).expect(409) // liste incomplète
    const o = (await agents.adv.put(`/api/preparations/${prepId}/pieces/ordre`).send({ ids: [b.id, a.id] }).expect(200)).body.data.pieces
    expect(o.map((x: { nom: string }) => x.nom)).toEqual(['solin.jpg', 'gouttiere.jpg'])
    for (const x of o) await agents.adv.delete(`/api/preparations/pieces/${x.id}`).expect(200)
  })

  it('déboursé visible et modifiable seulement avec l’habilitation « Marges et déboursés »', async () => {
    const debourse = { chiffrage: { MO: 840, FRN: 320, LOC: 400, ST: 0 }, preparation: { MO: 980, FRN: 350, LOC: 400, ST: 0 } }
    await agents.adv.patch(`/api/preparations/${prepId}`).send({ debourse }).expect(200)
    await agents.advsansmarges.patch(`/api/preparations/${prepId}`).send({ debourse: { chiffrage: { MO: 1 }, preparation: {} } }).expect(200)
    const sans = (await agents.advsansmarges.get(`/api/preparations/${prepId}`).expect(200)).body.data
    expect(sans.debourse).toBeNull()
    expect(sans.droits.voitDebourse).toBe(false)
    expect((await agents.adv.get(`/api/preparations/${prepId}`).expect(200)).body.data.debourse).toEqual(debourse)
  })

  it('le référent transmet ; la validation est bloquée tant qu’un point manque ; l’ADV ne valide pas', async () => {
    await agents.ca.post(`/api/preparations/${prepId}/transmettre`).expect(400) // avis vide
    await agents.ca
      .patch(`/api/preparations/${prepId}`)
      .send({ avisReferent: 'Garder le binôme déjà intervenu.', chefEquipeId: ids.lea, membresIds: [ids.sami, ids.sami], dureeJours: 2, heuresParJour: 7, besoinCordiste: true })
      .expect(200)
      .then((r) => {
        expect(r.body.data.heuresEstimees).toBe(28)
        expect(r.body.data.membres).toEqual([{ id: ids.sami, nom: 'PREP Sami', email: null, habilitations: ['Travaux sur cordes'] }])
      })
    const t = (await agents.ca.post(`/api/preparations/${prepId}/transmettre`).expect(200)).body.data
    expect(t.statut).toBe('À valider')
    expect(t.droits.modifier).toBe(false) // le référent ne modifie plus : au superviseur
    await agents.ca.patch(`/api/preparations/${prepId}`).send({ avisReferent: 'x' }).expect(403)

    await agents.adv.post(`/api/preparations/${prepId}/valider`).expect(403)
    const refus = await agents.cond.post(`/api/preparations/${prepId}/valider`).expect(400)
    expect(refus.body.error.message).toContain('Mission ou dates à corriger')
    expect(refus.body.error.message).toContain('Confirmer la qualification cordiste')
  })

  it('le superviseur renvoie à corriger (motif exigé), puis valide une fiche complète ; plus modifiable ensuite', async () => {
    await agents.cond.post(`/api/preparations/${prepId}/corriger`).send({ motif: ' ' }).expect(400)
    const c = (await agents.cond.post(`/api/preparations/${prepId}/corriger`).send({ motif: 'Dates et moyens à compléter' }).expect(200)).body.data
    expect(c).toMatchObject({ statut: 'À corriger', motifRetour: 'Dates et moyens à compléter' })
    expect(await prisma.notification.count({ where: { utilisateurId: ids.ca, titre: { contains: 'à corriger' } } })).toBe(1)

    await agents.ca
      .patch(`/api/preparations/${prepId}`)
      .send({ dateDebut: '2027-01-12', dateFin: '2027-01-13', heureRdv: '08:00', descriptif: 'Reprendre le solin sur 6 ml.', cordisteConfirme: true, materiel: ['Nacelle'], moyensConfirmes: true })
      .expect(200)
      .then((r) => expect(r.body.data.bloquants).toEqual([]))
    await agents.ca.post(`/api/preparations/${prepId}/transmettre`).expect(200)
    const v = (await agents.cond.post(`/api/preparations/${prepId}/valider`).expect(200)).body.data
    expect(v).toMatchObject({ statut: 'Validée', superviseur: { id: ids.cond }, motifRetour: null })
    expect(v.suivi.map((e: { etape: string }) => e.etape)).toEqual(['Brouillon', 'Avis demandé', 'Avis demandé', 'Avis demandé', 'À valider', 'À corriger', 'À valider', 'Validée'])
    await agents.adv.patch(`/api/preparations/${prepId}`).send({ descriptif: 'x' }).expect(403)
    await agents.adv.post(`/api/preparations/${prepId}/suivi`).send({ texte: 'Matériel vérifié la veille.' }).expect(200)
  })

  it('sous-traitance : sous-traitant, forfait et bon ADCI vérifié exigés', async () => {
    await agents.dir.post(`/api/preparations/${prepId}/corriger`).send({ motif: 'Passage en sous-traitance' }).expect(200)
    const r = (await agents.dir.patch(`/api/preparations/${prepId}`).send({ organisation: 'Sous-traitance' }).expect(200)).body.data
    expect(r.bloquants).toEqual(expect.arrayContaining(['Proposer un sous-traitant', 'Corriger le forfait', 'Rapprocher le bon de commande ADCI']))
    expect(r.bloquants).not.toContain('Choisir le chef d’équipe')
    const ok = (await agents.dir.patch(`/api/preparations/${prepId}`).send({ sousTraitantId: ids.toits, forfaitHT: 2400, bonAdci: 'BC-2027-015', bonAdciVerifie: true }).expect(200)).body.data
    expect(ok.bloquants).toEqual([])
    expect(ok.sousTraitant).toEqual({ id: ids.toits, nom: 'Toits Démo', email: null })
  })

  it('espace référent : la demande reçue, marquée lue à l’ouverture de la fiche', async () => {
    const d = (await agents.ca.get('/api/preparations/mes-demandes').expect(200)).body.data
    expect(d).toEqual([expect.objectContaining({ id: prepId, chantierNumero: 'CPREP-1', lue: true, attendu: true, demandeePar: 'adv PREP', propositionBureau: 'Léa et Sami sur deux jours.' })])
    expect((await agents.adv.get('/api/preparations/mes-demandes').expect(200)).body.data).toEqual([])
    const suivi = (await agents.adv.get(`/api/preparations/${prepId}`).expect(200)).body.data.suivi
    expect(suivi.filter((e: { texte: string }) => e.texte === 'Demande consultée dans GKF')).toHaveLength(1)
  })

  it('envoi au sous-traitant : bloqué sans validation, sans adresse ou photo sans commentaire ; puis réponse saisie par le bureau', async () => {
    const photo = (
      await agents.dir.post(`/api/preparations/${prepId}/pieces`).set('Content-Type', 'application/octet-stream').set('X-Nom-Fichier', encodeURIComponent('solin.jpg')).send(Buffer.from('img')).expect(200)
    ).body.data.pieces[0]
    await agents.dir.patch(`/api/preparations/pieces/${photo.id}`).send({ diffuserSousTraitant: true }).expect(200)
    expect((await agents.adv.get(`/api/preparations/${prepId}/diffusion`).expect(200)).body.data.bloquants).toContain('Préparation à valider d’abord (onglet 3)')
    await agents.adv.post(`/api/preparations/${prepId}/diffuser`).expect(403)
    await agents.dir.post(`/api/preparations/${prepId}/transmettre`).expect(200)
    await agents.dir.post(`/api/preparations/${prepId}/valider`).expect(200)

    const a = (await agents.adv.get(`/api/preparations/${prepId}/diffusion`).expect(200)).body.data
    expect(a.bloquants).toEqual(['Adresse mail du sous-traitant à renseigner (fiche intervenant)', 'Commenter chaque photo cochée pour le sous-traitant (1 sans commentaire)'])
    expect(a.objet).toBe('CPREP-1 · 12 rue Exemple 75012 · Commande BC-2027-015 · V1')
    expect(a.html).toContain('Merci de faire figurer le numéro de bon de commande BC-2027-015 sur votre facture.')
    expect(a.html).not.toContain('Matériel vérifié') // remarques et fil internes jamais envoyés
    await agents.adv.post(`/api/preparations/${prepId}/diffuser`).expect(400)
    await agents.adv.patch(`/api/preparations/pieces/${photo.id}`).send({ commentaire: 'Solin côté cour' }).expect(200)
    await prisma.intervenant.update({ where: { id: ids.toits }, data: { email: 'contact@toits.example.com' } })

    const dossier = await mkdtemp(path.join(os.tmpdir(), 'gd-prep-'))
    Object.assign(env, { ENVOI_MAIL: 'dossier', ENVOI_MAIL_DOSSIER: dossier })
    try {
      const r = (await agents.adv.post(`/api/preparations/${prepId}/diffuser`).expect(200)).body.data
      expect(r).toMatchObject({ statut: 'Transmise', diffusion: { envois: 1, transmisePar: 'adv PREP' } })
      expect(r.suivi.at(-1).texte).toBe('Fiche envoyée par mail à Toits Démo · 1 pièce jointe')
      const [fichier] = await readdir(dossier)
      const eml = await readFile(path.join(dossier, fichier), 'utf8')
      expect(eml).toContain('To: contact@toits.example.com')
      expect(eml).toContain('Content-Disposition: attachment')
      expect(eml).not.toContain('1234') // jamais de code d'accès
    } finally {
      Object.assign(env, { ENVOI_MAIL: 'off' })
      await rm(dossier, { recursive: true, force: true })
    }

    await agents.adv.post(`/api/preparations/${prepId}/reponse`).send({ reponse: 'Refusée' }).expect(400) // motif exigé
    const refus = (await agents.adv.post(`/api/preparations/${prepId}/reponse`).send({ reponse: 'Refusée', motif: 'Pas disponible avant février' }).expect(200)).body.data
    expect(refus).toMatchObject({ statut: 'Refusée', diffusion: { motifRefus: 'Pas disponible avant février' } })
    expect((await agents.adv.get(`/api/preparations/${prepId}/diffusion`).expect(200)).body.data.bloquants).toContain('Commande refusée : rouvrir la préparation pour changer de sous-traitant')
    // Rouverte par un superviseur : la réponse est effacée
    const c = (await agents.dir.post(`/api/preparations/${prepId}/corriger`).send({ motif: 'Changer de sous-traitant' }).expect(200)).body.data
    expect(c).toMatchObject({ statut: 'À corriger', diffusion: { motifRefus: null, reponseLe: null } })
  })

  it('bons de commande de matériaux : préremplis, contrôlés, transmis au fournisseur, puis figés', async () => {
    const f = await prisma.fournisseur.create({ data: { nom: 'PREP Négoce', famille: 'NEGOCE MATERIAUX' } })
    const p = (await agents.adv.post(`/api/preparations/${prepId}/bons`).expect(200)).body.data
    const bon = p.bonsFournisseur[0]
    expect(bon).toMatchObject({ statut: 'Brouillon', modeRemise: 'Livraison au chantier', lieu: '12 rue Exemple 75012', dateSouhaitee: '2027-01-12', contactLogistique: 'adv PREP', lignes: [] })

    const saisie = { fournisseurId: f.id, bonAdci: 'BC-2027-015', creneau: '8 h – 10 h', equipe: 'Équipe Léa', lignes: [{ article: 'Zinc naturel 0,65 mm', quantite: 2, unite: 'feuille' }, { article: '', quantite: null, unite: '' }], verifie: true }
    const b = (await agents.adv.patch(`/api/preparations/bons/${bon.id}`).send(saisie).expect(200)).body.data.bonsFournisseur[0]
    expect(b.lignes).toEqual([{ article: 'Zinc naturel 0,65 mm', quantite: 2, unite: 'feuille' }]) // ligne vide retirée
    const apercu = (await agents.adv.get(`/api/preparations/bons/${bon.id}/apercu`).expect(200)).body.data
    expect(apercu.bloquants).toEqual(['Adresse mail du fournisseur à renseigner (Référentiels › Fournisseurs)', 'Le bon fournisseur doit être distinct du bon de sous-traitance'])
    await agents.adv.post(`/api/preparations/bons/${bon.id}/transmettre`).expect(400)
    await prisma.fournisseur.update({ where: { id: f.id }, data: { email: 'ventes@negoce.example.com' } })
    await agents.adv.patch(`/api/preparations/bons/${bon.id}`).send({ bonAdci: 'BC-2027-016' }).expect(200)

    const dossier = await mkdtemp(path.join(os.tmpdir(), 'gd-prep-'))
    Object.assign(env, { ENVOI_MAIL: 'dossier', ENVOI_MAIL_DOSSIER: dossier })
    try {
      const t = (await agents.adv.post(`/api/preparations/bons/${bon.id}/transmettre`).expect(200)).body.data
      expect(t.bonsFournisseur[0]).toMatchObject({ statut: 'Transmis', transmisPar: 'adv PREP' })
      expect(t.suivi.at(-1).texte).toBe('Bon fournisseur BC-2027-016 transmis par mail à PREP Négoce · livraison au chantier')
      const eml = await readFile(path.join(dossier, (await readdir(dossier))[0]), 'utf8')
      expect(eml).toContain('To: ventes@negoce.example.com')
    } finally {
      Object.assign(env, { ENVOI_MAIL: 'off' })
      await rm(dossier, { recursive: true, force: true })
    }
    await agents.adv.post(`/api/preparations/bons/${bon.id}/transmettre`).expect(409)
    await agents.adv.delete(`/api/preparations/bons/${bon.id}`).expect(409)
    // Modifié après l'envoi : repart en brouillon, à retransmettre
    const m = (await agents.adv.patch(`/api/preparations/bons/${bon.id}`).send({ creneau: '10 h – 12 h' }).expect(200)).body.data
    expect(m.bonsFournisseur[0].statut).toBe('Brouillon')
    expect((await agents.adv.delete(`/api/preparations/bons/${bon.id}`).expect(200)).body.data.bonsFournisseur).toEqual([])
  })

  it('création rapide d’un technicien ou d’un sous-traitant depuis la fiche, sans doublon', async () => {
    const t = (await agents.adv.post('/api/preparations/intervenants').send({ type: 'Interne', nom: 'PREP Nouveau', email: 'nouveau@example.com' }).expect(201)).body.data
    expect(t).toMatchObject({ nom: 'PREP Nouveau', email: 'nouveau@example.com' })
    await agents.adv.post('/api/preparations/intervenants').send({ type: 'Interne', nom: 'PREP Nouveau' }).expect(409)
    await agents.adv.post('/api/preparations/intervenants').send({ type: 'Interne', nom: 'PREP X', email: 'pas-un-mail' }).expect(400)
    const st = (await agents.adv.post('/api/preparations/intervenants').send({ type: 'Sous-traitant', nom: 'PREP Couvreurs', contact: 'PREP Jean', telephone: '0600000000' }).expect(201)).body.data
    expect(st.nom).toBe('PREP Couvreurs')
    expect(await prisma.intervenant.findUnique({ where: { id: st.id }, select: { nom: true, societe: true, type: true } })).toEqual({ nom: 'PREP Jean (PREP Couvreurs)', societe: 'PREP Couvreurs', type: 'SOUS_TRAITANT' })
    // Même société : refusée
    const r = await agents.adv.post('/api/preparations/intervenants').send({ type: 'Sous-traitant', nom: 'PREP Couvreurs' }).expect(409)
    expect(r.body.error.message).toBe('« PREP Jean (PREP Couvreurs) » existe déjà')
    const a = (await agents.adv.get('/api/preparations/annuaire').expect(200)).body.data
    expect(a.techniciens.some((x: { id: string }) => x.id === t.id)).toBe(true)
    expect(a.sousTraitants.find((x: { id: string }) => x.id === st.id).nom).toBe('PREP Couvreurs')
  })
})
