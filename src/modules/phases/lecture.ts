// Classeurs des phases de l'ADCI, sous deux formes :
// - la composition : une ligne par ouvrage ou sous-phase, la phase étant répétée sur chacune ;
// - la liste de la bibliothèque (Code, Descriptif commercial, Famille, Prix déboursé, Prix vente, Mots clés) : une ligne
//   par phase, sans son contenu. La phase est alors reprise comme une ligne au forfait, à ses prix de l'ADCI.
import type { LignePhase } from '@gd/shared/phases'
import { ValidationError } from '../../lib/app-error.ts'
import { lireXlsx } from '../../lib/xlsx.ts'
import { cle } from '../chantiers/import.ts'

export interface PhaseLue {
  ligne: number
  code: string
  designation: string
  famille: string | null
  sansTexte: number
  lignes: LignePhase[]
  /** Lue dans la liste de la bibliothèque : une ligne au forfait, sans le détail des ouvrages */
  forfait?: boolean
}

/** Fin des descriptifs de l'ADCI (« …/ ») */
const sansBarre = (s: string) => s.replace(/\s*\/\s*$/, '').trim()

/** Liste de la bibliothèque des phases : chaque phase devient une ligne au forfait (prix de vente et déboursé de l'ADCI) */
function lireListe(brut: ReturnType<typeof lireXlsx>, i: number) {
  const entetes = brut[i].cellules.map(cle)
  const phases = new Map<string, PhaseLue>()
  const erreurs: { ligne: number; message: string }[] = []
  for (const { numero, cellules } of brut.slice(i + 1)) {
    const c = (nom: string) => (cellules[entetes.indexOf(nom)] ?? '').trim()
    const code = c('code').slice(0, 50)
    if (!code) continue
    const descriptif = sansBarre(c('descriptifcommercial'))
    if (!descriptif) {
      erreurs.push({ ligne: numero, message: `Phase ${code} sans descriptif` })
      continue
    }
    if (phases.has(code.toUpperCase())) {
      erreurs.push({ ligne: numero, message: `Phase ${code} en double : la première est gardée` })
      continue
    }
    const ligne: LignePhase = {
      type: 'ligne',
      niveau: 1,
      reference: null,
      descriptif: descriptif.slice(0, 5000),
      unite: 'Ens',
      quantite: 1,
      prixForce: nombre(c('prixvente')),
      debourse: nombre(c('prixdebourse')),
      tauxTVA: null,
    }
    phases.set(code.toUpperCase(), { ligne: numero, code, designation: descriptif.slice(0, 300), famille: c('famille').slice(0, 60) || null, sansTexte: 0, lignes: [ligne], forfait: true })
  }
  if (!phases.size) throw new ValidationError(undefined, 'Aucune phase dans le fichier')
  return { phases: [...phases.values()], erreurs }
}

const nombre = (v: string) => {
  const n = Number(v.replace(/\s/g, '').replace(',', '.'))
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e4) / 1e4 : 0
}

export function lirePhases(fichier: Buffer): { phases: PhaseLue[]; erreurs: { ligne: number; message: string }[] } {
  const brut = lireXlsx(fichier)
  const liste = brut.slice(0, 10).findIndex((l) => ['code', 'descriptifcommercial', 'prixvente'].every((c) => l.cellules.map(cle).includes(c)))
  if (liste >= 0) return lireListe(brut, liste)
  const i = brut.slice(0, 10).findIndex((l) => ['codephase', 'designationphase', 'type', 'reference', 'quantite'].every((c) => l.cellules.map(cle).includes(c)))
  if (i < 0) throw new ValidationError(undefined, 'Colonnes « Code phase », « Désignation phase », « Type », « Référence » et « Quantité » attendues (composition des phases), ou « Code », « Descriptif commercial » et « Prix vente » (liste de la bibliothèque)')
  const entetes = brut[i].cellules.map(cle)
  const phases = new Map<string, PhaseLue>()
  const erreurs: { ligne: number; message: string }[] = []
  for (const { numero, cellules } of brut.slice(i + 1)) {
    const c = (nom: string) => (cellules[entetes.indexOf(nom)] ?? '').trim()
    const code = c('codephase').slice(0, 50)
    if (!code) continue
    let p = phases.get(code.toUpperCase())
    if (!p) {
      const designation = c('designationphase').slice(0, 300)
      if (!designation) {
        erreurs.push({ ligne: numero, message: `Phase ${code} sans désignation` })
        continue
      }
      phases.set(code.toUpperCase(), (p = { ligne: numero, code, designation, famille: c('famille').slice(0, 60) || null, sansTexte: nombre(c('lignessanstexte')), lignes: [] }))
    }
    const type = c('type').toUpperCase()
    const niveau = Math.max(1, nombre(c('niveau')))
    if (type === 'O' && c('reference')) p.lignes.push({ type: 'ligne', niveau, reference: c('reference').slice(0, 50), descriptif: '', unite: null, quantite: nombre(c('quantite')), prixForce: null, tauxTVA: null })
    else if (type === 'P' && c('texte')) p.lignes.push({ type: 'sousTitre', niveau, reference: null, descriptif: c('texte').slice(0, 300), unite: null, quantite: 0, prixForce: null, tauxTVA: null })
    else if (type) erreurs.push({ ligne: numero, message: `Phase ${code} : ligne « ${type} » incomplète` })
  }
  if (!phases.size) throw new ValidationError(undefined, 'Aucune phase dans le fichier')
  return { phases: [...phases.values()], erreurs }
}
