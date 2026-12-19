// Import des photos d'un rapport depuis Google Drive (maquette du 15/12/2026, page 4), à côté de « Depuis le PC ».
// - Accès : compte de service Google de l'application en lecture seule ; la Direction / l'Admin renseigne le dossier racine
//   des photos (lien ou identifiant), partagé par l'entreprise avec l'adresse du compte. Sans configuration, l'écran
//   l'explique et l'import depuis le PC reste disponible.
// - Navigation limitée au dossier racine et à ses sous-dossiers ; à l'ouverture : dossier mémorisé pour l'intervention,
//   sinon sous-dossier portant le n° d'intervention, sinon la racine. Le site du rapport est affiché avant confirmation.
// - Import : une photo par requête (une erreur se réessaie seule), COPIÉE dans le stockage GKF : jamais de lien Drive
//   dans le PDF, l'original n'est ni modifié ni déplacé, et le rapport reste lisible s'il disparaît du Drive.
//   Même fichier Drive déjà importé dans ce rapport : refusé (doublon).
// - Réservé aux personnes qui composent les rapports ; aucun devis, aucune facture, aucun statut n'est touché.
import { Router } from 'express'
import { z } from 'zod'
import {
  ETAPE_MAX,
  PHOTOS_MAX_PAR_RAPPORT,
  REGLAGE_DRIVE_RAPPORT,
  idDossierDrive,
  type ConfigDriveRapport,
  type DossierDriveRapport,
  type ElementDrive,
  type ResultatRechercheDrive,
} from '@gd/shared/rapports-photo'
import { AppError, ConflictError, ForbiddenError, ValidationError } from '../../lib/app-error.ts'
import { logger } from '../../lib/logger.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { Role } from '../../lib/labels.ts'
import { typeImage } from '../chantiers/photos.ts'
import { ErreurDrive, TYPE_DOSSIER, etatClientDrive, type ClientDrive, type MetaDrive } from './drive-client.ts'
import { ecrirePhotoRapport, effacerPhotosRapport, modifiable, peutComposer, rapportVisible, TAILLE_MAX_PHOTO_RAPPORT, toDto } from './routes.ts'

export const rapportsPhotoDriveRouter = Router()
rapportsPhotoDriveRouter.use(requireAuth, requirePage('interventions'))
const peutParametrer = requireRole(Role.DIRECTION, Role.ADMIN)

/** Profondeur maximale parcourue pour vérifier qu'un fichier est sous le dossier racine */
const PROFONDEUR_MAX = 25
/** Côté le plus long des images réduites par Google : vignettes, aperçu en grand, copie d'une photo HEIC ou trop lourde */
const TAILLE_VIGNETTE = 400
const TAILLE_APERCU = 1600
const TAILLE_COPIE = 2400
const TYPES_COPIABLES = new Set(['image/jpeg', 'image/png', 'image/webp'])

// ─── Configuration ───────────────────────────────────────────

const reglageSchema = z.object({ dossierRacineId: z.string().min(1) })

async function dossierRacine() {
  const r = await prisma.reglage.findUnique({ where: { cle: REGLAGE_DRIVE_RAPPORT } })
  const lu = reglageSchema.safeParse(r?.valeur)
  return lu.success ? lu.data.dossierRacineId : null
}

async function config(): Promise<ConfigDriveRapport> {
  const etat = etatClientDrive()
  const racine = await dossierRacine()
  if (!('client' in etat)) return { actif: false, raison: `${etat.raison} Importez les photos depuis le PC en attendant.`, compte: null, dossierRacineId: racine }
  if (!racine)
    return {
      actif: false,
      raison: `Le dossier des photos n’est pas encore choisi : partagez-le dans Google Drive avec ${etat.client.compte} (lecteur), puis la Direction ou l’Admin colle son lien dans Paramètres › Rapports photo.`,
      compte: etat.client.compte,
      dossierRacineId: null,
    }
  return { actif: true, compte: etat.client.compte, dossierRacineId: racine, dossierRacineNom: null }
}

/** Client et racine prêts ; sinon 503 avec l'explication */
async function pret(): Promise<{ client: ClientDrive; racine: string }> {
  const c = await config()
  if (!c.actif) throw new AppError(c.raison, 503, 'SERVICE_UNAVAILABLE')
  const etat = etatClientDrive()
  if (!('client' in etat)) throw new AppError(etat.raison, 503, 'SERVICE_UNAVAILABLE')
  return { client: etat.client, racine: c.dossierRacineId }
}

