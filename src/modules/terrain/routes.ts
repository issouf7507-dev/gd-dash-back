// Appli terrain (PWA des techniciens et sous-traitants), maquette GKF 5 · Application mobile du technicien.
// - Connexion par identifiant + code PIN donnés par le bureau sur la fiche technicien ; 5 codes faux : blocage 15 min.
// - Le téléphone télécharge la semaine (7 jours avant et après) de ses interventions (responsable ou équipe) et la garde
//   hors connexion. Les codes d'accès ne sont envoyés que pour le jour même et la veille, jamais après la clôture ;
//   chaque affichage sur le téléphone est journalisé.
// - Chaque action (pointage, photo, dictée, signature, clôture) porte un identifiant créé sur le téléphone (UUID) :
//   renvoyée deux fois (réseau coupé au mauvais moment), elle n'est enregistrée qu'une fois.
// - La clôture crée le rapport reçu au bureau (version du technicien, file « Rapports reçus »), les heures pointées
//   (arrivée → départ) de chaque membre de l'équipe, et prévient l'assistante (ADCI) et le chargé d'affaires du client.
import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import express, { Router, type NextFunction, type Request, type Response } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import {
  BLOCAGE_PIN_MINUTES,
  COMMENTAIRE_PHOTO_MAX,
  ESSAIS_PIN_MAX,
  ETAPES_PHOTO_TERRAIN,
  heuresPointees,
  ISSUES_TERRAIN,
  LONGUEUR_PIN,
  JOURS_TERRAIN,
  PHOTOS_MAX_TERRAIN,
  SECTION_MAX,
  SECTIONS_RAPPORT_TERRAIN,
  TAILLE_MAX_MEDIA_TERRAIN,
  texteRapportTerrain,
  UUID_RE,
  ACCES_TRAVAUX,
  FORMES_MAX,
  heuresLigneChantier,
  MATERIEL_MAX,
  OUTILS_ANNOTATION,
  PAUSES_MINUTES,
  POINTS_MAX,
  RAPPEL_TRAVAUX,
  texteDemandeDevis,
  type ActiviteTerrain,
  type AnnotationsPhoto,
  type ChantierTerrain,
  type InterventionTerrain,
  type JourneeTerrain,
  type MediaTerrainDto,
  type PersonneTerrain,
} from '@gd/shared/terrain'
import { env } from '../../config/env.ts'
import { Categorie, NatureHeure, OrigineDevis, Prisma, Role, TypeMediaTerrain, TypePointageTerrain, type Intervenant, type MediaTerrain } from '../../generated/prisma/client.ts'
import { AppError, ConflictError, NotFoundError, UnauthenticatedError, ValidationError } from '../../lib/app-error.ts'
import { dechiffrer } from '../../lib/chiffrement.ts'
import { isoDate } from '../../lib/dates.ts'
import { categorie, typeIntervention } from '../../lib/labels.ts'
import { logger } from '../../lib/logger.ts'
import { verifyPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { validate } from '../../middleware/validate.ts'
import { notifier } from '../notifications/routes.ts'
import { devisLieIntervention } from '../../lib/interventions-cycle.ts'
import { isUniqueViolation } from '../../lib/prisma-errors.ts'
import { dossierPieces, TYPES_AFFICHABLES } from '../interventions/pieces.ts'
import { fermerSessionTerrain, ouvrirSessionTerrain, requireTerrain } from './session.ts'

export const terrainRouter = Router()

const tech = (res: Response) => res.locals.technicien as Intervenant

// ─── Dates (jour de Paris) ───────────────────────────────────

/** `YYYY-MM-DD` du jour à Paris */
export const jourParis = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(d)
const decaler = (jour: string, n: number) => new Date(Date.parse(`${jour}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

// ─── Connexion ───────────────────────────────────────────────

const limiteConnexion = rateLimit({
  windowMs: 60_000,
  limit: 10,
  skip: () => env.NODE_ENV === 'test',
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError('Trop de tentatives, réessayez dans une minute', 429, 'TOO_MANY_REQUESTS')),
})

const connexionSchema = z.object({
  identifiant: z.string().trim().toLowerCase().min(1, 'Identifiant obligatoire').max(40),
  pin: z.string().trim().regex(new RegExp(`^\\d{${LONGUEUR_PIN}}$`), `Code à ${LONGUEUR_PIN} chiffres`),
})

const technicienDto = (t: Intervenant) => ({ id: t.id, nom: t.nom, pseudo: t.pseudo, type: t.type === 'SOUS_TRAITANT' ? 'Sous-traitant' : 'Interne', identifiant: t.identifiantTerrain ?? '' })

terrainRouter.post('/connexion', limiteConnexion, validate({ body: connexionSchema }), async (_req, res) => {
  const { identifiant, pin } = res.locals.body as z.infer<typeof connexionSchema>
  const t = await prisma.intervenant.findUnique({ where: { identifiantTerrain: identifiant } })
  if (t?.pinBloqueJusqua && t.pinBloqueJusqua > new Date()) {
    const min = Math.ceil((t.pinBloqueJusqua.getTime() - Date.now()) / 60_000)
    throw new AppError(`Trop de codes faux : réessayez dans ${min} min ou demandez un nouveau code au bureau`, 429, 'TOO_MANY_REQUESTS')
  }
  // Vérification même pour un identifiant inconnu (le temps de réponse ne dit pas s'il existe)
  const bon = await verifyPassword(t?.actif ? t.pinTerrain : null, pin)
  if (!t || !bon) {
    if (t) {
      const essais = t.essaisPinTerrain + 1
      await prisma.intervenant.update({
        where: { id: t.id },
        data: essais >= ESSAIS_PIN_MAX ? { essaisPinTerrain: 0, pinBloqueJusqua: new Date(Date.now() + BLOCAGE_PIN_MINUTES * 60_000) } : { essaisPinTerrain: essais },
      })
    }
    throw new UnauthenticatedError('Identifiant ou code incorrect')
  }
  const maj = await prisma.intervenant.update({ where: { id: t.id }, data: { essaisPinTerrain: 0, pinBloqueJusqua: null, derniereConnexionTerrain: new Date() } })
  ouvrirSessionTerrain(res, maj)
  ok(res, technicienDto(maj))
})

terrainRouter.post('/deconnexion', (_req, res) => {
  fermerSessionTerrain(res)
  ok(res, { ok: true })
})

terrainRouter.use(requireTerrain)

terrainRouter.get('/moi', (_req, res) => ok(res, technicienDto(tech(res))))

// ─── Interventions du technicien ─────────────────────────────

/** Interventions où le technicien est responsable ou dans l'équipe, hors annulées */
const siennes = (t: Intervenant): Prisma.InterventionWhereInput => ({
  OR: [{ technicienId: t.id }, { equipe: { some: { id: t.id } } }],
  planification: { not: 'ANNULE' },
  statutADCI: { not: 'ANNULE' },
})

async function interventionSienne(id: string, t: Intervenant) {
  const i = await prisma.intervention.findFirst({ where: { id, ...siennes(t) } })
  if (!i) throw new NotFoundError('Intervention introuvable (ou plus affectée à vous)')
  return i
}

const mediaDto = (m: MediaTerrain): MediaTerrainDto => ({
  id: m.id,
  type: m.type === 'PHOTO' ? 'Photo' : m.type === 'AUDIO' ? 'Audio' : 'Signature',
  etape: m.etape,
  commentaire: m.commentaire,
  section: m.section,
  dureeSecondes: m.dureeSecondes,
  prisLe: m.prisLe.toISOString(),
  taille: m.taille,
  annotations: (m.annotations as AnnotationsPhoto | null) ?? null,
})

/** Journée (semaine glissante) du technicien : tout ce qu'il faut pour travailler hors connexion */
terrainRouter.get('/journee', async (_req, res) => {
  const t = tech(res)
  const auj = jourParis()
  const du = new Date(`${decaler(auj, -JOURS_TERRAIN)}T00:00:00Z`)
  const au = new Date(`${decaler(auj, JOURS_TERRAIN)}T00:00:00Z`)
  const liste = await prisma.intervention.findMany({
    where: { ...siennes(t), datePassage: { gte: du, lte: au } },
    orderBy: [{ datePassage: 'asc' }, { heureDebut: 'asc' }],
    include: {
      client: { select: { nom: true } },
      equipe: { select: { id: true, nom: true, pseudo: true } },
      technicien: { select: { id: true, nom: true, pseudo: true } },
      immeuble: { select: { id: true, codesAcces: true, gardien: true, accesToiture: true } },
      pieces: { orderBy: { createdAt: 'asc' } },
      fichiersDrive: { orderBy: { createdAt: 'asc' } },
      pointagesTerrain: { where: { intervenantId: t.id }, orderBy: { horodatage: 'asc' } },
      mediasTerrain: { orderBy: { prisLe: 'asc' } },
      rapport: { select: { recuLe: true, clotureTerrainId: true, relanceMessage: true, relanceLe: true, completeLe: true, version: true, texteCorrige: true } },
    },
  })
  // Passages précédents aux mêmes immeubles (historique utile)
  const immeubles = [...new Set(liste.map((i) => i.immeubleId).filter((x): x is string => !!x))]
  const passes = immeubles.length
    ? await prisma.intervention.findMany({
        where: { immeubleId: { in: immeubles }, planification: { not: 'ANNULE' }, datePassage: { not: null } },
        orderBy: { datePassage: 'desc' },
        select: { id: true, numero: true, datePassage: true, immeubleId: true },
      })
    : []
  const demain = decaler(auj, 1)
  const interventions: InterventionTerrain[] = liste.map((i) => {
    const date = isoDate(i.datePassage)
    const nom = (p: { nom: string; pseudo: string | null }) => p.pseudo || p.nom
    // Codes : le jour même et la veille, jamais après la clôture ni pour un passage déjà passé
    const codesOuverts = !!date && (date === auj || date === demain) && !i.rapport
    const codes = i.immeuble?.codesAcces ? dechiffrer(i.immeuble.codesAcces) : null
    const arrivee = i.pointagesTerrain.find((p) => p.type === 'ARRIVEE')
    const depart = [...i.pointagesTerrain].reverse().find((p) => p.type === 'DEPART')
    return {
      id: i.id,
      numero: i.numero,
      date,
      heureDebut: i.heureDebut,
      heureFin: i.heureFin,
      adresse: i.adresse,
      codePostal: i.codePostal,
      ville: i.ville,
      latitude: i.latitude,
      longitude: i.longitude,
      categorie: categorie.label(i.categorie),
      type: i.typeIntervention ? typeIntervention.label(i.typeIntervention) : null,
      descriptif: i.descriptif,
      clientNom: i.client.nom,
      responsable: i.technicienId === t.id || !i.technicienId,
      equipe: [...(i.technicien ? [i.technicien] : []), ...i.equipe.filter((e) => e.id !== i.technicienId)].filter((e) => e.id !== t.id).map(nom),
      acces: {
        codes: codesOuverts ? codes : null,
        codesPlusTard: !codesOuverts && !!codes && !!date && date > demain,
        gardien: i.immeuble?.gardien ?? null,
        toiture: i.immeuble?.accesToiture ?? null,
      },
      pieces: [
        ...i.pieces.map((p) => ({ id: p.id, nom: p.nom, type: p.type, taille: p.taille, url: null })),
        ...i.fichiersDrive.map((f) => ({ id: f.id, nom: f.nom, type: f.typeMime, taille: 0, url: f.url })),
      ],
      arrivee: arrivee?.horodatage.toISOString() ?? null,
      depart: depart?.horodatage.toISOString() ?? null,
      medias: i.mediasTerrain.map(mediaDto),
      cloture: i.rapport ? { le: i.rapport.recuLe.toISOString(), parTerrain: !!i.rapport.clotureTerrainId } : null,
      relance: i.rapport?.relanceLe && !i.rapport.completeLe ? { message: i.rapport.relanceMessage ?? '', le: i.rapport.relanceLe.toISOString() } : null,
      versionBureau: i.rapport && i.rapport.version > 1 ? i.rapport.texteCorrige : null,
      historique: passes
        .filter((p) => p.immeubleId === i.immeubleId && p.id !== i.id && (!i.datePassage || (p.datePassage && p.datePassage < i.datePassage)))
        .slice(0, 3)
        .map((p) => ({ numero: p.numero, date: isoDate(p.datePassage) })),
    }
  })
  // Chantiers en cours ou à venir où il est chef ou dans l'équipe, sur la fenêtre
  const chantiersBruts = await prisma.chantier.findMany({
    where: {
      OR: [{ technicienId: t.id }, { equipe: { some: { id: t.id } } }],
      statut: { in: ['A_VENIR', 'EN_COURS', 'EN_ATTENTE_SIGNATURE'] },
      AND: [{ OR: [{ dateDebut: null }, { dateDebut: { lte: au } }] }, { OR: [{ dateFin: null }, { dateFin: { gte: du } }] }],
    },
    orderBy: { dateDebut: 'asc' },
    include: {
      client: { select: { nom: true } },
      technicien: { select: { id: true, nom: true, pseudo: true, poste: true, type: true } },
      equipe: { select: { id: true, nom: true, pseudo: true, poste: true, type: true }, where: { actif: true } },
      journeesTerrain: { where: { date: { gte: du, lte: au } }, select: { date: true } },
    },
  })
  const personne = (p: { id: string; nom: string; pseudo: string | null; poste: string | null; type: string }): PersonneTerrain => ({
    id: p.id,
    nom: p.pseudo || p.nom,
    poste: p.poste,
    type: p.type === 'SOUS_TRAITANT' ? 'Sous-traitant' : 'Interne',
  })
  const chantiers: ChantierTerrain[] = chantiersBruts.map((c) => ({
    id: c.id,
    numero: c.numero,
    adresse: c.adresse,
    latitude: c.latitude,
    longitude: c.longitude,
    clientNom: c.client.nom,
    dateDebut: isoDate(c.dateDebut),
    dateFin: isoDate(c.dateFin),
    statut: c.statut === 'EN_COURS' ? 'En cours' : c.statut === 'A_VENIR' ? 'À venir' : 'En attente signature',
    chef: c.technicienId === t.id,
    equipe: [...(c.technicien ? [c.technicien] : []), ...c.equipe.filter((e) => e.id !== c.technicienId)].map(personne),
    joursPointes: c.journeesTerrain.map((j) => isoDate(j.date)!),
  }))
  const personnes = chantiers.some((c) => c.chef)
    ? (await prisma.intervenant.findMany({ where: { actif: true }, orderBy: { nom: 'asc' }, select: { id: true, nom: true, pseudo: true, poste: true, type: true } })).map(personne)
    : []
  const journee: JourneeTerrain = { technicien: technicienDto(t), le: new Date().toISOString(), interventions, chantiers, personnes }
  // Le téléphone ouvre l'appli chaque jour : la session est renouvelée pour 60 jours
  ouvrirSessionTerrain(res, t)
  ok(res, journee)
})

const idParams = z.object({ id: z.string().min(1).max(40) })
const uuid = z.string().regex(UUID_RE, 'Identifiant créé sur le téléphone attendu')
const horodatage = z.iso.datetime({ offset: true })

/** Pièce jointe d'une de ses interventions */
terrainRouter.get('/interventions/:id/pieces/:pieceId', validate({ params: idParams.extend({ pieceId: z.string().min(1).max(40) }) }), async (_req, res) => {
  const i = await interventionSienne(res.locals.params.id, tech(res))
  const p = await prisma.pieceIntervention.findFirst({ where: { id: res.locals.params.pieceId, interventionId: i.id } })
  if (!p) throw new NotFoundError('Pièce jointe introuvable')
  const affichable = TYPES_AFFICHABLES.has(p.type)
  if (p.type === 'application/pdf') res.removeHeader('Content-Security-Policy')
  else res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
  res.setHeader('Content-Type', affichable ? p.type : 'application/octet-stream')
  res.setHeader('Content-Disposition', `${affichable ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(p.nom)}`)
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
  res.sendFile(path.join(dossierPieces(), path.basename(p.fichier)))
})

/** Affichage des codes d'accès sur le téléphone (envoyé dès que possible, avec l'heure réelle) : journalisé */
terrainRouter.post('/interventions/:id/acces-affiches', validate({ params: idParams, body: z.object({ id: uuid, le: horodatage }) }), async (_req, res) => {
  const t = tech(res)
  const i = await interventionSienne(res.locals.params.id, t)
  const { id, le } = res.locals.body as { id: string; le: string }
  if (i.immeubleId) {
    const deja = await prisma.auditLog.findFirst({ where: { entite: 'Immeuble', entiteId: i.immeubleId, action: 'AFFICHAGE', changements: { path: '$.action', equals: id } } })
    if (!deja) {
      await prisma.auditLog.create({
        data: { userId: null, action: 'AFFICHAGE', entite: 'Immeuble', entiteId: i.immeubleId, changements: { champ: 'codesAcces', action: id, terrain: true, intervenant: t.nom, intervention: i.numero, le } },
      })
    }
  }
  ok(res, { ok: true })
})

// ─── Pointages ───────────────────────────────────────────────

const pointageSchema = z.object({
  id: uuid,
  interventionId: z.string().min(1).max(40),
  type: z.enum(['Arrivée', 'Départ']),
  horodatage,
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
  precision: z.number().min(0).max(100_000).nullish(),
})

terrainRouter.post('/pointages', validate({ body: pointageSchema }), async (_req, res) => {
  const t = tech(res)
  const v = res.locals.body as z.infer<typeof pointageSchema>
  const deja = await prisma.pointageTerrain.findUnique({ where: { id: v.id } })
  if (deja) {
    if (deja.intervenantId !== t.id) throw new ConflictError('Identifiant déjà utilisé')
    return ok(res, { id: deja.id, deja: true })
  }
  const i = await interventionSienne(v.interventionId, t)
  const h = new Date(v.horodatage)
  if (h.getTime() > Date.now() + 10 * 60_000) throw new ValidationError(null, 'Heure du téléphone dans le futur : vérifiez la date et l’heure du téléphone')
  await prisma.pointageTerrain.create({
    data: {
      id: v.id,
      intervenantId: t.id,
      interventionId: i.id,
      type: v.type === 'Arrivée' ? TypePointageTerrain.ARRIVEE : TypePointageTerrain.DEPART,
      horodatage: h,
      latitude: v.latitude ?? null,
      longitude: v.longitude ?? null,
      precision: v.precision ?? null,
    },
  })
  ok(res, { id: v.id, deja: false }, { status: 201 })
})

// ─── Photos, dictées, signature ──────────────────────────────

export const dossierTerrain = () => path.resolve(env.TERRAIN_STOCKAGE)

const TYPES_MEDIA: Record<string, { ext: string; types: TypeMediaTerrain[] }> = {
  'image/jpeg': { ext: 'jpg', types: [TypeMediaTerrain.PHOTO, TypeMediaTerrain.SIGNATURE] },
  'image/png': { ext: 'png', types: [TypeMediaTerrain.PHOTO, TypeMediaTerrain.SIGNATURE] },
  'image/webp': { ext: 'webp', types: [TypeMediaTerrain.PHOTO] },
  'audio/webm': { ext: 'webm', types: [TypeMediaTerrain.AUDIO] },
  'audio/mp4': { ext: 'm4a', types: [TypeMediaTerrain.AUDIO] },
  'audio/ogg': { ext: 'ogg', types: [TypeMediaTerrain.AUDIO] },
  'audio/mpeg': { ext: 'mp3', types: [TypeMediaTerrain.AUDIO] },
}

const corpsBrut = express.raw({ type: () => true, limit: TAILLE_MAX_MEDIA_TERRAIN })
function corpsMedia(req: Request, res: Response, next: NextFunction) {
  corpsBrut(req, res, (err?: unknown) => {
    if (err && typeof err === 'object' && 'type' in err && err.type === 'entity.too.large') return next(new AppError('Fichier trop volumineux (15 Mo maximum)', 413, 'VALIDATION_ERROR'))
    next(err)
  })
}

/** Description du média dans l'en-tête X-Media (JSON encodé) : le corps est le fichier */
const mediaSchema = z.object({
  id: uuid,
  interventionId: z.string().min(1).max(40),
  type: z.enum(['Photo', 'Audio', 'Signature']),
  etape: z.enum(ETAPES_PHOTO_TERRAIN).nullish(),
  commentaire: z.string().trim().max(COMMENTAIRE_PHOTO_MAX).nullish(),
  section: z.enum(SECTIONS_RAPPORT_TERRAIN.map((s) => s.cle) as [string, ...string[]]).nullish(),
  dureeSecondes: z.number().int().min(0).max(4 * 3600).nullish(),
  prisLe: horodatage,
})

const TYPE_MEDIA = { Photo: TypeMediaTerrain.PHOTO, Audio: TypeMediaTerrain.AUDIO, Signature: TypeMediaTerrain.SIGNATURE } as const

terrainRouter.post('/medias', corpsMedia, async (req, res) => {
  const t = tech(res)
  let brut: unknown
  try {
    brut = JSON.parse(decodeURIComponent(req.get('X-Media') ?? ''))
  } catch {
    throw new ValidationError(null, 'Description du fichier manquante')
  }
  const r = mediaSchema.safeParse(brut)
  if (!r.success) throw new ValidationError(z.flattenError(r.error), 'Description du fichier invalide')
  const v = r.data
  const deja = await prisma.mediaTerrain.findUnique({ where: { id: v.id } })
  if (deja) {
    if (deja.intervenantId !== t.id) throw new ConflictError('Identifiant déjà utilisé')
    return ok(res, mediaDto(deja))
  }
  const i = await interventionSienne(v.interventionId, t)
  const type = TYPE_MEDIA[v.type]
  const mime = (req.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase()
  const format = TYPES_MEDIA[mime]
  if (!format || !format.types.includes(type)) throw new ValidationError(null, `Format non accepté pour ${v.type.toLowerCase()} (${mime || 'inconnu'})`)
  const contenu = req.body as Buffer
  if (!Buffer.isBuffer(contenu) || !contenu.length) throw new ValidationError(null, 'Fichier vide')
  if (type === TypeMediaTerrain.PHOTO && (await prisma.mediaTerrain.count({ where: { interventionId: i.id, type } })) >= PHOTOS_MAX_TERRAIN) {
    throw new ConflictError(`${PHOTOS_MAX_TERRAIN} photos au plus par intervention`)
  }
  await mkdir(dossierTerrain(), { recursive: true })
  const fichier = `${randomUUID()}.${format.ext}`
  await writeFile(path.join(dossierTerrain(), fichier), contenu)
  try {
    const m = await prisma.mediaTerrain.create({
      data: {
        id: v.id,
        intervenantId: t.id,
        interventionId: i.id,
        type,
        etape: type === TypeMediaTerrain.PHOTO ? (v.etape ?? null) : null,
        commentaire: v.commentaire || null,
        section: type === TypeMediaTerrain.AUDIO ? (v.section ?? null) : null,
        dureeSecondes: v.dureeSecondes ?? null,
        prisLe: new Date(v.prisLe),
        typeMime: mime,
        taille: contenu.length,
        fichier,
      },
    })
    ok(res, mediaDto(m), { status: 201 })
  } catch (err) {
    await effacerMedias([fichier])
    throw err
  }
})

async function mediaSien(id: string, t: Intervenant) {
  const m = await prisma.mediaTerrain.findFirst({ where: { id, intervenantId: t.id } })
  if (!m) throw new NotFoundError('Photo introuvable')
  return m
}

const coord = z.number().min(-0.2).max(1.2)
const annotationsSchema = z.object({
  ratio: z.number().min(0.1).max(10),
  formes: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        t: z.enum(OUTILS_ANNOTATION.map((o) => o.cle) as [string, ...string[]]),
        c: z.string().regex(/^#[0-9a-f]{6}$/i),
        pts: z.array(z.tuple([coord, coord])).min(1).max(POINTS_MAX),
        texte: z.string().trim().max(120).nullish(),
        repere: z.string().trim().max(300).nullish(),
      }),
    )
    .max(FORMES_MAX),
})

/** Étape, commentaire et annotations d'une photo, modifiables jusqu'à la clôture */
terrainRouter.patch(
  '/medias/:id',
  validate({
    params: idParams,
    body: z.object({ etape: z.enum(ETAPES_PHOTO_TERRAIN).nullable().optional(), commentaire: z.string().trim().max(COMMENTAIRE_PHOTO_MAX).nullable().optional(), annotations: annotationsSchema.nullable().optional() }),
  }),
  async (_req, res) => {
    const m = await mediaSien(res.locals.params.id, tech(res))
    const v = res.locals.body as { etape?: string | null; commentaire?: string | null; annotations?: AnnotationsPhoto | null }
    if (v.annotations !== undefined && m.type !== TypeMediaTerrain.PHOTO) throw new ValidationError(null, 'Seules les photos s’annotent')
    const maj = await prisma.mediaTerrain.update({
      where: { id: m.id },
      data: {
        ...(v.etape !== undefined && { etape: v.etape }),
        ...(v.commentaire !== undefined && { commentaire: v.commentaire || null }),
        ...(v.annotations !== undefined && { annotations: v.annotations && v.annotations.formes.length ? (v.annotations as unknown as Prisma.InputJsonObject) : Prisma.DbNull }),
      },
    })
    ok(res, mediaDto(maj))
  },
)

/** Retire une photo avant la clôture ; déjà absente : rien à faire (action renvoyée deux fois) */
terrainRouter.delete('/medias/:id', validate({ params: idParams }), async (_req, res) => {
  const t = tech(res)
  const m = await prisma.mediaTerrain.findFirst({ where: { id: res.locals.params.id, intervenantId: t.id }, include: { intervention: { select: { rapport: { select: { id: true } } } } } })
  if (!m) return ok(res, { ok: true })
  if (m.intervention.rapport) throw new ConflictError('Le rapport est clôturé : la photo ne peut plus être retirée')
  await prisma.mediaTerrain.delete({ where: { id: m.id } })
  await effacerMedias([m.fichier])
  ok(res, { ok: true })
})

/** Vignette ou fichier d'un de ses médias (photo prise sur un autre téléphone, par exemple) */
terrainRouter.get('/medias/:id', validate({ params: idParams }), async (_req, res) => {
  const m = await mediaSien(res.locals.params.id, tech(res))
  envoyerMedia(res, m)
})

export function envoyerMedia(res: Response, m: MediaTerrain) {
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox")
  res.setHeader('Content-Type', m.typeMime)
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
  res.sendFile(path.join(dossierTerrain(), path.basename(m.fichier)))
}

export async function effacerMedias(fichiers: string[]) {
  await Promise.all(
    fichiers.map((f) =>
      unlink(path.join(dossierTerrain(), path.basename(f))).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') logger.warn({ err, fichier: f }, 'appli terrain : suppression du fichier impossible')
      }),
    ),
  )
}

// ─── Clôture ─────────────────────────────────────────────────

const section = z.string().trim().max(SECTION_MAX).default('')
const clotureSchema = z.object({
  id: uuid,
  sections: z.object({ constat: section, travaux: section, preconisations: section }),
  issue: z.enum(ISSUES_TERRAIN),
  signataire: z.string().trim().max(150).nullable().default(null),
  signeLe: horodatage.nullable().default(null),
  signatureId: uuid.nullable().default(null),
  cloturee: horodatage,
  materiel: z
    .array(z.object({ code: z.string().trim().max(50).nullable(), designation: z.string().trim().min(1).max(300), unite: z.string().trim().max(20).nullable(), quantite: z.number().min(0).max(100_000).nullable() }))
    .max(MATERIEL_MAX)
    .default([]),
  trajetMinutes: z.number().int().min(0).max(600).nullable().default(null),
  devis: z
    .object({
      metiers: z.array(z.string().trim().min(1).max(60)).max(10),
      ouvrages: z.array(z.object({ metier: z.string().trim().max(60), libelle: z.string().trim().min(1).max(200), unite: z.string().trim().max(20), quantite: z.number().min(0).max(100_000).nullable() })).max(40),
      acces: z.array(z.enum(ACCES_TRAVAUX)).max(3),
      rappel: z.enum(RAPPEL_TRAVAUX).nullable(),
      photos: z.array(uuid).max(PHOTOS_MAX_TERRAIN),
    })
    .nullable()
    .default(null),
})

terrainRouter.post('/interventions/:id/cloture', validate({ params: idParams, body: clotureSchema }), async (_req, res) => {
  const t = tech(res)
  const v = res.locals.body as z.infer<typeof clotureSchema>
  const deja = await prisma.rapportIntervention.findUnique({ where: { clotureTerrainId: v.id } })
  if (deja) return ok(res, { rapportId: deja.id, deja: true })
  const i = await interventionSienne(res.locals.params.id, t)
  const texte = texteRapportTerrain(v.sections)
  if (!texte) throw new ValidationError(null, 'Le rapport est vide : dictez ou écrivez au moins le constat ou les travaux réalisés')
  if (await prisma.rapportIntervention.findUnique({ where: { interventionId: i.id }, select: { id: true } })) {
    throw new ConflictError('Le rapport de cette intervention est déjà arrivé au bureau')
  }
  if (v.signatureId && !(await prisma.mediaTerrain.findFirst({ where: { id: v.signatureId, interventionId: i.id, type: TypeMediaTerrain.SIGNATURE } }))) {
    throw new ValidationError(null, 'La signature n’est pas encore arrivée : elle sera renvoyée')
  }
  const pointages = await prisma.pointageTerrain.findMany({ where: { interventionId: i.id }, orderBy: { horodatage: 'asc' } })
  const duTech = pointages.filter((p) => p.intervenantId === t.id)
  const arrivee = duTech.find((p) => p.type === 'ARRIVEE')?.horodatage ?? null
  const depart = [...duTech].reverse().find((p) => p.type === 'DEPART')?.horodatage ?? null

  const rapport = await prisma.$transaction(async (db) => {
    const r = await db.rapportIntervention.create({
      data: {
        interventionId: i.id,
        texteOrigine: texte,
        texteCorrige: texte,
        clotureTerrainId: v.id,
        auteurTerrainId: t.id,
        sectionsTerrain: v.sections,
        issueTerrain: v.issue,
        signataire: v.signataire || null,
        signeLe: v.signeLe ? new Date(v.signeLe) : null,
        arriveeTerrain: arrivee,
        departTerrain: depart,
        clotureTerrainLe: new Date(v.cloturee),
        materielTerrain: v.materiel.length ? v.materiel : Prisma.DbNull,
        trajetMinutes: v.trajetMinutes,
        demandeDevisTerrain: v.devis ?? Prisma.DbNull,
      },
    })
    if (v.trajetMinutes) {
      await db.heureTechnicien.create({
        data: { intervenantId: t.id, date: new Date(`${jourParis(arrivee ?? new Date(v.cloturee))}T00:00:00Z`), heures: Math.round((v.trajetMinutes / 60) * 4) / 4, nature: NatureHeure.NON_PRODUCTIVE, interventionId: i.id, commentaire: `Trajet appli terrain ${i.numero}` },
      })
    }
    // Heures pointées (arrivée → départ) de chaque personne de l'intervention, au réalisé
    const parPersonne = new Map<string, { a: Date | null; d: Date | null }>()
    for (const p of pointages) {
      const x = parPersonne.get(p.intervenantId) ?? { a: null, d: null }
      if (p.type === 'ARRIVEE' && !x.a) x.a = p.horodatage
      if (p.type === 'DEPART') x.d = p.horodatage
      parPersonne.set(p.intervenantId, x)
    }
    for (const [intervenantId, { a, d }] of parPersonne) {
      const h = heuresPointees(a, d)
      if (!h) continue
      await db.heureTechnicien.create({
        data: { intervenantId, date: new Date(`${jourParis(a!)}T00:00:00Z`), heures: h, nature: NatureHeure.PRODUCTIVE, interventionId: i.id, commentaire: `Pointage appli terrain ${i.numero}` },
      })
    }
    return r
  })

  // Travaux à prévoir : demande de devis (devis « Suite à intervention ») pour le chargé d'affaires du client
  const client = await prisma.client.findUnique({ where: { id: i.clientId }, select: { chargeAffairesId: true } })
  let devis: { id: string; numero: string } | null = null
  if (v.issue === 'Devis à faire' && v.devis) {
    devis = await creerDevisTerrain(i, t, v.devis, v.sections.preconisations, client?.chargeAffairesId ?? null)
    await prisma.rapportIntervention.update({ where: { id: rapport.id }, data: { devisTerrainId: devis.id } })
    if (client?.chargeAffairesId)
      await notifier({ utilisateurId: client.chargeAffairesId, type: 'devis-terrain', titre: `Devis à faire : ${devis.numero}`, texte: `${t.pseudo || t.nom} signale des travaux à prévoir après ${i.numero} (${i.adresse})`, lien: `/devis/${devis.id}`, par: t.pseudo || t.nom })
  }

  // Prévenir le bureau : assistante (ADCI) et chargé d'affaires du client
  const destinataires = await prisma.utilisateur.findMany({ where: { actif: true, OR: [{ role: Role.ADCI }, ...(client?.chargeAffairesId ? [{ id: client.chargeAffairesId }] : [])] }, select: { id: true } })
  for (const u of destinataires) {
    await notifier({
      utilisateurId: u.id,
      type: 'rapport-terrain',
      titre: `Rapport reçu : ${i.numero}`,
      texte: `${t.pseudo || t.nom} a clôturé l’intervention ${i.numero} (${i.adresse}) · ${v.issue}`,
      lien: '/interventions/rapports',
      par: t.pseudo || t.nom,
    })
  }
  ok(res, { rapportId: rapport.id, devisId: devis?.id ?? null, deja: false }, { status: 201 })
})

/** Prochain numéro de devis DGDaa-nnnn, comme au bureau ; réessayé si deux créations se croisent */
async function creerDevisTerrain(
  i: Awaited<ReturnType<typeof interventionSienne>>,
  t: Intervenant,
  d: NonNullable<z.infer<typeof clotureSchema>['devis']>,
  preconisations: string,
  chargeAffairesId: string | null,
) {
  const aa = String(new Date().getFullYear()).slice(2)
  for (let essai = 0; essai < 5; essai++) {
    const pris = await prisma.devis.findMany({ where: { numero: { startsWith: `DGD${aa}-` } }, select: { numero: true } })
    const max = pris.reduce((m, x) => Math.max(m, Number(/^DGD\d{2}-(\d+)/.exec(x.numero)?.[1] ?? 0)), 0)
    const numero = `DGD${aa}-${String(max + 1 + essai).padStart(4, '0')}`
    try {
      const cree = await prisma.devis.create({
        data: {
          numero,
          dateReception: new Date(`${jourParis()}T00:00:00Z`),
          categorie: i.categorie as Categorie,
          clientId: i.clientId,
          adresse: i.adresse,
          codePostal: i.codePostal,
          ville: i.ville,
          latitude: i.latitude,
          longitude: i.longitude,
          immeubleId: i.immeubleId,
          descriptif: texteDemandeDevis(d, preconisations, i.numero, t.pseudo || t.nom),
          commentaires: `Demande créée depuis l'appli terrain par ${t.pseudo || t.nom}`,
          origine: OrigineDevis.SUITE_INTERVENTION,
          interventionOrigineId: i.id,
          chargeAffairesId,
        },
        select: { id: true, numero: true },
      })
      await devisLieIntervention(i.id)
      return cree
    } catch (err) {
      if (!isUniqueViolation(err)) throw err
    }
  }
  throw new ConflictError('Numéro de devis introuvable : réessayez')
}

