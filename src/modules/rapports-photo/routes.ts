// Rapports photo composés au bureau (demande GD Couverture du 15/12/2026), distincts des rapports de technicien (E06).
// - Rattachés obligatoirement à une intervention (n° interne), facultativement à un devis, plus tard à un chantier.
// - Client, site, ordre de service (seulement s'il figure sur un mail rattaché à l'intervention : jamais inventé),
//   date de passage, objet et contexte (descriptif de l'intervention) sont repris à la création, puis relus par le bureau.
// - Brouillon enregistré automatiquement (PATCH différé côté écran) ; les photos gardent leur étape et leur commentaire
//   quand on les reclasse (l'ordre est porté par chaque photo).
// - Un rapport photo ne crée JAMAIS de devis ni de facture et ne modifie aucun statut commercial ou de facturation :
//   ce module n'écrit que dans rapports_photo, photos_rapport et le réglage des paramètres de la société.
// - Le document client ne contient ni prix, ni coûts, ni notes internes : l'API ne renvoie que des champs imprimables.
import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import express, { Router } from 'express'
import { z } from 'zod'
import {
  COMMENTAIRE_PHOTO_MAX,
  ETAPE_MAX,
  LOGO_MAX_CARACTERES,
  MODELES_RAPPORT_PHOTO,
  OUVRAGES_MAX,
  PHOTOS_MAX_PAR_RAPPORT,
  PRECONISATION_MAX,
  REGLAGE_SOCIETE_RAPPORT,
  SOCIETE_RAPPORT_DEFAUT,
  TEXTE_RAPPORT_MAX,
  TITRE_OUVRAGE_MAX,
  composerSite,
  ouvrageDeLaPhoto,
  ouvragesDe,
  modeleParDefaut,
  siteLisible,
  type DossierRapportPhoto,
  type PhotoTerrainProposee,
  type RapportPhoto as RapportPhotoDto,
  type RapportPhotoLigne,
  type SocieteRapport,
  type VersionRapportPhotoResume,
} from '@gd/shared/rapports-photo'
import { libelleRole } from '@gd/shared/types'
import type { AnnotationsPhoto } from '@gd/shared/terrain'
import { commenterPhotos } from '../../lib/ia.ts'
import { env } from '../../config/env.ts'
import type { Intervention, Prisma } from '../../generated/prisma/client.ts'
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { logger } from '../../lib/logger.ts'
import { modeleRapportPhoto, Role, roleLabel, statutRapportPhoto, typeIntervention } from '../../lib/labels.ts'
import { dansPerimetre } from '../../lib/perimetre.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { typeImage } from '../chantiers/photos.ts'

export const rapportsPhotoRouter = Router()
// Mêmes personnes que l'écran des interventions ; le conducteur de travaux lit sans modifier
rapportsPhotoRouter.use(requireAuth, requirePage('interventions'))

/** Composer un rapport : ADV (rôle ADCI), chargé d'affaires, Direction, Admin */
export const peutComposer = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.ADCI)
const peutParametrer = requireRole(Role.DIRECTION, Role.ADMIN)

export type Lecteur = Parameters<typeof dansPerimetre>[0]

// ─── Stockage des photos ─────────────────────────────────────

export const TAILLE_MAX_PHOTO_RAPPORT = 10 * 1024 * 1024
export const dossierPhotosRapport = () => path.resolve(env.RAPPORTS_PHOTO_STOCKAGE)

export async function ecrirePhotoRapport(contenu: Buffer, ext: string) {
  await mkdir(dossierPhotosRapport(), { recursive: true })
  const fichier = `${randomUUID()}.${ext}`
  await writeFile(path.join(dossierPhotosRapport(), fichier), contenu)
  return fichier
}

/** Supprime des fichiers ; un fichier déjà absent n'est pas une erreur. */
export async function effacerPhotosRapport(fichiers: string[]) {
  await Promise.all(
    fichiers.map((f) =>
      unlink(path.join(dossierPhotosRapport(), path.basename(f))).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') logger.warn({ err, fichier: f }, 'rapport photo : suppression du fichier impossible')
      }),
    ),
  )
}

// ─── Paramètres de la société (en-tête et pied du document) ──

