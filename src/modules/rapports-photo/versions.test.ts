// Rapports photo, lot 1b : création depuis la fiche Devis (choix imposé, jamais d'OS inventé), circuit de validation,
// versions archivées et révision sans écrasement, devis ADCI relié par sa référence, mail préparé sans envoi,
// guide technicien joint au chantier (sans doublon, site contrôlé), historique, droits — et aucune pièce commerciale
// créée ni aucun statut modifié (base gd_test).
import { access } from 'node:fs/promises'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.RAPPORTS_PHOTO_STOCKAGE = `${process.env.TMPDIR ?? '/tmp'}/gd-test-rapports-photo-v`
})

import { REGLAGE_VALIDATION_RAPPORT, VALIDATION_RAPPORT_DEFAUT, motifSiteIncompatible, peutValiderRapportPhoto } from '@gd/shared/rapports-photo'
import { createApp } from '../../app.ts'
import { BoiteDemande, Categorie, Role, TypeClient, TypeIntervention } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
type Agent = ReturnType<typeof request.agent>
let direction: Agent
let adv: Agent
let ca: Agent
let conducteur: Agent
let caId = ''
let clientId = ''
let autreClientId = ''
let devisA = ''
let devisB = ''
let devisAutre = ''
let inter1 = ''
let inter2 = ''
let inter3 = ''
let chantierMemeSite = ''
let chantierAutreSite = ''
let chantierAutreClient = ''
let reglageAvant: unknown = undefined

