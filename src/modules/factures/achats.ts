// Factures d'achat des chantiers (fournisseurs, sous-traitants, locations, intérim…) : saisies ou importées
// (lecture par POST /factures/lire), imputées à un poste du budget. Mêmes droits que les factures de vente.
import { dansPerimetre } from '../../lib/perimetre.ts'
import { POSTES_ACHAT } from '@gd/shared/budget'
import { Router } from 'express'
import { z } from 'zod'
import type { Prisma, Utilisateur } from '../../generated/prisma/client.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { defini, partielSansDefauts } from '../../lib/crud.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { isForeignKeyViolation } from '../../lib/prisma-errors.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { Role } from '../../lib/labels.ts'
import { cle } from '../chantiers/import.ts'
import { effacerSiInutilises, fichierDepose } from './fichiers.ts'
import { canWrite, envoyerFichier } from './routes.ts'
import { CHAMPS_MONTANTS_ACHAT, ignorer, masquer, voitAchats } from '../../lib/confidentiel.ts'

type FactureAchat = Prisma.FactureAchatGetPayload<object>
const nombre = (d: Prisma.Decimal | null) => (d === null ? null : Number(d))

export const toFactureAchatDto = (f: FactureAchat) => ({
  id: f.id,
  chantierId: f.chantierId,
  fournisseurId: f.fournisseurId,
  fournisseurNom: f.fournisseurNom,
  numero: f.numero,
  dateFacture: isoDate(f.dateFacture)!,
  dateEcheance: isoDate(f.dateEcheance),
  libelle: f.libelle,
  poste: f.poste,
  montantHT: nombre(f.montantHT),
  montantTVA: nombre(f.montantTVA),
  montantTTC: Number(f.montantTTC),
  payee: f.payee,
  fichierNom: f.fichier ? f.fichierNom : null,
  createdAt: f.createdAt.toISOString(),
})

/**
 * Facture d'achat telle que la personne peut la voir : ses montants sont les dépenses réelles du chantier (déboursé
 * réel) ; sans l'habilitation « marges », « coûts » ou « données financières », ils valent null (exigence E51).
 */
const dtoPour = (u: Utilisateur | undefined) => {
  const montants = voitAchats(u)
  return (f: FactureAchat) => (montants ? toFactureAchatDto(f) : masquer(toFactureAchatDto(f), CHAMPS_MONTANTS_ACHAT))
}

export const facturesAchatRouter = Router()
facturesAchatRouter.use(requireAuth)
const canDelete = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.ADCI)
const idParams = z.object({ id: z.string().min(1) })
const euros = z.number().min(-9_999_999_999).max(9_999_999_999)

const schema = z.object({
  chantierId: z.string().min(1, 'Le chantier est obligatoire'),
  fournisseurId: z.string().min(1).nullable().default(null),
  fournisseurNom: z.string().trim().min(1, 'Le fournisseur est obligatoire').max(191),
  numero: z.string().trim().min(1, 'Le numéro est obligatoire').max(60),
  dateFacture: z.iso.date('Date de facture invalide'),
  dateEcheance: z.iso.date().nullable().default(null),
  libelle: z.string().trim().max(500).nullable().default(null),
  poste: z.enum(POSTES_ACHAT).default('Fournitures'),
  montantHT: euros.nullable().default(null),
  montantTVA: euros.nullable().default(null),
  montantTTC: euros,
  payee: z.boolean().default(false),
  fichier: z.string().max(100).nullable().default(null),
  fichierNom: z.string().max(255).nullable().default(null),
})
type Input = z.infer<typeof schema>

const toData = ({ fichier: _f, fichierNom: _n, dateFacture, dateEcheance, ...v }: Partial<Input>) =>
  defini({ ...v, dateFacture: toDate(dateFacture) ?? undefined, dateEcheance: toDate(dateEcheance) })

const erreur = (err: unknown): never => {
  if (isForeignKeyViolation(err)) throw new ValidationError({ body: { fieldErrors: { chantierId: ['Chantier ou fournisseur introuvable'] } } })
  throw err
}

/** Même facture déjà rattachée au chantier (même fournisseur, même numéro) */
async function doublon(v: { chantierId: string; fournisseurNom: string; numero: string }, sauf?: string) {
  const memes = await prisma.factureAchat.findMany({ where: { chantierId: v.chantierId, numero: v.numero, ...(sauf && { id: { not: sauf } }) }, select: { fournisseurNom: true } })
  if (memes.some((m) => cle(m.fournisseurNom) === cle(v.fournisseurNom)))
    throw new ConflictError(`La facture ${v.numero} de ${v.fournisseurNom} est déjà rattachée à ce chantier`)
}

/** Toutes les factures d'achat, ou celles d'un chantier */
facturesAchatRouter.get('/', validate({ query: z.object({ chantierId: z.string().min(1).optional() }) }), async (_req, res) => {
  const { chantierId } = res.locals.query as { chantierId?: string }
  const chantiers = dansPerimetre(res.locals.user, 'chantiers')
  const liste = await prisma.factureAchat.findMany({
    where: { ...(chantierId && { chantierId }), ...(Object.keys(chantiers).length && { chantier: chantiers }) },
    orderBy: [{ dateFacture: 'desc' }, { createdAt: 'desc' }] })
  ok(res, liste.map(dtoPour(res.locals.user)))
})

facturesAchatRouter.post('/', canWrite, validate({ body: schema }), async (_req, res) => {
  const v = res.locals.body as Input
  await doublon(v)
  const data = { ...toData(v), ...(await fichierDepose(v.fichier, v.fichierNom)), creeParId: res.locals.user!.id } as Prisma.FactureAchatUncheckedCreateInput
  const f = await prisma.factureAchat.create({ data }).catch(erreur)
  ok(res, dtoPour(res.locals.user)(f), { status: 201 })
})

facturesAchatRouter.patch('/:id', canWrite, validate({ params: idParams, body: partielSansDefauts(schema) }), async (_req, res) => {
  const id = res.locals.params.id as string
  const avant = await prisma.factureAchat.findUnique({ where: { id } })
  if (!avant) throw new NotFoundError('Facture d’achat introuvable')
  // Montants invisibles pour la personne : elle ne peut pas les changer (la valeur enregistrée reste)
  const v = voitAchats(res.locals.user) ? (res.locals.body as Partial<Input>) : ignorer(res.locals.body as Partial<Input>, CHAMPS_MONTANTS_ACHAT)
  if (v.numero !== undefined || v.fournisseurNom !== undefined)
    await doublon({ chantierId: v.chantierId ?? avant.chantierId, numero: v.numero ?? avant.numero, fournisseurNom: v.fournisseurNom ?? avant.fournisseurNom }, id)
  const f = await prisma.factureAchat.update({ where: { id }, data: toData(v) }).catch(erreur)
  ok(res, dtoPour(res.locals.user)(f))
})

facturesAchatRouter.delete('/:id', canDelete, validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const f = await prisma.factureAchat.findUnique({ where: { id }, select: { fichier: true } })
  if (!f) throw new NotFoundError('Facture d’achat introuvable')
  await prisma.factureAchat.delete({ where: { id } })
  await effacerSiInutilises([f.fichier])
  ok(res, { id })
})

facturesAchatRouter.get('/:id/fichier', validate({ params: idParams }), async (_req, res) => {
  const f = await prisma.factureAchat.findUnique({ where: { id: res.locals.params.id as string }, select: { fichier: true, fichierNom: true, fichierType: true } })
  if (!f?.fichier) throw new NotFoundError('Pas de fichier pour cette facture')
  envoyerFichier(res, f.fichier, f.fichierNom, f.fichierType)
})
