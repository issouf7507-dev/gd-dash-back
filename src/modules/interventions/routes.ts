import { dansPerimetre } from '../../lib/perimetre.ts'
import { avecCorrespondance, contexteImport } from '../../lib/correspondance.ts'
import { CATEGORIES, PLANIFICATIONS, STATUTS_ADCI } from '@gd/shared/types'
import express, { Router } from 'express'
import path from 'node:path'
import { z } from 'zod'
import type { Intervention, PieceIntervention, Prisma } from '../../generated/prisma/client.ts'
import { StatutSav, ValidationIntervention } from '../../generated/prisma/client.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { defini, erreurEcriture } from '../../lib/crud.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { categorie, issueIntervention, origineIntervention, planification, Role, statutADCI, typeIntervention, validationIntervention } from '../../lib/labels.ts'
import { ISSUES_INTERVENTION, LIBELLES_TYPES_INTERVENTION, ORIGINES_INTERVENTION } from '@gd/shared/interventions'
import { prisma } from '../../lib/prisma.ts'
import { annulerTachesDossier, regleAffectationIntervention, regleDevisIntervention } from '../../lib/taches.ts'
import { ok } from '../../lib/response.ts'
import { siteDto, siteSchema } from '../../lib/site.ts'
import { requireAuth, requireRole, requireDroit } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { notifier } from '../notifications/routes.ts'
import { lireInterventions } from './import.ts'
import { parPaquets, nouveauxSeulement } from '../../lib/import-referentiel.ts'
import { ADRESSE_A_COMPLETER, CLIENT_A_COMPLETER, cle } from '../chantiers/import.ts'
import { typeDepuisFamille } from '../clients/routes.ts'
import { StatutADCI } from '../../generated/prisma/client.ts'
import { heure, verifierPlage } from '../devis/schema.ts'
import { aControler, verifierHabilitationsExigees } from '../intervenants/habilitations-exigees.ts'
import { corpsPiece, dossierPieces, ecrirePiece, effacerPieces, lireNom, PIECES_MAX_PAR_INTERVENTION, TYPES_AFFICHABLES } from './pieces.ts'

/** L'équipe (autres techniciens) et les pièces jointes sont chargées avec l'intervention */
export const avecEquipe = {
  equipe: { select: { id: true } },
  pieces: { orderBy: { createdAt: 'asc' } },
  factures: { select: { id: true } },
} satisfies Prisma.InterventionInclude
type AvecEquipe = Intervention & { equipe?: { id: string }[]; pieces?: PieceIntervention[]; factures?: { id: string }[] }

const nombre = (d: Prisma.Decimal | null) => (d === null ? null : Number(d))

export const toInterventionDto = (i: AvecEquipe) => ({
  id: i.id,
  numero: i.numero,
  immeubleId: i.immeubleId,
  planification: planification.label(i.planification),
  categorie: categorie.label(i.categorie),
  clientId: i.clientId,
  adresse: i.adresse,
  ...siteDto(i),
  descriptif: i.descriptif,
  technicienId: i.technicienId,
  equipeIds: (i.equipe ?? []).map((e) => e.id),
  heuresPrevues: nombre(i.heuresPrevues),
  budgetAlloue: nombre(i.budgetAlloue),
  datePassage: isoDate(i.datePassage),
  heureDebut: i.heureDebut,
  heureFin: i.heureFin,
  statutADCI: statutADCI.label(i.statutADCI),
  validePar: i.validePar,
  numeroFacture: i.numeroFacture,
  numeroDevis: i.numeroDevis,
  devisADCI: i.devisADCI,
  dossierSavId: i.dossierSavId,
  commentaires: i.commentaires,
  /** Contrat d'entretien ; contratCode : code lu à l'import tant que le contrat n'existe pas */
  contratId: i.contratId,
  contratCode: i.contratCode,
  validation: validationIntervention.label(i.validation),
  validationMotif: i.validationMotif,
  valideParId: i.valideParId,
  valideLe: i.valideLe?.toISOString() ?? null,
  /** Date de création (ex. pour distinguer les interventions au rattachement d'un mail) */
  createdAt: i.createdAt.toISOString(),
  pieces: (i.pieces ?? []).map((p) => ({ id: p.id, nom: p.nom, type: p.type, taille: p.taille, ajouteeLe: p.createdAt.toISOString() })),
  typeIntervention: i.typeIntervention && typeIntervention.label(i.typeIntervention),
  origine: i.origine && origineIntervention.label(i.origine),
  issue: i.issue && issueIntervention.label(i.issue),
  issueMotif: i.issueMotif,
  clotureLe: i.clotureLe?.toISOString() ?? null,
  clotureParId: i.clotureParId,
  annulationMotif: i.annulationMotif,
  factureIds: (i.factures ?? []).map((f) => f.id),
})

