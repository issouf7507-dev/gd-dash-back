// Lecture de la bibliothèque des ouvrages de l'ADCI : un classeur de deux feuilles, « Ouvrages » (une ligne par ouvrage,
// avec ses coefficients) et « Décomposition » (le sous-détail, rattaché par « Réf. ouvrage »).
import { createHash } from 'node:crypto'
import { calculerOuvrage, POSTES_OUVRAGE, type CalculOuvrage, type CoefficientsVente, type CoefsOuvrage, type PosteOuvrage } from '@gd/shared/ouvrages'
import { ValidationError } from '../../lib/app-error.ts'
import type { ErreurImport } from '../../lib/import-referentiel.ts'
import { lireClasseur, type FeuilleTableur } from '../../lib/xlsx.ts'
import { cle } from '../chantiers/import.ts'
import { contientOuvrage, type LigneAEcrire } from './ecriture.ts'

type LigneLue = LigneAEcrire

export interface OuvrageLu extends CoefficientsVente {
  /** Ligne dans la feuille « Ouvrages » */
  ligne: number
  code: string
  designation: string
  unite: string | null
  famille: string | null
  motCle: string | null
  descriptif: string
  lignes: LigneLue[]
  calcul: CalculOuvrage
  aVerifier: string | null
  empreinte: string
}

const COEFS: Record<PosteOuvrage, string> = {
  MO: 'maindoeuvrecoef',
  FRE: 'fourniturescoef',
  ENG: 'enginscoef',
  LOC: 'locationscoef',
  INT: 'interimairescoef',
  ST: 'soustraitantscoef',
  AF: 'autresfraiscoef',
}
const POSTES = new Set<string>(POSTES_OUVRAGE.map((p) => p.cle))

/** « Main d'œuvre - Coef » → maindoeuvrecoef (cle retire les lettres liées comme œ) */
const enTete = (s: string) => cle(s.replace(/œ/gi, 'oe'))

/** Feuille contenant ces colonnes, en-tête cherché dans les 10 premières lignes */
function trouverFeuille(feuilles: FeuilleTableur[], requises: string[]) {
  for (const f of feuilles)
    for (const [i, l] of f.lignes.slice(0, 10).entries()) {
      const cles = l.cellules.map(enTete)
      if (requises.every((r) => cles.includes(r))) return { lignes: f.lignes.slice(i + 1), cellule: (x: string[], nom: string) => x[cles.indexOf(nom)] ?? '' }
    }
  return null
}

const texte = (v: string, max: number) => {
  const t = v.replace(/\s+/g, ' ').trim()
  return !t || t === '><' ? null : t.slice(0, max)
}

/** Nombre à 4 décimales au plus (null si vide ou illisible) */
const nombre = (v: string) => {
  const s = v.replace(/[\s\u00a0\u202f€]/g, '').replace(',', '.')
  const n = Number(s)
  return s && Number.isFinite(n) ? Math.round(n * 1e4) / 1e4 : null
}

const euros = (n: number) => `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`

/** Écart toléré avec le prix de l'ADCI : les arrondis des lignes (5 centimes, ou 0,5 % sur les gros montants) */
const ecartReel = (a: number, b: number) => Math.abs(a - b) > 0.055 && Math.abs(a - b) > Math.abs(b) * 0.005

