// Bibliothèque des ouvrages (Référentiels › Ouvrages) : consultation et recherche, pour qui a la page Devis ;
// création et modification avec l'habilitation « Coûts et coefficients ».
// Déboursés, coefficients, prix d'achat et bénéfices valent null sans l'habilitation « Marges » ou « Coûts ».
import {
  calculerOuvrage,
  montantLigne,
  POSTES_OUVRAGE,
  type AideOuvrages,
  type CoefficientsVente,
  type LigneCalcul,
  type ListeOuvrages,
  type OuvrageDetail,
  type OuvrageLigneDetail,
  type OuvrageLigneSaisie,
  type OuvrageResume,
  type OuvrageSaisie,
  type PosteOuvrage,
} from '@gd/shared/ouvrages'
import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { NatureLigneOuvrage, type Ouvrage, type OuvrageLigne, type Prisma, type Utilisateur } from '../../generated/prisma/client.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { voitCouts, voitMarges } from '../../lib/confidentiel.ts'
import { isUniqueViolation } from '../../lib/prisma-errors.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireDroit, requirePage } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { aPlat, colonnesPrix, contientOuvrage } from './ecriture.ts'

export const ouvragesRouter = Router()
ouvragesRouter.use(requireAuth, requirePage('devis'))

const PAR_PAGE = 100
const rechercheSchema = z.object({
  q: z.string().trim().max(100).default(''),
  famille: z.string().trim().max(30).default(''),
  /** 1 : seulement les ouvrages à vérifier */
  verifier: z.enum(['', '1']).default(''),
  page: z.coerce.number().int().min(1).max(1000).default(1),
})

const resume = (o: Ouvrage, prix: boolean): OuvrageResume => ({
  id: o.id,
  code: o.code,
  designation: o.designation,
  unite: o.unite,
  famille: o.famille,
  heures: Number(o.heures),
  debourseSec: prix ? Number(o.debourseSec) : null,
  prixVente: Number(o.prixVente),
  aVerifier: o.aVerifier,
})

/** Recherche : chaque mot doit figurer dans le code, la désignation ou le mot clé ; 100 ouvrages par page, par code */
ouvragesRouter.get('/', validate({ query: rechercheSchema }), async (_req, res) => {
  const { q, famille, verifier, page } = res.locals.query as z.infer<typeof rechercheSchema>
  const prix = voitMarges(res.locals.user) || voitCouts(res.locals.user)
  const mots = q.split(/\s+/).filter(Boolean).slice(0, 6)
  const where: Prisma.OuvrageWhereInput = {
    AND: [
      ...mots.map((m) => ({ OR: [{ code: { contains: m } }, { designation: { contains: m } }, { motCle: { contains: m } }] })),
      ...(famille ? [{ famille: famille === 'sans' ? null : famille }] : []),
      ...(verifier ? [{ aVerifier: { not: null } }] : []),
    ],
  }
  const [total, ouvrages, familles, aVerifier] = await Promise.all([
    prisma.ouvrage.count({ where }),
    prisma.ouvrage.findMany({ where, orderBy: { code: 'asc' }, skip: (page - 1) * PAR_PAGE, take: PAR_PAGE }),
    prisma.ouvrage.groupBy({ by: ['famille'], _count: { _all: true }, orderBy: { famille: 'asc' } }),
    prisma.ouvrage.count({ where: { aVerifier: { not: null } } }),
  ])
  const r: ListeOuvrages = {
    total,
    page,
    parPage: PAR_PAGE,
    familles: familles.map((f) => ({ code: f.famille, nombre: f._count._all })),
    aVerifier,
    ouvrages: ouvrages.map((o) => resume(o, prix)),
  }
  ok(res, r)
})

const NATURES = { [NatureLigneOuvrage.COMPOSANT]: 'composant', [NatureLigneOuvrage.OUVRAGE]: 'ouvrage', [NatureLigneOuvrage.TEXTE]: 'texte' } as const

interface LigneArbre extends LigneCalcul {
  ligne: OuvrageLigne
  lignes: LigneArbre[]
}

/** Lignes enregistrées à plat → arbre des sous-ouvrages */
function arbre(lignes: OuvrageLigne[]): LigneArbre[] {
  const parId = new Map(
    lignes.map((l): [string, LigneArbre] => [
      l.id,
      { ligne: l, nature: NATURES[l.nature], poste: l.poste as PosteOuvrage | null, quantite: Number(l.quantite), prixAchat: Number(l.prixAchat), lignes: [] },
    ]),
  )
  const racines: LigneArbre[] = []
  for (const l of lignes) (l.parentId ? parId.get(l.parentId)!.lignes : racines).push(parId.get(l.id)!)
  return racines
}

const detailLigne = (l: LigneArbre, prix: boolean): OuvrageLigneDetail => ({
  id: l.ligne.id,
  nature: l.nature,
  poste: l.poste,
  reference: l.ligne.reference,
  designation: l.ligne.designation,
  unite: l.ligne.unite,
  quantite: l.quantite,
  prix: !prix ? null : l.nature === 'ouvrage' ? montantLigne({ ...l, quantite: 1 }) : l.prixAchat,
  montant: prix ? montantLigne(l) : null,
  lignes: l.lignes.map((x) => detailLigne(x, prix)),
})

