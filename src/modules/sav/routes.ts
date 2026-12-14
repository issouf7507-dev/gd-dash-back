// Service après-vente : dossiers ouverts sur réclamation d'un client (souvent un mail de la boîte SAV),
// suivis jusqu'à leur clôture. Facturation décidée dossier par dossier (sous garantie ou facturable).
import { Router } from 'express'
import { z } from 'zod'
import { CATEGORIES } from '@gd/shared/types'
import { StatutDemande, StatutSav, type DossierSav, type Prisma } from '../../generated/prisma/client.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { isUniqueViolation } from '../../lib/prisma-errors.ts'
import { isoDate } from '../../lib/dates.ts'
import { categorie, planification, priseEnChargeSav, Role, statutSav } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'

export const STATUTS_SAV = ['Ouvert', 'Planifié', 'Résolu', 'Clos'] as const
export const PRISES_EN_CHARGE_SAV = ['À définir', 'Sous garantie', 'Facturable'] as const

const idNul = z.string().min(1).nullable().default(null)
const texteNul = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .default(null)
    .transform((v) => v || null)

export const savSchema = z.object({
  objet: z.string().trim().min(1, 'Indiquez l’objet du SAV').max(500),
  description: z.string().trim().max(20_000).default(''),
  statut: z.enum(STATUTS_SAV).default('Ouvert'),
  priseEnCharge: z.enum(PRISES_EN_CHARGE_SAV).default('À définir'),
  clientId: idNul,
  chantierId: idNul,
  adresse: z.string().trim().max(500).default(''),
  codePostal: texteNul(10),
  ville: texteNul(100),
  categorie: z.enum(CATEGORIES).nullable().default(null),
  responsableId: idNul,
  devisId: idNul,
  factureId: idNul,
  commentaires: z.string().trim().max(20_000).default(''),
})
export type SavInput = z.infer<typeof savSchema>

/** Modification : seuls les champs envoyés changent */
const modificationSchema = z.object(
  Object.fromEntries(Object.entries(savSchema.shape).map(([k, s]) => [k, (s instanceof z.ZodDefault ? s.unwrap() : s).optional()])),
) as unknown as ReturnType<typeof savSchema.partial>

const avecLiens = {
  client: { select: { nom: true } },
  chantier: { select: { numero: true } },
  devis: { select: { numero: true } },
  facture: { select: { numero: true } },
  _count: { select: { demandes: true, interventions: true } },
} satisfies Prisma.DossierSavInclude
type SavComplet = Prisma.DossierSavGetPayload<{ include: typeof avecLiens }>

export const toSavDto = (d: SavComplet) => ({
  id: d.id,
  numero: d.numero,
  objet: d.objet,
  description: d.description,
  statut: statutSav.label(d.statut),
  priseEnCharge: priseEnChargeSav.label(d.priseEnCharge),
  clientId: d.clientId,
  clientNom: d.client?.nom ?? null,
  chantierId: d.chantierId,
  chantierNumero: d.chantier?.numero ?? null,
  adresse: d.adresse,
  codePostal: d.codePostal,
  ville: d.ville,
  categorie: d.categorie && categorie.label(d.categorie),
  responsableId: d.responsableId,
  devisId: d.devisId,
  devisNumero: d.devis?.numero ?? null,
  factureId: d.factureId,
  factureNumero: d.facture?.numero ?? null,
  commentaires: d.commentaires,
  creeParId: d.creeParId,
  ouvertLe: d.ouvertLe.toISOString(),
  closLe: d.closLe?.toISOString() ?? null,
  nbMails: d._count.demandes,
  nbInterventions: d._count.interventions,
})

/** Libellés → valeurs Prisma ; la date de clôture suit le statut (Résolu ou Clos) */
function toSavData(v: Partial<SavInput>, avant?: Pick<DossierSav, 'statut' | 'closLe'>) {
  const { statut, priseEnCharge, categorie: cat, ...reste } = v
  const s = statut && statutSav.key(statut)
  const ferme = (x: StatutSav | undefined) => x === StatutSav.RESOLU || x === StatutSav.CLOS
  let closLe: Date | null | undefined
  if (s !== undefined && ferme(s) !== ferme(avant?.statut)) closLe = ferme(s) ? new Date() : null
  return {
    ...reste,
    ...(s !== undefined && { statut: s }),
    ...(priseEnCharge !== undefined && { priseEnCharge: priseEnChargeSav.key(priseEnCharge) }),
    ...(cat !== undefined && { categorie: cat && categorie.key(cat) }),
    ...(closLe !== undefined && { closLe }),
  } satisfies Prisma.DossierSavUncheckedUpdateInput
}

/** Prochain n° de la série de l'année : SAV26-0001, SAV26-0002… */
export async function prochainNumeroSav(tx: Prisma.TransactionClient = prisma, date = new Date()) {
  const prefixe = `SAV${String(date.getFullYear()).slice(2)}-`
  const pris = await tx.dossierSav.findMany({ where: { numero: { startsWith: prefixe } }, select: { numero: true } })
  const max = pris.reduce((m, p) => Math.max(m, Number(p.numero.slice(prefixe.length)) || 0), 0)
  return `${prefixe}${String(max + 1).padStart(4, '0')}`
}

const introuvable = (err: unknown): never => {
  if ((err as { code?: string }).code === 'P2003') throw new ValidationError({ body: { fieldErrors: { clientId: ['Client, chantier, devis, facture ou responsable introuvable'] } } })
  throw err
}

