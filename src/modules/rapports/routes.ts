// Rapports d'intervention reçus, correction tracée et transfert en facture (cahier des charges, sections 9 et 17, E06).
// - Le rapport du technicien est enregistré une fois (version d'origine, horodatée) et n'est plus jamais modifié.
// - La version corrigée par le bureau est tracée : chaque correction garde le texte avant, le texte après, l'auteur et la date.
// - « Préparer la facture » crée une facture BROUILLON rattachée à l'intervention et au client, sur la phase de tarifs
//   de l'intervention (DEP 2026, RECHERCHE DE FUITE…), avec le rapport corrigé en tête et les lignes de la phase.
// - Après transfert, une correction met à jour la facture tant qu'elle est en brouillon ; facture validée : rapport verrouillé.
// Rien n'est envoyé au client : la facture reste à relire et à valider par le bureau.
import { Router } from 'express'
import { z } from 'zod'
import { totauxLignes, montantLigne } from '@gd/shared/lignes-facture'
import { LIBELLES_TYPES_INTERVENTION } from '@gd/shared/interventions'
import { ETATS_RAPPORT, PHASES_DEFAUT, REGLAGE_PHASES, lignesDePhase, phaseDuType, texteFactureRapport, type ApercuFactureRapport, type PhaseIntervention } from '@gd/shared/rapports'
import type { Intervention, MediaTerrain, Prisma } from '../../generated/prisma/client.ts'
import { heuresPointees, manquesRapportTerrain, texteRapportTerrain, TRANSCRIPTION_MAX, type AnnotationsPhoto, type DemandeDevisTerrain, type MaterielTerrain, type MediaTerrainDto, type RapportTerrainBureau, type SectionsRapportTerrain } from '@gd/shared/terrain'
import { envoyerMedia } from '../terrain/routes.ts'
import rateLimit from 'express-rate-limit'
import { LONGUEURS_REFORMULATION, MODES_REFORMULATION, TONS_REFORMULATION } from '@gd/shared/reformulation'
import { env } from '../../config/env.ts'
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { iaDisponible, reformuler } from '../../lib/ia.ts'
import { isoDate } from '../../lib/dates.ts'
import { etatRapport, Role, statutFacture, typeIntervention } from '../../lib/labels.ts'
import { dansPerimetre } from '../../lib/perimetre.ts'
import { prisma } from '../../lib/prisma.ts'
import { cloturerFacturee } from '../../lib/interventions-cycle.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'

export const rapportsRouter = Router()
// Écran des interventions (fiche, file des rapports) ou des factures
rapportsRouter.use(requireAuth, requirePage('interventions', 'factures'))

/** Enregistrer et corriger un rapport : le bureau (assistante, chargé d'affaires, conducteur, direction) */
const peutCorriger = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.CONDUCTEUR, Role.ADCI)
/** Préparer la facture : les personnes qui créent les factures */
const peutFacturer = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.ADCI)

// ─── Réglage : phases de tarifs des factures d'intervention ──

const ligneTarifSchema = z.object({
  designation: z.string().trim().min(1).max(500),
  unite: z.string().trim().max(20).nullable(),
  prixUnitaireHT: z.number().min(0).max(9_999_999),
  quantite: z.union([z.number().min(0).max(9_999), z.literal('heures')]),
})
const phaseSchema = z.object({
  code: z.string().trim().min(1).max(20),
  libelle: z.string().trim().min(1).max(100),
  tauxTVA: z.number().min(0).max(100),
  types: z.array(z.enum(LIBELLES_TYPES_INTERVENTION)).max(20),
  lignes: z.array(ligneTarifSchema).min(1).max(30),
})
const phasesSchema = z.array(phaseSchema).min(1).max(30)

/** Phases réglées par la Direction (table Reglage), sinon celles relevées sur les factures 2026 */
export async function phasesIntervention(): Promise<PhaseIntervention[]> {
  const r = await prisma.reglage.findUnique({ where: { cle: REGLAGE_PHASES } })
  const lu = phasesSchema.safeParse(r?.valeur)
  return lu.success ? lu.data : PHASES_DEFAUT
}