/** Traduit un échec Google en message pour le bureau */
async function drive<T>(client: ClientDrive, f: () => Promise<T>): Promise<T> {
  try {
    return await f()
  } catch (err) {
    if (err instanceof AppError) throw err
    if (err instanceof ErreurDrive && [401, 403, 404].includes(err.status))
      throw new ForbiddenError(`Accès refusé par Google Drive : vérifiez que le dossier est partagé avec ${client.compte}. L’import depuis le PC reste disponible.`)
    logger.warn({ err }, 'import Drive : appel Google en échec')
    throw new AppError('Google Drive ne répond pas pour le moment : réessayez, ou importez depuis le PC.', 503, 'SERVICE_UNAVAILABLE')
  }
}

rapportsPhotoDriveRouter.get('/drive/config', async (_req, res) => {
  ok(res, await config())
})

rapportsPhotoDriveRouter.put('/drive/config', peutParametrer, validate({ body: z.object({ dossierRacine: z.string().trim().min(1).max(500) }) }), async (_req, res) => {
  const id = idDossierDrive((res.locals.body as { dossierRacine: string }).dossierRacine)
  if (!id) throw new ValidationError(null, 'Lien ou identifiant de dossier Google Drive illisible')
  const valeur = { dossierRacineId: id }
  await prisma.reglage.upsert({ where: { cle: REGLAGE_DRIVE_RAPPORT }, create: { cle: REGLAGE_DRIVE_RAPPORT, valeur }, update: { valeur } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: REGLAGE_DRIVE_RAPPORT, changements: valeur } })
  ok(res, await config())
})

rapportsPhotoDriveRouter.delete('/drive/config', peutParametrer, async (_req, res) => {
  await prisma.reglage.deleteMany({ where: { cle: REGLAGE_DRIVE_RAPPORT } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'DELETE', entite: 'reglage', entiteId: REGLAGE_DRIVE_RAPPORT } })
  ok(res, await config())
})

// ─── Dossiers autorisés ──────────────────────────────────────

/** Fiches lues pendant une requête (évite de relire les mêmes dossiers parents) */
type Cache = Map<string, Promise<MetaDrive>>
const lire = (client: ClientDrive, cache: Cache, id: string) => {
  let m = cache.get(id)
  if (!m) {
    m = client.meta(id)
    cache.set(id, m)
  }
  return m
}

/** Chemin racine → élément si l'élément est la racine ou se trouve dessous (hors corbeille) ; null sinon */
async function cheminAutorise(client: ClientDrive, cache: Cache, racine: string, id: string): Promise<ElementDrive[] | null> {
  const chemin: ElementDrive[] = []
  let courant: string | undefined = id
  for (let n = 0; courant && n < PROFONDEUR_MAX; n++) {
    const m = await lire(client, cache, courant)
    if (m.trashed) return null
    chemin.unshift({ id: m.id, nom: m.name })
    if (m.id === racine) return chemin
    courant = m.parents?.[0]
  }
  return null
}

const idDrive = z.string().regex(/^[\w-]{1,200}$/, 'Identifiant Drive invalide')
const idParams = z.object({ id: z.string().min(1) })

const nomSur = (s: string) => s.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 255) || 'photo'

/** Contenu d'un dossier autorisé, avec les photos déjà importées dans le rapport marquées (doublons) */
async function contenuDossier(client: ClientDrive, chemin: ElementDrive[], importes: Set<string>) {
  const dossier = chemin[chemin.length - 1]
  const enfants = await client.enfants(dossier.id)
  const parNom = (a: { nom: string }, b: { nom: string }) => a.nom.localeCompare(b.nom, 'fr', { numeric: true })
  return {
    dossier,
    chemin,
    sousDossiers: enfants
      .filter((e) => e.mimeType === TYPE_DOSSIER && !e.trashed)
      .map((e) => ({ id: e.id, nom: e.name }))
      .sort(parNom),
    photos: enfants
      .filter((e) => e.mimeType.startsWith('image/') && !e.trashed)
      .map((e) => ({ id: e.id, nom: e.name, type: e.mimeType, taille: e.size ? Number(e.size) : null, modifieLe: e.modifiedTime ?? null, dejaImporte: importes.has(e.id) }))
      .sort(parNom),
  }
}

/** Dossiers dont le nom contient le texte, situés sous la racine (au plus 20) */
async function chercher(client: ClientDrive, cache: Cache, racine: string, texte: string) {
  const trouves = await client.chercherDossiers(texte)
  const resultats: (ElementDrive & { chemin: ElementDrive[] })[] = []
  for (const d of trouves) {
    if (resultats.length >= 20) break
    cache.set(d.id, Promise.resolve(d))
    const chemin = await cheminAutorise(client, cache, racine, d.id).catch(() => null)
    if (chemin) resultats.push({ id: d.id, nom: d.name, chemin })
  }
  return resultats
}