export const interventionsRouter = Router()
interventionsRouter.use(requireAuth)

const canWrite = requireRole(Role.DIRECTION, Role.ADMIN, Role.CONDUCTEUR, Role.ADCI)
// Suppression définitive : habilitation « suppression » (Direction et Admin par défaut)
const canDelete = requireDroit('suppression')
/** Valident les interventions (équipe, heures, budget) */
const VALIDEURS: Role[] = [Role.DIRECTION, Role.ADMIN]
export const valideIntervention = (role: Role) => VALIDEURS.includes(role)

const idParams = z.object({ id: z.string().min(1) })
const date = z.iso.date().nullable()
const texte = (max: number) => z.string().trim().max(max)

export const interventionSchema = z.object({
  numero: texte(50).min(1, 'Le numéro est obligatoire'),
  planification: z.enum(PLANIFICATIONS).default('À planifier'),
  categorie: z.enum(CATEGORIES),
  clientId: z.string().min(1, 'Le client est obligatoire'),
  adresse: texte(500).min(1, 'L’adresse est obligatoire'),
  ...siteSchema,
  descriptif: texte(10_000).default(''),
  technicienId: z.string().min(1).nullable().default(null),
  equipeIds: z.array(z.string().min(1)).max(30).default([]),
  /** Durée prévue obligatoire (durée type du type d'intervention proposée) */
  heuresPrevues: z.number({ error: 'Indiquez la durée prévue' }).positive('Indiquez la durée prévue').max(999_999),
  typeIntervention: z.enum(LIBELLES_TYPES_INTERVENTION).nullable().default(null),
  origine: z.enum(ORIGINES_INTERVENTION).nullable().default(null),
  budgetAlloue: z.number().nonnegative().max(9_999_999_999).nullable().default(null),
  datePassage: date.default(null),
  /** Plage horaire du passage, facultative */
  heureDebut: heure.default(null),
  heureFin: heure.default(null),
  statutADCI: z.enum(STATUTS_ADCI).default('Non traité'),
  validePar: texte(100).nullable().default(null),
  numeroFacture: texte(50).nullable().default(null),
  numeroDevis: texte(50).nullable().default(null),
  devisADCI: z.boolean().default(false),
  contratId: z.string().min(1).nullable().default(null),
  /** Dossier SAV dont l'intervention découle */
  dossierSavId: z.string().min(1).nullable().default(null),
  commentaires: texte(10_000).default(''),
})
export type InterventionInput = z.infer<typeof interventionSchema>

/** Modification : seuls les champs envoyés changent (sans les valeurs par défaut de la création, qui videraient l'équipe) */
const modificationSchema = z.object(
  Object.fromEntries(Object.entries(interventionSchema.shape).map(([k, s]) => [k, (s instanceof z.ZodDefault ? s.unwrap() : s).optional()])),
).extend({
  // Une intervention reprise sans durée peut rester sans durée ; une durée saisie ne peut plus être effacée (contrôlé à l'enregistrement)
  heuresPrevues: z.number().positive('Indiquez la durée prévue').max(999_999).nullable().optional(),
}) as unknown as ReturnType<typeof interventionSchema.partial>
type Input = InterventionInput

/**
 * Libellés → valeurs Prisma.
 * N° de devis : choisi parmi les devis de la plateforme, ou saisi à la main s'il vient d'ADCI (case cochée).
 * Un numéro connu de la plateforme est toujours relié à son devis (il n'est alors pas « ADCI »).
 */
