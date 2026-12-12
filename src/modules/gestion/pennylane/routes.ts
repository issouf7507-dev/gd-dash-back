// Gestion › Import Pennylane (API /gestion/pennylane) : balance ventilée d'un mois → charges par poste du
// tableau de bord (matériaux, sous-traitance, autres frais, comptes de frais généraux).
// Aperçu avant validation ; un nouvel import du même mois remplace le précédent (montants remplacés et écarts affichés).
import { ajouterMois, moisDe, type Mois } from '@gd/shared/acomptes'
import { exerciceVide, type CompteFraisGeneraux, type ExerciceGestion, type RealiseMois } from '@gd/shared/gestion'
import { createHash } from 'node:crypto'
import express, { Router } from 'express'
import { z } from 'zod'
import { PosteCharge, TypeImportGestion, type Prisma, type Utilisateur } from '../../../generated/prisma/client.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../../lib/app-error.ts'
import { prisma } from '../../../lib/prisma.ts'
import { ok } from '../../../lib/response.ts'
import { validate } from '../../../middleware/validate.ts'
import { ENTETES_PENNYLANE, LIBELLES_CHAMPS, lirePennylane, type LignePennylane } from './lecture.ts'

export const pennylaneRouter = Router()

export type PosteLabel = 'Main-d’œuvre' | 'Matériaux' | 'Sous-traitance' | 'Autres frais' | 'Frais généraux' | 'Hors suivi'
const POSTES: Record<PosteCharge, PosteLabel> = {
  MAIN_OEUVRE: 'Main-d’œuvre',
  MATERIAUX: 'Matériaux',
  SOUS_TRAITANCE: 'Sous-traitance',
  AUTRES_FRAIS: 'Autres frais',
  FRAIS_GENERAUX: 'Frais généraux',
  HORS_SUIVI: 'Hors suivi',
}
const CLE_POSTE = Object.fromEntries(Object.entries(POSTES).map(([k, v]) => [v, k])) as Record<PosteLabel, PosteCharge>
const LIBELLES_POSTES = Object.values(POSTES) as [PosteLabel, ...PosteLabel[]]

const nomDe = (u: Utilisateur) => `${u.prenom} ${u.nom}`.trim().slice(0, 120)
const dateMois = (m: Mois) => new Date(`${m}-01T00:00:00Z`)
const arrondi = (n: number) => Math.round(n * 100) / 100
/** Comptes comparés sans les zéros de fin : « 628800 » = « 628800000 » (classeur) */
const cleCompte = (c: string) => c.replace(/0+$/, '') || c

/* ─── Classement ────────────────────────────────────────── */

type Grille = { compte: string; poste: PosteCharge }[]

/**
 * Poste d'un compte : début de compte le plus long de la grille ; classe 6 non trouvée → à classer ; autres classes → hors suivi.
 * Un compte précis de la grille (ex. 604500000 Holding GKF) vaut aussi écrit avec moins de zéros de fin (6045000) : il
 * l'emporte sur la règle générale (604 → Sous-traitance), sans toucher les autres comptes 6045… (604510000).
 */
export function posteDe(compte: string, grille: Grille): PosteCharge | null {
  let trouve: { compte: string; poste: PosteCharge } | null = null
  const cle = cleCompte(compte)
  for (const g of grille) {
    const correspond = compte.startsWith(g.compte) || (g.compte.length >= 6 && cle === cleCompte(g.compte))
    if (correspond && (!trouve || g.compte.length > trouve.compte.length)) trouve = g
  }
  if (trouve) return trouve.poste
  return compte.startsWith('6') ? null : PosteCharge.HORS_SUIVI
}

/* ─── Plan d'import ─────────────────────────────────────── */

const optionsSchema = z.object({
  mois: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  type: z.enum(['mouvements', 'cumul']).optional(),
  fichier: z.string().max(255).optional(),
  simulation: z.string().optional(),
})

interface LigneClassee extends LignePennylane {
  poste: PosteCharge | null
  doublon: boolean
}

