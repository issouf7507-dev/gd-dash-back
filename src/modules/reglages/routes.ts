// Réglages de l'application modifiables par la Direction (et l'Admin). Lecture : tout utilisateur connecté.
// relances.envoiBloque : tant qu'il vaut true, aucune relance de facture ne part de GKF (historique ADCI à reprendre).
import { Router } from 'express'
import { z } from 'zod'
import { Role } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'

export const REGLAGES = {
  'relances.envoiBloque': { schema: z.boolean(), defaut: true },
} as const
export type CleReglage = keyof typeof REGLAGES
type Valeur<K extends CleReglage> = z.infer<(typeof REGLAGES)[K]['schema']>

export async function reglage<K extends CleReglage>(cle: K): Promise<Valeur<K>> {
  const r = await prisma.reglage.findUnique({ where: { cle } })
  const lu = REGLAGES[cle].schema.safeParse(r?.valeur)
  return (lu.success ? lu.data : REGLAGES[cle].defaut) as Valeur<K>
}

async function tous() {
  const entrees = await Promise.all((Object.keys(REGLAGES) as CleReglage[]).map(async (k) => [k, await reglage(k)] as const))
  return Object.fromEntries(entrees) as { [K in CleReglage]: Valeur<K> }
}

export const reglagesRouter = Router()
reglagesRouter.use(requireAuth)

reglagesRouter.get('/', async (_req, res) => {
  ok(res, await tous())
})

const modification = z.object({ 'relances.envoiBloque': REGLAGES['relances.envoiBloque'].schema.optional() }).strict()

reglagesRouter.patch('/', requireRole(Role.DIRECTION, Role.ADMIN), validate({ body: modification }), async (_req, res) => {
  const v = res.locals.body as z.infer<typeof modification>
  const user = res.locals.user!
  for (const [cle, valeur] of Object.entries(v)) {
    if (valeur === undefined) continue
    await prisma.reglage.upsert({ where: { cle }, create: { cle, valeur }, update: { valeur } })
    await prisma.auditLog.create({ data: { userId: user.id, action: 'UPDATE', entite: 'reglage', entiteId: cle, changements: { valeur } } })
  }
  ok(res, await tous())
})
