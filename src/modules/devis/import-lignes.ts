// Lignes d'un devis lues dans un classeur Excel (bordereau de prix, DPGF, devis exporté) : colonnes reconnues d'après leur
// en-tête, phases d'après la numérotation (1 › 1.1 › 1.1.1). Rien n'est écrit : les lignes sont proposées à l'écran.
import { estPhase, normaliser } from '@gd/shared/arbre-devis'
import { NIVEAU_MAX, type ImportLignes, type LigneDevisSaisie } from '@gd/shared/devis-chiffrage'
import { TAUX_TVA } from '@gd/shared/lignes-facture'
import { ValidationError } from '../../lib/app-error.ts'
import { lireClasseur, type LigneTableur } from '../../lib/xlsx.ts'
import { cle } from '../chantiers/import.ts'

export const LIGNES_MAX = 500

const COLONNES = {
  numero: ['n', 'no', 'num', 'numero', 'nordre', 'niveau', 'nprix', 'nposte', 'poste', 'repere', 'rep', 'item', 'art', 'nart', 'narticle', 'numerodeprix', 'hierarchie'],
  reference: ['reference', 'ref', 'code', 'codeouvrage', 'refouvrage'],
  descriptif: ['designation', 'descriptif', 'descriptifcommercial', 'libelle', 'description', 'intitule', 'designationdestravaux', 'designationdesouvrages', 'designationdesprestations', 'descriptiondestravaux', 'naturedestravaux', 'prestations', 'prestation', 'ouvrages', 'travaux', 'article', 'articles'],
  unite: ['unite', 'u', 'un', 'unites'],
  quantite: ['quantite', 'quantites', 'qte', 'qt', 'q', 'qtes'],
  prix: ['pu', 'puht', 'prixunitaire', 'prixunitaireht', 'prixvente', 'prixventeht', 'puhte', 'prixunitairehte', 'prixunitairehteneuros', 'puenht', 'prixuht', 'pvht', 'prix'],
  tva: ['tva', 'tauxtva', 'tauxdetva'],
  // Type de ligne d'un devis exporté d'ADCI (colonne « T ») : P phase, O ouvrage, T texte
  nature: ['t', 'type', 'nature', 'typeligne', 'typedeligne'],
} as const
type Champ = keyof typeof COLONNES
export const LIBELLES: Record<Champ, string> = { numero: 'N°', reference: 'Référence', descriptif: 'Désignation', unite: 'Unité', quantite: 'Quantité', prix: 'Prix unitaire', tva: 'TVA', nature: 'Type de ligne' }

const entete = (s: string) => cle(s.replace(/œ/gi, 'oe').replace(/[€%]/g, ''))

/** Première ligne qui nomme la désignation et au moins une colonne chiffrée ; toutes les feuilles sont essayées */
function trouverTableau(fichier: Buffer) {
  for (const f of lireClasseur(fichier))
    for (const [i, l] of f.lignes.slice(0, 60).entries()) {
      const cles = l.cellules.map(entete)
      const col: Partial<Record<Champ, number>> = {}
      for (const c of Object.keys(COLONNES) as Champ[]) {
        const n = cles.findIndex((x) => (COLONNES[c] as readonly string[]).includes(x))
        if (n >= 0) col[c] = n
      }
      if (col.descriptif !== undefined && (col.quantite !== undefined || col.prix !== undefined || col.unite !== undefined)) return { feuille: f.nom, col, lignes: f.lignes.slice(i + 1) }
    }
  return null
}

const nombre = (v: string) => {
  const s = v.replace(/[\s\u00a0\u202f€%]/g, '').replace(',', '.')
  const n = Number(s)
  return s && Number.isFinite(n) && n >= 0 ? n : null
}
/** 10, « 10 % » ou 0,1 (cellule en pourcentage) */
function taux(v: string): number | null {
  const n = nombre(v)
  if (n === null) return null
  return ([...TAUX_TVA] as number[]).find((t) => Math.abs(t - n) < 1e-6 || (n > 0 && n < 1 && Math.abs(t - n * 100) < 1e-6)) ?? null
}
/** « 1.2.3 », « A.1 », « 2-1 » → profondeur ; null si ce n'est pas un numéro */
const profondeur = (v: string) => {
  const s = v.trim()
  return /^[A-Z0-9]{1,6}([.\-/][A-Z0-9]{1,6})*[.)]?$/i.test(s) ? s.split(/[.\-/)]/).filter(Boolean).length : null
}
/** Type de ligne d'après la colonne « T » (ADCI) ; null si la valeur n'est pas reconnue */
function natureDe(v: string): LigneDevisSaisie['type'] | null {
  const c = cle(v)
  if (['p', 'phase', 'titre', 'chapitre', 'souschapitre', 'sousphase', 'lot'].includes(c)) return 'titre'
  if (['o', 'ouvrage', 'a', 'article', 'l', 'ligne', 'prestation'].includes(c)) return 'ligne'
  if (['t', 'texte', 'n', 'note', 'c', 'commentaire', 'nota'].includes(c)) return 'note'
  return null
}
/** Référence d'ADCI qui veut dire « sans référence » */
const SANS_REFERENCE = /^(std|standard)$/i
/** Codes TVA d'ADCI, lus au bas du devis : « Taxe de 10 % sur la Valeur Ajoutée (6) » → 6 ↦ 10 */
function codesTVA(lignes: LigneTableur[]) {
  const codes = new Map<string, number>()
  for (const l of lignes)
    for (const c of l.cellules) {
      const m = /taxe\s+de\s+([\d.,]+)\s*%.*\((\w+)\)/i.exec(c)
      const t = m && taux(m[1])
      if (m && t !== null) codes.set(m[2], t)
    }
  return codes
}
const TOTAL = /^\s*(sous[\s-]*)?(total|totaux|montant)\b|^\s*(t\.?v\.?a|t\.?t\.?c|h\.?t)\b|^\s*report\b/i