rapportsRouter.get('/reglages', async (_req, res) => {
  ok(res, { [REGLAGE_PHASES]: await phasesIntervention() })
})

const reglagesSchema = z.object({ [REGLAGE_PHASES]: phasesSchema.optional() }).strict()
rapportsRouter.patch('/reglages', requireRole(Role.DIRECTION, Role.ADMIN), validate({ body: reglagesSchema }), async (_req, res) => {
  const valeur = (res.locals.body as Record<string, PhaseIntervention[] | undefined>)[REGLAGE_PHASES]
  if (valeur !== undefined) {
    const json = valeur as unknown as Prisma.InputJsonValue
    await prisma.reglage.upsert({ where: { cle: REGLAGE_PHASES }, create: { cle: REGLAGE_PHASES, valeur: json }, update: { valeur: json } })
    await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: REGLAGE_PHASES, changements: { valeur: json } } })
  }
  ok(res, { [REGLAGE_PHASES]: await phasesIntervention() })
})

// ─── Lecture ─────────────────────────────────────────────────

const avecDetails = {
  corrections: { orderBy: { version: 'asc' } },
  facture: { select: { id: true, numero: true, statut: true } },
  auteurTerrain: { select: { nom: true, pseudo: true } },
  intervention: { select: { mediasTerrain: { orderBy: { prisLe: 'asc' } } } },
} satisfies Prisma.RapportInterventionInclude
type RapportComplet = Prisma.RapportInterventionGetPayload<{ include: typeof avecDetails }>

/** Noms des personnes citées (id → « Prénom Nom ») */
async function noms(ids: (string | null)[]): Promise<Map<string, string>> {
  const uniques = [...new Set(ids.filter((x): x is string => !!x))]
  if (!uniques.length) return new Map()
  const users = await prisma.utilisateur.findMany({ where: { id: { in: uniques } }, select: { id: true, prenom: true, nom: true } })
  return new Map(users.map((u) => [u.id, `${u.prenom} ${u.nom}`.trim()]))
}

/** État affiché : un rapport dont la facture a été supprimée redevient à transférer (corrigé, ou à relire) */
const etatDe = (r: { etat: RapportComplet['etat']; version: number; facture: unknown }) =>
  etatRapport.label(r.etat === 'TRANSFERE' && !r.facture ? (r.version > 1 ? 'CORRIGE' : 'A_RELIRE') : r.etat)