// ─── Compléments après relance du bureau ─────────────────────

/** Le technicien a ajouté ce que le bureau demandait (photos, signature) : la relance est close, le bureau prévenu */
terrainRouter.post('/interventions/:id/complement', validate({ params: idParams, body: z.object({ id: uuid }) }), async (_req, res) => {
  const t = tech(res)
  const i = await interventionSienne(res.locals.params.id, t)
  const r = await prisma.rapportIntervention.findUnique({ where: { interventionId: i.id }, select: { id: true, relanceLe: true, completeLe: true, relanceParId: true } })
  if (!r?.relanceLe) throw new ConflictError('Aucune relance du bureau sur cette intervention')
  if (r.completeLe) return ok(res, { deja: true })
  await prisma.rapportIntervention.update({ where: { id: r.id }, data: { completeLe: new Date() } })
  const nom = t.pseudo || t.nom
  const destinataires = new Set([...(r.relanceParId ? [r.relanceParId] : [])])
  for (const u of await prisma.utilisateur.findMany({ where: { role: Role.ADCI, actif: true }, select: { id: true } })) destinataires.add(u.id)
  for (const utilisateurId of destinataires)
    await notifier({ utilisateurId, type: 'rapport-complete', titre: `Rapport complété : ${i.numero}`, texte: `${nom} a complété le rapport (${i.adresse})`, lien: `/interventions/${i.id}`, par: nom })
  ok(res, { deja: false })
})