/** Logo : image déposée (data URL PNG, JPEG ou WebP) ou image du site (/rapport/…) */
const logoSchema = z
  .string()
  .max(LOGO_MAX_CARACTERES, 'Logo trop lourd (200 Ko environ au plus)')
  .refine((v) => /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v) || /^\/rapport\/[\w.-]+$/.test(v), 'Logo : image PNG, JPEG ou WebP')
  .nullable()
const societeSchema = z.object({
  nom: z.string().trim().min(1, 'Indiquez le nom de la société').max(100),
  adresse: z.string().trim().max(300),
  coordonnees: z.string().trim().max(600),
  mentions: z.string().trim().max(600),
  logoEntete: logoSchema,
  logoPiedGauche: logoSchema,
  logoPiedDroite: logoSchema,
})

export async function societeRapport(): Promise<SocieteRapport> {
  const r = await prisma.reglage.findUnique({ where: { cle: REGLAGE_SOCIETE_RAPPORT } })
  const lu = societeSchema.safeParse(r?.valeur)
  return lu.success ? lu.data : SOCIETE_RAPPORT_DEFAUT
}

rapportsPhotoRouter.get('/societe', async (_req, res) => {
  ok(res, { societe: await societeRapport(), defaut: SOCIETE_RAPPORT_DEFAUT })
})

rapportsPhotoRouter.put('/societe', peutParametrer, validate({ body: societeSchema }), async (_req, res) => {
  const valeur = res.locals.body as SocieteRapport
  await prisma.reglage.upsert({ where: { cle: REGLAGE_SOCIETE_RAPPORT }, create: { cle: REGLAGE_SOCIETE_RAPPORT, valeur: { ...valeur } }, update: { valeur: { ...valeur } } })
  // Les logos ne sont pas recopiés dans le journal (trop lourds) : seulement s'ils sont renseignés
  const resume = { ...valeur, logoEntete: !!valeur.logoEntete, logoPiedGauche: !!valeur.logoPiedGauche, logoPiedDroite: !!valeur.logoPiedDroite }
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: REGLAGE_SOCIETE_RAPPORT, changements: resume } })
  ok(res, { societe: await societeRapport(), defaut: SOCIETE_RAPPORT_DEFAUT })
})

/** Retour aux valeurs d'origine (maquette du 15/12/2026) */
rapportsPhotoRouter.delete('/societe', peutParametrer, async (_req, res) => {
  await prisma.reglage.deleteMany({ where: { cle: REGLAGE_SOCIETE_RAPPORT } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'DELETE', entite: 'reglage', entiteId: REGLAGE_SOCIETE_RAPPORT } })
  ok(res, { societe: SOCIETE_RAPPORT_DEFAUT, defaut: SOCIETE_RAPPORT_DEFAUT })
})

// ─── Retrouver le dossier et préremplir ──────────────────────

/** Adresse complète (site exact) */
/** Site lisible : adresse sans répéter le code postal et la ville qu'elle contient déjà, en casse normale */
export const siteDe = (i: Pick<Intervention, 'adresse' | 'codePostal' | 'ville'>) => siteLisible(composerSite(i.adresse, i.codePostal, i.ville))

/**
 * Ordre de service du client : la référence relevée sur un mail rattaché à l'intervention (n° d'OS…), si elle est
 * exploitable (au moins 4 caractères dont un chiffre, comme pour le regroupement des fils). Sinon rien : jamais d'OS inventé.
 */
export function ordreServiceDe(mails: { donnees: unknown }[]): string | null {
  for (const m of mails) {
    const ref = (m.donnees as { champs?: { reference?: unknown } } | null)?.champs?.reference
    if (typeof ref === 'string' && ref.trim().length >= 4 && /\d/.test(ref)) return ref.trim().slice(0, 100)
  }
  return null
}

export const avecDossier = {
  client: { select: { nom: true, chargeAffairesId: true } },
  devis: { select: { id: true, numero: true, chargeAffairesId: true } },
  contrat: { select: { chargeAffairesId: true } },
  dossierSav: { select: { responsableId: true } },
  demandes: { select: { donnees: true }, orderBy: { recuLe: 'asc' } },
} satisfies Prisma.InterventionInclude
export type InterventionDossier = Prisma.InterventionGetPayload<{ include: typeof avecDossier }>