/** Contenu remonté de l'appli terrain (null : rapport saisi au bureau) */
function terrainDto(r: Pick<RapportComplet, 'clotureTerrainId' | 'auteurTerrain' | 'sectionsTerrain' | 'issueTerrain' | 'signataire' | 'signeLe' | 'arriveeTerrain' | 'departTerrain' | 'clotureTerrainLe' | 'materielTerrain' | 'trajetMinutes' | 'demandeDevisTerrain' | 'devisTerrainId' | 'relanceMessage' | 'relanceLe' | 'completeLe'> & { intervention: { mediasTerrain: MediaTerrain[] } },
  devis: Map<string, string> = new Map(),
): RapportTerrainBureau | null {
  if (!r.clotureTerrainId) return null
  const s = (r.sectionsTerrain ?? {}) as Partial<SectionsRapportTerrain>
  const sections: SectionsRapportTerrain = { constat: s.constat ?? '', travaux: s.travaux ?? '', preconisations: s.preconisations ?? '' }
  const medias = r.intervention.mediasTerrain.map((m) => ({
    id: m.id,
    type: (m.type === 'PHOTO' ? 'Photo' : m.type === 'AUDIO' ? 'Audio' : 'Signature') as MediaTerrainDto['type'],
    etape: m.etape,
    commentaire: m.commentaire,
    section: m.section,
    dureeSecondes: m.dureeSecondes,
    prisLe: m.prisLe.toISOString(),
    taille: m.taille,
    annotations: (m.annotations as AnnotationsPhoto | null) ?? null,
    transcription: m.transcription,
  }))
  const arrivee = r.arriveeTerrain?.toISOString() ?? null
  const depart = r.departTerrain?.toISOString() ?? null
  return {
    auteur: r.auteurTerrain ? r.auteurTerrain.pseudo || r.auteurTerrain.nom : null,
    sections,
    issue: r.issueTerrain,
    signataire: r.signataire,
    signeLe: r.signeLe?.toISOString() ?? null,
    arrivee,
    depart,
    heures: heuresPointees(arrivee, depart),
    clotureLe: r.clotureTerrainLe?.toISOString() ?? null,
    medias,
    materiel: (r.materielTerrain as MaterielTerrain[] | null) ?? [],
    trajetMinutes: r.trajetMinutes,
    devis: r.demandeDevisTerrain ? { ...(r.demandeDevisTerrain as unknown as DemandeDevisTerrain), devisId: r.devisTerrainId, devisNumero: r.devisTerrainId ? (devis.get(r.devisTerrainId) ?? null) : null } : null,
    relance: r.relanceLe ? { message: r.relanceMessage ?? '', le: r.relanceLe.toISOString(), completeLe: r.completeLe?.toISOString() ?? null } : null,
    manques: manquesRapportTerrain({ photos: medias.filter((m) => m.type === 'Photo').length, arrivee, depart, texte: texteRapportTerrain(sections), signature: medias.some((m) => m.type === 'Signature') }),
  }
}

/** Numéros des devis créés depuis le téléphone (id → numéro) */
async function numerosDevis(ids: (string | null)[]) {
  const u = [...new Set(ids.filter((x): x is string => !!x))]
  if (!u.length) return new Map<string, string>()
  return new Map((await prisma.devis.findMany({ where: { id: { in: u } }, select: { id: true, numero: true } })).map((d) => [d.id, d.numero]))
}

async function toRapportDto(r: RapportComplet) {
  const n = await noms([r.saisiParId, ...r.corrections.map((c) => c.auteurId)])
  return {
    id: r.id,
    interventionId: r.interventionId,
    texteOrigine: r.texteOrigine,
    recuLe: r.recuLe.toISOString(),
    saisiParNom: r.saisiParId ? (n.get(r.saisiParId) ?? 'Utilisateur supprimé') : null,
    texteCorrige: r.texteCorrige,
    version: r.version,
    etat: etatDe(r),
    factureId: r.facture?.id ?? null,
    factureNumero: r.facture?.numero ?? null,
    factureStatut: r.facture ? statutFacture.label(r.facture.statut) : null,
    transfereLe: r.transfereLe?.toISOString() ?? null,
    terrain: terrainDto(r, await numerosDevis([r.devisTerrainId])),
    corrections: r.corrections.map((c) => ({
      id: c.id,
      version: c.version,
      texteAvant: c.texteAvant,
      texteApres: c.texteApres,
      motif: c.motif,
      propositionIa: c.propositionIa,
      auteurId: c.auteurId,
      auteurNom: c.auteurId ? (n.get(c.auteurId) ?? 'Utilisateur supprimé') : null,
      date: c.createdAt.toISOString(),
    })),
  }
}

/** Adresse complète de l'intervention, imprimée sous le titre du rapport */
const adresseDe = (i: Pick<Intervention, 'adresse' | 'codePostal' | 'ville'>) => [i.adresse, [i.codePostal, i.ville].filter(Boolean).join(' ')].filter(Boolean).join(', ')

const aujourdhuiUTC = () => new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')