/** Valeurs actuelles d'un mois dans le tableau de bord (ce qui sera remplacé) */
function actuelDuMois(ex: ExerciceGestion | null, i: number) {
  const r: Partial<RealiseMois> = ex?.realise[i] ?? {}
  return {
    'Matériaux': r.materiaux ?? null,
    'Sous-traitance': r.sousTraitance ?? null,
    'Autres frais': r.autresFrais ?? null,
    'Frais généraux': ex ? ex.fraisGeneraux.reduce<number | null>((s, c) => (c.realise[i] == null ? s : (s ?? 0) + c.realise[i]!), null) : null,
  }
}

async function exercice(annee: number): Promise<ExerciceGestion | null> {
  const e = await prisma.exerciceGestion.findUnique({ where: { annee } })
  if (!e) return null
  const base = exerciceVide(annee)
  return { ...base, annee, realise: e.realise as unknown as RealiseMois[], fraisGeneraux: e.fraisGeneraux as unknown as CompteFraisGeneraux[] }
}

async function planifier(buf: Buffer, options: z.infer<typeof optionsSchema>) {
  const lecture = lirePennylane(buf)
  // Mois importé : choisi, sinon le seul mois du fichier
  const mois = options.mois ?? (lecture.moisDisponibles.length === 1 ? lecture.moisDisponibles[0] : null)
  if (!mois)
    throw new ValidationError(
      undefined,
      lecture.moisDisponibles.length ? `Le fichier contient plusieurs mois (${lecture.moisDisponibles.join(', ')}) : choisissez le mois à importer.` : 'Indiquez le mois de la balance.',
    )
  if (lecture.moisDisponibles.length && !lecture.moisDisponibles.includes(mois) && lecture.disposition === 'colonnesMois')
    throw new ValidationError(undefined, `Le mois ${mois} n’est pas dans le fichier (${lecture.moisDisponibles.join(', ')}).`)
  const type = options.type ?? (lecture.cumulDetecte ? 'cumul' : 'mouvements')

  // Lignes du mois (une ligne sans mois appartient au mois choisi)
  let lignes = lecture.lignes.filter((l) => l.mois == null || l.mois === mois)
  const notes: string[] = []

  // Soldes cumulés : charge du mois = cumul du mois − cumul du mois précédent (même fichier, sinon imports validés)
  if (type === 'cumul' && Number(mois.slice(5)) > 1) {
    const precedent = ajouterMois(mois, -1)
    const dansFichier = lecture.lignes.filter((l) => l.mois === precedent)
    const avant = new Map<string, number>()
    if (dansFichier.length) for (const l of dansFichier) avant.set(l.compte, arrondi((avant.get(l.compte) ?? 0) + l.montant))
    else {
      const debutAnnee = dateMois(`${mois.slice(0, 4)}-01`)
      const charges = await prisma.chargePennylane.findMany({
        where: { mois: { gte: debutAnnee, lt: dateMois(mois) }, import: { remplaceLe: null } },
        select: { compte: true, montant: true },
      })
      for (const c of charges) avant.set(c.compte, arrondi((avant.get(c.compte) ?? 0) + Number(c.montant)))
      if (!charges.length) notes.push('Soldes cumulés sans mois précédent importé : les montants sont pris tels quels.')
    }
    // Chaque compte une fois : le cumul précédent est retiré de la première ligne du compte
    const retire = new Set<string>()
    lignes = lignes.map((l) => {
      if (retire.has(l.compte) || !avant.has(l.compte)) return l
      retire.add(l.compte)
      return { ...l, montant: arrondi(l.montant - avant.get(l.compte)!) }
    })
    notes.push(`Soldes cumulés : charges du mois = cumul à fin ${mois} − cumul à fin ${precedent}.`)
  }

  const grille = await prisma.classementCompte.findMany({ select: { compte: true, poste: true } })
  const vues = new Set<string>()
  const classees: LigneClassee[] = lignes.map((l) => {
    const k = JSON.stringify([l.compte, l.libelle, l.tiers, l.axes, l.montant])
    const doublon = vues.has(k)
    vues.add(k)
    return { ...l, poste: posteDe(l.compte, grille), doublon }
  })
  const comptees = classees.filter((l) => !l.doublon)

  // Totaux par poste (lignes classées) et comptes à classer
  const totaux = Object.fromEntries(LIBELLES_POSTES.map((p) => [p, 0])) as Record<PosteLabel, number>
  const aClasser = new Map<string, { compte: string; libelle: string; montant: number; lignes: number }>()
  for (const l of comptees) {
    if (l.poste) totaux[POSTES[l.poste]] = arrondi(totaux[POSTES[l.poste]] + l.montant)
    else {
      const a = aClasser.get(l.compte) ?? { compte: l.compte, libelle: l.libelle, montant: 0, lignes: 0 }
      a.montant = arrondi(a.montant + l.montant)
      a.lignes++
      aClasser.set(l.compte, a)
    }
  }

  // Import précédent du même mois : montants remplacés compte par compte
  const precedent = await prisma.importGestion.findFirst({
    where: { type: TypeImportGestion.PENNYLANE, periode: dateMois(mois), remplaceLe: null },
    include: { charges: { select: { compte: true, libelle: true, montant: true, poste: true } } },
    orderBy: { le: 'desc' },
  })
  const parCompte = new Map<string, { compte: string; libelle: string; poste: PosteLabel | null; precedent: number; nouveau: number }>()
  for (const c of precedent?.charges ?? []) {
    const x = parCompte.get(c.compte) ?? { compte: c.compte, libelle: c.libelle, poste: POSTES[c.poste], precedent: 0, nouveau: 0 }
    x.precedent = arrondi(x.precedent + Number(c.montant))
    parCompte.set(c.compte, x)
  }
  for (const l of comptees) {
    const x = parCompte.get(l.compte) ?? { compte: l.compte, libelle: l.libelle, poste: l.poste ? POSTES[l.poste] : null, precedent: 0, nouveau: 0 }
    x.nouveau = arrondi(x.nouveau + l.montant)
    x.poste = l.poste ? POSTES[l.poste] : null
    parCompte.set(l.compte, x)
  }
  const comparaison = [...parCompte.values()].map((x) => ({ ...x, ecart: arrondi(x.nouveau - x.precedent) })).sort((a, b) => a.compte.localeCompare(b.compte))

  // Ce qui sera remplacé dans le tableau de bord
  const annee = Number(mois.slice(0, 4))
  const i = Number(mois.slice(5)) - 1
  const ex = await exercice(annee)
  const actuel = actuelDuMois(ex, i)
  const postesSuivis = ['Matériaux', 'Sous-traitance', 'Autres frais', 'Frais généraux'] as const
  // Frais généraux : les comptes saisis à la main (ni dans le fichier ni dans l'import précédent) sont gardés
  const fgFichier = new Set(comptees.filter((l) => l.poste === PosteCharge.FRAIS_GENERAUX).map((l) => cleCompte(l.compte)))
  const fgPrecedent = new Set((precedent?.charges ?? []).filter((c) => c.poste === PosteCharge.FRAIS_GENERAUX).map((c) => cleCompte(c.compte)))
  const fgConserves = arrondi(
    (ex?.fraisGeneraux ?? []).reduce((s, c) => (fgFichier.has(cleCompte(c.compte)) || fgPrecedent.has(cleCompte(c.compte)) ? s : s + (c.realise[i] ?? 0)), 0),
  )
  const nouveaux = { ...totaux, 'Frais généraux': arrondi(totaux['Frais généraux'] + fgConserves) }
  const remplacements = postesSuivis.map((p) => ({ poste: p, actuel: actuel[p], nouveau: nouveaux[p], ecart: arrondi(nouveaux[p] - (actuel[p] ?? 0)) }))
  if (fgConserves) notes.push(`Frais généraux : ${fgConserves.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })} de comptes saisis hors import sont conservés.`)

  return { lecture, mois, type, classees, comptees, totaux, aClasser: [...aClasser.values()], precedent, comparaison, remplacements, ex, i, notes }
}

