// Lecture d'une facture (de vente ou d'achat) déposée sur un chantier : PDF, Excel (.xlsx) ou CSV.
// - Tableau avec une ligne d'en-tête (export comptable, relevé) : une facture par ligne.
// - Sinon (facture mise en page, PDF ou Excel) : numéro, dates, totaux HT / TVA / TTC et tiers cherchés dans le texte.
// Ce qui est lu est une proposition : la personne la vérifie et la corrige avant de rattacher la facture au chantier.
import { POSTES_ACHAT, type PosteAchat } from '@gd/shared/budget'
import { ValidationError } from '../../lib/app-error.ts'
import { lireCsv } from '../../lib/csv.ts'
import { lireXlsx, type LigneTableur } from '../../lib/xlsx.ts'
import { lignesDuPdf } from './pdf-lignes.ts'
import { cle, dateExcel } from '../chantiers/import.ts'

export interface FactureLue {
  /** Fournisseur (achat) ou client (vente) tel qu'écrit */
  tiers: string | null
  numero: string | null
  date: string | null
  echeance: string | null
  libelle: string | null
  montantHT: number | null
  montantTVA: number | null
  montantTTC: number | null
  /** Vente : acompte, situation n°…, solde */
  situation: string | null
  /** Achat : poste du budget proposé */
  poste: PosteAchat | null
  /** Facture mise en page : articles, références, ligne d'où vient chaque valeur ; null pour un tableau */
  detail: DetailFacture | null
}

export interface Lecture {
  format: 'PDF' | 'Excel' | 'CSV'
  /** Tableau (une facture par ligne) ou document (une facture) */
  mode: 'tableau' | 'document'
  factures: FactureLue[]
  avertissements: string[]
}

const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null)
const arrondi = (n: number) => Math.round(n * 100) / 100

/** « 1 234,56 », « 1.234,56 », « 1234.56 », « -12,5 € » → nombre */
export function lireMontant(s: string | null | undefined): number | null {
  if (!s) return null
  let t = s.replace(/[\s  €]/g, '').replace(/EUR$/i, '')
  if (!/^-?[\d.,]+$/.test(t)) return null
  const virgule = t.lastIndexOf(',')
  const point = t.lastIndexOf('.')
  if (virgule > point) t = t.replace(/\./g, '').replace(',', '.')
  else if (point > virgule && virgule >= 0) t = t.replace(/,/g, '')
  else if (point >= 0 && /\.\d{3}$/.test(t) && (t.match(/\./g) ?? []).length > 1) t = t.replace(/\./g, '')
  const n = Number(t)
  return Number.isFinite(n) ? arrondi(n) : null
}

/** JJ/MM/AAAA, JJ-MM-AA, JJ.MM.AAAA, AAAA-MM-JJ, numéro de série Excel → AAAA-MM-JJ */
export function lireDate(s: string | null | undefined): string | null {
  const t = (s ?? '').trim()
  if (!t) return null
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/.exec(t)
  if (m) {
    const d = new Date(Date.UTC(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), Number(m[2]) - 1, Number(m[1])))
    return Number.isNaN(d.getTime()) || Number(m[2]) > 12 ? null : iso(d)
  }
  return iso(dateExcel(t))
}

/** Poste d'un achat d'après le fournisseur et le libellé */
export function posteDepuis(...textes: (string | null | undefined)[]): PosteAchat {
  const t = cle(textes.filter(Boolean).join(' '))
  if (/interim|travailtemporaire/.test(t)) return 'Intérimaires'
  if (/soustrait/.test(t)) return 'Sous-traitances'
  if (/location|loxam|kiloutou|echafaudage|nacelle|benne/.test(t)) return 'Locations'
  if (/materiel|outillage|outil|machine/.test(t)) return 'Matériels'
  if (/carburant|peage|parking|repas|hotel|restaurant|essence|gasoil/.test(t)) return 'Autres frais'
  return 'Fournitures'
}