export async function toInterventionData(v: Partial<Input>, creation = false) {
  const { equipeIds, ...reste } = v
  let devisId: string | null | undefined
  let devisADCI = v.devisADCI
  if (v.numeroDevis !== undefined) {
    const devis = v.numeroDevis ? await prisma.devis.findUnique({ where: { numero: v.numeroDevis }, select: { id: true } }) : null
    if (v.numeroDevis && !devis && !v.devisADCI)
      throw new ValidationError(
        { body: { fieldErrors: { numeroDevis: [`Le devis ${v.numeroDevis} n’existe pas dans la plateforme : choisissez-le dans la liste, ou cochez « N° de devis ADCI »`] } } },
        'Devis introuvable',
      )
    devisId = devis?.id ?? null
    if (devis) devisADCI = false
    if (!v.numeroDevis) devisADCI = false
  }
  // Le responsable n'est pas répété dans l'équipe
  const equipe = equipeIds === undefined ? undefined : [...new Set(equipeIds)].filter((id) => id !== v.technicienId).map((id) => ({ id }))
  return defini({
    ...reste,
    planification: v.planification && planification.key(v.planification),
    categorie: v.categorie && categorie.key(v.categorie),
    typeIntervention: v.typeIntervention === undefined ? undefined : v.typeIntervention && typeIntervention.key(v.typeIntervention),
    origine: v.origine === undefined ? undefined : v.origine && origineIntervention.key(v.origine),
    statutADCI: v.statutADCI && statutADCI.key(v.statutADCI),
    datePassage: toDate(v.datePassage),
    // Sans date de passage, pas de plage horaire
    ...(v.datePassage === null && { heureDebut: null, heureFin: null }),
    devisId,
    devisADCI,
    equipe: equipe && (creation ? { connect: equipe } : { set: equipe }),
  }) satisfies Prisma.InterventionUncheckedUpdateInput
}

/** Statut de validation d'une nouvelle intervention : validée d'office si la Direction ou l'Admin la crée */
export function validationCreation(user: { id: string; role: Role }) {
  return valideIntervention(user.role)
    ? { validation: ValidationIntervention.VALIDEE, valideParId: user.id, valideLe: new Date() }
    : { validation: ValidationIntervention.A_VALIDER }
}

/** Prévient la Direction et l'Admin qu'une intervention attend leur validation */
export async function demanderValidation(i: { id: string; numero: string }, par: { prenom: string; nom: string }, modifiee: boolean) {
  const valideurs = await prisma.utilisateur.findMany({ where: { role: { in: VALIDEURS }, actif: true }, select: { id: true } })
  const auteur = `${par.prenom} ${par.nom}`.trim()
  for (const v of valideurs)
    await notifier({
      utilisateurId: v.id,
      type: 'validation-intervention',
      titre: `Intervention ${i.numero} à valider`,
      texte: modifiee ? 'Équipe, heures ou budget modifiés : à valider de nouveau' : 'Nouvelle intervention : équipe, heures et budget à valider',
      lien: `/interventions/${i.id}`,
      par: auteur,
    })
}

export const mapInterventionError = erreurEcriture('Ce numéro d’intervention existe déjà', 'clientId', 'Client ou technicien introuvable')

interventionsRouter.get('/', async (_req, res) => {
  const list = await prisma.intervention.findMany({ where: dansPerimetre(res.locals.user, 'interventions'), orderBy: [{ datePassage: 'desc' }, { numero: 'desc' }], include: avecEquipe })
  ok(res, list.map(toInterventionDto))
})

// Fiche d'une intervention (même périmètre que la liste)
interventionsRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const i = await prisma.intervention.findFirst({ where: { id, ...dansPerimetre(res.locals.user, 'interventions') }, include: avecEquipe })
  if (!i) throw new NotFoundError('Intervention introuvable')
  ok(res, toInterventionDto(i))
})

const idsSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) })
interventionsRouter.post('/supprimer', canDelete, validate({ body: idsSchema }), async (_req, res) => {
  const { ids } = res.locals.body as z.infer<typeof idsSchema>
  const pieces = await prisma.pieceIntervention.findMany({ where: { interventionId: { in: ids } }, select: { fichier: true } })
  const { count } = await prisma.intervention.deleteMany({ where: { id: { in: ids } } })
  await effacerPieces(pieces.map((p) => p.fichier))
  await annulerTachesDossier('intervention', ids)
  ok(res, { count })
})

