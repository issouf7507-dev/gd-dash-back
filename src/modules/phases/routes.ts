// Bibliothèque des phases : reprises de l'ADCI (Paramètres › Reprise des données) ou enregistrées depuis un devis.
import { normaliser } from '@gd/shared/arbre-devis'
import { NIVEAU_MAX, type LigneDevisSaisie } from '@gd/shared/devis-chiffrage'
import { TAUX_TVA } from '@gd/shared/lignes-facture'
import type { LignePhase, PhaseResume, PhaseSaisie } from '@gd/shared/phases'
import type { ResultatImport } from '@gd/shared/types'
import { Router } from 'express'
import { z } from 'zod'
import type { Prisma, PhaseModele } from '../../generated/prisma/client.ts'
import { ForbiddenError, NotFoundError } from '../../lib/app-error.ts'
import { parPaquets } from '../../lib/import-referentiel.ts'
import { Role } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { completerOuvrages, lireModele, verrouDe } from '../devis/chiffrage.ts'
import { lirePhases } from './lecture.ts'

export const phasesRouter = Router()
// Les phases servent à chiffrer : mêmes droits que la modification d'un chiffrage
phasesRouter.use(requireAuth, requirePage('devis'), (_req, res, next) => {
  const verrou = verrouDe(res.locals.user!)
  next(verrou ? new ForbiddenError(verrou) : undefined)
})

const lignesDe = (p: Pick<PhaseModele, 'lignes'>) => p.lignes as unknown as LignePhase[]

phasesRouter.get('/', async (_req, res) => {
  const [phases, ouvrages] = await Promise.all([prisma.phaseModele.findMany({ orderBy: { code: 'asc' } }), prisma.ouvrage.findMany({ select: { code: true, debourseSec: true, prixVente: true } })])
  const prix = new Map(ouvrages.map((o) => [o.code.toUpperCase(), Number(o.debourseSec)]))
  const ventes = new Map(ouvrages.map((o) => [o.code.toUpperCase(), Number(o.prixVente)]))
  ok(
    res,
    phases.map((p): PhaseResume => {
      const lignes = lignesDe(p).filter((l) => l.type === 'ligne')
      const debourse = lignes.reduce((s, l) => s + l.quantite * (prix.get(l.reference?.toUpperCase() ?? '') ?? l.debourse ?? 0), 0)
      const vente = lignes.reduce((s, l) => s + l.quantite * (l.prixForce ?? ventes.get(l.reference?.toUpperCase() ?? '') ?? 0), 0)
      const forfait = lignesDe(p).length === 1 && !lignes[0]?.reference && lignes[0]?.prixForce != null
      return {
        id: p.id,
        code: p.code,
        designation: p.designation,
        famille: p.famille,
        nbLignes: lignes.length,
        debourse: Math.round(debourse * 100) / 100,
        prixVente: Math.round(vente * 100) / 100,
        forfait,
        sansTexte: p.sansTexte,
      }
    }),
  )
})

const idParams = z.object({ id: z.string().min(1) })

/** La phase et son contenu, avec les textes et prix du jour, prêts à être ajoutés au devis */
phasesRouter.get('/:id/lignes', validate({ params: idParams }), async (_req, res) => {
  const p = await prisma.phaseModele.findUnique({ where: { id: res.locals.params.id as string } })
  if (!p) throw new NotFoundError('Phase introuvable')
  const { tauxTVA } = await lireModele()
  const base = { sautPage: false, heures: 0, debourse: 0, detail: null }
  const lignes: LigneDevisSaisie[] = [
    { ...base, type: 'titre', niveau: 1, reference: null, descriptif: p.designation, unite: null, quantite: 0, prixForce: null, tauxTVA },
    ...lignesDe(p).map((l) => ({ ...base, ...l, niveau: Math.min(NIVEAU_MAX, l.niveau + 1), tauxTVA: l.tauxTVA ?? tauxTVA })),
  ]
  const { lignes: completes } = await completerOuvrages(lignes, res.locals.user!)
  // Ouvrage retiré ou renommé depuis : la ligne reste visible, à remplacer
  ok(res, normaliser(completes.map((l) => (l.descriptif ? l : { ...l, descriptif: `Ouvrage ${l.reference ?? ''} absent de la bibliothèque` }))))
})

const texteOuNull = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `${max} caractères au plus`)
    .nullable()
    .transform((v) => v || null)
const saisieSchema = z.object({
  designation: z.string().trim().min(1, 'À renseigner').max(300, '300 caractères au plus'),
  famille: texteOuNull(60),
  lignes: z
    .array(
      z.object({
        type: z.enum(['titre', 'sousTitre', 'ligne', 'note']),
        niveau: z.number().int().min(1).max(NIVEAU_MAX),
        reference: texteOuNull(50),
        descriptif: z.string().trim().max(5000, '5 000 caractères au plus'),
        unite: texteOuNull(20),
        quantite: z.number().min(0).max(1e6),
        prixForce: z.number().min(0).max(1e7).nullable(),
        tauxTVA: z
          .number()
          .refine((t) => (TAUX_TVA as readonly number[]).includes(t), 'Taux de TVA inconnu')
          .nullable(),
      }),
    )
    .max(500, '500 lignes au plus'),
})