export async function interventionVisible(id: string, user: Lecteur): Promise<InterventionDossier> {
  const i = await prisma.intervention.findFirst({ where: { id, ...dansPerimetre(user, 'interventions') }, include: avecDossier })
  if (!i) throw new NotFoundError('Intervention introuvable')
  return i
}

/** Objet proposé : première ligne du descriptif (raccourcie), sinon le type d'intervention */
function objetPropose(i: Pick<Intervention, 'descriptif' | 'typeIntervention'>) {
  const ligne = i.descriptif.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? ''
  if (ligne) return ligne.length > 120 ? `${ligne.slice(0, 117).trimEnd()}…` : ligne
  return i.typeIntervention ? typeIntervention.label(i.typeIntervention) : ''
}

/** « Affaire suivie par » proposée : chargé d'affaires du devis, du contrat, responsable du SAV, sinon du client */
async function suiviPropose(i: InterventionDossier) {
  const id = i.devis?.chargeAffairesId ?? i.contrat?.chargeAffairesId ?? i.dossierSav?.responsableId ?? i.client.chargeAffairesId ?? null
  const u = id ? await prisma.utilisateur.findFirst({ where: { id, actif: true }, select: { id: true, prenom: true, nom: true, email: true, role: true } }) : null
  return {
    suiviParId: u?.id ?? null,
    suiviNom: u ? `${u.prenom} ${u.nom}`.trim() : '',
    suiviFonction: u ? libelleRole(roleLabel(u.role)) : '',
    suiviTelephone: '',
    suiviEmail: u?.email ?? '',
  }
}

/** Champs repris de l'intervention pour un nouveau rapport */
export async function preremplissage(i: InterventionDossier) {
  const type = i.typeIntervention ? typeIntervention.label(i.typeIntervention) : null
  return {
    objet: objetPropose(i),
    clientNom: i.client.nom,
    site: siteDe(i),
    ordreService: ordreServiceDe(i.demandes),
    datePassage: isoDate(i.datePassage),
    contexte: i.descriptif.trim().slice(0, TEXTE_RAPPORT_MAX),
    conclusion: '',
    modele: modeleParDefaut(type),
    rangeesParPage: 2 as const,
    devisId: i.devis?.id ?? null,
    ...(await suiviPropose(i)),
  }
}

export const dossierDto = (i: Prisma.InterventionGetPayload<{ include: { client: { select: { nom: true } }; devis: { select: { numero: true } } } }>): DossierRapportPhoto => ({
  interventionId: i.id,
  interventionNumero: i.numero,
  devisNumero: i.devis?.numero ?? i.numeroDevis ?? null,
  clientNom: i.client.nom,
  site: siteDe(i),
  datePassage: isoDate(i.datePassage),
  typeIntervention: i.typeIntervention ? typeIntervention.label(i.typeIntervention) : null,
})

/** Recherche d'intervention par n° interne, n° de devis, client ou adresse (le site est affiché dans les résultats) */
rapportsPhotoRouter.get('/dossiers', validate({ query: z.object({ q: z.string().trim().max(100).default('') }) }), async (_req, res) => {
  const q = (res.locals.query as { q: string }).q
  const mots = q.split(/\s+/).filter(Boolean).slice(0, 5)
  const list = await prisma.intervention.findMany({
    where: {
      AND: [
        dansPerimetre(res.locals.user, 'interventions'),
        ...mots.map((m) => ({
          OR: [
            { numero: { contains: m } },
            { numeroDevis: { contains: m } },
            { devis: { numero: { contains: m } } },
            { client: { nom: { contains: m } } },
            { adresse: { contains: m } },
            { ville: { contains: m } },
          ],
        })),
      ],
    },
    orderBy: [{ datePassage: { sort: 'desc', nulls: 'last' } }, { numero: 'desc' }],
    take: 20,
    include: { client: { select: { nom: true } }, devis: { select: { numero: true } } },
  })
  ok(res, list.map(dossierDto))
})