interventionsRouter.post('/', canWrite, validate({ body: interventionSchema }), async (_req, res) => {
  const user = res.locals.user!
  const corps = res.locals.body as Input
  verifierPlage(corps)
  // Habilitation exigée par la catégorie expirée : affectation refusée (E34)
  await verifierHabilitationsExigees({
    categorie: corps.categorie,
    date: corps.datePassage,
    ids: [...(corps.technicienId ? [corps.technicienId] : []), ...(corps.equipeIds ?? [])],
    technicienId: corps.technicienId,
  })
  const data = { ...(await toInterventionData(corps, true)), ...validationCreation(user) } as Prisma.InterventionUncheckedCreateInput
  const i = await prisma.intervention.create({ data, include: avecEquipe }).catch(mapInterventionError)
  // Dossier SAV encore ouvert : il passe « Planifié »
  if (i.dossierSavId) await prisma.dossierSav.updateMany({ where: { id: i.dossierSavId, statut: StatutSav.OUVERT }, data: { statut: StatutSav.PLANIFIE } })
  if (i.validation === ValidationIntervention.A_VALIDER) await demanderValidation(i, user, false)
  // Tâche « Affecter les ressources » tant qu'il manque la date ou le technicien
  await regleAffectationIntervention(i)
  ok(res, toInterventionDto(i), { status: 201 })
})

/** Champs dont la modification demande une nouvelle validation */
function changeValidation(avant: AvecEquipe, v: Partial<Input>) {
  const egal = (a: Prisma.Decimal | null, b: number | null | undefined) => b === undefined || (a === null ? b === null : b !== null && Number(a) === b)
  const equipeAvant = new Set((avant.equipe ?? []).map((e) => e.id))
  const equipe = v.equipeIds && [...new Set(v.equipeIds)].filter((id) => id !== (v.technicienId ?? avant.technicienId))
  return (
    (v.technicienId !== undefined && v.technicienId !== avant.technicienId) ||
    (equipe !== undefined && (equipe.length !== equipeAvant.size || equipe.some((id) => !equipeAvant.has(id)))) ||
    !egal(avant.heuresPrevues, v.heuresPrevues) ||
    !egal(avant.budgetAlloue, v.budgetAlloue)
  )
}

