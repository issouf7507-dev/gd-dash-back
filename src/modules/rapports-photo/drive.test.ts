// Import des photos d'un rapport depuis Google Drive : client Google entièrement simulé (aucun appel réseau),
// configuration absente, accès refusé, navigation limitée au dossier racine, doublon, erreur sur une photo et réessai seul,
// copie dans GKF (rapport lisible après suppression de l'original), dossier mémorisé, légendes conservées (base gd_test).
import { readdir, rm } from 'node:fs/promises'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// Dossier des photos propre aux tests, fixé avant le chargement de la configuration
vi.hoisted(() => {
  process.env.RAPPORTS_PHOTO_STOCKAGE = `${process.env.TMPDIR ?? '/tmp'}/gd-test-rapports-photo-drive`
})

import { REGLAGE_DRIVE_RAPPORT, idDossierDrive, type DossierDriveRapport, type RapportPhoto } from '@gd/shared/rapports-photo'
import { createApp } from '../../app.ts'
import { Categorie, Role, TypeClient, TypeIntervention } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { ErreurDrive, TYPE_DOSSIER, definirClientDrive, echapperDrive, type ClientDrive, type MetaDrive } from './drive-client.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const COMPTE = 'gkf-test@projet-test.iam.gserviceaccount.com'
const RACINE = 'racineDrive0001'
let direction: ReturnType<typeof request.agent>
let adv: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
let rapportId = ''
let interventionId = ''
let reglageAvant: unknown = undefined

// Plus petite image PNG valide (1 × 1)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

// ─── Drive simulé ────────────────────────────────────────────

const dossier = (id: string, name: string, parent?: string): MetaDrive => ({ id, name, mimeType: TYPE_DOSSIER, parents: parent ? [parent] : [] })
const image = (id: string, name: string, parent: string, mimeType = 'image/png'): MetaDrive => ({ id, name, mimeType, parents: [parent], size: String(PNG.length) })

let fichiers = new Map<string, MetaDrive>()
/** Fichiers dont la lecture du contenu échoue (réessai) */
const enPanne = new Set<string>()
/** Dossiers dont Google refuse l'accès (non partagés) */
const refuses = new Set<string>()
const appels = { contenu: 0 }

function initDrive() {
  fichiers = new Map(
    [
      dossier(RACINE, 'Photos GD'),
      dossier('dossierInter0001', 'INT-RDR-01 / Photos de visite', RACINE),
      dossier('dossierAutre0001', '2026', RACINE),
      image('photoAvant00001', 'Avant.png', 'dossierInter0001'),
      image('photoApres00001', 'Après.png', 'dossierInter0001'),
      image('photoPanne00001', 'Vue générale.png', 'dossierInter0001'),
      image('photoHeic000001', 'Essai.HEIC', 'dossierInter0001', 'image/heic'),
      // Hors du dossier racine : partagé avec le compte, mais pas autorisé pour l'import
      dossier('dossierPerso001', 'Perso'),
      image('photoPerso00001', 'perso.png', 'dossierPerso001'),
    ].map((m) => [m.id, m]),
  )
  enPanne.clear()
  refuses.clear()
}

const simule: ClientDrive = {
  compte: COMPTE,
  meta: async (id) => {
    if (refuses.has(id)) throw new ErreurDrive('Google Drive 403 : refusé', 403)
    const m = fichiers.get(id)
    if (!m) throw new ErreurDrive('Google Drive 404 : introuvable', 404)
    return { ...m }
  },
  enfants: async (id) => [...fichiers.values()].filter((m) => m.parents?.includes(id)),
  chercherDossiers: async (texte) => [...fichiers.values()].filter((m) => m.mimeType === TYPE_DOSSIER && m.name.toLowerCase().includes(texte.toLowerCase())),
  contenu: async (id) => {
    appels.contenu++
    if (enPanne.has(id)) throw new ErreurDrive('Google Drive 500 : erreur interne', 500)
    if (!fichiers.has(id)) throw new ErreurDrive('Google Drive 404 : introuvable', 404)
    // Un HEIC n'est pas une image copiable telle quelle
    return fichiers.get(id)!.mimeType === 'image/heic' ? Buffer.from('ftypheic-pas-une-image-web') : PNG
  },
  miniature: async (id) => (fichiers.get(id)?.mimeType === 'image/heic' ? PNG : null),
}

// ─── Données ─────────────────────────────────────────────────