/** Données reprises de l'intervention et brouillons existants (proposés à la reprise) */
rapportsPhotoRouter.get('/preremplir/:interventionId', validate({ params: z.object({ interventionId: z.string().min(1) }) }), async (_req, res) => {
  const i = await interventionVisible(res.locals.params.interventionId as string, res.locals.user)
  const brouillons = await prisma.rapportPhoto.findMany({
    where: { interventionId: i.id, statut: 'BROUILLON' },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, objet: true, updatedAt: true, _count: { select: { photos: true } } },
  })
  ok(res, {
    dossier: dossierDto(i),
    valeurs: await preremplissage(i),
    brouillons: brouillons.map((b) => ({ id: b.id, objet: b.objet, updatedAt: b.updatedAt.toISOString(), nbPhotos: b._count.photos })),
  })
})

// ─── Lecture ─────────────────────────────────────────────────

/** Résumé d'une version validée et des chantiers où elle est jointe (guide technicien) */
export const versionResumeSelect = {
  id: true,
  numero: true,
  auteurNom: true,
  valideParNom: true,
  valideLe: true,
  suiviNom: true,
  liensChantier: { orderBy: { createdAt: 'asc' }, select: { id: true, chantier: { select: { id: true, numero: true } } } },
} satisfies Prisma.VersionRapportPhotoSelect
export const versionResumeDto = (v: Prisma.VersionRapportPhotoGetPayload<{ select: typeof versionResumeSelect }>): VersionRapportPhotoResume => ({
  id: v.id,
  numero: v.numero,
  auteurNom: v.auteurNom,
  valideParNom: v.valideParNom,
  valideLe: v.valideLe.toISOString(),
  suiviNom: v.suiviNom,
  chantiers: v.liensChantier.map((l) => ({ id: l.id, chantierId: l.chantier.id, chantierNumero: l.chantier.numero })),
})

export const avecTout = {
  intervention: { select: { numero: true } },
  devis: { select: { numero: true } },
  chantier: { select: { numero: true } },
  creePar: { select: { prenom: true, nom: true } },
  photos: { orderBy: [{ ordre: 'asc' }, { createdAt: 'asc' }] },
  versions: { orderBy: { numero: 'desc' }, select: versionResumeSelect },
} satisfies Prisma.RapportPhotoInclude
type RapportComplet = Prisma.RapportPhotoGetPayload<{ include: typeof avecTout }>

export const nomDe = (u: { prenom: string; nom: string } | null) => (u ? `${u.prenom} ${u.nom}`.trim() : null)

/** Uniquement des champs imprimables ou d'écran : ni prix, ni coûts, ni notes internes, ni chemin de fichier */
export function toDto(r: RapportComplet): RapportPhotoDto {
  const ouvrages = ouvragesDe(r.ouvrages)
  return {
    id: r.id,
    statut: statutRapportPhoto.label(r.statut),
    version: r.version,
    soumisLe: r.soumisLe?.toISOString() ?? null,
    soumisParId: r.soumisParId,
    soumisParNom: r.soumisParNom,
    renvoiMotif: r.renvoiMotif,
    versions: r.versions.map(versionResumeDto),
    interventionId: r.interventionId,
    interventionNumero: r.intervention.numero,
    devisId: r.devisId,
    devisNumero: r.devis?.numero ?? null,
    chantierId: r.chantierId,
    chantierNumero: r.chantier?.numero ?? null,
    objet: r.objet,
    clientNom: r.clientNom,
    site: r.site,
    ordreService: r.ordreService,
    datePassage: isoDate(r.datePassage),
    contexte: r.contexte,
    conclusion: r.conclusion,
    modele: modeleRapportPhoto.label(r.modele),
    rangeesParPage: r.rangeesParPage === 1 ? 1 : 2,
    suiviParId: r.suiviParId,
    suiviNom: r.suiviNom,
    suiviFonction: r.suiviFonction,
    suiviTelephone: r.suiviTelephone,
    suiviEmail: r.suiviEmail,
    creeParNom: nomDe(r.creePar),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    ouvrages,
    photos: r.photos.map((p, i) => ({ id: p.id, etape: p.etape, commentaire: p.commentaire, ordre: i, ouvrageId: ouvrageDeLaPhoto(ouvrages, p.ouvrageId), nom: p.nom, mediaTerrainId: p.mediaTerrainId })),
  }
}

export const visible = (user: Lecteur): Prisma.RapportPhotoWhereInput => ({ intervention: dansPerimetre(user, 'interventions') })