interventionsRouter.patch('/:id', canWrite, validate({ params: idParams, body: modificationSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const user = res.locals.user!
  const v = res.locals.body as Partial<Input>
  const avant = await prisma.intervention.findUnique({ where: { id }, include: avecEquipe })
  if (!avant) throw new NotFoundError('Intervention introuvable')
  verifierPlage({ heureDebut: v.heureDebut === undefined ? avant.heureDebut : v.heureDebut, heureFin: v.heureFin === undefined ? avant.heureFin : v.heureFin })
  if (v.heuresPrevues === null && avant.heuresPrevues !== null)
    throw new ValidationError({ body: { fieldErrors: { heuresPrevues: ['Indiquez la durée prévue'] } } }, 'Durée prévue obligatoire')
  // Habilitation exigée expirée pour une personne qui arrive sur l'intervention (ou toute l'équipe si catégorie ou date change) : refus (E34)
  const membres = (technicien: string | null, equipe: string[]) => [...new Set([...(technicien ? [technicien] : []), ...equipe])]
  const equipeAvant = (avant.equipe ?? []).map((e) => e.id)
  const avantH = { ids: membres(avant.technicienId, equipeAvant), categorie: categorie.label(avant.categorie), date: isoDate(avant.datePassage) }
  const technicienApres = v.technicienId !== undefined ? v.technicienId : avant.technicienId
  const apresH = {
    ids: membres(technicienApres, v.equipeIds ?? equipeAvant),
    categorie: v.categorie ?? avantH.categorie,
    date: v.datePassage !== undefined ? v.datePassage : avantH.date,
  }
  await verifierHabilitationsExigees({ categorie: apresH.categorie, date: apresH.date, ids: aControler(avantH, apresH), technicienId: technicienApres })
  // Équipe, heures ou budget changés par quelqu'un d'autre que la Direction ou l'Admin : à valider de nouveau
  const aRevalider = !valideIntervention(user.role) && avant.validation !== ValidationIntervention.A_VALIDER && changeValidation(avant, v)
  const data = {
    ...(await toInterventionData(v)),
    ...(aRevalider && { validation: ValidationIntervention.A_VALIDER, validationMotif: null, valideParId: null, valideLe: null }),
  }
  const i = await prisma.intervention.update({ where: { id }, data, include: avecEquipe }).catch(mapInterventionError)
  if (aRevalider) await demanderValidation(i, user, true)
  await regleAffectationIntervention(i)
  await regleDevisIntervention(i)
  ok(res, toInterventionDto(i))
})

// ─── Clôture avec une issue, réouverture, annulation ─────────

const clotureSchema = z
  .object({ issue: z.enum(ISSUES_INTERVENTION), motif: z.string().trim().max(500).nullable().default(null) })
  .refine((v) => v.issue !== 'Sans suite' || !!v.motif, { message: 'Indiquez le motif', path: ['motif'] })

const aujourdhuiUTC = () => new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')

/** Clôture d'une intervention passée : Facturée (facture reliée), Devis à faire (tâche « Établir le devis »), Sans suite (motif), Sous contrat */
interventionsRouter.post('/:id/cloture', canWrite, validate({ params: idParams, body: clotureSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const { issue, motif } = res.locals.body as z.infer<typeof clotureSchema>
  const avant = await prisma.intervention.findFirst({ where: { id, ...dansPerimetre(res.locals.user, 'interventions') }, include: { factures: { select: { id: true } } } })
  if (!avant) throw new NotFoundError('Intervention introuvable')
  if (avant.planification === 'ANNULE' || avant.statutADCI === 'ANNULE') throw new ConflictError('L’intervention est annulée')
  const passee = (avant.datePassage && avant.datePassage < aujourdhuiUTC()) || avant.statutADCI === 'TERMINE' || avant.statutADCI === 'FACTURE'
  if (!passee) throw new ConflictError('L’intervention n’a pas encore eu lieu : elle se clôture après le passage')
  if (issue === 'Facturée' && !avant.factures.length) throw new ConflictError('Aucune facture n’est reliée à l’intervention : créez ou reliez la facture d’abord')
  if (issue === 'Sous contrat' && !avant.contratId) throw new ConflictError('L’intervention n’est rattachée à aucun contrat d’entretien')
  const i = await prisma.intervention.update({
    where: { id },
    data: { issue: issueIntervention.key(issue), issueMotif: issue === 'Sans suite' ? motif : (motif ?? null), clotureLe: new Date(), clotureParId: res.locals.user!.id },
    include: avecEquipe,
  })
  await regleAffectationIntervention(i)
  await regleDevisIntervention(i)
  ok(res, toInterventionDto(i))
})

/** Réouverture : l'issue est retirée (la tâche « Établir le devis » encore ouverte est annulée) */
interventionsRouter.post('/:id/reouverture', canWrite, validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  if (!(await prisma.intervention.count({ where: { id, ...dansPerimetre(res.locals.user, 'interventions') } }))) throw new NotFoundError('Intervention introuvable')
  const i = await prisma.intervention.update({ where: { id }, data: { issue: null, issueMotif: null, clotureLe: null, clotureParId: null }, include: avecEquipe })
  await regleDevisIntervention(i)
  ok(res, toInterventionDto(i))
})

const annulationSchema = z.object({ motif: z.string().trim().min(1, 'Indiquez le motif').max(500) })

/** Annulation avec motif (une intervention clôturée se rouvre d'abord) ; ses tâches automatiques sont annulées */
interventionsRouter.post('/:id/annulation', canWrite, validate({ params: idParams, body: annulationSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const { motif } = res.locals.body as z.infer<typeof annulationSchema>
  const avant = await prisma.intervention.findFirst({ where: { id, ...dansPerimetre(res.locals.user, 'interventions') }, select: { issue: true } })
  if (!avant) throw new NotFoundError('Intervention introuvable')
  if (avant.issue) throw new ConflictError('L’intervention est clôturée : rouvrez-la avant de l’annuler')
  const i = await prisma.intervention.update({ where: { id }, data: { planification: 'ANNULE', annulationMotif: motif }, include: avecEquipe })
  await regleAffectationIntervention(i)
  await regleDevisIntervention(i)
  ok(res, toInterventionDto(i))
})

/** Validation (ou refus, motif obligatoire) par la Direction ou l'Admin */
const validationSchema = z
  .object({ decision: z.enum(['Validée', 'Refusée']), motif: z.string().trim().max(500).nullable().default(null) })
  .refine((v) => v.decision === 'Validée' || !!v.motif, { message: 'Indiquez le motif du refus', path: ['motif'] })
interventionsRouter.post('/:id/validation', requireRole(...VALIDEURS), validate({ params: idParams, body: validationSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const { decision, motif } = res.locals.body as z.infer<typeof validationSchema>
  if (!(await prisma.intervention.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundError('Intervention introuvable')
  const i = await prisma.intervention.update({
    where: { id },
    data: { validation: validationIntervention.key(decision), validationMotif: decision === 'Refusée' ? motif : null, valideParId: res.locals.user!.id, valideLe: new Date() },
    include: avecEquipe,
  })
  ok(res, toInterventionDto(i))
})

interventionsRouter.delete('/:id', canDelete, validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const pieces = await prisma.pieceIntervention.findMany({ where: { interventionId: id }, select: { fichier: true } })
  const { count } = await prisma.intervention.deleteMany({ where: { id } })
  if (!count) throw new NotFoundError('Intervention introuvable')
  await effacerPieces(pieces.map((p) => p.fichier))
  await annulerTachesDossier('intervention', [id])
  ok(res, { id })
})

// ─── Pièces jointes ──────────────────────────────────────────
// Un fichier par requête, envoyé tel quel (corps binaire) ; son nom d'origine dans l'en-tête X-Nom-Fichier (encodé).

const pieceParams = z.object({ pieceId: z.string().min(1) })

interventionsRouter.post('/:id/pieces', canWrite, validate({ params: idParams }), corpsPiece, async (req, res) => {
  const interventionId = res.locals.params.id as string
  const i = await prisma.intervention.findUnique({ where: { id: interventionId }, select: { _count: { select: { pieces: true } } } })
  if (!i) throw new NotFoundError('Intervention introuvable')
  if (i._count.pieces >= PIECES_MAX_PAR_INTERVENTION) throw new ConflictError(`${PIECES_MAX_PAR_INTERVENTION} pièces jointes au plus par intervention`)
  const { nom, type, ext } = lireNom(req.get('X-Nom-Fichier'))
  const contenu = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  if (contenu.length === 0) throw new ValidationError(null, `« ${nom} » est vide`)
  const fichier = await ecrirePiece(contenu, ext)
  await prisma.pieceIntervention.create({ data: { interventionId, nom, type, taille: contenu.length, fichier } }).catch(async (err) => {
    await effacerPieces([fichier])
    throw err
  })
  const maj = await prisma.intervention.findUniqueOrThrow({ where: { id: interventionId }, include: avecEquipe })
  ok(res, toInterventionDto(maj), { status: 201 })
})

/** PDF et images s'ouvrent dans le navigateur ; les autres fichiers sont téléchargés (jamais exécutés sur le domaine de l'appli) */
interventionsRouter.get('/pieces/:pieceId', validate({ params: pieceParams }), async (_req, res) => {
  const p = await prisma.pieceIntervention.findUnique({ where: { id: res.locals.params.pieceId } })
  if (!p) throw new NotFoundError('Pièce jointe introuvable')
  const affichable = TYPES_AFFICHABLES.has(p.type)
  // La CSP stricte de helmet (object-src 'none') peut empêcher la visionneuse PDF du navigateur de s'afficher
  if (p.type === 'application/pdf') res.removeHeader('Content-Security-Policy')
  else res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
  res.setHeader('Content-Type', affichable ? p.type : 'application/octet-stream')
  res.setHeader('Content-Disposition', `${affichable ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(p.nom)}`)
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
  // Nom de fichier généré par le serveur (uuid) : pas de risque de sortie du dossier de stockage
  res.sendFile(path.join(dossierPieces(), path.basename(p.fichier)))
})

interventionsRouter.delete('/pieces/:pieceId', canWrite, validate({ params: pieceParams }), async (_req, res) => {
  const p = await prisma.pieceIntervention.findUnique({ where: { id: res.locals.params.pieceId } })
  if (!p) throw new NotFoundError('Pièce jointe introuvable')
  await prisma.pieceIntervention.delete({ where: { id: p.id } })
  await effacerPieces([p.fichier])
  const maj = await prisma.intervention.findUniqueOrThrow({ where: { id: p.interventionId }, include: avecEquipe })
  ok(res, toInterventionDto(maj))
})

// ─── Import de la liste des interventions de l'ancien logiciel ─

const CLOS: StatutADCI[] = [StatutADCI.FACTURE, StatutADCI.TERMINE, StatutADCI.ANNULE]
/** « INT26-0654 », « INT-2602002 » cités dans une facture importée */
const NUMEROS_INTERVENTION = /\bINT-?\d{2}-?\d+\b/gi

/**
 * Import du fichier Excel des interventions (fichier brut dans le corps) ; ?simulation=1 : sans rien écrire.
 * Interventions nouvelles : créées (validées : elles viennent de l'ancien logiciel), rattachées à leur contrat
 * s'il existe et à la facture importée qui les cite. Interventions déjà présentes (même numéro) : seulement
 * complétées (date de passage, contrat, n° de facture) et avancées si l'ancien logiciel les a facturées,
 * clôturées ou annulées ; rien n'est effacé ni dupliqué. Aucun contrat n'est créé ; les clients absents le sont.
 */
interventionsRouter.post('/import', canWrite, express.raw({ type: () => true, limit: '15mb' }), avecCorrespondance('interventions'), async (req, res) => {
  const simulation = req.query.simulation === '1'
  const nouveaux = nouveauxSeulement(req)
  const { lignes, erreurs, colonnes } = lireInterventions(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), contexteImport(res).correspondance)
  contexteImport(res).colonnes = colonnes
  const [existantes, clients, contrats, factures] = await Promise.all([
    prisma.intervention.findMany({ select: { id: true, numero: true, statutADCI: true, planification: true, datePassage: true, contratId: true, contratCode: true, numeroFacture: true } }),
    prisma.client.findMany({ select: { id: true, nom: true, adresse: true, codePostal: true, ville: true } }),
    prisma.contrat.findMany({ select: { id: true, numero: true } }),
    prisma.facture.findMany({ select: { numero: true, infosImport: true } }),
  ])
  const parNumero = new Map(existantes.map((i) => [i.numero.toUpperCase(), i]))
  const clientParCle = new Map(clients.map((c) => [cle(c.nom), c]))
  const contratParCode = new Map(contrats.map((c) => [c.numero.toUpperCase(), c.id]))
  const factureDe = new Map<string, string>()
  for (const f of factures) {
    const infos = (f.infosImport ?? {}) as { designation?: string | null; reference?: string | null }
    for (const m of `${infos.designation ?? ''} ${infos.reference ?? ''}`.matchAll(NUMEROS_INTERVENTION)) factureDe.set(m[0].toUpperCase(), f.numero)
  }
  const nomClient = (l: (typeof lignes)[number]) => l.client ?? CLIENT_A_COMPLETER

  const nouveauxClients = new Map<string, string>()
  for (const l of lignes)
    if (!parNumero.has(l.numero) && !clientParCle.has(cle(nomClient(l))) && !nouveauxClients.has(cle(nomClient(l)))) nouveauxClients.set(cle(nomClient(l)), nomClient(l))

  const creations: (typeof lignes)[number][] = []
  const misesAJour: { id: string; data: Prisma.InterventionUncheckedUpdateInput }[] = []
  let inchanges = 0
  for (const l of lignes) {
    const ex = parNumero.get(l.numero)
    if (!ex) {
      creations.push(l)
      continue
    }
    const data: Prisma.InterventionUncheckedUpdateInput = {}
    if (CLOS.includes(l.statutADCI) && !CLOS.includes(ex.statutADCI)) data.statutADCI = l.statutADCI
    if (ex.planification === 'A_PLANIFIER' && l.planification === 'PLANIFIE' && l.datePassage) data.planification = l.planification
    if (!ex.datePassage && l.datePassage) data.datePassage = l.datePassage
    const contratId = l.contratCode ? contratParCode.get(l.contratCode) : undefined
    if (!ex.contratId && contratId) data.contratId = contratId
    if (!ex.contratId && l.contratCode && l.contratCode !== ex.contratCode) data.contratCode = l.contratCode
    if (!ex.numeroFacture && factureDe.has(l.numero)) data.numeroFacture = factureDe.get(l.numero)
    if (Object.keys(data).length && !nouveaux) misesAJour.push({ id: ex.id, data })
    else inchanges++
  }

  if (!simulation) {
    if (nouveauxClients.size) {
      await prisma.client.createMany({ data: [...nouveauxClients.values()].map((nom) => ({ nom, type: typeDepuisFamille(null) })), skipDuplicates: true })
      for (const c of await prisma.client.findMany({ where: { nom: { in: [...nouveauxClients.values()] } }, select: { id: true, nom: true, adresse: true, codePostal: true, ville: true } }))
        clientParCle.set(cle(c.nom), c)
    }
    await parPaquets(creations, 200, (paquet) =>
      prisma.intervention.createMany({
        data: paquet.map((l) => {
          const client = clientParCle.get(cle(nomClient(l)))!
          // Site absent ou générique : celui du client s'il est connu
          const site = l.adresse
            ? { adresse: l.adresse, codePostal: null, ville: l.ville }
            : client.adresse
              ? { adresse: client.adresse, codePostal: client.codePostal, ville: client.ville }
              : { adresse: ADRESSE_A_COMPLETER, codePostal: null, ville: l.ville }
          return {
            numero: l.numero,
            planification: l.planification,
            categorie: l.categorie,
            clientId: client.id,
            ...site,
            descriptif: l.descriptif,
            datePassage: l.datePassage,
            statutADCI: l.statutADCI,
            numeroFacture: factureDe.get(l.numero) ?? null,
            contratId: (l.contratCode && contratParCode.get(l.contratCode)) || null,
            contratCode: l.contratCode,
            validation: ValidationIntervention.VALIDEE,
            commentaires: l.etat ? `Importée de l’ancien logiciel (état : ${l.etat})` : 'Importée de l’ancien logiciel',
          }
        }),
      }),
    ).catch(mapInterventionError)
    await parPaquets(misesAJour, 100, (paquet) => prisma.$transaction(paquet.map((m) => prisma.intervention.update({ where: { id: m.id }, data: m.data }))))
  }

  const compte = (f: (l: (typeof lignes)[number]) => boolean) => creations.filter(f).length
  const sansContrat = new Set(creations.filter((l) => l.contratCode && !contratParCode.has(l.contratCode)).map((l) => l.contratCode))
  const sansSite = compte((l) => !l.adresse && !clientParCle.get(cle(nomClient(l)))?.adresse)
  const fait = simulation ? 'seront' : 'ont été'
  const notes = [
    nouveauxClients.size && `${nouveauxClients.size} client(s) absent(s) de la base ${simulation ? 'seront créés' : 'ont été créés'} : ${[...nouveauxClients.values()].slice(0, 15).join(', ')}${nouveauxClients.size > 15 ? '…' : ''}`,
    compte((l) => !l.client) && `${compte((l) => !l.client)} intervention(s) sans client rattachée(s) au client « ${CLIENT_A_COMPLETER} »`,
    sansSite && `${sansSite} intervention(s) sans adresse de site (ni adresse client) : « ${ADRESSE_A_COMPLETER} »`,
    compte((l) => !!l.contratCode && contratParCode.has(l.contratCode)) && `${compte((l) => !!l.contratCode && contratParCode.has(l.contratCode))} intervention(s) ${fait} rattachées à leur contrat d’entretien.`,
    sansContrat.size && `Contrat(s) absent(s) de l’application (${[...sansContrat].join(', ')}) : aucun contrat n’est créé, les interventions y seront rattachées dès qu’il existera.`,
    compte((l) => factureDe.has(l.numero)) && `${compte((l) => factureDe.has(l.numero))} intervention(s) reliées au n° de la facture importée qui les cite.`,
    creations.length && `Statuts repris : Facturée → Facturé, Clôturée → Terminé, Annulée → Annulé, les autres « Non traité ». Catégorie déduite du métier.`,
  ].filter((n): n is string => !!n)

  ok(res, {
    simulation,
    total: lignes.length + erreurs.length,
    crees: creations.length,
    misAJour: misesAJour.length,
    inchanges,
    ignores: erreurs.length,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes,
    apercu: creations.slice(0, 8).map((l) => ({ ligne: l.ligne, code: l.numero, nom: l.adresse ?? '—', famille: l.etat, ville: nomClient(l) })),
  })
})