/* ─── Routes ────────────────────────────────────────────── */

/** Liste des champs acceptés (en-têtes reconnus) et des postes */
pennylaneRouter.get('/champs', (_req, res) => {
  ok(res, {
    champs: (Object.keys(ENTETES_PENNYLANE) as (keyof typeof ENTETES_PENNYLANE)[]).map((c) => ({ champ: c, libelle: LIBELLES_CHAMPS[c], entetes: ENTETES_PENNYLANE[c] })),
    postes: LIBELLES_POSTES,
  })
})

pennylaneRouter.get('/imports', async (_req, res) => {
  const imports = await prisma.importGestion.findMany({ where: { type: TypeImportGestion.PENNYLANE }, orderBy: [{ periode: 'desc' }, { le: 'desc' }], take: 100 })
  ok(
    res,
    imports.map((i) => ({
      id: i.id,
      fichier: i.fichier,
      mois: i.periode ? moisDe(i.periode) : null,
      lignes: i.lignes,
      resume: i.resume,
      le: i.le.toISOString(),
      par: i.parNom,
      remplaceLe: i.remplaceLe?.toISOString() ?? null,
    })),
  )
})

pennylaneRouter.get('/classement', async (_req, res) => {
  const grille = await prisma.classementCompte.findMany({ orderBy: { compte: 'asc' } })
  ok(res, grille.map((g) => ({ compte: g.compte, poste: POSTES[g.poste], libelle: g.libelle })))
})

