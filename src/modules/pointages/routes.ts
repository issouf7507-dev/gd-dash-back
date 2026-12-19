// Pointages (cahier des charges, section 22, exigence E10) : heures des techniciens semaine par semaine, par
// chantier ou intervention ; validation de la semaine par le conducteur de travaux, le chargé d'affaires (leurs
// chantiers) ou la direction ; dévalidation par la direction seule, avec motif. Chaque validation et dévalidation
// est tracée (qui, quand, quelle semaine, quel chantier) dans le journal ValidationPointage.
// Transfert au réel : à la validation, chaque ligne reçoit le coût horaire de la personne (fiche technicien, sinon le
// coût par défaut réglé) ; les heures validées × ce coût forment le réel main-d'œuvre (ou intérim) du chantier.
// Les heures non validées ne comptent pas. La saisie des heures reste celle de la fiche technicien (/intervenants).
import { profilEmploi } from '@gd/shared/absences'
import { COUT_HORAIRE_DEFAUT, joursSemaine, lundiDe, reelDesLignes, type CategorieCout, type LigneReel, type ReelPointage } from '@gd/shared/pointages'
import { coutHoraire } from '@gd/shared/techniciens'
import { Router } from 'express'
import { z } from 'zod'
import { ActionPointage, Role, TypeIntervenant, type Intervenant, type Prisma, type Utilisateur } from '../../generated/prisma/client.ts'
import { ValidationError } from '../../lib/app-error.ts'
import { voitCouts, voitMarges } from '../../lib/confidentiel.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { natureHeure } from '../../lib/labels.ts'
import { perimetre } from '../../lib/perimetre.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { contratDto } from '../intervenants/routes.ts'

// ─── Réglage : coût horaire par défaut ───────────────────────

export const CLE_COUT_DEFAUT = 'pointage.coutHoraireDefaut'
const coutDefautSchema = z.number().min(0).max(1000)

export async function coutHoraireDefaut(): Promise<number> {
  const r = await prisma.reglage.findUnique({ where: { cle: CLE_COUT_DEFAUT } })
  const lu = coutDefautSchema.safeParse(r?.valeur)
  return lu.success ? lu.data : COUT_HORAIRE_DEFAUT
}

// ─── Règles ──────────────────────────────────────────────────

/** Salarié, intérimaire ou sous-traitant (ce dernier : heures non valorisées, son coût passe par ses factures) */
export function categorieCout(t: Intervenant): CategorieCout {
  if (t.type === TypeIntervenant.SOUS_TRAITANT) return 'Sous-traitant'
  return profilEmploi({ poste: t.poste, contrat: { contrat: t.contrat } }) === 'Intérim' ? 'Intérim' : 'MO'
}

/** Coût horaire de la fiche technicien, sinon le coût par défaut */
export function coutDe(t: Intervenant, defaut: number): { cout: number; parDefaut: boolean } {
  const c = coutHoraire(contratDto(t), Number(t.heuresHebdo))
  return c != null && c > 0 ? { cout: c, parDefaut: false } : { cout: defaut, parDefaut: true }
}

const estDirection = (u: Utilisateur | undefined) => u?.role === Role.DIRECTION || u?.role === Role.ADMIN

/** Direction et admin : toute ligne ; chargé d'affaires et conducteur : les lignes des chantiers dont ils ont la charge */
export function peutValiderLigne(u: Utilisateur | undefined, chantier: { conducteurId: string | null; chargeAffairesId: string | null } | null) {
  if (estDirection(u)) return true
  if (u?.role !== Role.CHARGE_AFFAIRES && u?.role !== Role.CONDUCTEUR) return false
  return !!chantier && (chantier.conducteurId === u.id || chantier.chargeAffairesId === u.id)
}

/** Lignes lisibles : un chargé d'affaires ne voit que celles de ses chantiers et interventions (périmètre de lecture) */
const lignesLisibles = (u: Utilisateur | undefined): Prisma.HeureTechnicienWhereInput => {
  const p = perimetre(u)
  return p ? { OR: [{ chantier: p.chantiers }, { intervention: p.interventions }] } : {}
}