const nettoyer = async () => {
  await prisma.rapportPhoto.deleteMany({ where: { intervention: { numero: { startsWith: 'INT-RPV' } } } })
  await prisma.demandeMail.deleteMany({ where: { messageId: { startsWith: '<rpv-' } } })
  await prisma.intervention.deleteMany({ where: { numero: { startsWith: 'INT-RPV' } } })
  await prisma.chantier.deleteMany({ where: { numero: { startsWith: 'CHT-RPV' } } })
  await prisma.devis.deleteMany({ where: { numero: { startsWith: 'DEV-RPV' } } })
  await prisma.client.deleteMany({ where: { nom: { startsWith: 'CLIENT RPV' } } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@rapports-photo-v.test' } } })
}

const connecter = async (email: string) => {
  const a = request.agent(app)
  await a.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)
  return a
}

/** Pièces commerciales et statuts du périmètre de test : doivent rester identiques */
async function etatCommercial() {
  const clients = [clientId, autreClientId]
  return {
    devis: await prisma.devis.findMany({ where: { clientId: { in: clients } }, orderBy: { numero: 'asc' }, select: { numero: true, statutADCI: true, resultat: true, planification: true } }),
    factures: await prisma.facture.count({ where: { OR: [{ clientId: { in: clients } }, { intervention: { numero: { startsWith: 'INT-RPV' } } }] } }),
    interventions: await prisma.intervention.findMany({
      where: { numero: { startsWith: 'INT-RPV' } },
      orderBy: { numero: 'asc' },
      select: { numero: true, planification: true, validation: true, statutADCI: true, issue: true, numeroFacture: true, devisId: true, updatedAt: true },
    }),
    chantiers: await prisma.chantier.findMany({ where: { numero: { startsWith: 'CHT-RPV' } }, orderBy: { numero: 'asc' }, select: { numero: true, statut: true, updatedAt: true } }),
    mailsEnvoyes: await prisma.mailEnvoye.count({ where: { objet: { contains: 'INT-RPV' } } }),
  }
}
let etatAvant: Awaited<ReturnType<typeof etatCommercial>>

beforeAll(async () => {
  await nettoyer()
  reglageAvant = (await prisma.reglage.findUnique({ where: { cle: REGLAGE_VALIDATION_RAPPORT } }))?.valeur
  await prisma.reglage.deleteMany({ where: { cle: REGLAGE_VALIDATION_RAPPORT } })
  const hash = await hashPassword(PASSWORD)
  const u = (email: string, role: Role, prenom: string) => prisma.utilisateur.create({ data: { prenom, nom: 'Version', email, role, passwordHash: hash } })
  await u('dir@rapports-photo-v.test', Role.DIRECTION, 'Dir')
  await u('adv@rapports-photo-v.test', Role.ADCI, 'Adv')
  caId = (await u('ca@rapports-photo-v.test', Role.CHARGE_AFFAIRES, 'Camille')).id
  await u('cdt@rapports-photo-v.test', Role.CONDUCTEUR, 'Cdt')
  clientId = (await prisma.client.create({ data: { nom: 'CLIENT RPV SYNDIC', type: TypeClient.SYNDIC, chargeAffairesId: caId, email: 'accueil@syndic-exemple.test' } })).id
  autreClientId = (await prisma.client.create({ data: { nom: 'CLIENT RPV AUTRE', type: TypeClient.SYNDIC } })).id
  await prisma.contact.create({ data: { clientId, nom: 'Gestionnaire principal', email: 'principal@syndic-exemple.test', principal: true } })
  const devis = (numero: string, client: string) =>
    prisma.devis.create({ data: { numero, categorie: Categorie.COUVERTURE, clientId: client, adresse: '12 rue Exemple', descriptif: 'Devis', commentaires: '', chargeAffairesId: caId } })
  devisA = (await devis('DEV-RPV-A', clientId)).id
  devisB = (await devis('DEV-RPV-B', clientId)).id
  devisAutre = (await devis('DEV-RPV-X', autreClientId)).id
  const inter = (numero: string, adresse: string, codePostal: string, devisId: string | null, datePassage: string) =>
    prisma.intervention.create({
      data: {
        numero,
        categorie: Categorie.COUVERTURE,
        clientId,
        adresse,
        codePostal,
        ville: 'Paris',
        descriptif: 'Recherche de fuite en toiture',
        commentaires: '',
        devisId,
        datePassage: new Date(datePassage),
        typeIntervention: TypeIntervention.DEPANNAGE,
      },
    })
  inter1 = (await inter('INT-RPV-01', '12 rue Exemple', '75012', devisA, '2026-12-10T00:00:00Z')).id
  inter2 = (await inter('INT-RPV-02', '40 avenue Autre', '75015', devisA, '2026-12-12T00:00:00Z')).id
  inter3 = (await inter('INT-RPV-03', '12 rue Exemple', '75012', null, '2026-12-14T00:00:00Z')).id
  await prisma.demandeMail.create({
    data: {
      messageId: '<rpv-1@test>',
      recuLe: new Date('2026-12-01T08:00:00Z'),
      expediteur: 'Mme Gestion <gestion@syndic-exemple.test>',
      objet: 'Fuite',
      corps: '',
      donnees: {},
      anomalies: [],
      pieces: [],
      boite: BoiteDemande.INTERVENTION,
      interventionId: inter1,
    },
  })
  const chantier = (numero: string, client: string, adresse: string, codePostal: string) =>
    prisma.chantier.create({ data: { numero, devisNumeros: [], adresse, codePostal, ville: 'Paris', clientId: client, categorie: Categorie.COUVERTURE, equipes: '', chargeAffairesId: caId } })
  chantierMemeSite = (await chantier('CHT-RPV-01', clientId, '12, Rue Exemple', '75012')).id
  chantierAutreSite = (await chantier('CHT-RPV-02', clientId, '40 avenue Autre', '75015')).id
  chantierAutreClient = (await chantier('CHT-RPV-03', autreClientId, '12 rue Exemple', '75012')).id
  direction = await connecter('dir@rapports-photo-v.test')
  adv = await connecter('adv@rapports-photo-v.test')
  ca = await connecter('ca@rapports-photo-v.test')
  conducteur = await connecter('cdt@rapports-photo-v.test')
  etatAvant = await etatCommercial()
})

afterAll(async () => {
  await nettoyer()
  if (reglageAvant === undefined) await prisma.reglage.deleteMany({ where: { cle: REGLAGE_VALIDATION_RAPPORT } })
  else await prisma.reglage.upsert({ where: { cle: REGLAGE_VALIDATION_RAPPORT }, create: { cle: REGLAGE_VALIDATION_RAPPORT, valeur: reglageAvant as object }, update: { valeur: reglageAvant as object } })
  await prisma.$disconnect()
})

const ajouterPhoto = (agent: Agent, id: string, etape = 'AVANT') =>
  agent.post(`/api/rapports-photo/${id}/photos`).set('Content-Type', 'image/png').set('X-Etape', etape).set('X-Nom-Fichier', 'toit.png').send(PNG).expect(201)

/** Complète le brouillon (date de visite, commentaire de chaque photo) : exigés à la soumission */
async function completer(agent: Agent, id: string) {
  const r = (await agent.get(`/api/rapports-photo/${id}`).expect(200)).body.data as { datePassage: string | null; photos: { id: string; etape: string; commentaire: string }[] }
  await agent
    .patch(`/api/rapports-photo/${id}`)
    .send({ datePassage: r.datePassage ?? '2026-12-15', photos: r.photos.map((p) => ({ id: p.id, etape: p.etape, commentaire: p.commentaire || `Vue ${p.etape}` })) })
    .expect(200)
}

describe('Règles communes', () => {
  it('compare les sites : même voie et code postal, immeuble, adresse imprécise refusée', () => {
    expect(motifSiteIncompatible({ adresse: '12 rue Exemple', codePostal: '75012', immeubleId: null }, { adresse: '12, Rue EXEMPLE', codePostal: '75012', immeubleId: null })).toBeNull()
    expect(motifSiteIncompatible({ adresse: '12 rue Exemple', codePostal: '75012', immeubleId: null }, { adresse: '40 avenue Autre', codePostal: '75015', immeubleId: null })).toBe('Codes postaux différents')
    expect(motifSiteIncompatible({ adresse: '12 rue Exemple', codePostal: '75012', immeubleId: null }, { adresse: '14 rue Exemple', codePostal: '75012', immeubleId: null })).toBe('Adresses différentes')
    expect(motifSiteIncompatible({ adresse: 'x', codePostal: null, immeubleId: 'a' }, { adresse: 'y', codePostal: null, immeubleId: 'a' })).toBeNull()
    expect(motifSiteIncompatible({ adresse: 'Résidence', codePostal: null, immeubleId: null }, { adresse: 'Autre', codePostal: null, immeubleId: null })).toMatch(/imprécise/)
  })

  it('valide : Direction et Admin, le chargé d’affaires référent sauf sur son propre envoi (par défaut)', () => {
    const r = { suiviParId: 'ca', soumisParId: 'adv' }
    expect(peutValiderRapportPhoto(VALIDATION_RAPPORT_DEFAUT, { id: 'd', role: 'Direction' }, r)).toBe(true)
    expect(peutValiderRapportPhoto(VALIDATION_RAPPORT_DEFAUT, { id: 'adv', role: 'ADCI' }, r)).toBe(false)
    expect(peutValiderRapportPhoto(VALIDATION_RAPPORT_DEFAUT, { id: 'ca', role: "Chargé d'affaires" }, r)).toBe(true)
    expect(peutValiderRapportPhoto(VALIDATION_RAPPORT_DEFAUT, { id: 'ca', role: "Chargé d'affaires" }, { ...r, soumisParId: 'ca' })).toBe(false)
    expect(peutValiderRapportPhoto(VALIDATION_RAPPORT_DEFAUT, { id: 'autre', role: "Chargé d'affaires" }, r)).toBe(false)
  })
})

describe('Création depuis la fiche Devis', () => {
  it('impose le choix quand plusieurs interventions sont liées au devis (site et date affichés)', async () => {
    const l = await adv.get(`/api/rapports-photo/devis/${devisA}/interventions`).expect(200)
    expect(l.body.data.interventions.map((i: { interventionNumero: string; site: string }) => [i.interventionNumero, i.site])).toEqual([
      ['INT-RPV-02', '40 avenue Autre, 75015 Paris'],
      ['INT-RPV-01', '12 rue Exemple, 75012 Paris'],
    ])
    const r = await adv.post('/api/rapports-photo').send({ devisId: devisA }).expect(409)
    expect(r.body.error.details.interventions).toHaveLength(2)
    expect(await prisma.rapportPhoto.count({ where: { interventionId: { in: [inter1, inter2] } } })).toBe(0)
    // Intervention hors devis : refusée
    await adv.post('/api/rapports-photo').send({ devisId: devisA, interventionId: inter3 }).expect(400)
    const c = await adv.post('/api/rapports-photo').send({ devisId: devisA, interventionId: inter2 }).expect(201)
    expect(c.body.data).toMatchObject({ interventionNumero: 'INT-RPV-02', devisNumero: 'DEV-RPV-A', statut: 'Brouillon', ordreService: null, versions: [] })
    await direction.delete(`/api/rapports-photo/${c.body.data.id}`).expect(200)
  })

  it('devis sans intervention : le dit, puis accepte une intervention choisie du même client', async () => {
    const l = await direction.get(`/api/rapports-photo/devis/${devisB}/interventions`).expect(200)
    expect(l.body.data.interventions).toEqual([])
    const r = await direction.post('/api/rapports-photo').send({ devisId: devisB }).expect(400)
    expect(r.body.error.message).toMatch(/Aucune intervention/)
    await direction.post('/api/rapports-photo').send({ devisId: devisAutre, interventionId: inter3 }).expect(400)
    const c = await direction.post('/api/rapports-photo').send({ devisId: devisB, interventionId: inter3 }).expect(201)
    expect(c.body.data).toMatchObject({ interventionNumero: 'INT-RPV-03', devisNumero: 'DEV-RPV-B' })
    await direction.delete(`/api/rapports-photo/${c.body.data.id}`).expect(200)
  })

  it('reste possible depuis la fiche intervention, sans devis', async () => {
    const c = await adv.post('/api/rapports-photo').send({ interventionId: inter1 }).expect(201)
    expect(c.body.data).toMatchObject({ interventionNumero: 'INT-RPV-01', statut: 'Brouillon', version: 1, suiviParId: caId })
    await adv.delete(`/api/rapports-photo/${c.body.data.id}`).expect(200)
  })
})

describe('Ouvrages', () => {
  it('range les photos par ouvrage, refuse de retirer un ouvrage non vide et fige les ouvrages dans la version', async () => {
    const id = (await adv.post('/api/rapports-photo').send({ interventionId: inter1 }).expect(201)).body.data.id
    const r0 = (await adv.get(`/api/rapports-photo/${id}`).expect(200)).body.data
    expect(r0.ouvrages).toEqual([{ id: 'principal', titre: '', preconisation: '' }])
    await ajouterPhoto(adv, id, 'AVANT')
    const r1 = (await ajouterPhoto(adv, id, 'APRÈS')).body.data
    expect(r1.photos.map((p: { ouvrageId: string }) => p.ouvrageId)).toEqual(['principal', 'principal'])
    const [a, b] = r1.photos as { id: string }[]
    const ouvrages = [
      { id: 'principal', titre: 'Gouttière · côté rue', preconisation: 'Retirer les dépôts.' },
      { id: 'o2', titre: 'Solin', preconisation: '' },
    ]
    // Ouvrage 2 vide : soumission refusée
    await adv.patch(`/api/rapports-photo/${id}`).send({ objet: 'Visite', ouvrages, photos: [{ id: a.id, etape: 'AVANT', commentaire: 'Avant', ouvrageId: 'principal' }, { id: b.id, etape: 'APRÈS', commentaire: 'Après', ouvrageId: 'principal' }] }).expect(200)
    const refus = await adv.post(`/api/rapports-photo/${id}/soumettre`).expect(400)
    expect(refus.body.error.message).toMatch(/ouvrage Solin/)
    const r2 = (await adv.patch(`/api/rapports-photo/${id}`).send({ photos: [{ id: a.id, etape: 'AVANT', commentaire: 'Avant', ouvrageId: 'principal' }, { id: b.id, etape: 'CONSTAT', commentaire: 'Fissure', ouvrageId: 'o2' }] }).expect(200)).body.data
    expect(r2.photos.map((p: { ouvrageId: string }) => p.ouvrageId)).toEqual(['principal', 'o2'])
    // L'ouvrage 2 a une photo : il ne peut pas être retiré
    const retrait = await adv.patch(`/api/rapports-photo/${id}`).send({ ouvrages: [ouvrages[0]] }).expect(409)
    expect(retrait.body.error.message).toMatch(/Déplacez les photos/)
    await adv.patch(`/api/rapports-photo/${id}`).send({ ouvrages: [] }).expect(400)
    await adv.patch(`/api/rapports-photo/${id}`).send({ ouvrages: [ouvrages[0], { ...ouvrages[1], id: 'principal' }] }).expect(400)
    await completer(adv, id)
    await adv.post(`/api/rapports-photo/${id}/soumettre`).expect(200)
    const v = (await direction.post(`/api/rapports-photo/${id}/valider`).expect(200)).body.data.versions[0].id
    const c = (await adv.get(`/api/rapports-photo/versions/${v}`).expect(200)).body.data.contenu
    expect(c.ouvrages).toEqual(ouvrages)
    expect(c.photos.map((p: { ouvrageId: string }) => p.ouvrageId)).toEqual(['principal', 'o2'])
  })
})

describe('Validation, versions et révision', () => {
  let id = ''
  let v1 = ''

  it('soumet un brouillon complet ; le rapport soumis est figé', async () => {
    id = (await adv.post('/api/rapports-photo').send({ interventionId: inter1 }).expect(201)).body.data.id
    await adv.patch(`/api/rapports-photo/${id}`).send({ objet: 'Recherche de fuite' }).expect(200)
    const vide = await adv.post(`/api/rapports-photo/${id}/soumettre`).expect(400)
    expect(vide.body.error.message).toMatch(/photo/)
    await ajouterPhoto(adv, id, 'AVANT')
    await ajouterPhoto(adv, id, 'APRÈS')
    await completer(adv, id)
    await conducteur.post(`/api/rapports-photo/${id}/soumettre`).expect(403)
    const s = await adv.post(`/api/rapports-photo/${id}/soumettre`).expect(200)
    expect(s.body.data).toMatchObject({ statut: 'À valider', soumisParNom: 'Adv Version' })
    await adv.post(`/api/rapports-photo/${id}/soumettre`).expect(409)
    await adv.patch(`/api/rapports-photo/${id}`).send({ objet: 'Autre' }).expect(409)
    await adv.post(`/api/rapports-photo/${id}/photos`).set('Content-Type', 'image/png').send(PNG).expect(409)
  })

  it('seul le responsable valide ; un renvoi en brouillon porte un motif', async () => {
    await adv.post(`/api/rapports-photo/${id}/valider`).expect(403)
    await conducteur.post(`/api/rapports-photo/${id}/valider`).expect(403)
    await direction.post(`/api/rapports-photo/${id}/renvoyer`).send({ motif: '' }).expect(400)
    const r = await direction.post(`/api/rapports-photo/${id}/renvoyer`).send({ motif: 'Préciser la légende 02' }).expect(200)
    expect(r.body.data).toMatchObject({ statut: 'Brouillon', renvoiMotif: 'Préciser la légende 02' })
    await completer(adv, id)
    await adv.post(`/api/rapports-photo/${id}/soumettre`).expect(200)
  })

  it('le chargé d’affaires référent valide : version 1 archivée, rapport figé, référent conservé', async () => {
    const v = await ca.post(`/api/rapports-photo/${id}/valider`).expect(200)
    expect(v.body.data.statut).toBe('Validé')
    expect(v.body.data.versions).toHaveLength(1)
    expect(v.body.data.versions[0]).toMatchObject({ numero: 1, auteurNom: 'Adv Version', valideParNom: 'Camille Version', suiviNom: 'Camille Version' })
    v1 = v.body.data.versions[0].id
    // Double clic
    await ca.post(`/api/rapports-photo/${id}/valider`).expect(409)
    await adv.patch(`/api/rapports-photo/${id}`).send({ objet: 'Modifié' }).expect(409)
    await adv.delete(`/api/rapports-photo/${id}`).expect(409)
    const version = await conducteur.get(`/api/rapports-photo/versions/${v1}`).expect(200)
    expect(version.body.data.contenu).toMatchObject({ objet: 'Recherche de fuite', interventionNumero: 'INT-RPV-01', suiviNom: 'Camille Version', societe: { nom: expect.any(String) } })
    expect(version.body.data.contenu.photos.map((p: { etape: string }) => p.etape)).toEqual(['AVANT', 'APRÈS'])
    // Ni chemin de fichier, ni donnée interne
    expect(JSON.stringify(version.body.data)).not.toMatch(/fichier|budget|commentaires/)
    await conducteur.get(version.body.data.contenu.photos[0].url).expect(200).expect('Content-Type', /image\/png/)
  })

  it('une révision repart en brouillon (version 2) sans écraser la version validée', async () => {
    await conducteur.post(`/api/rapports-photo/${id}/reviser`).expect(403)
    const r = await adv.post(`/api/rapports-photo/${id}/reviser`).expect(200)
    expect(r.body.data).toMatchObject({ statut: 'Brouillon', version: 2 })
    await adv.post(`/api/rapports-photo/${id}/reviser`).expect(409)
    // La révision ne se supprime pas : la version 1 a été remise
    await adv.delete(`/api/rapports-photo/${id}`).expect(409)
    await adv.patch(`/api/rapports-photo/${id}`).send({ objet: 'Recherche de fuite (complétée)' }).expect(200)
    // Photo retirée de la révision : le fichier imprimé dans la version 1 reste
    const photo = r.body.data.photos[0]
    const fichier = (await prisma.photoRapport.findUniqueOrThrow({ where: { id: photo.id } })).fichier
    await adv.delete(`/api/rapports-photo/${id}/photos/${photo.id}`).expect(200)
    await access(path.join(path.resolve(process.env.RAPPORTS_PHOTO_STOCKAGE!), fichier))
    await completer(adv, id)
    await adv.post(`/api/rapports-photo/${id}/soumettre`).expect(200)
    const v = await direction.post(`/api/rapports-photo/${id}/valider`).expect(200)
    expect(v.body.data.versions.map((x: { numero: number }) => x.numero)).toEqual([2, 1])
    const ancienne = await adv.get(`/api/rapports-photo/versions/${v1}`).expect(200)
    expect(ancienne.body.data).toMatchObject({ numero: 1, derniereVersion: 2 })
    expect(ancienne.body.data.contenu.objet).toBe('Recherche de fuite')
    expect(ancienne.body.data.contenu.photos).toHaveLength(2)
    await adv.get(ancienne.body.data.contenu.photos[0].url).expect(200)
    const nouvelle = await adv.get(`/api/rapports-photo/versions/${v.body.data.versions[0].id}`).expect(200)
    expect(nouvelle.body.data.contenu).toMatchObject({ objet: 'Recherche de fuite (complétée)' })
    expect(nouvelle.body.data.contenu.photos).toHaveLength(1)
  })

  it('régénère le PDF après des rajouts : la révision est validée en un clic par le responsable', async () => {
    const r = (await adv.post('/api/rapports-photo').send({ interventionId: inter1 }).expect(201)).body.data.id
    await adv.patch(`/api/rapports-photo/${r}`).send({ objet: 'Régénération' }).expect(200)
    await ajouterPhoto(adv, r)
    await completer(adv, r)
    // Le rédacteur ne valide pas lui-même ; le conducteur ne compose pas
    await adv.post(`/api/rapports-photo/${r}/regenerer`).expect(403)
    await conducteur.post(`/api/rapports-photo/${r}/regenerer`).expect(403)
    expect((await direction.post(`/api/rapports-photo/${r}/regenerer`).expect(200)).body.data.statut).toBe('Validé')
    await direction.post(`/api/rapports-photo/${r}/regenerer`).expect(409)
    // Rajout d'une photo : révision, puis nouvelle version en un clic
    await adv.post(`/api/rapports-photo/${r}/reviser`).expect(200)
    await ajouterPhoto(adv, r, 'APRÈS')
    // Rajout incomplet (photo sans légende) : refusé, rien n'est archivé
    expect((await direction.post(`/api/rapports-photo/${r}/regenerer`).expect(400)).body.error.message).toMatch(/régénérer/)
    await completer(adv, r)
    const v = await direction.post(`/api/rapports-photo/${r}/regenerer`).expect(200)
    expect(v.body.data).toMatchObject({ statut: 'Validé', soumisParNom: expect.any(String) })
    expect(v.body.data.versions.map((x: { numero: number }) => x.numero)).toEqual([2, 1])
    const nouvelle = await adv.get(`/api/rapports-photo/versions/${v.body.data.versions[0].id}`).expect(200)
    expect(nouvelle.body.data.contenu.photos).toHaveLength(2)
    await prisma.rapportPhoto.delete({ where: { id: r } })
  })

  it('le référent ne valide pas son propre envoi, sauf réglage contraire', async () => {
    const autre = (await ca.post('/api/rapports-photo').send({ interventionId: inter1 }).expect(201)).body.data.id
    await ca.patch(`/api/rapports-photo/${autre}`).send({ objet: 'Contrôle' }).expect(200)
    await ajouterPhoto(ca, autre)
    await completer(ca, autre)
    await ca.post(`/api/rapports-photo/${autre}/soumettre`).expect(200)
    await ca.post(`/api/rapports-photo/${autre}/valider`).expect(403)
    await adv.put('/api/rapports-photo/reglages/validation').send({ roles: ['Direction'], referent: true, auteurPeutValider: true }).expect(403)
    await direction.put('/api/rapports-photo/reglages/validation').send({ roles: [], referent: false, auteurPeutValider: false }).expect(400)
    await direction.put('/api/rapports-photo/reglages/validation').send({ roles: ['Direction'], referent: true, auteurPeutValider: true }).expect(200)
    await ca.post(`/api/rapports-photo/${autre}/valider`).expect(200)
    await prisma.reglage.deleteMany({ where: { cle: REGLAGE_VALIDATION_RAPPORT } })
    const reg = await ca.get('/api/rapports-photo/reglages/validation').expect(200)
    expect(reg.body.data.regle).toEqual(VALIDATION_RAPPORT_DEFAUT)
  })

  it('relie le devis ADCI par sa référence ; référence inconnue signalée sans créer de devis', async () => {
    const avant = await prisma.devis.count({ where: { clientId: { in: [clientId, autreClientId] } } })
    const inconnu = await adv.post(`/api/rapports-photo/${id}/devis`).send({ reference: 'DEV-RPV-INCONNU' }).expect(404)
    expect(inconnu.body.error.message).toMatch(/Aucun devis ne correspond.*aucun devis n’est créé/)
    await adv.post(`/api/rapports-photo/${id}/devis`).send({ reference: 'DEV-RPV-X' }).expect(409)
    const ok = await adv.post(`/api/rapports-photo/${id}/devis`).send({ reference: 'dev-rpv-b' }).expect(200)
    expect(ok.body.data).toMatchObject({ devisNumero: 'DEV-RPV-B', statut: 'Validé' })
    expect(await prisma.devis.count({ where: { clientId: { in: [clientId, autreClientId] } } })).toBe(avant)
    // Devis refusé : le rapport reste
    await prisma.devis.update({ where: { id: devisB }, data: { resultat: 'REFUSE' } })
    await adv.get(`/api/rapports-photo/${id}`).expect(200)
    await prisma.devis.update({ where: { id: devisB }, data: { resultat: 'EN_ATTENTE' } })
  })

  it('prépare le mail (destinataire du client, objet, corps signé) sans rien envoyer', async () => {
    const m = await adv.get(`/api/rapports-photo/versions/${v1}/mail`).expect(200)
    expect(m.body.data.a).toEqual(['gestion@syndic-exemple.test'])
    expect(m.body.data.suggestions.map((s: { email: string }) => s.email)).toEqual(['principal@syndic-exemple.test', 'accueil@syndic-exemple.test'])
    expect(m.body.data.objet).toContain('INT-RPV-01')
    expect(m.body.data.corps).toMatch(/rapport photographique de notre intervention du 10\/12\/2026/)
    expect(m.body.data.nomFichier).toBe('Rapport INT-RPV-01 v1.pdf')
    expect(await prisma.mailEnvoye.count({ where: { objet: { contains: 'INT-RPV' } } })).toBe(0)
  })

  it('joint la version au chantier du même site, sans doublon ; sites et clients incompatibles bloqués', async () => {
    const proposes = await adv.get(`/api/rapports-photo/${id}/chantiers`).expect(200)
    expect(proposes.body.data.numero).toBe(2)
    const parNumero = Object.fromEntries(proposes.body.data.chantiers.map((c: { numero: string; compatible: boolean }) => [c.numero, c.compatible]))
    expect(parNumero).toEqual({ 'CHT-RPV-01': true, 'CHT-RPV-02': false })
    await conducteur.post('/api/rapports-photo/guides').send({ versionId: v1, chantierId: chantierMemeSite }).expect(403)
    const a = await adv.post('/api/rapports-photo/guides').send({ versionId: v1, chantierId: chantierMemeSite }).expect(201)
    expect(a.body.data.existant).toBe(false)
    // Double clic : le lien existant est renvoyé
    const b = await adv.post('/api/rapports-photo/guides').send({ versionId: v1, chantierId: chantierMemeSite }).expect(200)
    expect(b.body.data).toEqual({ id: a.body.data.id, existant: true })
    const [x, y] = await Promise.all([
      adv.post('/api/rapports-photo/guides').send({ versionId: v1, chantierId: chantierMemeSite }),
      adv.post('/api/rapports-photo/guides').send({ versionId: v1, chantierId: chantierMemeSite }),
    ])
    expect([x.body.data.id, y.body.data.id]).toEqual([a.body.data.id, a.body.data.id])
    expect(await prisma.lienRapportChantier.count({ where: { chantierId: chantierMemeSite } })).toBe(1)
    const site = await adv.post('/api/rapports-photo/guides').send({ versionId: v1, chantierId: chantierAutreSite }).expect(409)
    expect(site.body.error.message).toMatch(/Rattachement refusé : codes postaux différents/)
    const client = await adv.post('/api/rapports-photo/guides').send({ versionId: v1, chantierId: chantierAutreClient }).expect(409)
    expect(client.body.error.message).toMatch(/autre client/)
    // Fiche chantier : guide joint (version 1, une version 2 existe) et rapports proposés
    const fiche = await conducteur.get(`/api/rapports-photo/chantier/${chantierMemeSite}`).expect(200)
    expect(fiche.body.data.guides).toHaveLength(1)
    expect(fiche.body.data.guides[0]).toMatchObject({ numero: 1, interventionNumero: 'INT-RPV-01', versionPlusRecente: 2 })
    const propose = fiche.body.data.proposes.find((p: { rapportId: string }) => p.rapportId === id)
    expect(propose).toMatchObject({ numero: 2, compatible: true, lienId: null })
    const autreSite = await adv.get(`/api/rapports-photo/chantier/${chantierAutreSite}`).expect(200)
    expect(autreSite.body.data.proposes.find((p: { rapportId: string }) => p.rapportId === id)).toMatchObject({ compatible: false, motif: 'Codes postaux différents' })
  })

  it('apparaît dans l’historique du client, de l’intervention, du chantier et du devis', async () => {
    const ids = async (q: string) => ((await conducteur.get(`/api/rapports-photo/historique?${q}`).expect(200)).body.data as { id: string }[]).map((r) => r.id)
    expect(await ids(`clientId=${clientId}`)).toContain(id)
    expect(await ids(`interventionId=${inter1}`)).toContain(id)
    expect(await ids(`chantierId=${chantierMemeSite}`)).toEqual([id])
    expect(await ids(`devisId=${devisB}`)).toEqual([id])
    expect(await ids(`clientId=${autreClientId}`)).toEqual([])
    await conducteur.get('/api/rapports-photo/historique').expect(400)
    const h = await conducteur.get(`/api/rapports-photo/historique?interventionId=${inter1}`).expect(200)
    const r = h.body.data.find((x: { id: string }) => x.id === id)
    expect(r.versions[1]).toMatchObject({ numero: 1, chantiers: [{ chantierNumero: 'CHT-RPV-01' }] })
  })

  it('retire un guide ; le chargé d’affaires ne voit que son périmètre', async () => {
    const l = await prisma.lienRapportChantier.findFirstOrThrow({ where: { chantierId: chantierMemeSite } })
    await conducteur.delete(`/api/rapports-photo/guides/${l.id}`).expect(403)
    await adv.delete(`/api/rapports-photo/guides/${l.id}`).expect(200)
    expect(await prisma.lienRapportChantier.count({ where: { chantierId: chantierMemeSite } })).toBe(0)
    // INT-RPV-03 n'est rattachée à aucun de ses devis
    await ca.get(`/api/rapports-photo/historique?interventionId=${inter3}`).expect(200).expect((r) => expect(r.body.data).toEqual([]))
  })

  it('n’a créé aucune pièce commerciale et n’a modifié aucun statut', async () => {
    expect(await etatCommercial()).toEqual(etatAvant)
  })
})