// ─── Articles (matériel utilisé) ─────────────────────────────

terrainRouter.get('/articles', validate({ query: z.object({ q: z.string().trim().max(100).default('') }) }), async (_req, res) => {
  const { q } = res.locals.query as { q: string }
  const mots = q.split(/\s+/).filter(Boolean).slice(0, 5)
  if (!mots.length) return ok(res, [])
  const liste = await prisma.article.findMany({
    where: { AND: mots.map((m) => ({ OR: [{ code: { startsWith: m } }, { designation: { contains: m } }] })) },
    orderBy: { designation: 'asc' },
    take: 20,
    select: { code: true, designation: true, unite: true },
  })
  ok(res, liste)
})

// ─── Pointage d'équipe sur chantier ──────────────────────────

const heureHM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const journeeChantierSchema = z.object({
  id: uuid,
  date: z.iso.date(),
  lignes: z.array(z.object({ intervenantId: z.string().min(1).max(40), debut: heureHM.nullable(), fin: heureHM.nullable() })).min(1).max(40),
  pauseMinutes: z.number().int().refine((n) => (PAUSES_MINUTES as readonly number[]).includes(n), 'Pause invalide'),
  travail: z.string().trim().max(300).default(''),
  observation: z.string().trim().max(5000).default(''),
  latitude: z.number().min(-90).max(90).nullable().default(null),
  longitude: z.number().min(-180).max(180).nullable().default(null),
  distance: z.number().int().min(0).max(20_000_000).nullable().default(null),
})

