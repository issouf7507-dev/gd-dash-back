// Gestionnaire de tâches (API /taches, cahier des charges section 7 bis).
// Chacun voit et crée ses tâches ; affecter à quelqu'un d'autre, voir toutes les tâches, contrôler (valider, à corriger,
// annuler) demandent l'habilitation « affectation » (référent, responsables) ou d'être le demandeur de la tâche.
// Une tâche créée par une règle se termine quand l'opération est faite dans le dossier, pas à la main.
import { MODULES_TACHE, MOTIFS_BLOCAGE, PRIORITES_TACHE, STATUTS_CONTROLE, STATUTS_TACHE, type StatutTache as StatutLabel } from '@gd/shared/taches'
import { Router } from 'express'
import { z } from 'zod'
import { Prisma, StatutTache, type Tache, type Utilisateur } from '../../generated/prisma/client.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { toDate } from '../../lib/dates.ts'
import { prioriteTache, statutTache } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { creerTache, notifierAffectation, regleAffectationIntervention, STATUTS_CLOS_CLES, toTacheDto } from '../../lib/taches.ts'
import { aLeDroit, requireAuth, requireDroit } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { notifier } from '../notifications/routes.ts'

export const tachesRouter = Router()
tachesRouter.use(requireAuth)

const idParams = z.object({ id: z.string().min(1) })
const dateIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue : AAAA-MM-JJ')

const nom = (u: Pick<Utilisateur, 'prenom' | 'nom'>) => `${u.prenom} ${u.nom}`.trim()
const associesDe = (t: Pick<Tache, 'associes'>) => (Array.isArray(t.associes) ? (t.associes as string[]) : [])
/** Responsable, suppléant ou associé */
const participe = (t: Tache, id: string) => t.responsableId === id || t.suppleantId === id || associesDe(t).includes(id)
/** Peut affecter, prioriser, contrôler : habilitation « affectation », ou demandeur de la tâche */
const gere = (t: Tache, u: Utilisateur) => aLeDroit(u, 'affectation') || t.demandeurId === u.id
const peutVoir = (t: Tache, u: Utilisateur) => gere(t, u) || participe(t, u.id)

const avecHistorique = { evenements: { orderBy: { createdAt: 'asc' }, include: { user: { select: { prenom: true, nom: true } } } } } satisfies Prisma.TacheInclude

/** Mes tâches (responsable, suppléant, associé ou demandeur) ; ?vue=toutes : toutes, avec l'habilitation « affectation » */
tachesRouter.get('/', async (req, res) => {
  const user = res.locals.user!
  const toutes = req.query.vue === 'toutes'
  if (toutes && !aLeDroit(user, 'affectation')) throw new ForbiddenError('Voir toutes les tâches demande l’habilitation « Affectation des tâches »')
  const closes = req.query.closes === '1'
  const where: Prisma.TacheWhereInput = {
    ...(!closes && { statut: { notIn: STATUTS_CLOS_CLES } }),
    ...(!toutes && {
      OR: [{ responsableId: user.id }, { suppleantId: user.id }, { demandeurId: user.id }, { associes: { array_contains: user.id } }],
    }),
  }
  const liste = await prisma.tache.findMany({ where, orderBy: [{ echeance: 'asc' }, { createdAt: 'desc' }], take: 2000 })
  ok(res, liste.map((t) => toTacheDto(t)))
})

/** Pastille du menu : mes tâches ouvertes dont je suis responsable ou suppléant, et celles à affecter pour qui affecte */
tachesRouter.get('/compteur', async (_req, res) => {
  const user = res.locals.user!
  const [miennes, aAffecter] = await Promise.all([
    prisma.tache.count({ where: { statut: { notIn: STATUTS_CLOS_CLES }, OR: [{ responsableId: user.id }, { suppleantId: user.id }] } }),
    aLeDroit(user, 'affectation') ? prisma.tache.count({ where: { statut: { in: [StatutTache.A_AFFECTER, StatutTache.A_QUALIFIER] } } }) : Promise.resolve(0),
  ])
  ok(res, { miennes, aAffecter })
})

tachesRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const t = await prisma.tache.findUnique({ where: { id: res.locals.params.id }, include: avecHistorique })
  if (!t || !peutVoir(t, res.locals.user!)) throw new NotFoundError('Tâche introuvable')
  ok(res, toTacheDto(t))
})

const champs = {
  intitule: z.string().trim().min(1, 'Indiquez l’intitulé').max(200),
  description: z.string().max(5000),
  priorite: z.enum(PRIORITES_TACHE),
  module: z.enum(MODULES_TACHE),
  dossierId: z.string().max(50).nullable(),
  dossierNumero: z.string().max(50).nullable(),
  responsableId: z.string().nullable(),
  suppleantId: z.string().nullable(),
  associes: z.array(z.string()).max(20),
  debutPrevu: dateIso.nullable(),
  echeance: dateIso.nullable(),
  dureeEstimeeMin: z.number().int().min(0).max(100_000).nullable(),
}

const creationSchema = z.object({
  ...champs,
  description: champs.description.default(''),
  priorite: champs.priorite.default('Normale'),
  module: champs.module.default('autre'),
  dossierId: champs.dossierId.default(null),
  dossierNumero: champs.dossierNumero.default(null),
  responsableId: champs.responsableId.default(null),
  suppleantId: champs.suppleantId.default(null),
  associes: champs.associes.default([]),
  debutPrevu: champs.debutPrevu.default(null),
  echeance: champs.echeance.default(null),
  dureeEstimeeMin: champs.dureeEstimeeMin.default(null),
})

/** Les personnes désignées existent et sont actives */
async function verifierPersonnes(ids: (string | null | undefined)[]) {
  const liste = [...new Set(ids.filter((i): i is string => !!i))]
  if (!liste.length) return
  const n = await prisma.utilisateur.count({ where: { id: { in: liste }, actif: true } })
  if (n !== liste.length) throw new ValidationError(null, 'Personne inconnue ou désactivée')
}

tachesRouter.post('/', validate({ body: creationSchema }), async (_req, res) => {
  const user = res.locals.user!
  const v = res.locals.body as z.infer<typeof creationSchema>
  const pourAutrui = [v.responsableId, v.suppleantId, ...v.associes].some((id) => id && id !== user.id)
  if (pourAutrui && !aLeDroit(user, 'affectation')) throw new ForbiddenError('Affecter une tâche à quelqu’un d’autre demande l’habilitation « Affectation des tâches »')
  await verifierPersonnes([v.responsableId, v.suppleantId, ...v.associes])
  const t = await creerTache(
    {
      ...v,
      priorite: prioriteTache.key(v.priorite),
      associes: v.associes.length ? [...new Set(v.associes)] : Prisma.DbNull,
      debutPrevu: toDate(v.debutPrevu),
      echeance: toDate(v.echeance),
      demandeurId: user.id,
      statut: v.responsableId ? StatutTache.AFFECTEE : StatutTache.A_AFFECTER,
    },
    user.id,
    nom(user),
  )
  ok(res, toTacheDto(await prisma.tache.findUniqueOrThrow({ where: { id: t.id }, include: avecHistorique })), { status: 201 })
})

const modificationSchema = z
  .object({
    ...champs,
    statut: z.enum(STATUTS_TACHE),
    blocageMotif: z.enum(MOTIFS_BLOCAGE).nullable(),
    /** Commentaire joint au changement (motif d'un blocage, d'une demande de correction…) */
    commentaire: z.string().trim().max(2000).nullable(),
  })
  .partial()
  .refine((v) => v.statut !== 'Bloquée' || !!v.blocageMotif, { message: 'Indiquez le motif du blocage', path: ['blocageMotif'] })