/** Raison pour laquelle la facture ne peut pas être préparée depuis l'intervention (null : possible) */
function bloquantFacture(i: Intervention): string | null {
  if (i.planification === 'ANNULE' || i.statutADCI === 'ANNULE') return 'L’intervention est annulée'
  const realisee = (i.datePassage && i.datePassage <= aujourdhuiUTC()) || i.statutADCI === 'TERMINE' || i.statutADCI === 'FACTURE'
  if (!realisee) return 'L’intervention n’a pas encore eu lieu : la facture se prépare après le passage'
  if (i.issue === 'SOUS_CONTRAT') return 'Intervention clôturée « Sous contrat » : elle est incluse au contrat'
  if (i.issue === 'SANS_SUITE') return 'Intervention clôturée « Sans suite » : rouvrez-la pour la facturer'
  return null
}

/** Heures facturées : heures productives pointées sur l'intervention, sinon heures prévues, sinon aucune */
async function heuresIntervention(i: Intervention): Promise<Pick<ApercuFactureRapport, 'heures' | 'sourceHeures'>> {
  const { _sum } = await prisma.heureTechnicien.aggregate({ where: { interventionId: i.id, nature: 'PRODUCTIVE' }, _sum: { heures: true } })
  const pointees = Number(_sum.heures ?? 0)
  if (pointees > 0) return { heures: pointees, sourceHeures: 'pointées' }
  if (i.heuresPrevues !== null && Number(i.heuresPrevues) > 0) return { heures: Number(i.heuresPrevues), sourceHeures: 'prévues' }
  return { heures: 0, sourceHeures: 'aucune' }
}

async function apercu(i: Intervention, code?: string): Promise<ApercuFactureRapport> {
  const phases = await phasesIntervention()
  const phase = (code ? phases.find((p) => p.code === code) : null) ?? phaseDuType(i.typeIntervention ? typeIntervention.label(i.typeIntervention) : null, phases)
  const h = await heuresIntervention(i)
  return { phase, ...h, lignes: phase ? lignesDePhase(phase, h.heures) : [], bloquant: bloquantFacture(i) }
}

const interventionVisible = async (id: string, user: Parameters<typeof dansPerimetre>[0]) => {
  const i = await prisma.intervention.findFirst({ where: { id, ...dansPerimetre(user, 'interventions') } })
  if (!i) throw new NotFoundError('Intervention introuvable')
  return i
}

/** Rapport visible par la personne (périmètre des interventions) */
async function rapportVisible(id: string, user: Parameters<typeof dansPerimetre>[0]) {
  const r = await prisma.rapportIntervention.findFirst({ where: { id, intervention: dansPerimetre(user, 'interventions') }, include: { ...avecDetails, intervention: { include: { mediasTerrain: { orderBy: { prisLe: 'asc' } } } } } })
  if (!r) throw new NotFoundError('Rapport introuvable')
  return r
}

/** File « Rapports reçus » : à relire, corrigés, transférés (filtre ?etat=) */
rapportsRouter.get('/', validate({ query: z.object({ etat: z.enum(ETATS_RAPPORT).optional() }) }), async (_req, res) => {
  const { etat } = res.locals.query as { etat?: (typeof ETATS_RAPPORT)[number] }
  const list = await prisma.rapportIntervention.findMany({
    where: { intervention: dansPerimetre(res.locals.user, 'interventions') },
    orderBy: { recuLe: 'desc' },
    include: {
      facture: { select: { id: true, numero: true } },
      auteurTerrain: { select: { nom: true, pseudo: true } },
      intervention: { select: { numero: true, adresse: true, datePassage: true, client: { select: { nom: true } }, technicien: { select: { nom: true } }, mediasTerrain: { orderBy: { prisLe: 'asc' } } } },
    },
  })
  const numeros = await numerosDevis(list.map((r) => r.devisTerrainId))
  ok(
    res,
    list.filter((r) => !etat || etatDe(r) === etat).map((r) => ({
      id: r.id,
      interventionId: r.interventionId,
      interventionNumero: r.intervention.numero,
      clientNom: r.intervention.client?.nom ?? null,
      datePassage: isoDate(r.intervention.datePassage),
      technicienNom: r.intervention.technicien?.nom ?? null,
      etat: etatDe(r),
      recuLe: r.recuLe.toISOString(),
      version: r.version,
      factureId: r.facture?.id ?? null,
      factureNumero: r.facture?.numero ?? null,
      adresse: r.intervention.adresse,
      terrain: terrainDto(r, numeros),
      transfereLe: r.transfereLe?.toISOString() ?? null,
    })),
  )
})