const classementSchema = z.object({
  lignes: z
    .array(z.object({ compte: z.string().trim().regex(/^\d[0-9A-Z]*$/, 'Numéro de compte invalide').max(20), poste: z.enum(LIBELLES_POSTES), libelle: z.string().trim().max(255).nullish() }))
    .min(1)
    .max(1000),
})
pennylaneRouter.put('/classement', validate({ body: classementSchema }), async (_req, res) => {
  const { lignes } = res.locals.body as z.infer<typeof classementSchema>
  await prisma.$transaction(
    lignes.map((l) =>
      prisma.classementCompte.upsert({
        where: { compte: l.compte },
        create: { compte: l.compte, poste: CLE_POSTE[l.poste], libelle: l.libelle ?? null },
        update: { poste: CLE_POSTE[l.poste], ...(l.libelle !== undefined && { libelle: l.libelle }) },
      }),
    ),
  )
  ok(res, { enregistres: lignes.length })
})

pennylaneRouter.delete('/classement/:compte', validate({ params: z.object({ compte: z.string().min(1).max(20) }) }), async (_req, res) => {
  const { count } = await prisma.classementCompte.deleteMany({ where: { compte: res.locals.params.compte } })
  if (!count) throw new NotFoundError('Compte absent de la grille')
  ok(res, { compte: res.locals.params.compte })
})

/**
 * Import d'une balance (fichier brut). ?mois=AAAA-MM, ?type=mouvements|cumul, ?simulation=1 : aperçu.
 * Validation refusée tant qu'un compte de charges n'est pas classé. Le même fichier déjà validé pour ce mois n'est pas réintégré.
 */