const nom = (u: Pick<Utilisateur, 'prenom' | 'nom'> | null) => (u ? `${u.prenom} ${u.nom}`.trim() : null)

// ─── Semaine ─────────────────────────────────────────────────

const avecLiens = {
  intervenant: true,
  chantier: { select: { numero: true, conducteurId: true, chargeAffairesId: true } },
  intervention: { select: { numero: true } },
  saisiePar: { select: { prenom: true, nom: true } },
  validePar: { select: { prenom: true, nom: true } },
} satisfies Prisma.HeureTechnicienInclude
type LigneComplete = Prisma.HeureTechnicienGetPayload<{ include: typeof avecLiens }>

/** Bornes de la semaine du lundi donné */
const bornes = (lundi: string) => ({ gte: toDate(lundi)!, lte: toDate(joursSemaine(lundi)[6])! })

async function semaineDto(u: Utilisateur | undefined, lundi: string) {
  const [lignes, journal, defaut] = await Promise.all([
    prisma.heureTechnicien.findMany({
      where: { date: bornes(lundi), ...lignesLisibles(u) },
      include: avecLiens,
      orderBy: [{ intervenant: { nom: 'asc' } }, { date: 'asc' }, { createdAt: 'asc' }],
    }),
    prisma.validationPointage.findMany({
      where: { semaine: toDate(lundi)! },
      include: { auteur: { select: { prenom: true, nom: true } }, chantier: { select: { numero: true } } },
      orderBy: { createdAt: 'desc' },
    }),
    coutHoraireDefaut(),
  ])
  const couts = voitCouts(u)
  const ligneDto = (h: LigneComplete) => {
    const c = coutDe(h.intervenant, defaut)
    const retenu = h.coutHoraireValide != null ? Number(h.coutHoraireValide) : null
    return {
      id: h.id,
      intervenantId: h.intervenantId,
      intervenantNom: h.intervenant.nom,
      categorie: categorieCout(h.intervenant),
      date: isoDate(h.date)!,
      heures: Number(h.heures),
      nature: natureHeure.label(h.nature),
      chantierId: h.chantierId,
      chantierNumero: h.chantier?.numero ?? null,
      interventionId: h.interventionId,
      interventionNumero: h.intervention?.numero ?? null,
      commentaire: h.commentaire,
      saisiePar: nom(h.saisiePar),
      validee: h.validee,
      validePar: nom(h.validePar),
      valideLe: h.valideLe?.toISOString() ?? null,
      peutValider: peutValiderLigne(u, h.chantier),
      // Coût horaire (E51) : seulement avec l'habilitation « coûts »
      coutHoraire: couts ? (retenu ?? c.cout) : null,
      coutParDefaut: couts ? (retenu == null ? c.parDefaut : false) : null,
    }
  }
  const role = u?.role
  return {
    lundi,
    dimanche: joursSemaine(lundi)[6],
    lignes: lignes.map(ligneDto),
    journal: journal.map((e) => ({
      id: e.id,
      semaine: isoDate(e.semaine)!,
      action: e.action === ActionPointage.VALIDATION ? 'Validation' : 'Dévalidation',
      chantierId: e.chantierId,
      chantierNumero: e.chantier?.numero ?? null,
      motif: e.motif,
      nbLignes: e.nbLignes,
      heures: Number(e.heures),
      auteur: nom(e.auteur),
      date: e.createdAt.toISOString(),
    })),
    peutValider: estDirection(u) || role === Role.CHARGE_AFFAIRES || role === Role.CONDUCTEUR,
    peutDevalider: estDirection(u),
  }
}

export const pointagesRouter = Router()
pointagesRouter.use(requireAuth, requirePage('chantiers'))

const semaineQuery = z.object({ lundi: z.iso.date().optional() })
const aujourdhui = () => new Date().toISOString().slice(0, 10)

/** Semaine de pointage (?lundi=AAAA-MM-JJ, n'importe quel jour de la semaine est ramené au lundi) */
pointagesRouter.get('/semaine', validate({ query: semaineQuery }), async (_req, res) => {
  const { lundi } = res.locals.query as z.infer<typeof semaineQuery>
  ok(res, await semaineDto(res.locals.user, lundiDe(lundi ?? aujourdhui())))
})

