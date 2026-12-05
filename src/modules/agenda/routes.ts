// Google Agenda : rendez-vous de l'agenda pour le Planning (tous les utilisateurs connectés) ;
// état de la synchronisation et relance manuelle (Direction et administrateurs).
import { Router, type NextFunction, type Request, type Response } from 'express'
import { env } from '../../config/env.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { Role } from '../../lib/labels.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { ValidationError } from '../../lib/app-error.ts'
import { logger } from '../../lib/logger.ts'
import { lireRendezVous } from './lecture.ts'
import { configDepuisEnv, declencherSynchro, etatSynchro, lancerSynchro } from './sync.ts'

export const agendaRouter = Router()
agendaRouter.use(requireAuth)
const direction = requireRole(Role.DIRECTION, Role.ADMIN)

const JOUR = /^\d{4}-\d{2}-\d{2}$/
const MAX_JOURS = 120

/**
 * Rendez-vous ajoutés directement dans Google Agenda, entre ?du= et ?au= (AAAA-MM-JJ, inclus).
 * Google injoignable : liste vide et message, le Planning reste utilisable.
 */
agendaRouter.get('/rendez-vous', async (req, res) => {
  const du = String(req.query.du ?? '')
  const au = String(req.query.au ?? '')
  if (!JOUR.test(du) || !JOUR.test(au) || au < du) throw new ValidationError(undefined, 'Période invalide : ?du=AAAA-MM-JJ&au=AAAA-MM-JJ')
  if ((Date.parse(au) - Date.parse(du)) / 86_400_000 > MAX_JOURS) throw new ValidationError(undefined, `Période trop longue (${MAX_JOURS} jours au plus)`)
  const cfg = configDepuisEnv()
  if (!cfg) return ok(res, { actif: false, erreur: null, rendezVous: [] })
  try {
    ok(res, { actif: true, erreur: null, rendezVous: await lireRendezVous(cfg, du, au) })
  } catch (err) {
    logger.warn({ err }, 'agenda Google : lecture en échec')
    ok(res, { actif: true, erreur: err instanceof Error ? err.message : String(err), rendezVous: [] })
  }
})

async function etat() {
  const cfg = configDepuisEnv()
  const [evenements, enErreur] = await Promise.all([
    prisma.evenementAgenda.count({ where: { erreur: null } }),
    prisma.evenementAgenda.findMany({ where: { erreur: { not: null } }, orderBy: { updatedAt: 'desc' }, take: 20, select: { source: true, sourceId: true, erreur: true } }),
  ])
  return {
    actif: !!cfg,
    /** false : AGENDA_SYNC=lecture, rien n'est envoyé dans Google */
    ecriture: !!cfg?.ecriture,
    compte: cfg?.compte ?? null,
    agendaInterventions: cfg?.agendaInterventions ?? null,
    agendaChantiers: cfg?.agendaChantiers || null,
    intervalleMinutes: env.AGENDA_INTERVALLE_MIN,
    derniere: etatSynchro.derniere?.toISOString() ?? null,
    bilan: etatSynchro.bilan,
    erreur: etatSynchro.erreur,
    evenements,
    enErreur,
  }
}

agendaRouter.get('/etat', direction, async (_req, res) => {
  ok(res, await etat())
})

/** Synchronise tout de suite et renvoie le nouvel état */
agendaRouter.post('/synchroniser', direction, async (_req, res) => {
  await lancerSynchro()
  ok(res, await etat())
})

/** À monter devant les routes qui modifient interventions et chantiers : une écriture réussie déclenche la synchronisation */
export function synchroApresEcriture(req: Request, res: Response, next: NextFunction) {
  if (req.method !== 'GET') res.on('finish', () => res.statusCode < 400 && declencherSynchro())
  next()
}