/** Phase d'un devis gardée pour les suivants ; son code est donné par GKF */
phasesRouter.post('/', validate({ body: saisieSchema }), async (_req, res) => {
  const v = res.locals.body as PhaseSaisie
  const u = res.locals.user!
  const codes = (await prisma.phaseModele.findMany({ where: { code: { startsWith: 'GKF' } }, select: { code: true } })).map((p) => Number(p.code.slice(3)) || 0)
  const code = `GKF${String(Math.max(0, ...codes) + 1).padStart(4, '0')}`
  await prisma.phaseModele.create({
    data: { code, designation: v.designation, famille: v.famille, lignes: v.lignes as unknown as Prisma.InputJsonValue, modifieLe: new Date(), modifiePar: `${u.prenom} ${u.nom}`.trim().slice(0, 191) },
  })
  ok(res, { code }, { status: 201 })
})

phasesRouter.delete('/:id', requireRole(Role.DIRECTION, Role.ADMIN), validate({ params: idParams }), async (_req, res) => {
  const p = await prisma.phaseModele.findUnique({ where: { id: res.locals.params.id as string } })
  if (!p) throw new NotFoundError('Phase introuvable')
  await prisma.phaseModele.delete({ where: { id: p.id } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'DELETE', entite: 'phase', entiteId: p.id, changements: { code: p.code, designation: p.designation } } })
  ok(res, { code: p.code })
})

/** Reprise : une phase absente est ajoutée, une phase changée dans le fichier est reprise en entier ; aucune n'est supprimée */
export async function importerPhases(fichier: Buffer, simulation: boolean): Promise<ResultatImport> {
  const { phases, erreurs } = lirePhases(fichier)
  const [existantes, ouvrages] = await Promise.all([prisma.phaseModele.findMany(), prisma.ouvrage.findMany({ select: { code: true } })])
  const parCode = new Map(existantes.map((p) => [p.code.toUpperCase(), p]))
  const connus = new Set(ouvrages.map((o) => o.code.toUpperCase()))
  const contenu = (l: LignePhase[]) => JSON.stringify(l.map((x) => [x.type, x.niveau, x.reference, x.descriptif, x.quantite, x.prixForce, x.debourse ?? null]))
  /** Phase reprise de la liste (une ligne au forfait) : la liste peut la remettre à jour, pas une phase détaillée */
  const auForfait = (e: PhaseModele) => {
    const ls = lignesDe(e)
    return ls.length === 1 && ls[0].type === 'ligne' && !ls[0].reference && ls[0].prixForce !== null
  }
  const creations = phases.filter((p) => !parCode.has(p.code.toUpperCase()))
  const detaillees = phases.filter((p) => {
    const e = parCode.get(p.code.toUpperCase())
    return p.forfait && e && !auForfait(e)
  })
  const misesAJour = phases.filter((p) => {
    const e = parCode.get(p.code.toUpperCase())
    return e && !detaillees.includes(p) && (e.designation !== p.designation || e.famille !== p.famille || e.sansTexte !== p.sansTexte || contenu(lignesDe(e)) !== contenu(p.lignes))
  })
  const fiche = (p: (typeof phases)[number]) => ({ designation: p.designation, famille: p.famille, sansTexte: p.sansTexte, lignes: p.lignes as unknown as Prisma.InputJsonValue })
  if (!simulation) {
    await parPaquets(creations, 200, (paquet) => prisma.phaseModele.createMany({ data: paquet.map((p) => ({ code: p.code, ...fiche(p) })) }))
    await parPaquets(misesAJour, 100, (paquet) => prisma.$transaction(paquet.map((p) => prisma.phaseModele.update({ where: { id: parCode.get(p.code.toUpperCase())!.id }, data: fiche(p) }))))
  }
  const absents = [...new Set(phases.flatMap((p) => p.lignes.flatMap((l) => (l.reference && !connus.has(l.reference.toUpperCase()) ? [l.reference] : []))))]
  const vides = phases.filter((p) => !p.lignes.length).length
  const incompletes = phases.filter((p) => p.sansTexte).length
  const forfaits = phases.filter((p) => p.forfait).length
  const euros = (n: number | null | undefined) => `${(n ?? 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
  return {
    simulation,
    total: phases.length + erreurs.length,
    crees: creations.length,
    misAJour: misesAJour.length,
    inchanges: phases.length - creations.length - misesAJour.length,
    ignores: erreurs.length,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes: [
      absents.length && `${absents.length} ouvrage(s) cité(s) mais absent(s) de la bibliothèque GKF : ${absents.slice(0, 15).join(', ')}${absents.length > 15 ? '…' : ''}. Reprenez d’abord les ouvrages.`,
      incompletes && `${incompletes} phase(s) à compléter : des lignes n’ont ni texte ni référence dans l’ADCI, elles ne peuvent pas être reprises.`,
      vides && !forfaits && `${vides} phase(s) sans ouvrage : seul le titre est repris.`,
      forfaits && `Liste de la bibliothèque : chaque phase est reprise comme une ligne au forfait, à son prix de vente et son déboursé de l’ADCI, sans le détail des ouvrages. Reprendre ensuite la composition des phases remplace ce forfait par le détail.`,
      detaillees.length && `${detaillees.length} phase(s) déjà reprises avec leur détail : gardées telles quelles.`,
      'Une phase déjà présente (même code) qui a changé est reprise en entier. Aucune phase n’est supprimée.',
    ].filter((n): n is string => !!n),
    apercu: [...creations, ...misesAJour, ...phases].slice(0, 8).map((p) => ({ ligne: p.ligne, code: p.code, nom: p.designation, famille: p.famille, ville: p.forfait ? `Forfait ${euros(p.lignes[0]?.prixForce)}` : `${p.lignes.filter((l) => l.type === 'ligne').length} ouvrage(s)` })),
  }
}