pennylaneRouter.post('/import', express.raw({ type: () => true, limit: '25mb' }), validate({ query: optionsSchema }), async (req, res) => {
  const options = res.locals.query as z.infer<typeof optionsSchema>
  const simulation = options.simulation === '1'
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  if (!buf.length) throw new ValidationError(undefined, 'Fichier vide')
  const empreinte = createHash('sha256').update(buf).digest('hex')
  const p = await planifier(buf, options)
  const fichier = (decodeURIComponent(req.get('x-nom-fichier') ?? '') || options.fichier || 'balance-pennylane.xlsx').slice(0, 255)
  const memeFichier = p.precedent?.empreinte === empreinte && (p.precedent.resume as { type?: string }).type === p.type

  const resume = {
    type: p.type,
    disposition: p.lecture.disposition,
    feuille: p.lecture.feuille,
    lignes: p.comptees.length,
    totaux: p.totaux,
    /** Charges suivies (hors produits, bilan et comptes hors suivi) */
    total: arrondi(p.comptees.filter((l) => l.poste && l.poste !== PosteCharge.HORS_SUIVI).reduce((s, l) => s + l.montant, 0)),
    avoirs: p.comptees.filter((l) => l.montant < 0).length,
  }

  let importId: string | null = null
  if (!simulation) {
    if (p.aClasser.length) throw new ConflictError(`${p.aClasser.length} compte${p.aClasser.length > 1 ? 's' : ''} de charges à classer avant validation`)
    if (memeFichier) throw new ConflictError('Ce fichier est déjà intégré pour ce mois : rien à remplacer')
    if (!p.ex) throw new NotFoundError(`Aucun tableau de bord ${p.mois.slice(0, 4)} : créez l’année dans Gestion › Tableau de bord avant d’importer`)
    const user = res.locals.user!
    importId = await prisma.$transaction(
      async (tx) => {
        const ancien = p.precedent
        if (ancien) await tx.importGestion.update({ where: { id: ancien.id }, data: { remplaceLe: new Date() } })
        const imp = await tx.importGestion.create({
          data: {
            type: TypeImportGestion.PENNYLANE,
            fichier,
            empreinte,
            periode: dateMois(p.mois),
            lignes: p.comptees.length,
            resume: resume as unknown as Prisma.InputJsonValue,
            parNom: nomDe(user),
            charges: {
              create: p.comptees.map((l) => ({
                mois: dateMois(p.mois),
                compte: l.compte,
                libelle: l.libelle.slice(0, 255),
                tiers: l.tiers,
                axes: l.axes,
                montant: l.montant,
                poste: l.poste!,
                ligne: l.ligne,
              })),
            },
          },
        })

        // Report dans le tableau de bord : réalisé du mois (matériaux, sous-traitance, autres frais) et comptes de frais généraux.
        // La main-d'œuvre vient des salaires : elle est gardée dans l'import, pas reportée.
        const e = await tx.exerciceGestion.findUniqueOrThrow({ where: { annee: Number(p.mois.slice(0, 4)) } })
        const realise = e.realise as unknown as RealiseMois[]
        realise[p.i] = { ...realise[p.i], materiaux: p.totaux['Matériaux'], sousTraitance: p.totaux['Sous-traitance'], autresFrais: p.totaux['Autres frais'] }
        const fg = e.fraisGeneraux as unknown as CompteFraisGeneraux[]
        const montantsFg = new Map<string, { compte: string; libelle: string; montant: number }>()
        for (const l of p.comptees.filter((x) => x.poste === PosteCharge.FRAIS_GENERAUX)) {
          const k = cleCompte(l.compte)
          const x = montantsFg.get(k) ?? { compte: l.compte, libelle: l.libelle, montant: 0 }
          x.montant = arrondi(x.montant + l.montant)
          montantsFg.set(k, x)
        }
        // Comptes du précédent import absents du nouveau : leur montant du mois est retiré
        const anciensFg = new Set((ancien?.charges ?? []).filter((c) => c.poste === PosteCharge.FRAIS_GENERAUX).map((c) => cleCompte(c.compte)))
        for (const c of fg) {
          const k = cleCompte(c.compte)
          const nouveau = montantsFg.get(k)
          if (nouveau) {
            c.realise[p.i] = nouveau.montant
            montantsFg.delete(k)
          } else if (anciensFg.has(k)) c.realise[p.i] = null
        }
        for (const x of montantsFg.values()) {
          const realiseCompte: (number | null)[] = Array.from({ length: 12 }, () => null)
          realiseCompte[p.i] = x.montant
          fg.push({ compte: x.compte, libelle: x.libelle.slice(0, 120), prevu: Array.from({ length: 12 }, () => 0), realise: realiseCompte })
        }
        await tx.exerciceGestion.update({
          where: { id: e.id },
          data: { realise: realise as unknown as Prisma.InputJsonValue, fraisGeneraux: fg as unknown as Prisma.InputJsonValue, modifieParId: user.id },
        })
        return imp.id
      },
      { timeout: 60_000 },
    )
  }

  ok(res, {
    simulation,
    importId,
    fichier,
    mois: p.mois,
    moisDisponibles: p.lecture.moisDisponibles,
    cumulDetecte: p.lecture.cumulDetecte,
    colonnes: p.lecture.colonnes,
    axes: p.lecture.axes,
    ...resume,
    exerciceExiste: !!p.ex,
    dejaIntegre: memeFichier,
    remplace: p.precedent ? { fichier: p.precedent.fichier, le: p.precedent.le.toISOString(), par: p.precedent.parNom } : null,
    doublons: p.classees.filter((l) => l.doublon).map((l) => ({ ligne: l.ligne, compte: l.compte, libelle: l.libelle, montant: l.montant })),
    ignorees: [...new Map(p.lecture.ignorees.map((x) => [x.ligne, x])).values()],
    aClasser: p.aClasser,
    remplacements: p.remplacements,
    comparaison: p.comparaison,
    notes: p.notes,
    apercu: p.comptees.slice(0, 300).map((l) => ({ ligne: l.ligne, compte: l.compte, libelle: l.libelle, tiers: l.tiers, axes: l.axes, montant: l.montant, poste: l.poste ? POSTES[l.poste] : null })),
  })
})