const perimetreSchema = z.object({
  lundi: z.iso.date(),
  /** Un chantier seulement ; absent : toutes les lignes de la semaine que la personne peut (dé)valider */
  chantierId: z.string().min(1).nullable().default(null),
  /** Certaines lignes seulement (validation ligne par ligne) */
  ids: z.array(z.string().min(1)).min(1).max(2000).optional(),
})

const ciblees = (b: z.infer<typeof perimetreSchema>, validee: boolean): Prisma.HeureTechnicienWhereInput => ({
  date: bornes(lundiDe(b.lundi)),
  validee,
  ...(b.chantierId && { chantierId: b.chantierId }),
  ...(b.ids && { id: { in: b.ids } }),
})

const somme = (l: { heures: Prisma.Decimal }[]) => Math.round(l.reduce((s, h) => s + Number(h.heures), 0) * 100) / 100

/**
 * Validation de la semaine (ou d'un chantier, ou de lignes) : chaque ligne reçoit qui, quand et le coût horaire
 * retenu ; elle n'est plus modifiable ensuite. Les lignes hors de la charge de la personne sont laissées de côté.
 */
pointagesRouter.post(
  '/semaine/validation',
  requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.CONDUCTEUR),
  validate({ body: perimetreSchema }),
  async (_req, res) => {
    const u = res.locals.user!
    const b = res.locals.body as z.infer<typeof perimetreSchema>
    const lundi = lundiDe(b.lundi)
    const candidates = await prisma.heureTechnicien.findMany({ where: { ...ciblees(b, false), ...lignesLisibles(u) }, include: avecLiens })
    const lignes = candidates.filter((h) => peutValiderLigne(u, h.chantier))
    if (!lignes.length) throw new ValidationError(null, 'Aucune ligne à valider dans ce périmètre')
    const defaut = await coutHoraireDefaut()
    const maintenant = new Date()
    // Une mise à jour par coût horaire (en pratique : par technicien)
    const parCout = new Map<number, string[]>()
    for (const h of lignes) {
      const { cout } = coutDe(h.intervenant, defaut)
      parCout.set(cout, [...(parCout.get(cout) ?? []), h.id])
    }
    await prisma.$transaction([
      ...[...parCout].map(([cout, ids]) =>
        prisma.heureTechnicien.updateMany({
          where: { id: { in: ids }, validee: false },
          data: { validee: true, valideParId: u.id, valideLe: maintenant, coutHoraireValide: cout },
        }),
      ),
      prisma.validationPointage.create({
        data: { semaine: toDate(lundi)!, action: ActionPointage.VALIDATION, chantierId: b.chantierId, nbLignes: lignes.length, heures: somme(lignes), auteurId: u.id },
      }),
    ])
    ok(res, await semaineDto(u, lundi))
  },
)

const devalidationSchema = perimetreSchema.extend({ motif: z.string().trim().min(3, 'Motif obligatoire').max(500) })

/** Dévalidation (direction et admin) : les lignes redeviennent modifiables et sortent du réel ; motif tracé */
pointagesRouter.post('/semaine/devalidation', requireRole(Role.DIRECTION, Role.ADMIN), validate({ body: devalidationSchema }), async (_req, res) => {
  const u = res.locals.user!
  const b = res.locals.body as z.infer<typeof devalidationSchema>
  const lundi = lundiDe(b.lundi)
  const lignes = await prisma.heureTechnicien.findMany({ where: ciblees(b, true), select: { id: true, heures: true } })
  if (!lignes.length) throw new ValidationError(null, 'Aucune ligne validée dans ce périmètre')
  await prisma.$transaction([
    prisma.heureTechnicien.updateMany({
      where: { id: { in: lignes.map((l) => l.id) } },
      data: { validee: false, valideParId: null, valideLe: null, coutHoraireValide: null },
    }),
    prisma.validationPointage.create({
      data: { semaine: toDate(lundi)!, action: ActionPointage.DEVALIDATION, chantierId: b.chantierId, motif: b.motif, nbLignes: lignes.length, heures: somme(lignes), auteurId: u.id },
    }),
  ])
  ok(res, await semaineDto(u, lundi))
})

