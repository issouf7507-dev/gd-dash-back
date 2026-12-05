// Google Agenda : état de la synchronisation et relance manuelle (Direction et administrateurs).
import { Router, type NextFunction, type Request, type Response } from 'express'
import { env } from '../../config/env.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { Role } from '../../lib/labels.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { configDepuisEnv, declencherSynchro, etatSynchro, lancerSynchro } from './sync.ts'

export const agendaRouter = Router()
agendaRouter.use(requireAuth, requireRole(Role.DIRECTION, Role.ADMIN))

async function etat() {
  const cfg = configDepuisEnv()
  const [evenements, enErreur] = await Promise.all([
    prisma.evenementAgenda.count({ where: { erreur: null } }),
    prisma.evenementAgenda.findMany({ where: { erreur: { not: null } }, orderBy: { updatedAt: 'desc' }, take: 20, select: { source: true, sourceId: true, erreur: true } }),
  ])
  return {
    actif: !!cfg,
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

agendaRouter.get('/etat', async (_req, res) => {
  ok(res, await etat())
})

/** Synchronise tout de suite et renvoie le nouvel état */
agendaRouter.post('/synchroniser', async (_req, res) => {
  await lancerSynchro()
  ok(res, await etat())
})

/** À monter devant les routes qui modifient interventions et chantiers : une écriture réussie déclenche la synchronisation */
export function synchroApresEcriture(req: Request, res: Response, next: NextFunction) {
  if (req.method !== 'GET') res.on('finish', () => res.statusCode < 400 && declencherSynchro())
  next()
}