/** Photo, dictée ou signature envoyée de l'appli terrain (périmètre des interventions) */
rapportsRouter.get('/medias/:id', validate({ params: z.object({ id: z.string().min(1).max(40) }) }), async (_req, res) => {
  const m = await prisma.mediaTerrain.findFirst({ where: { id: res.locals.params.id, intervention: dansPerimetre(res.locals.user, 'interventions') } })
  if (!m) throw new NotFoundError('Fichier introuvable')
  envoyerMedia(res, m)
})

/** Transcription d'une dictée, faite dans le navigateur du bureau (Whisper) : enregistrée avec l'audio */
rapportsRouter.put(
  '/medias/:id/transcription',
  peutCorriger,
  validate({ params: z.object({ id: z.string().min(1).max(40) }), body: z.object({ texte: z.string().trim().max(TRANSCRIPTION_MAX) }) }),
  async (_req, res) => {
    const m = await prisma.mediaTerrain.findFirst({ where: { id: res.locals.params.id, type: 'AUDIO', intervention: dansPerimetre(res.locals.user, 'interventions') } })
    if (!m) throw new NotFoundError('Dictée introuvable')
    const { texte } = res.locals.body as { texte: string }
    await prisma.mediaTerrain.update({ where: { id: m.id }, data: { transcription: texte || null } })
    ok(res, { id: m.id, transcription: texte || null })
  },
)

const interventionParams = z.object({ interventionId: z.string().min(1) })
const idParams = z.object({ id: z.string().min(1) })

/** Fiche « rapport » d'une intervention : rapport (ou null), texte proposé pour l'enregistrer, aperçu de la facture */
rapportsRouter.get('/intervention/:interventionId', validate({ params: interventionParams }), async (_req, res) => {
  const i = await interventionVisible(res.locals.params.interventionId as string, res.locals.user)
  const r = await prisma.rapportIntervention.findUnique({ where: { interventionId: i.id }, include: avecDetails })
  ok(res, {
    rapport: r ? await toRapportDto(r) : null,
    textePropose: (i.commentaires || i.descriptif || '').trim(),
    apercu: await apercu(i),
  })
})

// ─── Rapport reçu, corrections ───────────────────────────────

const texte = z.string().trim().min(1, 'Le texte du rapport est obligatoire').max(20_000)
const rapportSchema = z.object({ texte })

/** Enregistre le rapport du technicien (version d'origine, une seule fois) */
rapportsRouter.post('/intervention/:interventionId', peutCorriger, validate({ params: interventionParams, body: rapportSchema }), async (_req, res) => {
  const i = await interventionVisible(res.locals.params.interventionId as string, res.locals.user)
  if (i.planification === 'ANNULE' || i.statutADCI === 'ANNULE') throw new ConflictError('L’intervention est annulée')
  const { texte: t } = res.locals.body as z.infer<typeof rapportSchema>
  const existe = await prisma.rapportIntervention.findUnique({ where: { interventionId: i.id }, select: { id: true } })
  if (existe) throw new ConflictError('Le rapport de cette intervention est déjà enregistré : corrigez-le')
  const r = await prisma.rapportIntervention.create({ data: { interventionId: i.id, texteOrigine: t, texteCorrige: t, saisiParId: res.locals.user!.id }, include: avecDetails })
  ok(res, await toRapportDto(r), { status: 201 })
})

const correctionSchema = z.object({ texte, motif: z.string().trim().max(500).nullable().default(null), propositionIa: z.string().max(30_000).nullable().default(null) })

/**
 * Correction du rapport : nouvelle version tracée (texte avant, après, auteur, date). Rapport transféré : la facture
 * brouillon est mise à jour ; facture validée : le rapport est verrouillé.
 */
