// Bibliothèque des textes types des devis : reprise de Solutions BTP (Paramètres › Reprise des données), proposée par le
// bouton « Texte » de l'éditeur de devis et listée dans Référentiels › Textes.
import { htmlVersTexte } from '@gd/shared/signatures'
import { TEXTE_LIGNE_MAX, type TexteModele } from '@gd/shared/textes'
import type { ResultatImport } from '@gd/shared/types'
import { Router } from 'express'
import { ValidationError } from '../../lib/app-error.ts'
import { parPaquets } from '../../lib/import-referentiel.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage } from '../../middleware/auth.ts'
import { lireXlsx } from '../../lib/xlsx.ts'
import { cle } from '../chantiers/import.ts'

export const textesRouter = Router()
textesRouter.use(requireAuth, requirePage('devis'))

textesRouter.get('/', async (_req, res) => {
  const t = await prisma.texteModele.findMany({ orderBy: { code: 'asc' }, select: { id: true, code: true, designation: true, contenu: true } })
  ok(res, t satisfies TexteModele[])
})

interface TexteLu {
  ligne: number
  code: string
  designation: string
  contenu: string
}

/** Liste des textes de Solutions BTP (Code, Désignation, Contenu en HTML) */
export function lireTextes(fichier: Buffer) {
  const brut = lireXlsx(fichier)
  const i = brut.slice(0, 10).findIndex((l) => {
    const e = l.cellules.map(cle)
    return e.includes('code') && e.includes('contenu')
  })
  if (i < 0) throw new ValidationError(undefined, 'Colonnes Code et Contenu introuvables')
  const entetes = brut[i].cellules.map(cle)
  const textes = new Map<string, TexteLu>()
  const erreurs: { ligne: number; message: string }[] = []
  for (const { numero, cellules } of brut.slice(i + 1)) {
    const c = (nom: string) => (cellules[entetes.indexOf(nom)] ?? '').trim()
    const code = c('code').slice(0, 50)
    const contenu = htmlVersTexte(c('contenu'))
    // Ligne vide de l'ADCI (« >< ») : rien à reprendre
    if (!code || (!contenu && !c('designation'))) continue
    if (!contenu) {
      erreurs.push({ ligne: numero, message: `Texte ${code} vide` })
      continue
    }
    if (contenu.length > TEXTE_LIGNE_MAX) {
      erreurs.push({ ligne: numero, message: `Texte ${code} trop long (${contenu.length} caractères, ${TEXTE_LIGNE_MAX} au plus)` })
      continue
    }
    if (textes.has(code.toUpperCase())) {
      erreurs.push({ ligne: numero, message: `Texte ${code} en double : le premier est gardé` })
      continue
    }
    const designation = (c('designation').replace(/\s+/g, ' ') || contenu.split('\n')[0]).slice(0, 300)
    textes.set(code.toUpperCase(), { ligne: numero, code, designation, contenu })
  }
  if (!textes.size) throw new ValidationError(undefined, 'Aucun texte dans le fichier')
  return { textes: [...textes.values()], erreurs }
}

/** Reprise : un texte absent est ajouté, un texte changé est remplacé ; aucun n'est supprimé */
export async function importerTextes(fichier: Buffer, simulation: boolean): Promise<ResultatImport> {
  const { textes, erreurs } = lireTextes(fichier)
  const existants = new Map((await prisma.texteModele.findMany()).map((t) => [t.code.toUpperCase(), t]))
  const creations = textes.filter((t) => !existants.has(t.code.toUpperCase()))
  const misesAJour = textes.filter((t) => {
    const e = existants.get(t.code.toUpperCase())
    return e && (e.designation !== t.designation || e.contenu !== t.contenu)
  })
  if (!simulation) {
    await parPaquets(creations, 200, (p) => prisma.texteModele.createMany({ data: p.map(({ code, designation, contenu }) => ({ code, designation, contenu })) }))
    await parPaquets(misesAJour, 100, (p) => prisma.$transaction(p.map((t) => prisma.texteModele.update({ where: { id: existants.get(t.code.toUpperCase())!.id }, data: { designation: t.designation, contenu: t.contenu } }))))
  }
  return {
    simulation,
    total: textes.length + erreurs.length,
    crees: creations.length,
    misAJour: misesAJour.length,
    inchanges: textes.length - creations.length - misesAJour.length,
    ignores: erreurs.length,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes: ['La mise en forme de Solutions BTP (polices, gras) n’est pas reprise : seul le texte, avec ses retours à la ligne.', 'Un texte déjà présent (même code) qui a changé est remplacé. Aucun texte n’est supprimé.'],
    apercu: [...creations, ...misesAJour, ...textes].slice(0, 8).map((t) => ({ ligne: t.ligne, code: t.code, nom: t.designation, famille: null, ville: `${t.contenu.length} caractères` })),
  }
}