tachesRouter.patch('/:id', validate({ params: idParams, body: modificationSchema }), async (_req, res) => {
  const user = res.locals.user!
  const v = res.locals.body as z.infer<typeof modificationSchema>
  const t = await prisma.tache.findUnique({ where: { id: res.locals.params.id } })
  if (!t || !peutVoir(t, user)) throw new NotFoundError('Tâche introuvable')
  const gestion = gere(t, user)

  // Affectation, priorité, échéance, rattachement : celui qui gère la tâche
  const champsGestion = ['responsableId', 'suppleantId', 'associes', 'priorite', 'echeance', 'debutPrevu', 'module', 'dossierId', 'dossierNumero'] as const
  if (!gestion && champsGestion.some((c) => v[c] !== undefined)) throw new ForbiddenError('Affecter, prioriser ou fixer l’échéance demande l’habilitation « Affectation des tâches »')
  const nouveau = v.statut as StatutLabel | undefined
  if (nouveau && STATUTS_CONTROLE.includes(nouveau) && !gestion) throw new ForbiddenError('Ce statut est posé par la personne qui affecte la tâche')
  if (nouveau && !gestion && !participe(t, user.id)) throw new ForbiddenError()
  // Le statut suit l'opération métier : une tâche de règle se termine quand l'opération est faite
  if (t.regle && (nouveau === 'Terminée' || nouveau === 'Validée')) throw new ConflictError('Cette tâche se termine d’elle-même quand l’opération est faite dans le dossier')
  await verifierPersonnes([v.responsableId, v.suppleantId, ...(v.associes ?? [])])

  const evenements: Prisma.EvenementTacheCreateWithoutTacheInput[] = []
  const ev = (type: string, avant: string | null, apres: string | null, texte: string | null = null) =>
    evenements.push({ type, avant: avant?.slice(0, 200) ?? null, apres: apres?.slice(0, 200) ?? null, texte, user: { connect: { id: user.id } } })

  const data: Prisma.TacheUncheckedUpdateInput = {}
  if (v.intitule !== undefined && v.intitule !== t.intitule) {
    data.intitule = v.intitule
    ev('modification', t.intitule, v.intitule)
  }
  if (v.description !== undefined) data.description = v.description
  if (v.module !== undefined) data.module = v.module
  if (v.dossierId !== undefined) data.dossierId = v.dossierId
  if (v.dossierNumero !== undefined) data.dossierNumero = v.dossierNumero
  if (v.dureeEstimeeMin !== undefined) data.dureeEstimeeMin = v.dureeEstimeeMin
  if (v.debutPrevu !== undefined) data.debutPrevu = toDate(v.debutPrevu)
  if (v.echeance !== undefined) {
    data.echeance = toDate(v.echeance)
    ev('echeance', t.echeance?.toISOString().slice(0, 10) ?? null, v.echeance)
  }
  if (v.priorite !== undefined && prioriteTache.key(v.priorite) !== t.priorite) {
    data.priorite = prioriteTache.key(v.priorite)
    ev('priorite', prioriteTache.label(t.priorite), v.priorite, v.commentaire ?? null)
  }
  if (v.suppleantId !== undefined) data.suppleantId = v.suppleantId
  if (v.associes !== undefined) data.associes = v.associes.length ? [...new Set(v.associes)] : Prisma.DbNull

  let statut = nouveau ? statutTache.key(nouveau) : t.statut
  const reaffectee = v.responsableId !== undefined && v.responsableId !== t.responsableId
  if (reaffectee) {
    const noms = await prisma.utilisateur.findMany({ where: { id: { in: [t.responsableId, v.responsableId].filter((x): x is string => !!x) } }, select: { id: true, prenom: true, nom: true } })
    const n = (id: string | null) => (id ? nom(noms.find((x) => x.id === id) ?? { prenom: '?', nom: '' }) : null)
    data.responsableId = v.responsableId
    data.affecteeLe = v.responsableId ? new Date() : null
    ev('affectation', n(t.responsableId), n(v.responsableId ?? null), v.commentaire ?? null)
    // Affecter une tâche qui attendait un responsable la passe à « Affectée » ; la retirer la remet « À affecter »
    if (!nouveau && v.responsableId && (t.statut === StatutTache.A_AFFECTER || t.statut === StatutTache.A_QUALIFIER)) statut = StatutTache.AFFECTEE
    if (!nouveau && !v.responsableId) statut = StatutTache.A_AFFECTER
  }
  if (statut !== t.statut) {
    data.statut = statut
    data.termineeLe = STATUTS_CLOS_CLES.includes(statut) ? new Date() : null
    data.blocageMotif = statut === StatutTache.BLOQUEE ? v.blocageMotif! : null
    ev(statut === StatutTache.BLOQUEE ? 'blocage' : 'statut', statutTache.label(t.statut), statutTache.label(statut), statut === StatutTache.BLOQUEE ? `${v.blocageMotif}${v.commentaire ? ` : ${v.commentaire}` : ''}` : (v.commentaire ?? null))
  } else if (v.commentaire && !evenements.some((e) => e.texte === v.commentaire)) {
    ev('commentaire', null, null, v.commentaire)
  }

  const maj = await prisma.tache.update({ where: { id: t.id }, data: { ...data, evenements: { create: evenements } }, include: avecHistorique })

  if (reaffectee) await notifierAffectation(maj, nom(user))
  // Blocage : le demandeur et les référents sont prévenus
  if (statut === StatutTache.BLOQUEE && t.statut !== StatutTache.BLOQUEE) {
    const referents = (await prisma.utilisateur.findMany({ where: { actif: true }, select: { id: true, role: true, pages: true, fonctions: true, droits: true } }))
      .filter((u) => aLeDroit(u, 'affectation') && Array.isArray(u.fonctions) && (u.fonctions as string[]).some((f) => f.startsWith('referent')))
      .map((u) => u.id)
    for (const id of new Set([t.demandeurId, ...referents].filter((x): x is string => !!x && x !== user.id)))
      await notifier({ utilisateurId: id, type: 'tache', titre: `Tâche bloquée : ${maj.reference}`, texte: `${maj.intitule} — ${v.blocageMotif}`, lien: `/taches/${maj.id}`, par: nom(user) })
  }
  ok(res, toTacheDto(maj))
})

