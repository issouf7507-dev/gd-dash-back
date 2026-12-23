// Bibliothèque des articles (reprise de l'ADCI, Paramètres › Reprise des données) : consultation et recherche.
// Prix d'achat et PAMP sont des coûts : réservés aux personnes qui achètent (consultations et commandes fournisseurs).
import { ACHETEURS } from '@gd/shared/consultations'
import type { ArticleLigne, ListeArticles } from '@gd/shared/articles'
import { Router } from 'express'
import { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client.ts'
import { ForbiddenError } from '../../lib/app-error.ts'
import { roleLabel } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'

export const articlesRouter = Router()
articlesRouter.use(requireAuth, (_req, res, next) => {
  if (!(ACHETEURS as readonly string[]).includes(roleLabel(res.locals.user!.role))) throw new ForbiddenError('Réservé aux personnes qui passent les achats')
  next()
})

const PAR_PAGE = 100
const rechercheSchema = z.object({
  q: z.string().trim().max(100).default(''),
  regroupement: z.string().trim().max(20).default(''),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  /** Suggestions de saisie : moins de résultats, sans le décompte des regroupements */
  limite: z.coerce.number().int().min(1).max(PAR_PAGE).default(PAR_PAGE),
})

/** Recherche : chaque mot doit figurer dans le code ou la désignation ; 100 articles par page, par code */
articlesRouter.get('/', validate({ query: rechercheSchema }), async (_req, res) => {
  const { q, regroupement, page, limite } = res.locals.query as z.infer<typeof rechercheSchema>
  const mots = q.split(/\s+/).filter(Boolean).slice(0, 6)
  const where: Prisma.ArticleWhereInput = {
    AND: [...mots.map((m) => ({ OR: [{ code: { contains: m } }, { designation: { contains: m } }] })), ...(regroupement ? [{ regroupement: regroupement === 'sans' ? null : regroupement }] : [])],
  }
  const [total, articles, groupes] = await Promise.all([
    prisma.article.count({ where }),
    prisma.article.findMany({ where, orderBy: limite < PAR_PAGE ? [{ designation: 'asc' }] : { code: 'asc' }, skip: (page - 1) * limite, take: limite }),
    limite < PAR_PAGE ? Promise.resolve([]) : prisma.article.groupBy({ by: ['regroupement'], _count: { _all: true }, orderBy: { regroupement: 'asc' } }),
  ])
  const r: ListeArticles = {
    total,
    page,
    parPage: limite,
    regroupements: groupes.map((g) => ({ code: g.regroupement, nombre: g._count._all })),
    articles: articles.map(
      (a): ArticleLigne => ({
        id: a.id,
        code: a.code,
        designation: a.designation,
        unite: a.unite,
        prixAchat: Number(a.prixAchat),
        pamp: Number(a.pamp),
        stock: Number(a.stock),
        regroupement: a.regroupement,
        majLe: a.updatedAt.toISOString(),
      }),
    ),
  }
  ok(res, r)
})
