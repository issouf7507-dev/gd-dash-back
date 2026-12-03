// Lecture d'une facture (de vente ou d'achat) déposée sur un chantier : PDF, Excel (.xlsx) ou CSV.
// - Tableau avec une ligne d'en-tête (export comptable, relevé) : une facture par ligne.
// - Sinon (facture mise en page, PDF ou Excel) : numéro, dates, totaux HT / TVA / TTC et tiers cherchés dans le texte.
// Ce qui est lu est une proposition : la personne la vérifie et la corrige avant de rattacher la facture au chantier.
import { POSTES_ACHAT, type PosteAchat } from '@gd/shared/budget'
import { ValidationError } from '../../lib/app-error.ts'
import { lireCsv } from '../../lib/csv.ts'
import { lireXlsx, type LigneTableur } from '../../lib/xlsx.ts'
import { texteDuPdf } from '../import-mail/lecture.ts'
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
  if (/carburant|peage|parking|repas|hotel|transport|frais/.test(t)) return 'Autres frais'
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
    })
    if (!f.numero && f.montantTTC == null && f.montantHT == null) continue
    if (f.montantTTC == null && f.montantHT == null) avertissements.push(`Ligne ${l.numero} : aucun montant lu`)
    factures.push({ ...f, poste: f.poste ?? posteDepuis(f.tiers, f.libelle, v('poste')) })
  }
  return factures
}

// ─── Document : une facture mise en page ─────────────────────

const NOMBRE = String.raw`(-?\d[\d\s  .,]*\d|\d)`
const DATE = String.raw`(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})`

/** Dernière valeur trouvée par l'expression (les totaux sont en bas de la facture) */
function dernier(texte: string, re: RegExp): string | null {
  const tous = [...texte.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))]
  return tous.length ? tous[tous.length - 1][1] : null
}

export function lireDocument(texte: string): FactureLue {
  const t = texte.replace(/ | /g, ' ')
  const numero =
    /(?:n[°o]\s*(?:de\s*)?facture|facture\s*(?:n[°o]|num[ée]ro|#)|num[ée]ro\s*(?:de\s*)?facture|r[ée]f[ée]rence\s*facture)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-/_.]{1,40})/i.exec(t)?.[1] ??
    /\bfacture\s+([A-Z]{0,6}[-/]?\d[\w\-/.]{1,30})/i.exec(t)?.[1] ??
    null
  const date =
    new RegExp(String.raw`date\s*(?:de\s*(?:la\s*)?)?(?:facture|facturation|[ée]mission)?\s*[:.]?\s*(?:le\s*)?` + DATE, 'i').exec(t)?.[1] ??
    new RegExp(DATE).exec(t)?.[1] ??
    null
  const echeance = new RegExp(String.raw`(?:[ée]ch[ée]ance|date\s*limite(?:\s*de\s*paiement)?|[àa]\s*payer\s*avant\s*le)[^\d\n]{0,25}` + DATE, 'i').exec(t)?.[1] ?? null
  const ht = dernier(t, new RegExp(String.raw`(?:total|montant|net)\s*h\.?\s*t\.?(?:\s*net)?\s*[:.]?[^\d\-\n]{0,15}` + NOMBRE, 'i'))
  const tva = dernier(t, new RegExp(String.raw`(?:total|montant)?\s*t\.?\s*v\.?\s*a\.?(?:\s*(?:[àa]\s*)?\d+(?:[.,]\d+)?\s*%)?\s*[:.]?[^\d\-\n%]{0,15}` + NOMBRE, 'i'))
  const ttc = dernier(t, new RegExp(String.raw`(?:total\s*t\.?\s*t\.?\s*c\.?|montant\s*t\.?\s*t\.?\s*c\.?|net\s*[àa]\s*payer|reste\s*[àa]\s*payer)\s*[:.]?[^\d\-\n]{0,15}` + NOMBRE, 'i'))
  // Tiers : première ligne parlante (en-tête de la facture)
  const tiers =
    t
      .split(/\n/)
      .map((l) => l.trim())
      .find((l) => l.length >= 3 && /[a-z]/i.test(l) && !/^(facture|date|page|n[°o]|devis|avoir|client|destinataire)\b/i.test(l))
      ?.slice(0, 191) ?? null
  const objet = /(?:objet|d[ée]signation|chantier)\s*[:.]\s*([^\n]{3,200})/i.exec(t)?.[1]?.trim() ?? null
  const f = completer({
    tiers,
    numero: numero?.replace(/[.,;:]$/, '') ?? null,
    date: lireDate(date),
    echeance: lireDate(echeance),
    libelle: objet,
    montantHT: lireMontant(ht),
    montantTVA: lireMontant(tva),
    montantTTC: lireMontant(ttc),
    situation: situationDepuis(t),
    poste: null,
  })
  // TVA lue n'importe où (ex. un taux) : incohérente avec HT et TTC, on la recalcule
  const coherent = f.montantHT != null && f.montantTTC != null && f.montantTVA != null && Math.abs(f.montantHT + f.montantTVA - f.montantTTC) <= 0.05
  const corrige = f.montantHT != null && f.montantTTC != null && !coherent ? { ...f, montantTVA: arrondi(f.montantTTC - f.montantHT) } : f
  return { ...corrige, poste: posteDepuis(corrige.tiers, corrige.libelle, t.slice(0, 2000)) }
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

export async function lireFacture(contenu: Buffer, nom: string): Promise<Lecture> {
  const format = formatDe(nom, contenu)
  const avertissements: string[] = []
  if (format === 'pdf') {
    const texte = await texteDuPdf(contenu)
    if (texte.replace(/\s/g, '').length < 20)
      return { format: 'PDF', mode: 'document', factures: [lireDocument('')], avertissements: ['PDF sans texte (facture scannée) : saisissez les montants à la main'] }
    return { format: 'PDF', mode: 'document', factures: [lireDocument(texte)], avertissements }
  }
  const lignes = format === 'csv' ? lireCsv(contenu) : lireXlsx(contenu)
  const nomFormat = format === 'csv' ? 'CSV' : 'Excel'
  const entete = enTete(lignes)
  if (entete) {
    const factures = lireTableau(lignes, entete, avertissements)
    if (factures.length) return { format: nomFormat, mode: 'tableau', factures, avertissements }
  }
  // Facture mise en page dans le tableur : cellules d'une ligne séparées par des espaces
  const texte = lignes.map((l) => l.cellules.filter((c) => c.trim()).join('  ')).join('\n')
  return { format: nomFormat, mode: 'document', factures: [lireDocument(texte)], avertissements }
}