export async function rapportVisible(id: string, user: Lecteur) {
  const r = await prisma.rapportPhoto.findFirst({ where: { id, ...visible(user) }, include: avecTout })
  if (!r) throw new NotFoundError('Rapport photo introuvable')
  return r
}

/** Modifiable tant qu'il est en brouillon : soumis au responsable ou validé, il est figé (une révision le rouvre) */
export function modifiable(r: { statut: string }) {
  if (r.statut !== 'BROUILLON') throw new ConflictError('Ce rapport n’est plus un brouillon : il ne peut plus être modifié')
}

rapportsPhotoRouter.get('/', async (_req, res) => {
  const list = await prisma.rapportPhoto.findMany({
    where: visible(res.locals.user),
    orderBy: { updatedAt: 'desc' },
    include: { intervention: { select: { numero: true } }, devis: { select: { numero: true } }, creePar: { select: { prenom: true, nom: true } }, _count: { select: { photos: true } } },
  })
  ok(
    res,
    list.map(
      (r): RapportPhotoLigne => ({
        id: r.id,
        statut: statutRapportPhoto.label(r.statut),
        modele: modeleRapportPhoto.label(r.modele),
        objet: r.objet,
        interventionId: r.interventionId,
        interventionNumero: r.intervention.numero,
        devisNumero: r.devis?.numero ?? null,
        clientNom: r.clientNom,
        site: r.site,
        datePassage: isoDate(r.datePassage),
        nbPhotos: r._count.photos,
        creeParNom: nomDe(r.creePar),
        updatedAt: r.updatedAt.toISOString(),
      }),
    ),
  )
})

const idParams = z.object({ id: z.string().min(1) })
const photoParams = z.object({ photoId: z.string().min(1) })

/** Photo d'un rapport visible par la personne */
rapportsPhotoRouter.get('/photos/:photoId', validate({ params: photoParams }), async (_req, res) => {
  const p = await prisma.photoRapport.findFirst({ where: { id: res.locals.params.photoId, rapport: visible(res.locals.user) } })
  if (!p) throw new NotFoundError('Photo introuvable')
  // Une photo ne change jamais (une nouvelle a un nouvel id) : le navigateur peut la garder
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
  res.type(p.type)
  res.sendFile(path.join(dossierPhotosRapport(), path.basename(p.fichier)))
})

rapportsPhotoRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  ok(res, toDto(await rapportVisible(res.locals.params.id as string, res.locals.user)))
})

// ─── Création et brouillon ───────────────────────────────────

/** Nouveau rapport sur une intervention, prérempli ; un brouillon existant n'est pas écrasé (l'écran propose de le reprendre) */
rapportsPhotoRouter.post('/', peutComposer, validate({ body: z.object({ interventionId: z.string().min(1) }) }), async (_req, res) => {
  const i = await interventionVisible((res.locals.body as { interventionId: string }).interventionId, res.locals.user)
  ok(res, toDto(await creerRapport(i, res.locals.user!.id)), { status: 201 })
})

/** Crée le rapport prérempli depuis l'intervention ; `devisId` : devis d'où part la création (fiche Devis) */
export async function creerRapport(i: InterventionDossier, creeParId: string, devisId?: string) {
  const v = await preremplissage(i)
  return prisma.rapportPhoto.create({
    data: {
      interventionId: i.id,
      devisId: devisId ?? v.devisId,
      modele: modeleRapportPhoto.key(v.modele),
      rangeesParPage: v.rangeesParPage,
      objet: v.objet,
      clientNom: v.clientNom,
      site: v.site,
      ordreService: v.ordreService,
      datePassage: toDate(v.datePassage) ?? null,
      contexte: v.contexte,
      conclusion: v.conclusion,
      suiviParId: v.suiviParId,
      suiviNom: v.suiviNom,
      suiviFonction: v.suiviFonction,
      suiviTelephone: v.suiviTelephone,
      suiviEmail: v.suiviEmail,
      creeParId,
    },
    include: avecTout,
  })
}