const nettoyer = async () => {
  await prisma.rapportPhoto.deleteMany({ where: { intervention: { numero: { startsWith: 'INT-RDR' } } } })
  await prisma.intervention.deleteMany({ where: { numero: { startsWith: 'INT-RDR' } } })
  await prisma.client.deleteMany({ where: { nom: 'CLIENT RAPPORT DRIVE' } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@rapports-drive.test' } } })
}

const connecter = async (email: string) => {
  const a = request.agent(app)
  await a.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)
  return a
}

beforeAll(async () => {
  // Garde-fou : aucun appel réseau pendant ces tests
  vi.stubGlobal('fetch', () => Promise.reject(new Error('Appel réseau interdit pendant les tests')))
  await nettoyer()
  reglageAvant = (await prisma.reglage.findUnique({ where: { cle: REGLAGE_DRIVE_RAPPORT } }))?.valeur
  await prisma.reglage.deleteMany({ where: { cle: REGLAGE_DRIVE_RAPPORT } })
  const hash = await hashPassword(PASSWORD)
  const u = (email: string, role: Role) => prisma.utilisateur.create({ data: { prenom: 'Test', nom: 'Drive', email, role, passwordHash: hash } })
  await u('dir@rapports-drive.test', Role.DIRECTION)
  await u('adv@rapports-drive.test', Role.ADCI)
  await u('cdt@rapports-drive.test', Role.CONDUCTEUR)
  const clientId = (await prisma.client.create({ data: { nom: 'CLIENT RAPPORT DRIVE', type: TypeClient.SYNDIC } })).id
  interventionId = (
    await prisma.intervention.create({
      data: {
        numero: 'INT-RDR-01',
        categorie: Categorie.COUVERTURE,
        clientId,
        adresse: '12 rue Exemple',
        codePostal: '75012',
        ville: 'Paris',
        descriptif: 'Entretien du chéneau en zinc',
        commentaires: '',
        typeIntervention: TypeIntervention.DEPANNAGE,
      },
    })
  ).id
  direction = await connecter('dir@rapports-drive.test')
  adv = await connecter('adv@rapports-drive.test')
  conducteur = await connecter('cdt@rapports-drive.test')
  rapportId = (await adv.post('/api/rapports-photo').send({ interventionId }).expect(201)).body.data.id
  initDrive()
})

afterAll(async () => {
  definirClientDrive(undefined)
  vi.unstubAllGlobals()
  await nettoyer()
  if (reglageAvant === undefined) await prisma.reglage.deleteMany({ where: { cle: REGLAGE_DRIVE_RAPPORT } })
  else await prisma.reglage.upsert({ where: { cle: REGLAGE_DRIVE_RAPPORT }, create: { cle: REGLAGE_DRIVE_RAPPORT, valeur: reglageAvant as object }, update: { valeur: reglageAvant as object } })
  await rm(process.env.RAPPORTS_PHOTO_STOCKAGE!, { recursive: true, force: true })
  await prisma.$disconnect()
})

describe('outils', () => {
  it('lit l’identifiant d’un dossier depuis son lien ou tel quel', () => {
    expect(idDossierDrive('https://drive.google.com/drive/folders/1AbC-def_GHIjkl?usp=sharing')).toBe('1AbC-def_GHIjkl')
    expect(idDossierDrive('https://drive.google.com/open?id=1AbCdefGHIjkl')).toBe('1AbCdefGHIjkl')
    expect(idDossierDrive('  1AbCdefGHIjkl ')).toBe('1AbCdefGHIjkl')
    expect(idDossierDrive('pas un lien')).toBeNull()
    expect(echapperDrive("l'atelier \\ 2")).toBe("l\\'atelier \\\\ 2")
  })
})

describe('configuration', () => {
  it('clé absente : bouton expliqué, import Drive refusé, import depuis le PC disponible', async () => {
    definirClientDrive(null)
    const c = (await adv.get('/api/rapports-photo/drive/config').expect(200)).body.data
    expect(c).toMatchObject({ actif: false, compte: null })
    expect(c.raison).toMatch(/compte de service/)
    expect(c.raison).toMatch(/depuis le PC/)
    const r = await adv.get(`/api/rapports-photo/${rapportId}/drive/dossier`).expect(503)
    expect(r.body.error.message).toMatch(/GOOGLE_COMPTE_SERVICE/)
    await adv.post(`/api/rapports-photo/${rapportId}/drive/photos`).send({ fichierId: 'photoAvant00001' }).expect(503)
    // Depuis le PC : toujours possible
    await adv.post(`/api/rapports-photo/${rapportId}/photos`).set('Content-Type', 'image/png').send(PNG).expect(201)
  })

  it('dossier racine non choisi : l’adresse du compte à qui partager est donnée', async () => {
    definirClientDrive(simule)
    const c = (await adv.get('/api/rapports-photo/drive/config').expect(200)).body.data
    expect(c).toMatchObject({ actif: false, compte: COMPTE, dossierRacineId: null })
    expect(c.raison).toContain(COMPTE)
    await adv.get(`/api/rapports-photo/${rapportId}/drive/dossier`).expect(503)
  })

  it('seules la Direction et l’Admin choisissent le dossier racine (lien accepté)', async () => {
    await adv.put('/api/rapports-photo/drive/config').send({ dossierRacine: RACINE }).expect(403)
    await direction.put('/api/rapports-photo/drive/config').send({ dossierRacine: 'n’importe quoi' }).expect(400)
    const c = (await direction.put('/api/rapports-photo/drive/config').send({ dossierRacine: `https://drive.google.com/drive/folders/${RACINE}?usp=sharing` }).expect(200)).body.data
    expect(c).toMatchObject({ actif: true, compte: COMPTE, dossierRacineId: RACINE })
  })
})

describe('accès', () => {
  it('le conducteur de travaux (lecture seule) ne parcourt ni n’importe', async () => {
    await conducteur.get(`/api/rapports-photo/${rapportId}/drive/dossier`).expect(403)
    await conducteur.get(`/api/rapports-photo/${rapportId}/drive/recherche?q=INT`).expect(403)
    await conducteur.post(`/api/rapports-photo/${rapportId}/drive/photos`).send({ fichierId: 'photoAvant00001' }).expect(403)
  })

  it('hors du dossier racine : navigation, aperçu et import refusés', async () => {
    await adv.get(`/api/rapports-photo/${rapportId}/drive/dossier?dossierId=dossierPerso001`).expect(403)
    await adv.get(`/api/rapports-photo/${rapportId}/drive/apercu/photoPerso00001`).expect(403)
    await adv.post(`/api/rapports-photo/${rapportId}/drive/photos`).send({ fichierId: 'photoPerso00001' }).expect(403)
    const r = await adv.get(`/api/rapports-photo/${rapportId}/drive/recherche?q=perso`).expect(200)
    expect(r.body.data.dossiers).toEqual([])
  })

  it('accès refusé par Google : message clair avec le compte à qui partager', async () => {
    refuses.add('dossierAutre0001')
    const r = await adv.get(`/api/rapports-photo/${rapportId}/drive/dossier?dossierId=dossierAutre0001`).expect(403)
    expect(r.body.error.message).toContain(COMPTE)
    expect(r.body.error.message).toMatch(/depuis le PC/)
    refuses.clear()
  })
})

describe('navigation', () => {
  it('ouvre le sous-dossier portant le n° d’intervention et affiche le site', async () => {
    const d = (await adv.get(`/api/rapports-photo/${rapportId}/drive/dossier`).expect(200)).body.data as DossierDriveRapport
    expect(d.origine).toBe('intervention')
    expect(d.dossier.id).toBe('dossierInter0001')
    expect(d.chemin.map((c) => c.id)).toEqual([RACINE, 'dossierInter0001'])
    expect(d.site).toBe('12 rue Exemple, 75012 Paris')
    expect(d.photos.map((p) => p.id).sort()).toEqual(['photoApres00001', 'photoAvant00001', 'photoHeic000001', 'photoPanne00001'])
    expect(d.photos.every((p) => !p.dejaImporte)).toBe(true)
  })

  it('navigue dans la racine et recherche parmi les dossiers autorisés', async () => {
    const racine = (await adv.get(`/api/rapports-photo/${rapportId}/drive/dossier?dossierId=${RACINE}`).expect(200)).body.data as DossierDriveRapport
    expect(racine.sousDossiers.map((s) => s.id).sort()).toEqual(['dossierAutre0001', 'dossierInter0001'])
    const r = (await adv.get(`/api/rapports-photo/${rapportId}/drive/recherche?q=int-rdr`).expect(200)).body.data
    expect(r.dossiers).toEqual([{ id: 'dossierInter0001', nom: 'INT-RDR-01 / Photos de visite', chemin: 'Photos GD / INT-RDR-01 / Photos de visite' }])
  })

  it('aperçu relayé par le serveur', async () => {
    const r = await adv.get(`/api/rapports-photo/${rapportId}/drive/apercu/photoAvant00001?taille=grand`).expect(200)
    expect(r.headers['content-type']).toMatch(/image\/png/)
  })
})

describe('import', () => {
  let rapport: RapportPhoto
  const importer = (fichierId: string, etape = '') => adv.post(`/api/rapports-photo/${rapportId}/drive/photos`).send({ fichierId, etape })

  it('copie les photos choisies, une par une, avec leur étape', async () => {
    await importer('photoAvant00001', 'AVANT').expect(201)
    rapport = (await importer('photoApres00001', 'APRÈS').expect(201)).body.data
    // 1 photo du PC + 2 du Drive
    expect(rapport.photos.map((p) => [p.nom, p.etape])).toEqual([
      ['photo', ''],
      ['Avant.png', 'AVANT'],
      ['Après.png', 'APRÈS'],
    ])
    const enBase = await prisma.photoRapport.findMany({ where: { rapportId, driveFichierId: { not: null } } })
    expect(enBase).toHaveLength(2)
    // Aucun lien Drive exposé dans le rapport
    expect(JSON.stringify(rapport)).not.toMatch(/drive\.google|photoAvant00001/)
  })

  it('doublon refusé, légendes déjà saisies conservées', async () => {
    const [, avant, apres] = rapport.photos
    await adv
      .patch(`/api/rapports-photo/${rapportId}`)
      .send({ photos: rapport.photos.map((p) => ({ id: p.id, etape: p.etape, commentaire: p.id === avant.id ? 'Feuilles dans le chéneau' : p.id === apres.id ? 'Chéneau dégagé' : '' })) })
      .expect(200)
    const r = await importer('photoAvant00001').expect(409)
    expect(r.body.error.message).toMatch(/déjà dans le rapport/)
    const d = (await adv.get(`/api/rapports-photo/${rapportId}/drive/dossier`).expect(200)).body.data as DossierDriveRapport
    expect(d.photos.filter((p) => p.dejaImporte).map((p) => p.id).sort()).toEqual(['photoApres00001', 'photoAvant00001'])
    const apresImport = (await adv.get(`/api/rapports-photo/${rapportId}`).expect(200)).body.data as RapportPhoto
    expect(apresImport.photos.map((p) => p.commentaire)).toEqual(['', 'Feuilles dans le chéneau', 'Chéneau dégagé'])
  })

  it('une erreur sur une photo n’empêche pas les autres et se réessaie seule', async () => {
    enPanne.add('photoPanne00001')
    const echec = await importer('photoPanne00001').expect(503)
    expect(echec.body.error.message).toMatch(/réessayez/)
    // Rien d'enregistré pour la photo en échec
    expect(await prisma.photoRapport.count({ where: { rapportId, driveFichierId: 'photoPanne00001' } })).toBe(0)
    // HEIC : copie convertie en image lisible par Google
    const heic = (await importer('photoHeic000001').expect(201)).body.data as RapportPhoto
    expect(heic.photos).toHaveLength(4)
    enPanne.clear()
    const reprise = (await importer('photoPanne00001').expect(201)).body.data as RapportPhoto
    expect(reprise.photos.map((p) => p.nom)).toEqual(['photo', 'Avant.png', 'Après.png', 'Essai.HEIC', 'Vue générale.png'])
    expect(reprise.photos[1].commentaire).toBe('Feuilles dans le chéneau')
  })

  it('le dossier est mémorisé pour l’intervention et rouvert directement', async () => {
    const memo = await prisma.dossierDriveIntervention.findUnique({ where: { interventionId } })
    expect(memo).toMatchObject({ dossierId: 'dossierInter0001' })
    const d = (await adv.get(`/api/rapports-photo/${rapportId}/drive/dossier`).expect(200)).body.data as DossierDriveRapport
    expect(d.origine).toBe('memorise')
  })

  it('le rapport reste lisible si l’original est supprimé du Drive, et l’original n’est jamais modifié', async () => {
    const appelsAvant = appels.contenu
    fichiers.delete('photoAvant00001')
    const r = (await adv.get(`/api/rapports-photo/${rapportId}`).expect(200)).body.data as RapportPhoto
    const photo = r.photos.find((p) => p.nom === 'Avant.png')!
    const img = await adv.get(`/api/rapports-photo/photos/${photo.id}`).expect(200)
    expect(Buffer.from(img.body as Buffer).equals(PNG)).toBe(true)
    // La lecture du rapport ne sollicite pas le Drive
    expect(appels.contenu).toBe(appelsAvant)
    const copies = await readdir(process.env.RAPPORTS_PHOTO_STOCKAGE!)
    expect(copies).toHaveLength(5)
  })

  it('import impossible une fois le rapport soumis (figé)', async () => {
    await prisma.rapportPhoto.update({ where: { id: rapportId }, data: { statut: 'A_VALIDER' } })
    await importer('photoPerso00001').expect(409)
    await prisma.rapportPhoto.update({ where: { id: rapportId }, data: { statut: 'BROUILLON' } })
  })
})
