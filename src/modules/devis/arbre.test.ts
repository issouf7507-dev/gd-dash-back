import { decaler, deplacer, extraire, inserer, normaliser, retirer } from '@gd/shared/arbre-devis'
import { calculerDevis, type LigneDevis, type TypeLigneDevis } from '@gd/shared/devis-chiffrage'
import { describe, expect, it } from 'vitest'

type L = LigneDevis & { nom: string }
const l = (nom: string, type: TypeLigneDevis = 'ligne', niveau: number | null = null): L => ({ nom, type, niveau, reference: null, descriptif: nom, unite: null, quantite: 1, heures: 0, debourse: 0, prixForce: 10, tauxTVA: 10 })
const K = { coefFraisGeneraux: 1, coefMarge: 1 }
/** « 1.2 nom montant » de chaque ligne */
const vue = (x: L[]) => calculerDevis(x, K).lignes.map((c, i) => `${c.numero} ${x[i].nom} ${c.montant}`)
const pos = (x: L[], nom: string) => x.findIndex((y) => y.nom === nom)

// LOT › Bât. A › (Dépose › a1), a2 ; Bât. B › b1 ; option hors bâtiment
const LOT = [l('LOT', 'titre', 1), l('A', 'sousTitre', 2), l('Dépose', 'sousTitre', 3), l('a1', 'ligne', 4), l('a2', 'ligne', 3), l('B', 'sousTitre', 2), l('b1', 'ligne', 3), l('option', 'ligne', 2)]

describe('phases d’un devis', () => {
  it('numérote et totalise à tous les niveaux', () => {
    expect(vue(LOT)).toEqual(['1 LOT 40', '1.1 A 20', '1.1.1 Dépose 10', '1.1.1.1 a1 10', '1.1.2 a2 10', '1.2 B 10', '1.2.1 b1 10', '1.3 option 10'])
  })

  it('garde la numérotation des devis sans niveau, et ramène un niveau impossible au possible', () => {
    expect(vue([l('T', 'titre'), l('S', 'sousTitre'), l('x'), l('T2', 'titre'), l('y')])).toEqual(['1 T 10', '1.1 S 10', '1.1.1 x 10', '2 T2 10', '2.1 y 10'])
    expect(vue([l('x'), l('S', 'sousTitre'), l('y', 'ligne', 6)])).toEqual(['1 x 10', '2 S 10', '2.1 y 10'])
  })

  it('ajoute un ouvrage, une phase et une sous-phase au bon endroit', () => {
    expect(vue(inserer(LOT, pos(LOT, 'A'), [l('n')], 'contenu'))[5]).toBe('1.1.3 n 10')
    expect(vue(inserer(LOT, pos(LOT, 'a1'), [l('n')], 'contenu'))[4]).toBe('1.1.1.2 n 10')
    expect(vue(inserer(LOT, pos(LOT, 'a2'), [l('P', 'titre')], 'phase'))[5]).toBe('1.2 P 0')
    expect(vue(inserer(LOT, pos(LOT, 'B'), [l('P', 'titre')], 'sousPhase'))[7]).toBe('1.2.2 P 0')
    expect(vue(inserer(LOT, -1, [l('P', 'titre')], 'phase')).at(-1)).toBe('2 P 0')
    expect(vue(inserer([], -1, [l('n')], 'contenu'))).toEqual(['1 n 10'])
    expect(inserer(LOT, pos(LOT, 'A'), [l('P', 'titre')], 'phase')[5]).toMatchObject({ nom: 'P', type: 'sousTitre', niveau: 2 })
  })

  it('déplace une phase avec son contenu, sans sortir de la phase parente', () => {
    expect(deplacer(LOT, pos(LOT, 'B'), -1)!.map((x) => x.nom)).toEqual(['LOT', 'B', 'b1', 'A', 'Dépose', 'a1', 'a2', 'option'])
    expect(deplacer(LOT, pos(LOT, 'A'), 1)!.map((x) => x.nom)).toEqual(['LOT', 'B', 'b1', 'A', 'Dépose', 'a1', 'a2', 'option'])
    expect(deplacer(LOT, pos(LOT, 'A'), -1)).toBeNull()
    expect(deplacer(LOT, pos(LOT, 'b1'), 1)).toBeNull()
  })

  it('range dans la phase au-dessus et en ressort', () => {
    const range = decaler(LOT, pos(LOT, 'option'), 1)!
    expect(vue(range).at(-1)).toBe('1.2.2 option 10')
    expect(vue(decaler(range, pos(range, 'option'), -1)!)).toEqual(vue(LOT))
    // Une ligne sortie du milieu passe après la phase : les suivantes n'en bougent pas
    expect(vue(decaler(LOT, pos(LOT, 'Dépose'), -1)!).slice(0, 5)).toEqual(['1 LOT 40', '1.1 A 10', '1.1.1 a2 10', '1.2 Dépose 10', '1.2.1 a1 10'])
    expect(decaler(LOT, 0, -1)).toBeNull()
    expect(decaler(LOT, pos(LOT, 'b1'), 1)).toBeNull()
  })

  it('copie un bloc ailleurs, et retire une phase en gardant ses lignes', () => {
    const bloc = extraire(LOT, (x) => ['A', 'Dépose', 'a1', 'a2'].includes(x.nom))
    expect(bloc.map((x) => x.niveau)).toEqual([1, 2, 3, 2])
    expect(vue(inserer(LOT, -1, bloc, 'phase')).slice(-4)).toEqual(['2 A 20', '2.1 Dépose 10', '2.1.1 a1 10', '2.2 a2 10'])
    expect(vue(retirer(LOT, (x) => x.nom === 'LOT'))).toEqual(['1 A 20', '1.1 Dépose 10', '1.1.1 a1 10', '1.2 a2 10', '2 B 10', '2.1 b1 10', '3 option 10'])
    expect(normaliser(LOT)).toEqual(LOT)
  })
})