// ─── Réel des chantiers ──────────────────────────────────────

/**
 * Réel issu des pointages, par chantier : heures validées (main-d'œuvre, intérim, sous-traitants) et leur coût.
 * Les montants valent null sans l'habilitation « marges » (déboursés, E51).
 */
export async function reelPointage(u: Utilisateur | undefined, chantierId?: string): Promise<ReelPointage[]> {
  const p = perimetre(u)
  const where: Prisma.HeureTechnicienWhereInput = { chantierId: chantierId ?? { not: null }, ...(p && { chantier: p.chantiers }) }
  const [validees, nonValidees, defaut] = await Promise.all([
    prisma.heureTechnicien.findMany({
      where: { ...where, validee: true, nature: { in: ['PRODUCTIVE', 'NON_PRODUCTIVE'] } },
      select: { chantierId: true, date: true, heures: true, nature: true, coutHoraireValide: true, intervenant: true },
    }),
    prisma.heureTechnicien.groupBy({ by: ['chantierId'], where: { ...where, validee: false, nature: { in: ['PRODUCTIVE', 'NON_PRODUCTIVE'] } }, _sum: { heures: true } }),
    coutHoraireDefaut(),
  ])
  const parChantier = new Map<string, LigneReel[]>()
  for (const h of validees) {
    const l: LigneReel = {
      date: isoDate(h.date)!,
      heures: Number(h.heures),
      nature: natureHeure.label(h.nature),
      categorie: categorieCout(h.intervenant),
      // Coût retenu à la validation ; lignes validées autrement (fiche technicien) : coût actuel
      coutHoraire: h.coutHoraireValide != null ? Number(h.coutHoraireValide) : coutDe(h.intervenant, defaut).cout,
    }
    parChantier.set(h.chantierId!, [...(parChantier.get(h.chantierId!) ?? []), l])
  }
  const attente = new Map(nonValidees.map((g) => [g.chantierId!, Number(g._sum.heures ?? 0)]))
  const marges = voitMarges(u)
  return [...new Set([...parChantier.keys(), ...attente.keys()])].map((id) => {
    const r = reelDesLignes(id, parChantier.get(id) ?? [], attente.get(id) ?? 0)
    if (marges) return r
    return {
      ...r,
      mainOeuvre: null,
      interimaires: null,
      parMois: Object.fromEntries(Object.entries(r.parMois).map(([m, v]) => [m, { ...v, mainOeuvre: null, interimaires: null }])),
    }
  })
}

const reelQuery = z.object({ chantierId: z.string().min(1).optional() })
pointagesRouter.get('/reel', validate({ query: reelQuery }), async (_req, res) => {
  const { chantierId } = res.locals.query as z.infer<typeof reelQuery>
  ok(res, await reelPointage(res.locals.user, chantierId))
})

// ─── Réglages ────────────────────────────────────────────────

/** Coût horaire par défaut : lu avec l'habilitation « coûts » (null sinon) */
pointagesRouter.get('/reglages', async (_req, res) => {
  ok(res, { [CLE_COUT_DEFAUT]: voitCouts(res.locals.user) ? await coutHoraireDefaut() : null })
})

const reglagesSchema = z.object({ [CLE_COUT_DEFAUT]: coutDefautSchema }).strict()
/** Modification : direction et admin ; les lignes déjà validées gardent le coût retenu à leur validation */
pointagesRouter.patch('/reglages', requireRole(Role.DIRECTION, Role.ADMIN), validate({ body: reglagesSchema }), async (_req, res) => {
  const valeur = (res.locals.body as Record<string, number>)[CLE_COUT_DEFAUT]
  await prisma.reglage.upsert({ where: { cle: CLE_COUT_DEFAUT }, create: { cle: CLE_COUT_DEFAUT, valeur }, update: { valeur } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: CLE_COUT_DEFAUT, changements: { valeur } } })
  ok(res, { [CLE_COUT_DEFAUT]: await coutHoraireDefaut() })
})