terrainRouter.post('/chantiers/:id/journee', validate({ params: idParams, body: journeeChantierSchema }), async (_req, res) => {
  const t = tech(res)
  const v = res.locals.body as z.infer<typeof journeeChantierSchema>
  const deja = await prisma.journeeChantierTerrain.findUnique({ where: { id: v.id } })
  if (deja) return ok(res, { id: deja.id, deja: true })
  const c = await prisma.chantier.findFirst({ where: { id: res.locals.params.id, technicienId: t.id } })
  if (!c) throw new NotFoundError('Chantier introuvable (ou vous n’en êtes pas le chef)')
  if (v.date > jourParis()) throw new ValidationError(null, 'Journée dans le futur')
  const ids = [...new Set(v.lignes.map((l) => l.intervenantId))]
  if (ids.length !== v.lignes.length) throw new ValidationError(null, 'Une personne figure deux fois')
  if ((await prisma.intervenant.count({ where: { id: { in: ids } } })) !== ids.length) throw new ValidationError(null, 'Personne inconnue')
  const lignes = v.lignes.map((l) => ({ ...l, heures: heuresLigneChantier(l.debut, l.fin, v.pauseMinutes) }))
  const date = new Date(`${v.date}T00:00:00Z`)
  const commentaire = `Appli terrain${v.travail ? ` · ${v.travail}` : ''}${v.pauseMinutes ? ` · pause ${v.pauseMinutes} min` : ''}`.slice(0, 300)
  try {
    await prisma.$transaction(async (db) => {
      await db.journeeChantierTerrain.create({
        data: { id: v.id, chantierId: c.id, chefId: t.id, date, lignes, pauseMinutes: v.pauseMinutes, travail: v.travail, observation: v.observation || null, latitude: v.latitude, longitude: v.longitude, distance: v.distance },
      })
      for (const l of lignes) if (l.heures) await db.heureTechnicien.create({ data: { intervenantId: l.intervenantId, date, heures: l.heures, nature: NatureHeure.PRODUCTIVE, chantierId: c.id, commentaire } })
      if (v.observation) await db.observation.create({ data: { chantierId: c.id, date, texte: `${t.pseudo || t.nom} (appli terrain) : ${v.observation}` } })
    })
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError('Cette journée est déjà pointée pour ce chantier')
    throw err
  }
  ok(res, { id: v.id, heures: lignes.reduce((n, l) => n + l.heures, 0), deja: false }, { status: 201 })
})