const situationDepuis = (t: string) => {
  const m = /\b(acompte|situation\s*(?:de\s*travaux\s*)?n?[°o]?\s*\d+|solde|d[ée]compte\s*d[ée]finitif)\b/i.exec(t)
  if (!m) return null
  const s = m[1].replace(/\s+/g, ' ')
  const n = /\d+/.exec(s)?.[0]
  if (/^situation/i.test(s) && n) return `S${n}`
  if (/^acompte/i.test(s)) return 'Acompte'
  return 'SOLDE'
}

/** Complète HT, TVA et TTC l'un par l'autre */
function completer(f: FactureLue): FactureLue {
  let { montantHT: ht, montantTVA: tva, montantTTC: ttc } = f
  if (ttc == null && ht != null && tva != null) ttc = arrondi(ht + tva)
  if (ht == null && ttc != null && tva != null) ht = arrondi(ttc - tva)
  if (tva == null && ht != null && ttc != null) tva = arrondi(ttc - ht)
  return { ...f, montantHT: ht, montantTVA: tva, montantTTC: ttc }
}

// ─── Tableau : une facture par ligne ─────────────────────────

const COLONNES = {
  numero: ['numero', 'nfacture', 'numerofacture', 'nofacture', 'facture', 'nopiece', 'npiece', 'piece', 'reference', 'ref', 'numfacture'],
  date: ['date', 'datefacture', 'datepiece', 'dateemission'],
  echeance: ['echeance', 'dateecheance', 'datelimite'],
  tiers: ['fournisseur', 'client', 'tiers', 'raisonsociale', 'nomfournisseur', 'nomclient', 'nom'],
  libelle: ['libelle', 'designation', 'objet', 'description', 'intitule', 'detail'],
  ht: ['montantht', 'totalht', 'ht', 'netht', 'baseht', 'mtht'],
  tva: ['tva', 'montanttva', 'totaltva', 'mttva'],
  ttc: ['montantttc', 'totalttc', 'ttc', 'netapayer', 'mtttc', 'montant'],
  situation: ['situation', 'typefacture', 'type'],
  poste: ['poste', 'nature', 'categorie', 'compte', 'famille'],
} as const
type Colonne = keyof typeof COLONNES

function enTete(lignes: LigneTableur[]): { index: number; col: Partial<Record<Colonne, number>> } | null {
  for (const [i, l] of lignes.slice(0, 15).entries()) {
    const col: Partial<Record<Colonne, number>> = {}
    l.cellules.forEach((c, j) => {
      const k = cle(c)
      const champ = (Object.keys(COLONNES) as Colonne[]).find((ch) => col[ch] === undefined && (COLONNES[ch] as readonly string[]).includes(k))
      if (champ) col[champ] = j
    })
    const montants = [col.ht, col.ttc, col.tva].filter((x) => x !== undefined).length
    if (montants >= 1 && (col.numero !== undefined || col.date !== undefined) && Object.keys(col).length >= 3) return { index: i, col }
  }
  return null
}

function lireTableau(lignes: LigneTableur[], entete: NonNullable<ReturnType<typeof enTete>>, avertissements: string[]): FactureLue[] {
  const { index, col } = entete
  const factures: FactureLue[] = []
  for (const l of lignes.slice(index + 1)) {
    const v = (c: Colonne) => (col[c] === undefined ? '' : (l.cellules[col[c]!] ?? '').trim())
    // Ligne de total ou vide : ignorée
    if (/^total/i.test(l.cellules.find((c) => c.trim()) ?? '')) continue
    const f = completer({
      tiers: v('tiers') || null,
      numero: v('numero') || null,
      date: lireDate(v('date')),
      echeance: lireDate(v('echeance')),
      libelle: v('libelle') || null,
      montantHT: lireMontant(v('ht')),
      montantTVA: lireMontant(v('tva')),
      montantTTC: lireMontant(v('ttc')),
      situation: v('situation') ? (situationDepuis(v('situation')) ?? v('situation').slice(0, 100)) : null,
      poste: (POSTES_ACHAT as readonly string[]).find((p) => cle(p) === cle(v('poste'))) as PosteAchat | undefined ?? null,
      detail: null,
    })
    if (!f.numero && f.montantTTC == null && f.montantHT == null) continue
    if (f.montantTTC == null && f.montantHT == null) avertissements.push(`Ligne ${l.numero} : aucun montant lu`)
    factures.push({ ...f, poste: f.poste ?? posteDepuis(f.tiers, f.libelle, v('poste')) })
  }
  return factures
}

