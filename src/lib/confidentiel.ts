// Données confidentielles par nature (cahier des charges, section 7 bis, exigence E51) : marges et déboursés, coûts.
// Appliqué par l'API, pas seulement à l'écran : pour qui n'a pas l'habilitation, ces champs valent null dans les
// réponses, et ils sont ignorés à l'écriture (un formulaire qui renvoie null ne vide pas la valeur enregistrée).
import type { Utilisateur } from '../generated/prisma/client.ts'
import { aLeDroit } from '../middleware/auth.ts'

type Habilite = Pick<Utilisateur, 'role' | 'pages' | 'fonctions' | 'droits'> | undefined | null

/** Habilitation « Marges et déboursés » */
export const voitMarges = (u: Habilite) => !!u && aLeDroit(u, 'marges')

/** Habilitation « Coûts et coefficients » */
export const voitCouts = (u: Habilite) => !!u && aLeDroit(u, 'couts')

/**
 * Montants des factures d'achat : ce sont les dépenses réelles des chantiers (déboursé réel). Visibles avec les marges,
 * les coûts (prix d'achat) ou les données financières (comptabilité).
 */
export const voitAchats = (u: Habilite) => !!u && (aLeDroit(u, 'marges') || aLeDroit(u, 'couts') || aLeDroit(u, 'finances'))

/**
 * Chantier : déboursés prévu et réel, budget de sous-traitance, grille budgétaire (étude, engagement, réalisé, d'où se
 * calcule la marge) et budget alloué (tiré du déboursé prévu de la grille).
 */
export const CHAMPS_MARGES_CHANTIER = ['deboursePrevu', 'debourseReel', 'budgetSousTraitance', 'budget', 'budgetAlloue'] as const

/** Facture d'achat : ses montants */
export const CHAMPS_MONTANTS_ACHAT = ['montantHT', 'montantTVA', 'montantTTC'] as const

/** Contrat d'un technicien : taux, coefficient de charges, prix de vente et indemnités */
export const CHAMPS_COUTS_TECHNICIEN = ['tauxBrut', 'coefCharge', 'prixVente', 'panier', 'panierComplementaire', 'transport'] as const

/** Réponse : les champs donnés valent null */
export function masquer<T extends object>(o: T, champs: readonly string[]): T {
  const copie = { ...o } as Record<string, unknown>
  for (const c of champs) if (c in copie) copie[c] = null
  return copie as T
}

/** Écriture : les champs donnés sont retirés du corps (la valeur enregistrée reste) */
export function ignorer<T extends object>(v: T, champs: readonly string[]): T {
  const r = v as Record<string, unknown>
  for (const c of champs) delete r[c]
  return v
}