const texte = (max: number) => z.string().max(max).transform((s) => s.replace(/\r\n/g, '\n'))
const modificationSchema = z
  .object({
    objet: texte(500),
    clientNom: texte(191),
    site: texte(500),
    ordreService: z
      .string()
      .trim()
      .max(100)
      .nullable()
      .transform((v) => v || null),
    datePassage: z.iso.date().nullable(),
    contexte: texte(TEXTE_RAPPORT_MAX),
    conclusion: texte(TEXTE_RAPPORT_MAX),
    modele: z.enum(MODELES_RAPPORT_PHOTO),
    rangeesParPage: z.union([z.literal(1), z.literal(2)]),
    devisId: z.string().min(1).nullable(),
    suiviParId: z.string().min(1).nullable(),
    suiviNom: texte(200),
    suiviFonction: texte(100),
    suiviTelephone: texte(30),
    suiviEmail: texte(191),
    /** Ouvrages dans l'ordre imprimé (au moins un, identifiants distincts) */
    ouvrages: z
      .array(z.object({ id: z.string().trim().min(1).max(40), titre: texte(TITRE_OUVRAGE_MAX), preconisation: texte(PRECONISATION_MAX) }))
      .min(1, 'Conservez au moins un ouvrage')
      .max(OUVRAGES_MAX, `${OUVRAGES_MAX} ouvrages au plus`)
      .refine((l) => new Set(l.map((o) => o.id)).size === l.length, 'Deux ouvrages ont le même identifiant'),
    /** Photos dans l'ordre affiché, avec leur étape, leur commentaire et leur ouvrage */
    photos: z
      .array(z.object({ id: z.string().min(1), etape: z.string().trim().max(ETAPE_MAX), commentaire: texte(COMMENTAIRE_PHOTO_MAX), ouvrageId: z.string().max(40).nullish() }))
      .max(PHOTOS_MAX_PAR_RAPPORT),
  })
  .partial()
  .strict()
type Modification = z.infer<typeof modificationSchema>

/** Sauvegarde (automatique) du brouillon : seuls les champs envoyés changent */
rapportsPhotoRouter.patch('/:id', peutComposer, validate({ params: idParams, body: modificationSchema }), async (_req, res) => {
  const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
  modifiable(r)
  const { photos, ouvrages, modele, datePassage, devisId, suiviParId, ...champs } = res.locals.body as Modification
  // Un ouvrage ne se retire qu'une fois vide : ses photos ne sont jamais perdues ni rangées ailleurs en silence
  if (ouvrages) {
    const gardes = new Set(ouvrages.map((o) => o.id))
    const avant = ouvragesDe(r.ouvrages)
    const placees = new Map((photos ?? []).map((p) => [p.id, p.ouvrageId]))
    const orphelines = r.photos.filter((p) => !gardes.has(placees.get(p.id) ?? ouvrageDeLaPhoto(avant, p.ouvrageId)))
    if (orphelines.length) throw new ConflictError('Déplacez les photos de l’ouvrage avant de le retirer')
  }
  if (devisId && !(await prisma.devis.findUnique({ where: { id: devisId }, select: { id: true } }))) throw new ValidationError(null, 'Devis introuvable')
  if (suiviParId && !(await prisma.utilisateur.findUnique({ where: { id: suiviParId }, select: { id: true } }))) throw new ValidationError(null, 'Utilisateur introuvable')
  await prisma.$transaction(async (tx) => {
    await tx.rapportPhoto.update({
      where: { id: r.id },
      data: {
        ...champs,
        ...(modele !== undefined && { modele: modeleRapportPhoto.key(modele) }),
        ...(datePassage !== undefined && { datePassage: toDate(datePassage) }),
        ...(devisId !== undefined && { devisId }),
        ...(suiviParId !== undefined && { suiviParId }),
        ...(ouvrages && { ouvrages }),
      },
    })
    if (photos) {
      // Ordre et textes portés par chaque photo : l'association photo / texte suit le reclassement.
      // Une photo ajoutée entre-temps (absente de la liste) reste après les autres ; une photo déjà retirée est ignorée.
      const existantes = new Set(r.photos.map((p) => p.id))
      const listees = photos.filter((p) => existantes.has(p.id))
      for (const [ordre, p] of listees.entries())
        await tx.photoRapport.update({ where: { id: p.id }, data: { ordre, etape: p.etape, commentaire: p.commentaire, ...(p.ouvrageId !== undefined && { ouvrageId: p.ouvrageId }) } })
      const vues = new Set(listees.map((p) => p.id))
      for (const [n, p] of r.photos.filter((p) => !vues.has(p.id)).entries()) await tx.photoRapport.update({ where: { id: p.id }, data: { ordre: listees.length + n } })
    }
  })
  ok(res, toDto(await rapportVisible(r.id, res.locals.user)))
})