export function lireLignes(fichier: Buffer, tauxTVA: number): ImportLignes {
  const t = trouverTableau(fichier)
  if (!t) throw new ValidationError(undefined, 'Tableau introuvable : le fichier doit avoir une ligne de titres avec « Désignation » et au moins « Quantité », « Unité » ou « Prix unitaire »')
  const { col } = t
  const avertissements: string[] = []
  const lire = (l: LigneTableur, c: Champ) => (col[c] === undefined ? '' : (l.cellules[col[c]] ?? '').trim())
  const lues: (LigneDevisSaisie & { vu: number | null })[] = []
  const illisibles: number[] = []
  const codes = codesTVA(t.lignes)
  let totaux = 0
  for (const l of t.lignes) {
    const descriptif = lire(l, 'descriptif')
      .replace(/\r\n?/g, '\n')
      .trim()
    if (!descriptif) continue
    const unite = lire(l, 'unite').slice(0, 20) || null
    const [q, p] = [lire(l, 'quantite'), lire(l, 'prix')]
    const quantite = nombre(q)
    const prix = nombre(p)
    const numero = lire(l, 'numero')
    if (!unite && quantite === null && !numero && TOTAL.test(descriptif)) {
      totaux++
      continue
    }
    if ((q && quantite === null) || (p && prix === null)) illisibles.push(l.numero)
    const vu = numero ? profondeur(numero) : null
    // Chiffrée si elle a une unité ou une quantité ; un prix seul est le sous-total d'une phase
    const chiffree = !!unite || (quantite !== null && quantite > 0 && (col.unite === undefined || prix !== null))
    // Le type donné par le fichier (devis ADCI) l'emporte : une phase y porte une quantité 1 et son sous-total.
    // Sinon, sans numéro dans un tableau numéroté : une précision sur la ligne du dessus
    const type = natureDe(lire(l, 'nature')) ?? (chiffree ? 'ligne' : col.numero !== undefined && !numero ? 'note' : 'titre')
    const ref = lire(l, 'reference').slice(0, 50)
    const reference = type === 'ligne' && !SANS_REFERENCE.test(ref) ? ref || null : null
    const tva = lire(l, 'tva')
    lues.push({
      type,
      vu,
      niveau: null,
      sautPage: false,
      reference,
      descriptif: descriptif.slice(0, type === 'titre' ? 300 : 5000),
      unite: type === 'ligne' ? unite : null,
      quantite: type === 'ligne' ? Math.round((quantite ?? (/^(f|ft|fft|forfait|ens|ensemble)$/i.test(unite ?? '') ? 1 : 0)) * 1e4) / 1e4 : 0,
      heures: 0,
      debourse: 0,
      prixForce: type === 'ligne' && prix ? Math.round(prix * 100) / 100 : null,
      tauxTVA: codes.get(tva) ?? taux(tva) ?? tauxTVA,
      detail: null,
    })
  }
  if (!lues.length) throw new ValidationError(undefined, 'Aucune ligne sous les titres du tableau')
  if (lues.length > LIGNES_MAX) throw new ValidationError(undefined, `${lues.length} lignes dans le fichier : ${LIGNES_MAX} au plus par devis`)

  // Niveaux : la numérotation, décalée pour que le premier niveau du fichier soit une phase. Sans numéro : un titre en
  // majuscules ouvre une phase, un autre une sous-phase ; le reste suit la ligne précédente.
  const numeros = lues.flatMap((l) => l.vu ?? [])
  const base = numeros.length ? Math.min(...numeros) - 1 : 0
  let phase = 0
  let dernier = 0
  const lignes = lues.map(({ vu, ...l }): LigneDevisSaisie => {
    const enPhase = estPhase(l.type)
    let niveau: number
    if (vu !== null) niveau = vu - base
    else if (enPhase) niveau = !phase || l.descriptif === l.descriptif.toUpperCase() ? 1 : 2
    else niveau = dernier && !numeros.length ? phase + 1 : dernier || 1
    niveau = Math.min(NIVEAU_MAX, Math.max(1, niveau))
    if (enPhase) phase = niveau
    // Ce qui suit une phase est dedans
    dernier = enPhase ? niveau + 1 : niveau
    return { ...l, niveau }
  })
  if (illisibles.length) avertissements.push(`Quantité ou prix illisible, laissé vide : ligne${illisibles.length > 1 ? 's' : ''} ${illisibles.slice(0, 15).join(', ')}${illisibles.length > 15 ? '…' : ''} du fichier.`)
  if (totaux) avertissements.push(`${totaux} ligne${totaux > 1 ? 's' : ''} de total laissée${totaux > 1 ? 's' : ''} de côté : GKF recalcule les totaux.`)
  const sansPrix = lignes.filter((l) => l.type === 'ligne' && l.prixForce === null && !l.reference).length
  if (sansPrix) avertissements.push(`${sansPrix} ligne${sansPrix > 1 ? 's' : ''} sans prix : à chiffrer dans le devis.`)
  return { feuille: t.feuille, colonnes: (Object.keys(col) as Champ[]).map((c) => LIBELLES[c]), lignes: normaliser(lignes), avertissements }
}
