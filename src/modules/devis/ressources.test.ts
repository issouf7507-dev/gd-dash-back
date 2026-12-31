import type { OuvrageLigneDetail } from '@gd/shared/ouvrages'
import { changerPrix, cleRessource, ressourcesDevis } from '@gd/shared/ressources-devis'
import { describe, expect, it } from 'vitest'

const c = (poste: 'MO' | 'FRE', reference: string, quantite: number, prix: number): OuvrageLigneDetail => ({ id: reference, nature: 'composant', poste, reference, designation: reference, unite: 'U', quantite, prix, montant: quantite * prix, lignes: [] })
const sous = (quantite: number, lignes: OuvrageLigneDetail[]): OuvrageLigneDetail => {
  const prix = lignes.reduce((s, l) => s + l.montant!, 0)
  return { id: 's', nature: 'ouvrage', poste: null, reference: 'S', designation: 'Sous-ouvrage', unite: 'U', quantite, prix, montant: quantite * prix, lignes }
}
const l = (quantite: number, debourse: number, detail: OuvrageLigneDetail[] | null, type = 'ligne') => ({ type, quantite, debourse, heures: 0, detail })

// 10 × (0,5 h à 34 + 2 vis à 1,5) ; 2 × (3 × [1 h à 34 + 1 vis à 2]) ; article libre 4 × 25
const LIGNES = [l(0, 0, null, 'titre'), l(10, 20, [c('MO', 'MO1', 0.5, 34), c('FRE', 'VIS', 2, 1.5)]), l(2, 108, [sous(3, [c('MO', 'MO1', 1, 34), c('FRE', 'VIS', 1, 2)])]), l(4, 25, null)]

describe('ressources d’un devis', () => {
  it('regroupe les besoins de toutes les lignes, sous-ouvrages compris', () => {
    const r = ressourcesDevis(LIGNES)
    expect(r.nonDetaille).toBe(100)
    expect(r.ressources.map((x) => [x.poste, x.reference, x.quantite, x.prix, x.prixDivers, x.montant, x.nbLignes])).toEqual([
      ['MO', 'MO1', 11, 34, false, 374, 2],
      ['FRE', 'VIS', 26, 1.62, true, 42, 2],
    ])
    // Rien n'est perdu : ressources + lignes non détaillées = déboursé du devis
    expect(r.ressources.reduce((s, x) => s + x.montant, r.nonDetaille)).toBe(LIGNES.reduce((s, x) => s + x.quantite * x.debourse, 0))
  })

  it('change un prix partout et recalcule le déboursé des lignes concernées', () => {
    const vis = cleRessource(c('FRE', 'VIS', 1, 0))
    const n = changerPrix(LIGNES, new Map([[vis, 3]]))
    expect(n.map((x) => x.debourse)).toEqual([0, 23, 111, 25])
    expect(n[2].detail![0]).toMatchObject({ prix: 37, montant: 111 })
    expect(ressourcesDevis(n).ressources[1]).toMatchObject({ prix: 3, prixDivers: false, montant: 78 })
    expect(changerPrix(LIGNES, new Map([['inconnue', 3]]))[1]).toBe(LIGNES[1])
  })
})