/** Suppression d'un brouillon (et de ses photos) */
rapportsPhotoRouter.delete('/:id', peutComposer, validate({ params: idParams }), async (_req, res) => {
  const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
  modifiable(r)
  // Une révision ne se supprime pas : les versions validées (remises au client ou à l'équipe) restent archivées
  if (r.versions.length) throw new ConflictError('Ce rapport a déjà une version validée : la révision en cours ne peut pas être supprimée')
  await prisma.rapportPhoto.delete({ where: { id: r.id } })
  await effacerPhotosRapport(r.photos.map((p) => p.fichier))
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'DELETE', entite: 'rapportPhoto', entiteId: r.id, changements: { intervention: r.intervention.numero } } })
  ok(res, { id: r.id })
})

// ─── Photos ──────────────────────────────────────────────────
// Une photo par requête, envoyée telle quelle (corps binaire JPEG, PNG ou WebP), déjà réduite par l'écran.

const corpsBrut = express.raw({ type: () => true, limit: TAILLE_MAX_PHOTO_RAPPORT })
const corpsImage: express.RequestHandler = (req, res, next) =>
  corpsBrut(req, res, (err?: unknown) => {
    if (err && typeof err === 'object' && 'type' in err && err.type === 'entity.too.large') return next(new AppError('Photo trop volumineuse (10 Mo maximum)', 413, 'VALIDATION_ERROR'))
    next(err)
  })

/** Nom d'origine (en-tête X-Nom-Fichier, encodé), pour mémoire : jamais imprimé */
function nomOrigine(entete: string | undefined) {
  try {
    return path.basename(decodeURIComponent(entete ?? '').replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 255) || 'photo'
  } catch {
    return 'photo'
  }
}

rapportsPhotoRouter.post('/:id/photos', peutComposer, validate({ params: idParams }), corpsImage, async (req, res) => {
  const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
  modifiable(r)
  if (r.photos.length >= PHOTOS_MAX_PAR_RAPPORT) throw new ConflictError(`${PHOTOS_MAX_PAR_RAPPORT} photos au plus par rapport`)
  const contenu = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  const image = typeImage(contenu)
  if (!image) throw new ValidationError(undefined, 'Le fichier doit être une photo JPEG, PNG ou WebP')
  const fichier = await ecrirePhotoRapport(contenu, image.ext)
  const ordre = r.photos.reduce((m, p) => Math.max(m, p.ordre + 1), 0)
  const etape = (req.get('X-Etape') ?? '').slice(0, ETAPE_MAX)
  // Reprise d'une photo de l'appli terrain : même intervention, une seule fois ; la note du technicien sert de départ au commentaire
  const mediaId = req.get('X-Media-Terrain')
  const media = mediaId ? await prisma.mediaTerrain.findFirst({ where: { id: mediaId, interventionId: r.interventionId, type: 'PHOTO' } }) : null
  if (mediaId && !media) {
    await effacerPhotosRapport([fichier])
    throw new NotFoundError('Photo du téléphone introuvable pour cette intervention')
  }
  if (media && r.photos.some((p) => p.mediaTerrainId === media.id)) {
    await effacerPhotosRapport([fichier])
    throw new ConflictError('Cette photo du téléphone est déjà dans le rapport')
  }
  await prisma.photoRapport
    .create({
      data: {
        rapportId: r.id,
        ordre,
        etape: decodeURIComponentSur(etape),
        commentaire: (media?.commentaire ?? '').slice(0, COMMENTAIRE_PHOTO_MAX),
        nom: nomOrigine(req.get('X-Nom-Fichier')),
        fichier,
        type: image.type,
        taille: contenu.length,
        mediaTerrainId: media?.id ?? null,
      },
    })
    .catch(async (err) => {
      await effacerPhotosRapport([fichier])
      throw err
    })
  // Le brouillon est « modifié » : sa date suit
  await prisma.rapportPhoto.update({ where: { id: r.id }, data: { updatedAt: new Date() } })
  ok(res, toDto(await rapportVisible(r.id, res.locals.user)), { status: 201 })
})