/**
 * Dossier ouvert : celui demandé (navigation) ; sinon celui mémorisé pour l'intervention, un sous-dossier portant le n°
 * d'intervention, sinon la racine.
 */
rapportsPhotoDriveRouter.get(
  '/:id/drive/dossier',
  peutComposer,
  validate({ params: idParams, query: z.object({ dossierId: idDrive.optional() }) }),
  async (_req, res) => {
    const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
    const { client, racine } = await pret()
    const demande = (res.locals.query as { dossierId?: string }).dossierId
    const cache: Cache = new Map()
    const importes = new Set(r.photos.map((p) => p.driveFichierId).filter((x): x is string => !!x))
    const reponse = await drive(client, async () => {
      let chemin: ElementDrive[] | null = null
      let origine: DossierDriveRapport['origine'] = 'navigation'
      if (demande) {
        chemin = await cheminAutorise(client, cache, racine, demande)
        if (!chemin) throw new ForbiddenError('Ce dossier n’est pas dans le dossier des photos autorisé')
      } else {
        const memo = await prisma.dossierDriveIntervention.findUnique({ where: { interventionId: r.interventionId } })
        if (memo) {
          chemin = await cheminAutorise(client, cache, racine, memo.dossierId).catch(() => null)
          origine = 'memorise'
        }
        if (!chemin) {
          const trouves = await chercher(client, cache, racine, r.intervention.numero)
          const exact = trouves.find((d) => d.nom.toUpperCase().includes(r.intervention.numero.toUpperCase()))
          chemin = exact?.chemin ?? null
          origine = 'intervention'
        }
        if (!chemin) {
          chemin = await cheminAutorise(client, cache, racine, racine)
          origine = 'racine'
        }
        if (!chemin) throw new ForbiddenError(`Dossier racine des photos inaccessible : vérifiez qu’il est partagé avec ${client.compte}`)
      }
      return { ...(await contenuDossier(client, chemin, importes)), origine }
    })
    const corps: DossierDriveRapport = {
      dossier: reponse.dossier,
      chemin: reponse.chemin,
      origine: reponse.origine,
      sousDossiers: reponse.sousDossiers,
      photos: reponse.photos,
      site: r.site,
      interventionNumero: r.intervention.numero,
    }
    ok(res, corps)
  },
)

/** Recherche de dossiers (adresse, n° d'intervention, devis…) parmi les dossiers autorisés */
rapportsPhotoDriveRouter.get(
  '/:id/drive/recherche',
  peutComposer,
  validate({ params: idParams, query: z.object({ q: z.string().trim().min(2, 'Au moins 2 caractères').max(100) }) }),
  async (_req, res) => {
    await rapportVisible(res.locals.params.id as string, res.locals.user)
    const { client, racine } = await pret()
    const q = (res.locals.query as { q: string }).q
    const trouves = await drive(client, () => chercher(client, new Map(), racine, q))
    const corps: ResultatRechercheDrive = { dossiers: trouves.map((d) => ({ id: d.id, nom: d.nom, chemin: d.chemin.map((c) => c.nom).join(' / ') })) }
    ok(res, corps)
  },
)

/** Fiche d'une image sous la racine ; sinon accès refusé */
async function imageAutorisee(client: ClientDrive, racine: string, fichierId: string) {
  const cache: Cache = new Map()
  const meta = await lire(client, cache, fichierId)
  if (!meta.mimeType.startsWith('image/')) throw new ValidationError(null, 'Ce fichier n’est pas une photo')
  const chemin = await cheminAutorise(client, cache, racine, fichierId)
  if (!chemin) throw new ForbiddenError('Cette photo n’est pas dans le dossier des photos autorisé')
  return { meta, dossier: chemin.length > 1 ? chemin[chemin.length - 2] : null }
}