const coefficientsDe = (o: Pick<Ouvrage, `coef${PosteOuvrage}` | 'coefFraisGeneraux' | 'coefBenefices'>): CoefficientsVente => ({
  coefs: { MO: Number(o.coefMO), FRE: Number(o.coefFRE), ENG: Number(o.coefENG), LOC: Number(o.coefLOC), INT: Number(o.coefINT), ST: Number(o.coefST), AF: Number(o.coefAF) },
  coefFraisGeneraux: Number(o.coefFraisGeneraux),
  coefBenefices: Number(o.coefBenefices),
})

/** Aide à la saisie : ressources déjà utilisées dans la bibliothèque, coefficients les plus courants */
ouvragesRouter.get('/aide', requireDroit('couts'), async (_req, res) => {
  const [ressources, coefs] = await Promise.all([
    prisma.ouvrageLigne.groupBy({
      by: ['poste', 'reference', 'designation', 'unite', 'prixAchat'],
      where: { nature: NatureLigneOuvrage.COMPOSANT, poste: { notIn: ['FRE'] } },
      _count: { _all: true },
      orderBy: { _count: { designation: 'desc' } },
      take: 200,
    }),
    prisma.ouvrage.groupBy({
      by: ['coefMO', 'coefFRE', 'coefENG', 'coefLOC', 'coefINT', 'coefST', 'coefAF', 'coefFraisGeneraux', 'coefBenefices'],
      _count: { _all: true },
      orderBy: { _count: { code: 'desc' } },
      take: 1,
    }),
  ])
  const r: AideOuvrages = {
    ressources: ressources.map((l) => ({ poste: l.poste as PosteOuvrage, reference: l.reference, designation: l.designation, unite: l.unite, prixAchat: Number(l.prixAchat) })),
    coefficients: coefs[0] ? coefficientsDe(coefs[0]) : { coefs: { MO: 1, FRE: 1, ENG: 1, LOC: 1, INT: 1, ST: 1, AF: 1 }, coefFraisGeneraux: 1, coefBenefices: 1 },
  }
  ok(res, r)
})

export async function lireDetail(id: string, u: Utilisateur | undefined): Promise<OuvrageDetail> {
  const o = await prisma.ouvrage.findUnique({ where: { id }, include: { lignes: { orderBy: { ordre: 'asc' } } } })
  if (!o) throw new NotFoundError('Ouvrage introuvable')
  const prix = voitMarges(u) || voitCouts(u)
  const lignes = arbre(o.lignes)
  const coefficients = coefficientsDe(o)
  return {
    ...resume(o, prix),
    motCle: o.motCle,
    descriptif: o.descriptif,
    lignes: lignes.map((l) => detailLigne(l, prix)),
    coefficients: prix ? coefficients : null,
    calcul: prix ? calculerOuvrage(lignes, coefficients) : null,
    modification: o.modifieLe ? { le: o.modifieLe.toISOString(), par: o.modifiePar } : null,
    majLe: o.updatedAt.toISOString(),
  }
}

ouvragesRouter.get('/:id', async (req, res) => {
  ok(res, await lireDetail(String(req.params.id), res.locals.user))
})

// ─── Création et modification ────────────────────────────────

const PROFONDEUR_MAX = 5
const LIGNES_MAX = 500
const texteOuNull = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `${max} caractères au plus`)
    .nullable()
    .transform((v) => v || null)
/** Quatre décimales, comme en base */
const quantite = z
  .number({ error: 'Nombre attendu' })
  .min(0, 'Ne peut pas être négatif')
  .max(1e8, 'Trop grand')
  .transform((n) => Math.round(n * 1e4) / 1e4)
const coef = z
  .number({ error: 'Coefficient attendu' })
  .min(0.1, 'Coefficient trop petit')
  .max(100, 'Coefficient trop grand')
  .transform((n) => Math.round(n * 1e4) / 1e4)
const POSTES = POSTES_OUVRAGE.map((p) => p.cle) as [PosteOuvrage, ...PosteOuvrage[]]

const ligneSchema: z.ZodType<OuvrageLigneSaisie> = z.lazy(() =>
  z
    .object({
      nature: z.enum(['composant', 'ouvrage', 'texte']),
      poste: z.enum(POSTES).nullable(),
      reference: texteOuNull(50),
      designation: z.string().trim().max(300, '300 caractères au plus'),
      unite: texteOuNull(20),
      quantite,
      prixAchat: quantite,
      lignes: z.array(ligneSchema).max(LIGNES_MAX),
    })
    .superRefine((l, ctx) => {
      if (l.nature === 'composant' && !l.poste) ctx.addIssue({ code: 'custom', path: ['poste'], message: 'Type à choisir' })
      if (l.nature !== 'texte' && !l.designation) ctx.addIssue({ code: 'custom', path: ['designation'], message: 'Désignation à renseigner' })
    })
    // Seul un sous-ouvrage a un détail, seul un composant a un poste et un prix
    .transform((l) => ({
      ...l,
      poste: l.nature === 'composant' ? l.poste : null,
      quantite: l.nature === 'texte' ? 0 : l.quantite,
      prixAchat: l.nature === 'composant' ? l.prixAchat : 0,
      lignes: l.nature === 'ouvrage' ? l.lignes : [],
    })),
)

