import { calculerDevis } from '@gd/shared/devis-chiffrage'
import { describe, expect, it } from 'vitest'
import { classeur, classeurFeuilles } from '../../lib/classeur-test.ts'
import { lireLignes } from './import-lignes.ts'

const vue = (fichier: Buffer) => {
  const r = lireLignes(fichier, 10)
  const c = calculerDevis(r.lignes, { coefFraisGeneraux: 1, coefMarge: 1 })
  return r.lignes.map((l, i) => `${c.lignes[i].numero} ${l.type === 'ligne' ? 'O' : l.type === 'note' ? 'T' : 'P'} ${l.descriptif}${l.type === 'ligne' ? ` ${l.quantite} ${l.unite} ${l.prixForce}` : ''}`)
}

describe('lignes de devis lues dans Excel', () => {
  it('bordereau numéroté : phases, lignes, précisions et totaux', () => {
    const f = classeurFeuilles([
      { nom: 'Page de garde', lignes: [['DPGF'], ['Maître d’ouvrage', 'X']] },
      {
        nom: 'Lot 2',
        lignes: [
          ['LOT 2 - COUVERTURE'],
          [],
          ['N°', 'Désignation des ouvrages', 'U', 'Qté', 'P.U. HT', 'Total HT', 'TVA'],
          ['2', 'COUVERTURE', '', '', '', ''],
          ['2.1', 'Bâtiment A', '', '', '', 1500],
          ['2.1.1', 'Dépose', 'm²', '25,5', 20, 510, '10 %'],
          ['', 'Y compris évacuation', '', '', '', ''],
          ['2.1.2', 'Échafaudage', 'Ens', '', '1 250,50', '', 0.2],
          ['', 'Sous-total Bâtiment A', '', '', '', 1500],
          ['2.2', 'Bâtiment B', '', '', '', ''],
          ['2.2.1', 'Zinc', 'ML', 12, 'à voir', ''],
          ['', 'TOTAL HT', '', '', '', 3000],
        ],
      },
    ])
    expect(vue(f)).toEqual([
      '1 P COUVERTURE', '1.1 P Bâtiment A', '1.1.1 O Dépose 25.5 m² 20', '1.1.2 T Y compris évacuation', '1.1.3 O Échafaudage 1 Ens 1250.5', '1.2 P Bâtiment B', '1.2.1 O Zinc 12 ML null',
    ])
    const r = lireLignes(f, 10)
    expect(r.feuille).toBe('Lot 2')
    expect(r.lignes[4].tauxTVA).toBe(20)
    expect(r.avertissements).toEqual([expect.stringContaining('ligne 11 '), expect.stringContaining('2 lignes de total'), expect.stringContaining('1 ligne sans prix')])
  })

  it('tableau commençant à 3.2 : les niveaux partent de la racine', () => {
    expect(vue(classeur([['Art.', 'Libellé', 'Unité', 'Quantité'], ['3.2', 'Zinguerie', '', ''], ['3.2.1', 'Gouttière', 'ML', 10], ['3.3', 'Divers', '', ''], ['3.3.1', 'Nettoyage', 'F', '']]))).toEqual([
      '1 P Zinguerie', '1.1 O Gouttière 10 ML null', '2 P Divers', '2.1 O Nettoyage 1 F null',
    ])
  })

  it('tableau sans numéro : les titres en majuscules ouvrent une phase', () => {
    expect(vue(classeur([['Désignation', 'Unité', 'Quantité', 'Prix unitaire'], ['TOITURE', '', '', ''], ['Dépose', '', '', ''], ['Tuiles', 'M2', 10, 5], ['Pose', '', '', ''], ['Tuiles neuves', 'M2', 10, 50], ['DIVERS', '', '', ''], ['Nettoyage', 'F', 1, 100]]))).toEqual([
      '1 P TOITURE', '1.1 P Dépose', '1.1.1 O Tuiles 10 M2 5', '1.2 P Pose', '1.2.1 O Tuiles neuves 10 M2 50', '2 P DIVERS', '2.1 O Nettoyage 1 F 100',
    ])
  })

  it('refuse un fichier sans tableau reconnu', () => {
    expect(() => lireLignes(classeur([['a', 'b'], ['1', '2']]), 10)).toThrow(/Tableau introuvable/)
  })
})
