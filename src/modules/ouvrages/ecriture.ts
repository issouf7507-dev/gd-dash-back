// Écriture d'un ouvrage et de son sous-détail, commune à la reprise ADCI et à la saisie dans GKF.
import { randomUUID } from 'node:crypto'
import type { CalculOuvrage, CoefficientsVente, LigneCalcul } from '@gd/shared/ouvrages'
import { NatureLigneOuvrage, type Prisma } from '../../generated/prisma/client.ts'

export interface LigneAEcrire extends LigneCalcul {
  reference: string | null
  designation: string
  unite: string | null
  lignes: LigneAEcrire[]
}

const NATURES = { composant: NatureLigneOuvrage.COMPOSANT, ouvrage: NatureLigneOuvrage.OUVRAGE, texte: NatureLigneOuvrage.TEXTE } as const

/** Coefficients et résultats du calcul, en colonnes */
export const colonnesPrix = (k: CoefficientsVente, calcul: CalculOuvrage) => ({
  coefMO: k.coefs.MO,
  coefFRE: k.coefs.FRE,
  coefENG: k.coefs.ENG,
  coefLOC: k.coefs.LOC,
  coefINT: k.coefs.INT,
  coefST: k.coefs.ST,
  coefAF: k.coefs.AF,
  coefFraisGeneraux: k.coefFraisGeneraux,
  coefBenefices: k.coefBenefices,
  heures: calcul.heures,
  debourseSec: calcul.debourseSec,
  prixVente: calcul.prixVente,
})

/** Lignes à plat, par profondeur : un sous-ouvrage est créé avant les lignes qu'il contient */
export function aPlat(ouvrageId: string, lignes: LigneAEcrire[]) {
  const niveaux: Prisma.OuvrageLigneCreateManyInput[][] = []
  let ordre = 0
  const ajouter = (ls: LigneAEcrire[], parentId: string | null, profondeur: number) => {
    for (const l of ls) {
      const id = randomUUID()
      ;(niveaux[profondeur] ??= []).push({
        id,
        ouvrageId,
        parentId,
        ordre: ordre++,
        nature: NATURES[l.nature],
        poste: l.poste,
        reference: l.reference,
        designation: l.designation,
        unite: l.unite,
        quantite: l.quantite,
        prixAchat: l.prixAchat,
      })
      ajouter(l.lignes, id, profondeur + 1)
    }
  }
  ajouter(lignes, null, 0)
  return niveaux
}

/** L'ouvrage de ce code figure-t-il parmi les sous-ouvrages de ces lignes, à n'importe quel niveau ? */
export const contientOuvrage = (lignes: LigneAEcrire[], code: string): boolean =>
  lignes.some((l) => l.nature === 'ouvrage' && (l.reference?.toUpperCase() === code.toUpperCase() || contientOuvrage(l.lignes, code)))
