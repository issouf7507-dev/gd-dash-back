// Date du dernier import ADCI (recette du 15/12/2026) : chaque import réussi d'un export ADCI (factures, chantiers,
// devis…, ou règlements et relances de la reprise) est noté dans le journal d'audit (action IMPORT). Les tableaux de bord
// Chantiers et Facturation lisent la date du dernier import et les volumes présents, pour signaler les données manquantes.
// Les simulations (?simulation=1) et les imports en échec ne sont pas notés. Rien n'est écrit dans les données ADCI.
import { FRAICHEUR_IMPORT_JOURS_DEFAUT, TYPES_IMPORT_ADCI, type DernierImport, type EtatImportsAdci, type TypeImportAdci } from '@gd/shared/imports-adci'
import { Router, type NextFunction, type Request, type Response } from 'express'
import { logger } from '../../lib/logger.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { Role } from '../../lib/labels.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { z } from 'zod'

const ENTITE = 'import-adci'
/** Réglage : nombre de jours sans import au-delà duquel les tableaux de bord le signalent */
export const CLE_FRAICHEUR = 'imports.fraicheurJours'
const fraicheurSchema = z.number().int().min(1).max(365)

async function fraicheurJours() {
  const r = await prisma.reglage.findUnique({ where: { cle: CLE_FRAICHEUR } })
  const lu = fraicheurSchema.safeParse(r?.valeur)
  return lu.success ? lu.data : FRAICHEUR_IMPORT_JOURS_DEFAUT
}
const ACTION = 'IMPORT'

/** POST /api/<module>/import et POST /api/reprise/<type> → type d'import suivi */
export function typeImport(req: Pick<Request, 'method' | 'originalUrl'>): TypeImportAdci | null {
  if (req.method !== 'POST') return null
  const chemin = req.originalUrl.split('?')[0].replace(/\/+$/, '')
  const m = /^\/api\/(factures|chantiers|devis|interventions|clients|contrats)\/import$/.exec(chemin) ?? /^\/api\/reprise\/(reglements|relances)$/.exec(chemin)
  return (m?.[1] as TypeImportAdci | undefined) ?? null
}

const nombre = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Note l'import dans le journal d'audit */
export async function noterImport(type: TypeImportAdci, userId: string | null, resume: Record<string, unknown>) {
  await prisma.auditLog.create({
    data: { userId, action: ACTION, entite: ENTITE, entiteId: type, changements: { lignes: nombre(resume.total), crees: nombre(resume.crees), misAJour: nombre(resume.misAJour) } },
  })
}

/**
 * Middleware monté sur /api : après un import ADCI réussi (hors simulation), le note dans le journal.
 * Le résumé renvoyé par l'import (total, créés, mis à jour) est gardé avec la date.
 */
export function journalImportsAdci(req: Request, res: Response, next: NextFunction) {
  const type = typeImport(req)
  if (!type || req.query.simulation === '1') return next()
  let resume: Record<string, unknown> = {}
  const json = res.json.bind(res)
  res.json = (corps: unknown) => {
    const data = (corps as { data?: unknown } | null)?.data
    if (data && typeof data === 'object' && !Array.isArray(data)) resume = data as Record<string, unknown>
    return json(corps)
  }
  res.on('finish', () => {
    if (res.statusCode >= 400 || resume.simulation === true) return
    noterImport(type, res.locals.user?.id ?? null, resume).catch((err) => logger.warn({ err, type }, 'Import ADCI non noté dans le journal'))
  })
  next()
}

/** Dernier import de chaque type, volumes présents et délai de fraîcheur */
export async function etatImportsAdci(): Promise<EtatImportsAdci> {
  const [journal, factures, reglements, chantiers, devis, fraicheur] = await Promise.all([
    Promise.all(
      TYPES_IMPORT_ADCI.map((t) =>
        prisma.auditLog.findFirst({ where: { action: ACTION, entite: ENTITE, entiteId: t }, orderBy: { date: 'desc' }, include: { user: { select: { prenom: true, nom: true } } } }),
      ),
    ),
    prisma.facture.count(),
    prisma.reglement.count(),
    prisma.chantier.count(),
    prisma.devis.count(),
    fraicheurJours(),
  ])
  const imports = Object.fromEntries(
    TYPES_IMPORT_ADCI.map((t, i) => {
      const l = journal[i]
      const c = (l?.changements ?? {}) as Record<string, unknown>
      const dernier: DernierImport = {
        le: l?.date.toISOString() ?? null,
        parNom: l?.user ? `${l.user.prenom} ${l.user.nom}`.trim() : null,
        lignes: nombre(c.lignes),
        crees: nombre(c.crees),
        misAJour: nombre(c.misAJour),
      }
      return [t, dernier]
    }),
  ) as Record<TypeImportAdci, DernierImport>
  return { imports, volumes: { factures, reglements, chantiers, devis }, fraicheurJours: fraicheur }
}

export const importsAdciRouter = Router()
importsAdciRouter.use(requireAuth)

/** Lecture : tout utilisateur connecté (bandeau des tableaux de bord). Seuls des dates et des nombres sont renvoyés. */
importsAdciRouter.get('/', async (_req, res) => {
  ok(res, await etatImportsAdci())
})

/** Délai de fraîcheur : réglé par la Direction et l'Admin */
importsAdciRouter.patch('/reglages', requireRole(Role.DIRECTION, Role.ADMIN), validate({ body: z.object({ fraicheurJours: fraicheurSchema }).strict() }), async (_req, res) => {
  const { fraicheurJours: valeur } = res.locals.body as { fraicheurJours: number }
  await prisma.reglage.upsert({ where: { cle: CLE_FRAICHEUR }, create: { cle: CLE_FRAICHEUR, valeur }, update: { valeur } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: CLE_FRAICHEUR, changements: { valeur } } })
  ok(res, await etatImportsAdci())
})