/** Commentaire sur la tâche (toute personne qui la voit) */
tachesRouter.post('/:id/commentaires', validate({ params: idParams, body: z.object({ texte: z.string().trim().min(1).max(2000) }) }), async (_req, res) => {
  const user = res.locals.user!
  const t = await prisma.tache.findUnique({ where: { id: res.locals.params.id } })
  if (!t || !peutVoir(t, user)) throw new NotFoundError('Tâche introuvable')
  const maj = await prisma.tache.update({
    where: { id: t.id },
    data: { evenements: { create: { type: 'commentaire', texte: res.locals.body.texte, userId: user.id } } },
    include: avecHistorique,
  })
  ok(res, toTacheDto(maj))
})

/**
 * Rattrapage des règles sur les dossiers existants (après une reprise de données, par exemple) : crée les tâches
 * manquantes et clôt celles dont l'opération est faite. Sans doublon.
 */
tachesRouter.post('/regles/synchroniser', requireDroit('affectation'), async (_req, res) => {
  const avant = await prisma.tache.count({ where: { regle: { not: null } } })
  const interventions = await prisma.intervention.findMany({ select: { id: true, numero: true, datePassage: true, technicienId: true, planification: true, statutADCI: true } })
  for (const i of interventions) await regleAffectationIntervention(i)
  const apres = await prisma.tache.count({ where: { regle: { not: null } } })
  ok(res, { interventions: interventions.length, creees: apres - avant })
})