rapportsRouter.patch('/:id', peutCorriger, validate({ params: idParams, body: correctionSchema }), async (_req, res) => {
  const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
  const { texte: t, motif, propositionIa } = res.locals.body as z.infer<typeof correctionSchema>
  if (t === r.texteCorrige) throw new ValidationError({ body: { fieldErrors: { texte: ['Le texte n’a pas changé'] } } }, 'Le texte n’a pas changé')
  if (r.facture && r.facture.statut !== 'A_VALIDER') throw new ConflictError(`La facture ${r.facture.numero} est validée : le rapport est verrouillé`)
  const version = r.version + 1
  await prisma.$transaction([
    prisma.correctionRapport.create({ data: { rapportId: r.id, version, texteAvant: r.texteCorrige, texteApres: t, motif: motif || null, propositionIa, auteurId: res.locals.user!.id } }),
    prisma.rapportIntervention.update({ where: { id: r.id }, data: { texteCorrige: t, version, etat: r.facture ? 'TRANSFERE' : 'CORRIGE' } }),
    ...(r.facture
      ? [prisma.facture.update({ where: { id: r.facture.id }, data: { texteRapport: texteFactureRapport({ numero: r.intervention.numero, datePassage: isoDate(r.intervention.datePassage), adresse: adresseDe(r.intervention) }, t) } })]
      : []),
  ])
  const apres = await prisma.rapportIntervention.findUniqueOrThrow({ where: { id: r.id }, include: avecDetails })
  ok(res, await toRapportDto(apres))
})

// ─── Reformulation automatique (proposition relue par le bureau) ─

const limiteIa = rateLimit({
  windowMs: 60_000,
  limit: 20,
  skip: () => env.NODE_ENV === 'test',
  keyGenerator: (_req, res) => res.locals.user?.id ?? 'anonyme',
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError('Trop de reformulations demandées : réessayez dans une minute', 429, 'TOO_MANY_REQUESTS')),
})

rapportsRouter.get('/ia', (_req, res) => ok(res, { disponible: iaDisponible() }))

const reformulationSchema = z.object({
  mode: z.enum(MODES_REFORMULATION),
  ton: z.enum(TONS_REFORMULATION).default('Syndic / gestionnaire'),
  longueur: z.enum(LONGUEURS_REFORMULATION).default('Conserver'),
  /** Version de départ : la version corrigée en vigueur (défaut) ou celle du technicien */
  depart: z.enum(['corrige', 'origine']).default('corrige'),
})

/** Proposition seulement : rien n'est enregistré ; l'acceptation passe par la correction (tracée avec la proposition) */
rapportsRouter.post('/:id/reformuler', peutCorriger, limiteIa, validate({ params: idParams, body: reformulationSchema }), async (_req, res) => {
  const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
  const v = res.locals.body as z.infer<typeof reformulationSchema>
  const texte = (v.depart === 'origine' ? r.texteOrigine : r.texteCorrige).trim()
  if (!texte) throw new ValidationError(null, 'Le rapport est vide')
  ok(res, await reformuler({ mode: v.mode, ton: v.ton, longueur: v.longueur, texte }))
})

// ─── Relance du technicien (rapport incomplet) ───────────────

rapportsRouter.post('/:id/relance', peutCorriger, validate({ params: idParams, body: z.object({ message: z.string().trim().min(1).max(500) }) }), async (_req, res) => {
  const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
  if (!r.clotureTerrainId || !r.auteurTerrainId) throw new ConflictError('Ce rapport n’a pas été envoyé depuis l’appli terrain : prévenez le technicien directement')
  if (r.facture) throw new ConflictError('Le rapport est déjà transféré en facture')
  const { message } = res.locals.body as { message: string }
  await prisma.$transaction([
    prisma.rapportIntervention.update({ where: { id: r.id }, data: { relanceMessage: message, relanceLe: new Date(), relanceParId: res.locals.user!.id, completeLe: null } }),
    prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'rapport', entiteId: r.id, changements: { relance: message } } }),
  ])
  const apres = await prisma.rapportIntervention.findUniqueOrThrow({ where: { id: r.id }, include: avecDetails })
  ok(res, await toRapportDto(apres))
})