// ─── Document : une facture mise en page ─────────────────────
// Le texte arrive ligne par ligne (colonnes séparées par deux espaces ou plus, pages par \f). Chaque valeur est
// cherchée après son libellé sur la même ligne ; la ligne où elle a été lue est gardée pour être montrée.

/** Notre société : jamais le fournisseur d'une facture d'achat */
const NOTRE_SOCIETE = /\bg\.?\s?d\.?\s+couverture\b|gdcouverture/i
const DATE = String.raw`(\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))(?!\d)`
/** Montant avec décimales (« 1 234,56 », « 315,93€ », « -300.62 », « 24,030 ») ; jamais un taux (« 20.00 % ») */
const RE_MONTANT = /(?<![\d,.])-?(?:\d{1,3}(?:[ .]\d{3})+|\d+)(?:,\d{1,3}|\.\d{2})(?![\d%])(?!\s?%)/g

interface LigneTexte {
  texte: string
  /** Première ligne d'une page */
  page: boolean
}

const montantsDe = (s: string) => [...s.matchAll(RE_MONTANT)].map((m) => ({ valeur: lireMontant(m[0])!, index: m.index, texte: m[0] }))

function decouper(texte: string): LigneTexte[] {
  const lignes: LigneTexte[] = []
  let page = true
  for (const brute of texte.replace(/[\u00a0\u202f]/g, ' ').split('\n')) {
    if (brute.includes('\f')) {
      page = true
      continue
    }
    const t = brute.trim()
    if (!t) continue
    lignes.push({ texte: t, page })
    page = false
  }
  return lignes
}

interface Lu<T> {
  valeur: T
  source: string
}

/**
 * Premier montant après un libellé, sur la même ligne (ou en tête de la ligne suivante quand le libellé finit la ligne).
 * Les libellés sont essayés dans l'ordre ; pour un même libellé, la dernière occurrence l'emporte (totaux en bas).
 */
function montantApres(lignes: LigneTexte[], libelles: RegExp[], entiers = false, exclure = /taux\s*$|n[°o]\s*$|base\s*$|c\.\s*$/i): Lu<number> | null {
  for (const re of libelles) {
    let trouve: Lu<number> | null = null
    lignes.forEach((l, i) => {
      for (const m of l.texte.matchAll(new RegExp(re.source, re.flags.replace('g', '') + 'g'))) {
        if (exclure.test(l.texte.slice(0, m.index))) continue
        const apres = l.texte.slice(m.index + m[0].length)
        const [premier] = montantsDe(apres)
        // Tableur : la cellule après le libellé est un nombre, souvent sans décimales
        const cellule = entiers ? /^[\s:]*(-?\d+)(?:\s|$)/.exec(apres)?.[1] : undefined
        if (premier) trouve = { valeur: premier.valeur, source: l.texte }
        else if (cellule) trouve = { valeur: Number(cellule), source: l.texte }
        else if (!apres.trim() && lignes[i + 1]) {
          const [suivant] = montantsDe(lignes[i + 1].texte)
          if (suivant?.index === 0) trouve = { valeur: suivant.valeur, source: `${l.texte} ${lignes[i + 1].texte}` }
        }
      }
    })
    if (trouve) return trouve
  }
  return null
}

const premiere = <T,>(...essais: (() => T | null | undefined)[]): T | null => {
  for (const e of essais) {
    const v = e()
    if (v != null) return v
  }
  return null
}

const IDENTIFIANT = /^([A-Z]{0,6}[-/]?\d[\w\-/.]*?(?: \d{3,}(?![/\d.,]))?)(?=\s|$|[.,;:](?:\s|$))/i
const estIdentifiant = (s: string) => {
  const m = IDENTIFIANT.exec(s.trim())
  return m && (m[1].match(/\d/g) ?? []).length >= 3 && !new RegExp('^' + DATE).test(m[1]) ? m[1] : null
}