/** Vignette ou aperçu en grand d'une photo du Drive (relayé par le serveur : le navigateur n'a pas accès au Drive) */
rapportsPhotoDriveRouter.get(
  '/:id/drive/apercu/:fichierId',
  peutComposer,
  validate({ params: idParams.extend({ fichierId: idDrive }), query: z.object({ taille: z.enum(['vignette', 'grand']).default('vignette') }) }),
  async (_req, res) => {
    await rapportVisible(res.locals.params.id as string, res.locals.user)
    const { client, racine } = await pret()
    const fichierId = res.locals.params.fichierId as string
    const taille = (res.locals.query as { taille: 'vignette' | 'grand' }).taille === 'grand' ? TAILLE_APERCU : TAILLE_VIGNETTE
    const image = await drive(client, async () => {
      const { meta } = await imageAutorisee(client, racine, fichierId)
      const reduite = await client.miniature(fichierId, taille).catch(() => null)
      if (reduite) return reduite
      if (!TYPES_COPIABLES.has(meta.mimeType) || Number(meta.size ?? 0) > TAILLE_MAX_PHOTO_RAPPORT) return null
      return client.contenu(fichierId)
    })
    const type = image && typeImage(image)
    if (!image || !type) throw new ValidationError(null, 'Aperçu indisponible pour ce fichier')
    res.setHeader('Cache-Control', 'private, max-age=600')
    res.type(type.type)
    res.send(image)
  },
)

/** Contenu à copier : l'original s'il est en JPEG, PNG ou WebP et pas trop lourd ; sinon l'image convertie en JPEG par Google */
async function contenuACopier(client: ClientDrive, meta: MetaDrive) {
  if (TYPES_COPIABLES.has(meta.mimeType) && Number(meta.size ?? 0) <= TAILLE_MAX_PHOTO_RAPPORT) {
    const brut = await client.contenu(meta.id)
    const type = typeImage(brut)
    if (type && brut.length <= TAILLE_MAX_PHOTO_RAPPORT) return { contenu: brut, type }
  }
  const reduite = await client.miniature(meta.id, TAILLE_COPIE)
  const type = reduite && typeImage(reduite)
  if (reduite && type && reduite.length <= TAILLE_MAX_PHOTO_RAPPORT) return { contenu: reduite, type }
  throw new ValidationError(null, `« ${meta.name} » : format non pris en charge (JPEG, PNG, WebP ou HEIC)`)
}

const importSchema = z.object({ fichierId: idDrive, etape: z.string().trim().max(ETAPE_MAX).default('') })

/** Copie UNE photo du Drive dans le rapport (l'écran envoie les photos choisies une à une : réessai unitaire) */
rapportsPhotoDriveRouter.post('/:id/drive/photos', peutComposer, validate({ params: idParams, body: importSchema }), async (_req, res) => {
  const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
  modifiable(r)
  const { fichierId, etape } = res.locals.body as z.infer<typeof importSchema>
  if (r.photos.some((p) => p.driveFichierId === fichierId)) throw new ConflictError('Cette photo du Drive est déjà dans le rapport')
  if (r.photos.length >= PHOTOS_MAX_PAR_RAPPORT) throw new ConflictError(`${PHOTOS_MAX_PAR_RAPPORT} photos au plus par rapport`)
  const { client, racine } = await pret()
  const { meta, dossier, image } = await drive(client, async () => {
    const autorisee = await imageAutorisee(client, racine, fichierId)
    return { ...autorisee, image: await contenuACopier(client, autorisee.meta) }
  })
  const fichier = await ecrirePhotoRapport(image.contenu, image.type.ext)
  const ordre = r.photos.reduce((m, p) => Math.max(m, p.ordre + 1), 0)
  const photo = await prisma.photoRapport
    .create({ data: { rapportId: r.id, ordre, etape, commentaire: '', nom: nomSur(meta.name), fichier, type: image.type.type, taille: image.contenu.length, driveFichierId: fichierId } })
    .catch(async (err) => {
      await effacerPhotosRapport([fichier])
      throw err
    })
  // Deux imports simultanés du même fichier : le plus ancien reste, l'autre est annulé
  const memes = await prisma.photoRapport.findMany({ where: { rapportId: r.id, driveFichierId: fichierId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } })
  if (memes[0]?.id !== photo.id) {
    await prisma.photoRapport.delete({ where: { id: photo.id } })
    await effacerPhotosRapport([fichier])
    throw new ConflictError('Cette photo du Drive est déjà dans le rapport')
  }
  // Dossier mémorisé pour l'intervention : ouvert directement au prochain import
  if (dossier)
    await prisma.dossierDriveIntervention.upsert({
      where: { interventionId: r.interventionId },
      create: { interventionId: r.interventionId, dossierId: dossier.id, dossierNom: dossier.nom.slice(0, 255) },
      update: { dossierId: dossier.id, dossierNom: dossier.nom.slice(0, 255) },
    })
  await prisma.rapportPhoto.update({ where: { id: r.id }, data: { updatedAt: new Date() } })
  ok(res, toDto(await rapportVisible(r.id, res.locals.user)), { status: 201 })
})