// ─── Transfert en facture ────────────────────────────────────

/** N° provisoire du brouillon (le n° définitif est donné à la validation) : BR-<n° d'intervention>, rendu unique */
async function numeroBrouillon(numeroIntervention: string): Promise<string> {
  const base = `BR-${numeroIntervention}`.slice(0, 45)
  for (let n = 1; n < 100; n++) {
    const numero = n === 1 ? base : `${base}-${n}`
    if (!(await prisma.facture.count({ where: { numero } }))) return numero
  }
  throw new ConflictError('Impossible de trouver un n° provisoire libre pour le brouillon')
}

const factureSchema = z.object({ phase: z.string().trim().min(1).max(20).nullable().default(null) })

/**
 * « Préparer la facture » : crée la facture BROUILLON de l'intervention (client de l'intervention, phase de tarifs,
 * rapport corrigé en tête, lignes de la phase avec les heures), puis l'intervention est clôturée « Facturée » si elle
 * n'a pas encore d'issue (comme pour toute facture reliée). Rien n'est envoyé au client.
 */
rapportsRouter.post('/:id/facture', peutFacturer, validate({ params: idParams, body: factureSchema }), async (_req, res) => {
  const r = await rapportVisible(res.locals.params.id as string, res.locals.user)
  if (r.facture) throw new ConflictError(`La facture ${r.facture.numero} est déjà préparée depuis ce rapport`)
  const i = r.intervention
  const { phase: code } = res.locals.body as z.infer<typeof factureSchema>
  const a = await apercu(i, code ?? undefined)
  if (a.bloquant) throw new ConflictError(a.bloquant)
  if (code && a.phase?.code !== code) throw new ValidationError({ body: { fieldErrors: { phase: ['Phase inconnue'] } } }, 'Phase inconnue')
  const client = await prisma.client.findUnique({ where: { id: i.clientId }, select: { delaiPaiementJours: true } })
  const lignes = a.lignes.map((l, ordre) => ({ ...l, ordre, montantHT: montantLigne(l) }))
  const totaux = totauxLignes(lignes)
  const numero = await numeroBrouillon(i.numero)
  const userId = res.locals.user!.id
  const facture = await prisma.$transaction(async (tx) => {
    const f = await tx.facture.create({
      data: {
        numero,
        interventionId: i.id,
        clientId: i.clientId,
        immeubleId: i.immeubleId,
        situation: 'Facture',
        dateFacture: aujourdhuiUTC(),
        statut: 'A_VALIDER',
        delaiPaiementJours: client?.delaiPaiementJours ?? 45,
        phase: a.phase?.libelle ?? null,
        texteRapport: texteFactureRapport({ numero: i.numero, datePassage: isoDate(i.datePassage), adresse: adresseDe(i) }, r.texteCorrige),
        montantHT: totaux.montantHT,
        montantTTC: totaux.montantTTC,
        lignes: { create: lignes },
      },
    })
    await tx.rapportIntervention.update({ where: { id: r.id }, data: { factureId: f.id, etat: 'TRANSFERE', transfereLe: new Date(), transfereParId: userId } })
    await tx.auditLog.create({ data: { userId, action: 'CREATE', entite: 'facture', entiteId: f.id, changements: { origine: 'rapport', rapportId: r.id, interventionId: i.id, phase: a.phase?.libelle ?? null } } })
    return f
  })
  await cloturerFacturee(i.id, userId)
  const apres = await prisma.rapportIntervention.findUniqueOrThrow({ where: { id: r.id }, include: avecDetails })
  ok(res, { factureId: facture.id, factureNumero: facture.numero, rapport: await toRapportDto(apres) }, { status: 201 })
})
