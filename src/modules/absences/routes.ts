// Absences et congés des techniciens (salariés, intérimaires, alternants) : saisis depuis le planning, ils montrent qui n'est pas disponible.
import { MOTIFS_ABSENCE, PERIODES_ABSENCE } from '@gd/shared/absences'
import { Router } from 'express'
import { z } from 'zod'
import type { AbsenceTechnicien, Prisma } from '../../generated/prisma/client.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { motifAbsence, periodeAbsence, Role } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'

export const absencesRouter = Router()
absencesRouter.use(requireAuth)

/** Mêmes rôles que pour planifier une intervention */
const canWrite = requireRole(Role.DIRECTION, Role.ADMIN, Role.CONDUCTEUR, Role.ADCI)

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ')
const idParams = z.object({ id: z.string().min(1) })
const schema = z.object({
  intervenantId: z.string().min(1),
  motif: z.enum(MOTIFS_ABSENCE),
  debut: jour,
  fin: jour,
  periode: z.enum(PERIODES_ABSENCE).default('Journée'),
  commentaire: z.string().trim().max(500).nullish(),
})
const filtres = z.object({ du: jour.optional(), au: jour.optional(), intervenantId: z.string().optional() })

type AvecAuteur = AbsenceTechnicien & { creePar: { prenom: string; nom: string } | null }
const AUTEUR = { creePar: { select: { prenom: true, nom: true } } } as const

const toDto = (a: AvecAuteur) => ({
  id: a.id,
  intervenantId: a.intervenantId,
  motif: motifAbsence.label(a.motif),
  debut: isoDate(a.debut),
  fin: isoDate(a.fin),
  periode: periodeAbsence.label(a.periode),
  commentaire: a.commentaire,
  creePar: a.creePar ? `${a.creePar.prenom} ${a.creePar.nom}`.trim() : null,
  createdAt: a.createdAt.toISOString(),
})

/** Dates cohérentes, demi-journée sur un seul jour, pas de chevauchement avec une autre absence de la même personne */
async function verifier(v: z.infer<typeof schema>, sauf?: string) {
  if (v.fin < v.debut) throw new ValidationError({ body: { fieldErrors: { fin: ['La fin doit être le jour du début ou après'] } } })
  if (v.periode !== 'Journée' && v.fin !== v.debut)
    throw new ValidationError({ body: { fieldErrors: { periode: ['Une demi-journée ne concerne qu’un seul jour'] } } })
  if (!(await prisma.intervenant.count({ where: { id: v.intervenantId } }))) throw new NotFoundError('Technicien introuvable')
  const autre = await prisma.absenceTechnicien.findFirst({
    where: { intervenantId: v.intervenantId, debut: { lte: toDate(v.fin)! }, fin: { gte: toDate(v.debut)! }, ...(sauf && { id: { not: sauf } }) },
    select: { motif: true, debut: true, fin: true, periode: true },
  })
  // Deux demi-journées différentes le même jour (matin + après-midi) restent possibles
  const demiJourneesDistinctes =
    autre && v.debut === v.fin && isoDate(autre.debut) === v.debut && isoDate(autre.fin) === v.fin && v.periode !== 'Journée' && autre.periode !== 'JOURNEE' && periodeAbsence.key(v.periode) !== autre.periode
  if (autre && !demiJourneesDistinctes)
    throw new ConflictError(`Une absence est déjà saisie sur cette période (${motifAbsence.label(autre.motif)} du ${isoDate(autre.debut)} au ${isoDate(autre.fin)})`)
}

const donnees = (v: z.infer<typeof schema>) => ({
  intervenantId: v.intervenantId,
  motif: motifAbsence.key(v.motif),
  debut: toDate(v.debut)!,
  fin: toDate(v.fin)!,
  periode: periodeAbsence.key(v.periode),
  commentaire: v.commentaire || null,
})

/** Absences qui touchent la période (du … au), pour tous ou pour un technicien */
absencesRouter.get('/', validate({ query: filtres }), async (_req, res) => {
  const { du, au, intervenantId } = res.locals.query as z.infer<typeof filtres>
  const where: Prisma.AbsenceTechnicienWhereInput = {
    ...(intervenantId && { intervenantId }),
    ...(au && { debut: { lte: toDate(au)! } }),
    ...(du && { fin: { gte: toDate(du)! } }),
  }
  const liste = await prisma.absenceTechnicien.findMany({ where, include: AUTEUR, orderBy: [{ debut: 'asc' }, { intervenantId: 'asc' }], take: 2000 })
  ok(res, liste.map(toDto))
})

absencesRouter.post('/', canWrite, validate({ body: schema }), async (_req, res) => {
  const v = res.locals.body as z.infer<typeof schema>
  await verifier(v)
  const a = await prisma.absenceTechnicien.create({ data: { ...donnees(v), creeParId: res.locals.user!.id }, include: AUTEUR })
  ok(res, toDto(a), { status: 201 })
})

absencesRouter.put('/:id', canWrite, validate({ params: idParams, body: schema }), async (_req, res) => {
  const id = res.locals.params.id as string
  if (!(await prisma.absenceTechnicien.count({ where: { id } }))) throw new NotFoundError('Absence introuvable')
  const v = res.locals.body as z.infer<typeof schema>
  await verifier(v, id)
  ok(res, toDto(await prisma.absenceTechnicien.update({ where: { id }, data: donnees(v), include: AUTEUR })))
})

absencesRouter.delete('/:id', canWrite, validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const { count } = await prisma.absenceTechnicien.deleteMany({ where: { id } })
  if (!count) throw new NotFoundError('Absence introuvable')
  ok(res, { id })
})