// ─── Mes heures et mon activité ──────────────────────────────

terrainRouter.get('/activite', async (_req, res) => {
  const t = tech(res)
  const auj = jourParis()
  const jour = new Date(`${auj}T00:00:00Z`)
  const lundi = new Date(jour.getTime() - ((jour.getUTCDay() + 6) % 7) * 86_400_000)
  const debutMois = new Date(`${auj.slice(0, 7)}-01T00:00:00Z`)
  const depuis = lundi < debutMois ? lundi : debutMois
  const heures = await prisma.heureTechnicien.findMany({
    where: { intervenantId: t.id, date: { gte: depuis, lte: jour }, nature: { in: [NatureHeure.PRODUCTIVE, NatureHeure.NON_PRODUCTIVE] } },
    select: { date: true, heures: true, validee: true },
  })
  const somme = (f: (h: (typeof heures)[number]) => boolean) => Math.round(heures.filter(f).reduce((n, h) => n + Number(h.heures), 0) * 100) / 100
  const hebdo = Number(t.heuresHebdo)
  // Heures supplémentaires du mois : au-delà du contrat, semaine par semaine
  const parSemaine = new Map<number, number>()
  for (const h of heures) {
    if (h.date < debutMois) continue
    const l = h.date.getTime() - ((h.date.getUTCDay() + 6) % 7) * 86_400_000
    parSemaine.set(l, (parSemaine.get(l) ?? 0) + Number(h.heures))
  }
  const passees = await prisma.intervention.findMany({
    where: { ...siennes(t), datePassage: { gte: debutMois, lte: jour } },
    select: { datePassage: true, rapport: { select: { clotureTerrainLe: true, auteurTerrainId: true } } },
  })
  const rapports = passees.filter((i) => i.rapport)
  const activite: ActiviteTerrain = {
    aujourdhui: somme((h) => h.date.getTime() === jour.getTime()),
    semaine: somme((h) => h.date >= lundi),
    mois: somme((h) => h.date >= debutMois),
    hebdo,
    supplementairesMois: Math.round([...parSemaine.values()].reduce((n, x) => n + Math.max(0, x - hebdo), 0) * 100) / 100,
    valideesMois: somme((h) => h.date >= debutMois && h.validee),
    interventionsMois: passees.length,
    rapportsMois: rapports.length,
    rapportsJourMeme: rapports.filter((i) => i.rapport!.clotureTerrainLe && i.datePassage && jourParis(i.rapport!.clotureTerrainLe) === isoDate(i.datePassage)).length,
  }
  ok(res, activite)
})