/** Crée le dossier (n° suivant de l'année ; un autre dossier créé au même instant fait reprendre le n° suivant) */
export async function creerDossierSav(input: SavInput, userId: string, apres?: (tx: Prisma.TransactionClient, d: DossierSav) => Promise<void>) {
  for (let essai = 0; ; essai++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const d = await tx.dossierSav.create({ data: { ...toSavData(input), numero: await prochainNumeroSav(tx), creeParId: userId } as Prisma.DossierSavUncheckedCreateInput })
        await apres?.(tx, d)
        return tx.dossierSav.findUniqueOrThrow({ where: { id: d.id }, include: avecLiens })
      })
    } catch (err) {
      if (isUniqueViolation(err) && essai < 4) continue
      return introuvable(err)
    }
  }
}

/** Rattache un mail au dossier et le marque traité */
export async function rattacherMailSav(tx: Prisma.TransactionClient, demandeId: string, dossierSavId: string, userId: string) {
  await tx.demandeMail.update({ where: { id: demandeId }, data: { statut: StatutDemande.SAV_RATTACHE, dossierSavId, traiteParId: userId, traiteLe: new Date() } })
}

export const savRouter = Router()
savRouter.use(requireAuth, requirePage('interventions', 'demandes'))
const idParams = z.object({ id: z.string().min(1) })

savRouter.get('/', async (_req, res) => {
  const liste = await prisma.dossierSav.findMany({ orderBy: { numero: 'desc' }, include: avecLiens })
  ok(res, liste.map(toSavDto))
})

savRouter.get('/prochain-numero', async (_req, res) => {
  ok(res, { numero: await prochainNumeroSav() })
})

async function trouver(id: string) {
  const d = await prisma.dossierSav.findUnique({ where: { id }, include: avecLiens })
  if (!d) throw new NotFoundError('Dossier SAV introuvable')
  return d
}

/** Fiche : le dossier, ses mails et ses interventions */
savRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const d = await trouver(res.locals.params.id)
  const [mails, interventions] = await Promise.all([
    prisma.demandeMail.findMany({ where: { dossierSavId: d.id }, orderBy: { recuLe: 'asc' }, select: { id: true, objet: true, expediteur: true, recuLe: true, boite: true } }),
    prisma.intervention.findMany({
      where: { dossierSavId: d.id },
      orderBy: [{ datePassage: 'asc' }, { numero: 'asc' }],
      select: { id: true, numero: true, datePassage: true, planification: true, technicien: { select: { nom: true } }, descriptif: true },
    }),
  ])
  ok(res, {
    ...toSavDto(d),
    mails: mails.map((m) => ({ id: m.id, objet: m.objet, expediteur: m.expediteur, recuLe: m.recuLe.toISOString() })),
    interventions: interventions.map((i) => ({
      id: i.id,
      numero: i.numero,
      datePassage: isoDate(i.datePassage),
      planification: planification.label(i.planification),
      technicien: i.technicien?.nom ?? null,
      descriptif: i.descriptif,
    })),
  })
})

savRouter.post('/', validate({ body: savSchema }), async (_req, res) => {
  ok(res, toSavDto(await creerDossierSav(res.locals.body as SavInput, res.locals.user!.id)), { status: 201 })
})

savRouter.patch('/:id', validate({ params: idParams, body: modificationSchema }), async (_req, res) => {
  const avant = await trouver(res.locals.params.id)
  const d = await prisma.dossierSav
    .update({ where: { id: avant.id }, data: toSavData(res.locals.body as Partial<SavInput>, avant), include: avecLiens })
    .catch(introuvable)
  ok(res, toSavDto(d))
})

/** Rattache une intervention existante (par son n°) au dossier */
savRouter.post(
  '/:id/interventions',
  validate({ params: idParams, body: z.object({ numero: z.string().trim().min(1, 'Indiquez le n° de l’intervention') }) }),
  async (_req, res) => {
    const d = await trouver(res.locals.params.id)
    const i = await prisma.intervention.findUnique({ where: { numero: res.locals.body.numero.toUpperCase() }, select: { id: true, dossierSavId: true } })
    if (!i) throw new NotFoundError(`Aucune intervention n° ${res.locals.body.numero}`)
    if (i.dossierSavId && i.dossierSavId !== d.id) throw new ConflictError('Cette intervention est déjà rattachée à un autre dossier SAV')
    await prisma.intervention.update({ where: { id: i.id }, data: { dossierSavId: d.id } })
    if (d.statut === StatutSav.OUVERT) await prisma.dossierSav.update({ where: { id: d.id }, data: { statut: StatutSav.PLANIFIE } })
    ok(res, toSavDto(await trouver(d.id)))
  },
)

/** Supprime le dossier (Direction, Admin) : ses mails reviennent « À traiter », ses interventions restent */
savRouter.delete('/:id', requireRole(Role.DIRECTION, Role.ADMIN), validate({ params: idParams }), async (_req, res) => {
  const d = await trouver(res.locals.params.id)
  await prisma.$transaction([
    prisma.demandeMail.updateMany({ where: { dossierSavId: d.id }, data: { statut: StatutDemande.A_TRAITER, dossierSavId: null, traiteParId: null, traiteLe: null } }),
    prisma.dossierSav.delete({ where: { id: d.id } }),
  ])
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'DELETE', entite: 'dossierSav', entiteId: d.id, changements: { numero: d.numero } } })
  ok(res, { id: d.id })
})