const saisieSchema = z.object({
  code: z.string().trim().min(1, 'À renseigner').max(50, '50 caractères au plus'),
  designation: z.string().trim().min(1, 'À renseigner').max(300, '300 caractères au plus'),
  unite: texteOuNull(20),
  famille: texteOuNull(30),
  motCle: texteOuNull(200),
  descriptif: z.string().trim().max(15_000, '15 000 caractères au plus'),
  coefs: z.object({ MO: coef, FRE: coef, ENG: coef, LOC: coef, INT: coef, ST: coef, AF: coef }),
  coefFraisGeneraux: coef,
  coefBenefices: coef,
  lignes: z.array(ligneSchema).max(LIGNES_MAX, `${LIGNES_MAX} lignes au plus`),
  verifie: z.boolean().optional(),
  majLe: z.iso.datetime().optional(),
})

const profondeur = (ls: OuvrageLigneSaisie[]): number => (ls.length ? 1 + Math.max(...ls.map((l) => profondeur(l.lignes))) : 0)
const compter = (ls: OuvrageLigneSaisie[]): number => ls.reduce((n, l) => n + 1 + compter(l.lignes), 0)

/** Colonnes à enregistrer ; refuse un ouvrage qui se contient lui-même, directement ou par un sous-ouvrage */
function preparer(v: OuvrageSaisie, u: Utilisateur) {
  if (contientOuvrage(v.lignes, v.code)) throw new ValidationError({ champs: { lignes: 'Un ouvrage ne peut pas se contenir lui-même' } }, `L’ouvrage ${v.code} ne peut pas se contenir lui-même : retirez-le du sous-détail`)
  if (profondeur(v.lignes) > PROFONDEUR_MAX) throw new ValidationError(undefined, `Trop de sous-ouvrages imbriqués (${PROFONDEUR_MAX} niveaux au plus)`)
  if (compter(v.lignes) > LIGNES_MAX) throw new ValidationError(undefined, `Sous-détail trop long (${LIGNES_MAX} lignes au plus, sous-ouvrages compris)`)
  const calcul = calculerOuvrage(v.lignes, v)
  if (calcul.prixVente >= 1e12) throw new ValidationError(undefined, 'Prix de vente trop grand : vérifiez les quantités et les prix')
  return {
    code: v.code,
    designation: v.designation,
    unite: v.unite?.toUpperCase() ?? null,
    famille: v.famille?.toUpperCase() ?? null,
    motCle: v.motCle,
    descriptif: v.descriptif,
    ...colonnesPrix(v, calcul),
    modifieLe: new Date(),
    modifiePar: `${u.prenom} ${u.nom}`.trim().slice(0, 191),
  }
}

const codePris = (code: string) => (err: unknown) => {
  throw isUniqueViolation(err) ? new ConflictError(`Le code ${code} est déjà celui d’un autre ouvrage`) : err
}

ouvragesRouter.post('/', requireDroit('couts'), validate({ body: saisieSchema }), async (_req, res) => {
  const v = res.locals.body as OuvrageSaisie
  const u = res.locals.user!
  const id = randomUUID()
  await prisma
    .$transaction([prisma.ouvrage.create({ data: { id, ...preparer(v, u) } }), ...aPlat(id, v.lignes).map((data) => prisma.ouvrageLigne.createMany({ data }))])
    .catch(codePris(v.code))
  ok(res, await lireDetail(id, u), { status: 201 })
})

ouvragesRouter.put('/:id', requireDroit('couts'), validate({ body: saisieSchema.required({ majLe: true }) }), async (req, res) => {
  const v = res.locals.body as OuvrageSaisie & { majLe: string }
  const u = res.locals.user!
  const id = String(req.params.id)
  const data = { ...preparer(v, u), ...(v.verifie && { aVerifier: null }) }
  await prisma
    .$transaction(async (tx) => {
      const { count } = await tx.ouvrage.updateMany({ where: { id, updatedAt: new Date(v.majLe) }, data })
      if (!count) {
        if (!(await tx.ouvrage.count({ where: { id } }))) throw new NotFoundError('Ouvrage introuvable')
        throw new ConflictError('Cet ouvrage a été modifié entre-temps : rouvrez la fiche avant de le modifier')
      }
      await tx.ouvrageLigne.deleteMany({ where: { ouvrageId: id } })
      for (const lignes of aPlat(id, v.lignes)) await tx.ouvrageLigne.createMany({ data: lignes })
    })
    .catch(codePris(v.code))
  ok(res, await lireDetail(id, u))
})