/** Photos prises sur le téléphone pour l'intervention du rapport (proposées à la reprise) */
rapportsPhotoRouter.get('/:id/photos-terrain', validate({ params: idParams }), async (_req, res) => {
  const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
  const medias = await prisma.mediaTerrain.findMany({ where: { interventionId: r.interventionId, type: 'PHOTO' }, orderBy: { prisLe: 'asc' } })
  const reprises = new Set(r.photos.map((p) => p.mediaTerrainId).filter(Boolean))
  ok(
    res,
    medias.map(
      (m): PhotoTerrainProposee => ({
        id: m.id,
        etape: m.etape,
        commentaire: m.commentaire,
        reperes: reperesDe(m.annotations),
        annotee: !!(m.annotations as AnnotationsPhoto | null)?.formes?.length,
        annotations: (m.annotations as AnnotationsPhoto | null) ?? null,
        prisLe: m.prisLe.toISOString(),
        dejaReprise: reprises.has(m.id),
      }),
    ),
  )
})

const reperesDe = (a: unknown) => ((a as AnnotationsPhoto | null)?.formes ?? []).map((f, n) => (f.repere ? `${n + 1}. ${f.repere}` : '')).filter(Boolean)

/** Commentaires client proposés (relus et modifiables à l'écran ; rien n'est enregistré ici) */
rapportsPhotoRouter.post(
  '/:id/commentaires-ia',
  peutComposer,
  validate({ params: idParams, body: z.object({ photoIds: z.array(z.string().min(1)).max(PHOTOS_MAX_PAR_RAPPORT).optional() }) }),
  async (_req, res) => {
    const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
    modifiable(r)
    const { photoIds } = res.locals.body as { photoIds?: string[] }
    const photos = r.photos.filter((p) => !photoIds || photoIds.includes(p.id))
    if (!photos.length) throw new ValidationError(null, 'Aucune photo à commenter')
    const medias = new Map(
      (await prisma.mediaTerrain.findMany({ where: { id: { in: photos.map((p) => p.mediaTerrainId).filter((x): x is string => !!x) } } })).map((m) => [m.id, m]),
    )
    const rapport = await prisma.rapportIntervention.findUnique({ where: { interventionId: r.interventionId }, select: { texteCorrige: true } })
    const texte = [rapport?.texteCorrige, r.contexte, r.conclusion].filter((x) => x?.trim()).join('\n\n')
    ok(
      res,
      await commenterPhotos(
        texte,
        photos.map((p) => {
          const m = p.mediaTerrainId ? medias.get(p.mediaTerrainId) : undefined
          return { id: p.id, etape: p.etape, note: (m?.commentaire ?? p.commentaire ?? '').trim(), reperes: reperesDe(m?.annotations) }
        }),
      ),
    )
  },
)

/** Fichiers photo imprimés dans les versions validées du rapport : jamais effacés */
export async function fichiersArchives(rapportId: string) {
  const versions = await prisma.versionRapportPhoto.findMany({ where: { rapportId }, select: { contenu: true } })
  return new Set(versions.flatMap((v) => ((v.contenu as { photos?: { fichier?: string }[] } | null)?.photos ?? []).map((p) => p.fichier ?? '')))
}

function decodeURIComponentSur(s: string) {
  try {
    return decodeURIComponent(s).trim().slice(0, ETAPE_MAX)
  } catch {
    return ''
  }
}

rapportsPhotoRouter.delete('/:id/photos/:photoId', peutComposer, validate({ params: idParams.extend(photoParams.shape) }), async (_req, res) => {
  const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
  modifiable(r)
  const p = r.photos.find((x) => x.id === res.locals.params.photoId)
  if (!p) throw new NotFoundError('Photo introuvable')
  await prisma.photoRapport.delete({ where: { id: p.id } })
  // Le fichier reste s'il est imprimé dans une version validée (archive régénérable à l'identique)
  if (!(await fichiersArchives(r.id)).has(p.fichier)) await effacerPhotosRapport([p.fichier])
  await prisma.rapportPhoto.update({ where: { id: r.id }, data: { updatedAt: new Date() } })
  ok(res, toDto(await rapportVisible(r.id, res.locals.user)))
})