export function lireOuvrages(fichier: Buffer): { ouvrages: OuvrageLu[]; erreurs: ErreurImport[]; techniques: number } {
  const feuilles = lireClasseur(fichier)
  const o = trouverFeuille(feuilles, ['reference', 'designation', 'coeffraisgeneraux', 'coefbenefices', 'prixdevente'])
  const d = trouverFeuille(feuilles, ['refouvrage', 'hierarchie', 'elt', 'type', 'quantite', 'prixachat'])
  if (!o) throw new ValidationError(undefined, 'Feuille des ouvrages introuvable : colonnes « Référence », « Désignation », « Coef frais généraux », « Coef bénéfices » et « Prix de vente » attendues')
  if (!d) throw new ValidationError(undefined, 'Feuille du sous-détail introuvable : colonnes « Réf. ouvrage », « Hiérarchie », « Elt », « Type », « Quantité » et « Prix achat » attendues')

  // Sous-détail de chaque ouvrage ; un problème écarte l'ouvrage entier plutôt que de fausser son prix
  const details = new Map<string, { lignes: LigneLue[]; parNiveau: Map<string, LigneLue>; probleme: string | null }>()
  for (const { numero, cellules } of d.lignes) {
    const code = texte(d.cellule(cellules, 'refouvrage'), 50)?.toUpperCase()
    if (!code) continue
    let det = details.get(code)
    if (!det) details.set(code, (det = { lignes: [], parNiveau: new Map(), probleme: null }))
    const niveau = d.cellule(cellules, 'hierarchie').trim()
    const elt = d.cellule(cellules, 'elt').trim().toUpperCase()
    const type = d.cellule(cellules, 'type').trim().toUpperCase()
    const nature = elt === 'T' ? 'texte' : elt === 'O' ? 'ouvrage' : 'composant'
    const quantite = nombre(d.cellule(cellules, 'quantite'))
    const prixAchat = nombre(d.cellule(cellules, 'prixachat'))
    const reference = texte(d.cellule(cellules, 'reference'), 50)
    if (nature === 'composant' && !POSTES.has(type)) det.probleme ??= `type « ${type || 'vide'} » inconnu (feuille du sous-détail, ligne ${numero})`
    if (nature !== 'texte' && (quantite === null || (nature === 'composant' && prixAchat === null))) det.probleme ??= `quantité ou prix illisible (feuille du sous-détail, ligne ${numero})`
    const l: LigneLue = {
      nature,
      poste: nature === 'composant' ? (type as PosteOuvrage) : null,
      reference,
      designation: texte(d.cellule(cellules, 'descriptiftechnique'), 300) ?? (nature === 'texte' ? '' : (reference ?? '')),
      unite: texte(d.cellule(cellules, 'unite'), 20)?.toUpperCase() ?? null,
      quantite: nature === 'texte' ? 0 : (quantite ?? 0),
      prixAchat: nature === 'composant' ? (prixAchat ?? 0) : 0,
      lignes: [],
    }
    const i = niveau.lastIndexOf('.')
    const parent = i > 0 ? det.parNiveau.get(niveau.slice(0, i)) : undefined
    if (i > 0 && parent?.nature !== 'ouvrage') det.probleme ??= `ligne ${niveau} sans sous-ouvrage au-dessus (feuille du sous-détail, ligne ${numero})`
    ;(parent?.lignes ?? det.lignes).push(l)
    det.parNiveau.set(niveau, l)
  }

  const ouvrages: OuvrageLu[] = []
  const erreurs: ErreurImport[] = []
  const vus = new Map<string, number>()
  let techniques = 0
  for (const { numero, cellules } of o.lignes) {
    if (cellules.every((c) => !c.trim())) continue
    const c = (nom: string) => o.cellule(cellules, nom)
    const code = texte(c('reference'), 50)
    const designation = texte(c('designation'), 300)
    if (!code || !designation || cle(designation) === 'anepassupprimer') {
      techniques++
      continue
    }
    const k = code.toUpperCase()
    const refuser = (message: string) => erreurs.push({ ligne: numero, message })
    if (vus.has(k)) {
      refuser(`Code ${code} déjà présent ligne ${vus.get(k)} : ligne ignorée`)
      continue
    }
    vus.set(k, numero)
    const detail = details.get(k)
    if (!detail) {
      refuser(`${code} : aucune ligne de sous-détail, ouvrage ignoré`)
      continue
    }
    const coefFraisGeneraux = nombre(c('coeffraisgeneraux'))
    const coefBenefices = nombre(c('coefbenefices'))
    const coefs = Object.fromEntries(POSTES_OUVRAGE.map((p) => [p.cle, nombre(c(COEFS[p.cle])) ?? 1])) as CoefsOuvrage
    if (detail.probleme || !coefFraisGeneraux || !coefBenefices) {
      refuser(`${code} : ${detail.probleme ?? 'coefficient de frais généraux ou de bénéfices illisible'}, ouvrage ignoré`)
      continue
    }
    const calcul = calculerOuvrage(detail.lignes, { coefs, coefFraisGeneraux, coefBenefices })
    const prixAdci = nombre(c('prixdevente'))
    const raisons = [
      contientOuvrage(detail.lignes, k) && 'L’ouvrage se contient lui-même',
      prixAdci !== null && ecartReel(calcul.prixVente, prixAdci) && `Prix de vente calculé ${euros(calcul.prixVente)}, contre ${euros(prixAdci)} dans l’ADCI`,
    ].filter((r): r is string => !!r)
    const fiche = {
      code,
      designation,
      unite: texte(c('unite'), 20)?.toUpperCase() ?? null,
      famille: texte(c('famille'), 30)?.toUpperCase() ?? null,
      motCle: texte(c('motcle'), 200),
      descriptif: c('descriptifcommercial').replace(/\r\n?/g, '\n').trim(),
      coefs,
      coefFraisGeneraux,
      coefBenefices,
      aVerifier: raisons.length ? raisons.join(' · ') : null,
      lignes: detail.lignes,
    }
    ouvrages.push({ ...fiche, ligne: numero, calcul, empreinte: createHash('sha256').update(JSON.stringify(fiche)).digest('hex') })
  }
  return { ouvrages, erreurs, techniques }
}