function lireNumero(lignes: LigneTexte[], nomFichier: string): Lu<string> | null {
  for (const [i, l] of lignes.entries()) {
    const re = /\bfacture\s*(?:n[°o]\.?|num[ée]ro|no\.?|#)?\s*:?\s*/gi
    for (const m of l.texte.matchAll(re)) {
      const apres = l.texte.slice(m.index + m[0].length)
      const v = estIdentifiant(apres)
      if (v) return { valeur: v, source: l.texte }
      // « FACTURE N° » en tête de ligne, le numéro dessous (« 2026 017295 », « N° 26144702 Du 10/11/2026 »)
      if (m.index === 0 && lignes[i + 1]) {
        const suivante = lignes[i + 1].texte.replace(/^n[°o]\.?\s*:?\s*/i, '')
        const w = estIdentifiant(suivante.split(/\s{2,}/)[0])
        if (w) return { valeur: w, source: `${l.texte} ${lignes[i + 1].texte}` }
      }
    }
  }
  // Pas de libellé lisible : un numéro du nom du fichier présent dans la facture (« 611017254_631330648.pdf »)
  const texte = lignes.map((l) => l.texte).join('\n')
  for (const brut of nomFichier.replace(/\.[a-z0-9]+$/i, '').split(/[^0-9A-Za-z_-]+|(?<=\d)[_-](?=\d{5,})/)) {
    const essais = [brut, brut.replace(/_/g, ' ')].filter((x) => (x.match(/\d/g) ?? []).length >= 5)
    for (const e of essais) {
      const l = lignes.find((x) => new RegExp(String.raw`(?<![\w-])${e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\w-])`).test(x.texte))
      if (l) return { valeur: e, source: l.texte }
    }
  }
  // « 611017254  1  11  26  Du  30/11/26 » : numéro en tête d'une ligne datée
  const l = lignes.find((x) => new RegExp(String.raw`^\d{5,}\b.*\bdu\s+` + DATE, 'i').test(x.texte))
  return l && texte ? { valeur: /^\d{5,}/.exec(l.texte)![0], source: l.texte } : null
}

function lireDateFacture(lignes: LigneTexte[], numero: Lu<string> | null): Lu<string> | null {
  const chercher = (re: RegExp, parmi = lignes) => {
    for (const l of parmi) {
      const d = lireDate(re.exec(l.texte)?.[1])
      if (d) return { valeur: d, source: l.texte }
    }
    return null
  }
  const ligneNumero = numero ? lignes.filter((l) => numero.source.includes(l.texte)) : []
  return premiere(
    () => chercher(new RegExp(String.raw`date\s*(?:de\s*(?:la\s*)?)?(?:facture|facturation|[ée]mission)\s*:?\s*(?:le\s*)?` + DATE, 'i')),
    () => chercher(new RegExp(String.raw`\b(?:du|le)\s+` + DATE, 'i'), ligneNumero),
    () => chercher(new RegExp(String.raw`,\s*le\s+` + DATE, 'i')),
    () => chercher(new RegExp(String.raw`^date\s*:?\s*` + DATE, 'i')),
    () => chercher(new RegExp(DATE)),
  )
}

function lireEcheance(lignes: LigneTexte[]): Lu<string> | null {
  const re = new RegExp(String.raw`(?:[ée]ch[ée]ance|date\s*limite(?:\s*de\s*paiement)?|[àa]\s*payer\s*avant\s*le|au\s*plus\s*tard\s*le)[^\d\n]{0,25}` + DATE, 'i')
  for (const l of lignes) {
    const d = lireDate(re.exec(l.texte)?.[1])
    if (d) return { valeur: d, source: l.texte }
  }
  // En-tête de colonne « Echéance » (talon de paiement) : la date est quelques lignes plus bas
  const i = lignes.findIndex((l) => l.texte.split(/\s{2,}/).some((c) => /^[ée]ch[ée]ance$/i.test(c)))
  if (i >= 0)
    for (const l of lignes.slice(i + 1, i + 7)) {
      const d = lireDate(new RegExp(DATE).exec(l.texte)?.[1])
      if (d) return { valeur: d, source: l.texte }
    }
  return null
}

const nettoyerNom = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .replace(/[\s,.:-]+$/, '')
    .trim()
    .slice(0, 191)

function lireTiers(lignes: LigneTexte[], connus: string[]): Lu<string> | null {
  const texte = lignes.map((l) => l.texte).join('\n')
  // 1. Un fournisseur ou client de la bibliothèque cité dans la facture (le plus long l'emporte)
  const k = cle(texte)
  const connu = connus
    .filter((n) => cle(n).length >= 4 && !NOTRE_SOCIETE.test(n) && k.includes(cle(n)))
    .sort((a, b) => cle(b).length - cle(a).length)[0]
  if (connu) return { valeur: connu, source: lignes.find((l) => cle(l.texte).includes(cle(connu)))?.texte ?? connu }
  const ok = (s: string | undefined) => !!s && s.length >= 2 && /[a-z]{2}/i.test(s) && !NOTRE_SOCIETE.test(s)
  const FORME = String.raw`(?:S\.?A\.?S\.?U?|SARL|S\.?A\.?|EURL|SNC|SCOP)`
  for (const [i, l] of lignes.entries()) {
    // 2. « SOPREMA SAS au capital de… » ; « RABONI IDF - Siège Social : … »
    const m = new RegExp(String.raw`^(.{2,60}?)[\s,-]+(?:${FORME}\.?\s+au\s+capital|${FORME}\b.*\bcapital|-\s*si[èe]ge\s+social)`, 'i').exec(l.texte)
    if (m && ok(nettoyerNom(m[1])) && !new RegExp('^' + FORME + '$', 'i').test(nettoyerNom(m[1]))) return { valeur: nettoyerNom(m[1]), source: l.texte }
    // 3. « S.A.S AU CAPITAL… » seul : le nom est la ligne au-dessus (« LARIVIERE »)
    if (new RegExp(String.raw`^${FORME}\.?\s+au\s+capital`, 'i').test(l.texte))
      for (const avant of lignes.slice(Math.max(0, i - 3), i).reverse()) {
        const nom = nettoyerNom(avant.texte.split(/\s{2,}/)[0])
        if (ok(nom) && !/\d/.test(nom) && nom.length <= 60 && !/^(?:facture|devis|avoir|page|date)\b/i.test(nom)) return { valeur: nom, source: `${avant.texte} / ${l.texte}` }
      }
  }
  // 4. « …resteront la propriété de Reverchon jusqu'au paiement… »
  for (const l of lignes) {
    const m = /propri[ée]t[ée]\s+de\s+(?:la\s+soci[ée]t[ée]\s+)?([A-Z][\w&' .-]{1,40}?)\s+jusqu/i.exec(l.texte)
    if (m && ok(m[1]) && !/^(?:notre|nos|la|l'|leur)\b/i.test(m[1])) return { valeur: nettoyerNom(m[1]), source: l.texte }
  }
  // 5. Site ou adresse mail de la société (hors la nôtre)
  for (const l of lignes) {
    for (const m of l.texte.matchAll(/(?:www\.|@)([a-z0-9-]{3,})\.(?:fr|com|eu|net)\b/gi)) {
      if (!NOTRE_SOCIETE.test(m[1]) && !/gmail|orange|wanadoo|outlook|hotmail|yahoo|free|sfr|laposte/i.test(m[1])) return { valeur: m[1].toUpperCase(), source: l.texte }
    }
  }
  // 6. Première ligne parlante (en-tête de la facture)
  const l = lignes.find((x) => x.texte.length >= 3 && /[a-z]/i.test(x.texte) && !NOTRE_SOCIETE.test(x.texte) && !/^(facture|date|page|n[°o]|devis|avoir|client|destinataire|adresse)\b/i.test(x.texte))
  return l ? { valeur: nettoyerNom(l.texte.split(/\s{2,}/)[0]), source: l.texte } : null
}

function lireReferences(lignes: LigneTexte[]) {
  const chercher = (re: RegExp) => {
    for (const l of lignes) {
      const m = re.exec(l.texte)
      if (m) return m[1].replace(/\s+/g, ' ').trim()
    }
    return null
  }
  return {
    commande: chercher(/\b(BC-?\d{4,}[\w-]*)/i) ?? chercher(/(?:n[°o]\s*(?:de\s*)?c(?:md|de|ommande)\s*(?:du\s*client)?|v\s*\/\s*r[ée]f(?:[ée]rence)?|votre\s*r[ée]f[ée]rence|r[ée]f\.?\s*client)\s*:?\s*([A-Z0-9][\w-]{2,30})/i),
    chantier: chercher(/\b(CHT[A-Z]?\d*-[\w]+)/i) ?? chercher(/\bchantier\s*:\s*([A-Z0-9][\w-]{2,30})/i),
    bonLivraison: chercher(/\b(?:BL|bon(?:\s+de\s+livraison)?)\s*(?:n[°o]?)?\s*:?\s*(\d{4,}(?: \d{4,})?)\b/i),
  }
}

export interface LigneFacture {
  reference: string | null
  designation: string
  quantite: number | null
  prixUnitaire: number | null
  montantHT: number
}

const UNITE = /^(?:\d*(?:un|u|kg|g|t|m|m2|m²|m3|ml|l|h|pce|pces|pi[eè]ces?|boites?|rlx|rouleaux?|sacs?|ens|ft|forfait|unit[ée]s?)|[\d.,]+)$/i
const ENTETE_DETAIL = /\b(?:d[ée]signation|description|libell[ée]|article)s?\b/i
const FIN_DETAIL = /total\s*h\.?\s*t|\bmt\s+ht\b|base\s*t\.?\s*v\.?\s*a|\bnet\s*h\.?\s*t/i

/** Une ligne d'article : désignation, quantité, prix unitaire et montant HT en fin de ligne */
export function lireLigneArticle(texte: string): LigneFacture | null {
  // Code TVA (« 01 », « 1 ») ou devise après le montant
  const t = texte.replace(/\s+(?:€|EUR)$/i, '').replace(/(\d,\d{2}€?)\s+\d{1,2}$/, '$1')
  const montants = montantsDe(t)
  const dernier = montants[montants.length - 1]
  if (!dernier || dernier.index + dernier.texte.length < t.replace(/€$/, '').length) return null
  const mots = t.slice(0, dernier.index).trim().split(/\s+/).filter(Boolean)
  // Fin numérique (quantité, dimensions, unité, prix unitaire)
  let fin = mots.length
  while (fin > 0 && UNITE.test(mots[fin - 1])) fin--
  // Début : quantité (« 12,000 ») et code article (« 099475 »)
  let debut = 0
  let quantite: number | null = null
  let reference: string | null = null
  while (debut < fin && /^\d[\d.,]*$/.test(mots[debut])) {
    if (/,\d+$/.test(mots[debut]) && quantite == null) quantite = lireMontant(mots[debut])
    else reference = mots[debut]
    debut++
  }
  // Colonnes séparées : la désignation est la colonne la plus parlante (« MEMBRANE … - BIDON 1KG » reste entière)
  const colonnes = t.slice(0, dernier.index).split(/\s{2,}/)
  const parlante = colonnes.length >= 3 ? [...colonnes].sort((a, b) => (b.match(/[a-z]/gi) ?? []).length - (a.match(/[a-z]/gi) ?? []).length)[0] : null
  const designation = (parlante && (parlante.match(/[a-z]/gi) ?? []).length >= 3 ? parlante.replace(/^(?:\d[\d.,]*\s+)+/, '') : mots.slice(debut, fin).join(' '))
    .replace(/[\s*:à-]+$/i, '')
    .trim()
  if (!/[a-z]{3}/i.test(designation)) return null
  const queue = mots.slice(fin).join(' ')
  if (quantite == null) {
    const q = mots.slice(fin).find((m) => /^\d{1,4}(?:,\d+)?$/.test(m))
    quantite = q ? lireMontant(q) : null
  }
  const pu = montantsDe(queue).filter((m) => m.valeur !== quantite || !/,\d{3}$/.test(m.texte))
  return { reference, designation: designation.slice(0, 200), quantite, prixUnitaire: pu.length ? pu[pu.length - 1].valeur : null, montantHT: dernier.valeur }
}

function lireLignes(lignes: LigneTexte[]): LigneFacture[] {
  const articles: LigneFacture[] = []
  let dedans = false
  for (const l of lignes) {
    if (l.page) dedans = false
    if (ENTETE_DETAIL.test(l.texte) && /quantit|qt[ée]|prix|montant|p\.?\s*u\b|total/i.test(l.texte) && !montantsDe(l.texte).length) {
      dedans = true
      continue
    }
    if (FIN_DETAIL.test(l.texte)) {
      dedans = false
      continue
    }
    if (!dedans || /^(?:sous[- ]?)?total|^report|tonnage|poids|volume|bilan|co2/i.test(l.texte)) continue
    const a = lireLigneArticle(l.texte)
    if (a) articles.push(a)
  }
  return articles
}

export type ChampLu = 'tiers' | 'numero' | 'date' | 'echeance' | 'libelle' | 'montantHT' | 'montantTVA' | 'montantTTC'

/** Détail d'une facture mise en page, pour la vérifier à l'import */
export interface DetailFacture {
  /** Lignes d'articles lues */
  lignes: LigneFacture[]
  sommeLignes: number | null
  references: { commande: string | null; chantier: string | null; bonLivraison: string | null }
  /** Ligne de la facture où chaque valeur a été lue */
  sources: Partial<Record<ChampLu, string>>
  /** Acompte déjà versé et reste à régler, quand la facture les indique */
  dejaRegle: number | null
  resteARegler: number | null
}

export interface OptionsLecture {
  nomFichier?: string
  /** Noms de la bibliothèque (fournisseurs ou clients), cherchés dans la facture */
  tiersConnus?: string[]
  /** Facture mise en page dans un tableur : montants sans décimales acceptés */
  tableur?: boolean
}

export function lireDocument(texte: string, options: OptionsLecture = {}): FactureLue {
  const lignes = decouper(texte)
  const sources: DetailFacture['sources'] = {}
  const garder = <T,>(champ: ChampLu, lu: Lu<T> | null) => {
    if (lu) sources[champ] = lu.source.slice(0, 300)
    return lu?.valeur ?? null
  }
  const numeroLu = lireNumero(lignes, options.nomFichier ?? '')
  const numero = garder('numero', numeroLu)
  const date = garder('date', lireDateFacture(lignes, numeroLu))
  const echeance = garder('echeance', lireEcheance(lignes))
  const tiers = garder('tiers', lireTiers(lignes, options.tiersConnus ?? []))
  const ht = garder('montantHT', montantApres(lignes, [/total\s*h\.?\s*t\.?(?![a-z])/i, /\b(?:mt|montant|net)\s*h\.?\s*t\.?(?![a-z])/i], options.tableur))
  const ttc = garder(
    'montantTTC',
    montantApres(lignes, [/total\s*t\.?\s*t\.?\s*c\.?(?![a-z])(?:\s*[àa]\s*r[ée]gler)?/i, /montant\s*t\.?\s*t\.?\s*c\.?(?![a-z])/i, /net\s*[àa]\s*payer/i], options.tableur),
  )
  const tva = garder('montantTVA', montantApres(lignes, [/\b(?:total|montant|mt)\s*(?:de\s*la\s*)?t\.?\s*v\.?\s*a\.?(?![a-z])/i, /(?<![a-z])t\.?\s*v\.?\s*a\.?(?![a-z])/i], options.tableur))
  const reste = montantApres(lignes, [/(?:montant|reste|solde)\s*[àa]\s*(?:r[ée]gler|payer)/i])
  const acompte = reste ? montantApres(lignes, [/\bacompte\b/i]) : null
  const objet = /(?:^|\s)objet\s*:\s*(.{3,200})/i.exec(texte)
  const articles = lireLignes(lignes)
  const references = lireReferences(lignes)
  const designations = [...new Set(articles.map((a) => a.designation))]
  const resume = designations.length ? designations.slice(0, 3).join(', ') + (designations.length > 3 ? ` (+${designations.length - 3})` : '') : null
  const libelle = objet ? objet[1].trim() : [references.commande && `Cde ${references.commande}`, resume].filter(Boolean).join(' · ') || null
  if (objet) sources.libelle = objet[0].trim()
  const f = completer({
    tiers,
    numero: numero?.replace(/[.,;:]$/, '') ?? null,
    date,
    echeance,
    libelle: libelle?.slice(0, 500) ?? null,
    montantHT: ht,
    montantTVA: tva,
    montantTTC: ttc,
    situation: situationDepuis(texte),
    poste: null,
    detail: null,
  })
  // TVA lue n'importe où (ex. un taux) : incohérente avec HT et TTC, on la recalcule
  const coherent = f.montantHT != null && f.montantTTC != null && f.montantTVA != null && Math.abs(f.montantHT + f.montantTVA - f.montantTTC) <= 0.05
  const corrige = f.montantHT != null && f.montantTTC != null && !coherent ? { ...f, montantTVA: arrondi(f.montantTTC - f.montantHT) } : f
  const somme = articles.length ? arrondi(articles.reduce((s, a) => s + a.montantHT, 0)) : null
  return {
    ...corrige,
    poste: posteDepuis(corrige.tiers, corrige.libelle, ...articles.map((a) => a.designation)),
    detail: {
      lignes: articles,
      sommeLignes: somme,
      references,
      sources,
      dejaRegle: acompte ? Math.abs(acompte.valeur) : null,
      resteARegler: reste?.valeur ?? null,
    },
  }
}


// ─── Entrée ──────────────────────────────────────────────────

export type FormatFacture = 'pdf' | 'xlsx' | 'csv'

export function formatDe(nom: string, contenu: Buffer): FormatFacture {
  const ext = nom.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'pdf' || contenu.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf'
  if (ext === 'xlsx' || ext === 'xlsm' || (contenu[0] === 0x50 && contenu[1] === 0x4b)) return 'xlsx'
  if (ext === 'csv' || ext === 'txt') return 'csv'
  if (ext === 'xls') throw new ValidationError(null, 'Ancien format Excel (.xls) : enregistrez le fichier en .xlsx ou en CSV depuis Excel')
  throw new ValidationError(null, `Format non lu (« ${nom} ») : PDF, Excel (.xlsx) ou CSV`)
}

export async function lireFacture(contenu: Buffer, nom: string, connus: string[] = []): Promise<Lecture> {
  const format = formatDe(nom, contenu)
  const avertissements: string[] = []
  const options = { nomFichier: nom, tiersConnus: connus }
  if (format === 'pdf') {
    const texte = await lignesDuPdf(contenu).catch(() => '')
    if (texte.replace(/\s/g, '').length < 20)
      return { format: 'PDF', mode: 'document', factures: [lireDocument('', options)], avertissements: ['PDF sans texte (facture scannée) : saisissez les montants à la main'] }
    return { format: 'PDF', mode: 'document', factures: [lireDocument(texte, options)], avertissements }
  }
  const lignes = format === 'csv' ? lireCsv(contenu) : lireXlsx(contenu)
  const nomFormat = format === 'csv' ? 'CSV' : 'Excel'
  const entete = enTete(lignes)
  if (entete) {
    const factures = lireTableau(lignes, entete, avertissements)
    if (factures.length) return { format: nomFormat, mode: 'tableau', factures, avertissements }
  }
  // Facture mise en page dans le tableur : une ligne par ligne du tableur, cellules séparées par deux espaces
  const texte = lignes.map((l) => l.cellules.filter((c) => c.trim()).join('  ')).join('\n')
  return { format: nomFormat, mode: 'document', factures: [lireDocument(texte, { ...options, tableur: true })], avertissements }
}
