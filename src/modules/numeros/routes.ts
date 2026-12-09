// Numéros déjà pris, toutes personnes confondues : le front propose le prochain numéro d'une série (CHT26-…, FGD26-…)
// même quand la personne ne voit qu'une partie des dossiers (chargé d'affaires). Rien d'autre que les numéros.
import { Router } from 'express'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth } from '../../middleware/auth.ts'

export const numerosRouter = Router()
numerosRouter.use(requireAuth)

numerosRouter.get('/', async (_req, res) => {
  const numero = { select: { numero: true } } as const
  const [devis, interventions, chantiers, factures] = await Promise.all([
    prisma.devis.findMany(numero),
    prisma.intervention.findMany(numero),
    prisma.chantier.findMany(numero),
    prisma.facture.findMany(numero),
  ])
  const n = (l: { numero: string }[]) => l.map((x) => x.numero)
  ok(res, { devis: n(devis), interventions: n(interventions), chantiers: n(chantiers), factures: n(factures) })
})
