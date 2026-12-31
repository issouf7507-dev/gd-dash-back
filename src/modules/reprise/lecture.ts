// Reprise des données de l'ancien logiciel (ADCI) : reconnaître chaque export Excel d'après son en-tête,
// et lire les deux exports qui n'ont pas d'import ailleurs (contacts des clients, règlements en cours).
import { ValidationError } from '../../lib/app-error.ts'
import type { ErreurImport } from '../../lib/import-referentiel.ts'
import { lireXlsx, type LigneTableur } from '../../lib/xlsx.ts'
import { cle, dateExcel } from '../chantiers/import.ts'

/** Les fichiers de la reprise, dans l'ordre où les charger (chaque étape s'appuie sur les précédentes) */
export const TYPES_REPRISE = ['clients', 'contacts', 'chantiers', 'devis', 'factures', 'reglements', 'relances', 'interventions', 'articles', 'ouvrages', 'phases', 'textes'] as const
export type TypeReprise = (typeof TYPES_REPRISE)[number]

/** En-têtes qui signent chaque export (comparés sans accents ni ponctuation) ; le premier type reconnu l'emporte */
const SIGNATURES: [TypeReprise, string[][]][] = [
  ['textes', [['code'], ['designation'], ['contenu']]],
  ['phases', [['codephase'], ['designationphase'], ['reference']]],
  ['phases', [['code'], ['descriptifcommercial'], ['prixvente']]],
  ['ouvrages', [['reference'], ['coeffraisgeneraux'], ['coefbenefices'], ['prixdevente']]],
  ['articles', [['code', 'codearticle', 'reference'], ['designation'], ['pamp', 'prixachat']]],
  ['reglements', [['reglementspercus'], ['resteaencaisser']]],
  ['relances', [['nfacture', 'numerofacture', 'facture', 'piece', 'npiece'], ['daterelance', 'derniererelance', 'relancele', 'datederniererelance']]],
  ['factures', [['nfacture', 'numerofacture']]],
  ['devis', [['ndevis', 'numerodevis']]],
  ['interventions', [['clientdesignation', 'siteclientdesignation', 'dateprevisionnelle']]],
  ['chantiers', [['naffaire', 'montantmarche', 'demarrage', 'livraison']]],
  ['clients', [['raisonsociale']]],
  ['contacts', [['designation'], ['societe']]],
]

/** Type de l'export d'après les 10 premières lignes : chaque groupe d'en-têtes doit avoir au moins un présent */
export function detecterType(fichier: Buffer): { type: TypeReprise | null; lignes: number } {
  const brut = lireXlsx(fichier)
  for (const l of brut.slice(0, 10)) {
    const entetes = new Set(l.cellules.map(cle))
    const type = SIGNATURES.find(([, groupes]) => groupes.every((g) => g.some((e) => entetes.has(e))))?.[0]
    if (type) return { type, lignes: brut.filter((x) => x.numero > l.numero && x.cellules.some((c) => c.trim())).length }
  }
  return { type: null, lignes: 0 }
}

/** Colonnes trouvées dans la ligne d'en-tête (cherchée dans les 10 premières lignes) */
function colonnes<C extends string>(brut: LigneTableur[], entetes: Record<C, string[]>, requises: NoInfer<C>[], message: string) {
  for (const [i, l] of brut.slice(0, 10).entries()) {
    const trouve: Partial<Record<C, number>> = {}
    l.cellules.forEach((c, j) => {
      const k = cle(c)
      const champ = (Object.keys(entetes) as C[]).find((ch) => entetes[ch].includes(k))
      if (champ && trouve[champ] === undefined) trouve[champ] = j
    })
    if (requises.every((r) => trouve[r] !== undefined)) return { debut: i + 1, col: trouve }
  }
  throw new ValidationError(undefined, message)
}

const propre = (v: string | undefined, max: number) =>
  (v ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s<>,;.]+|[\s,;]+$/g, '')
    .slice(0, max) || null

/** « 1 234,56 », « 808.01 », « -12 € » → nombre (null si illisible) */
export function nombre(v: string | undefined): number | null {
  const s = (v ?? '').replace(/[\s  €]/g, '').replace(',', '.')
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null
}

const nomPersonne = (v: string | undefined) => {
  const n = propre(v, 200)
  return n && !['anepassupprimer', 'gdcouverture'].includes(cle(n)) ? n : null
}

/** Type de la liste des règlements → situation GKF */
function situationDe(v: string | undefined): string | null {
  const t = cle(v ?? '')
  const n = /^situationn?o?(\d+)$/.exec(t)?.[1]
  if (n) return `S${n}`
  return ({ facture: 'Facture', acompte: 'Acompte', avoir: 'Avoir' } as Record<string, string>)[t] ?? null
}

const email = (v: string | undefined) => /[^\s@,;<>()]+@[^\s@,;<>()]+\.[a-z]{2,}/i.exec(v ?? '')?.[0].toLowerCase().slice(0, 191) ?? null

export interface LigneContact {
  ligne: number
  nom: string
  societe: string
  email: string | null
  telephone: string | null
}

/** Bibliothèque des contacts : Désignation (nom du contact), Société (raison sociale du client) ; email et téléphone si présents */
export function lireContacts(fichier: Buffer): { lignes: LigneContact[]; erreurs: ErreurImport[] } {
  const brut = lireXlsx(fichier)
  const { debut, col } = colonnes(
    brut,
    { nom: ['designation', 'nom', 'contact'], societe: ['societe', 'client', 'raisonsociale'], email: ['email', 'mail'], telephone: ['telephone', 'tel', 'portable', 'mobile'] },
    ['nom', 'societe'],
    'Colonnes « Désignation » et « Société » introuvables dans la première feuille du fichier',
  )
  const lignes: LigneContact[] = []
  const erreurs: ErreurImport[] = []
  for (const l of brut.slice(debut)) {
    if (l.cellules.every((c) => !c.trim())) continue
    const cellule = (c: keyof typeof col) => (col[c] === undefined ? undefined : l.cellules[col[c]!])
    const nom = propre(cellule('nom'), 191)
    const societe = propre(cellule('societe'), 191)
    if (!nom || !societe) {
      erreurs.push({ ligne: l.numero, message: !nom ? 'Nom du contact vide : ligne ignorée' : 'Société vide : ligne ignorée' })
      continue
    }
    lignes.push({ ligne: l.numero, nom, societe, email: email(cellule('email')), telephone: propre(cellule('telephone'), 30) })
  }
  return { lignes, erreurs }
}

export interface LigneRelance {
  ligne: number
  numero: string
  date: Date
  niveau: 'R1' | 'R2' | 'R3' | 'MD' | null
}

/** « R2 », « Relance 3 », « 2ème relance », « Mise en demeure » → niveau (null si illisible) */
export function niveauRelanceDe(v: string | undefined): LigneRelance['niveau'] {
  const t = cle(v ?? '')
  if (!t) return null
  if (t.includes('demeure') || t === 'md') return 'MD'
  const n = /([123])/.exec(t)?.[1]
  return n ? (`R${n}` as 'R1' | 'R2' | 'R3') : null
}

/**
 * Historique des relances de factures ADCI : N°Facture, Date relance, Niveau (facultatif).
 * Plusieurs lignes pour une même facture : la plus récente est gardée.
 */
export function lireRelances(fichier: Buffer): { lignes: LigneRelance[]; erreurs: ErreurImport[] } {
  const brut = lireXlsx(fichier)
  const { debut, col } = colonnes(
    brut,
    {
      numero: ['nfacture', 'numerofacture', 'facture', 'piece', 'npiece'],
      date: ['daterelance', 'derniererelance', 'relancele', 'datederniererelance'],
      niveau: ['niveau', 'niveaurelance', 'typerelance', 'relance', 'nrelance'],
    },
    ['numero', 'date'],
    'Colonnes « N°Facture » et « Date relance » introuvables dans la première feuille du fichier',
  )
  const parNumero = new Map<string, LigneRelance>()
  const erreurs: ErreurImport[] = []
  for (const l of brut.slice(debut)) {
    if (l.cellules.every((c) => !c.trim())) continue
    const cellule = (c: keyof typeof col) => (col[c] === undefined ? undefined : l.cellules[col[c]!])
    const numero = (cellule('numero') ?? '').trim().toUpperCase()
    const date = dateExcel(cellule('date'))
    if (!numero || !date) {
      erreurs.push({ ligne: l.numero, message: !numero ? 'N° de facture vide : ligne ignorée' : `${numero} : date de relance absente` })
      continue
    }
    const deja = parNumero.get(numero)
    if (!deja || deja.date < date) parNumero.set(numero, { ligne: l.numero, numero, date, niveau: niveauRelanceDe(cellule('niveau')) })
  }
  return { lignes: [...parNumero.values()], erreurs }
}

export interface LigneReglement {
  ligne: number
  numero: string
  date: Date | null
  echeance: Date | null
  montantFacture: number | null
  percus: number
  reste: number | null
  /** Facture, Acompte, Situation N°2… → situation GKF (Facture, Acompte, S2…) */
  situation: string | null
  chargeAffaires: string | null
  etablissement: string | null
}

/** Liste des règlements en cours : N°Facture, Date, Échéance, Montant Facture, Règlements Perçus, Reste à Encaisser */
export function lireReglements(fichier: Buffer): { lignes: LigneReglement[]; erreurs: ErreurImport[] } {
  const brut = lireXlsx(fichier)
  const { debut, col } = colonnes(
    brut,
    {
      numero: ['nfacture', 'numerofacture', 'facture'],
      date: ['date', 'datefacture'],
      echeance: ['echeance'],
      montant: ['montantfacture', 'montantttc'],
      percus: ['reglementspercus', 'reglementpercu', 'regle'],
      reste: ['resteaencaisser', 'reste'],
      type: ['type'],
      chargeAffaires: ['chargedaffaires', 'chargeaffaires'],
      etablissement: ['etablissement'],
    },
    ['numero', 'percus'],
    'Colonnes « N°Facture » et « Règlements Perçus » introuvables dans la première feuille du fichier',
  )
  const lignes: LigneReglement[] = []
  const erreurs: ErreurImport[] = []
  const vus = new Set<string>()
  for (const l of brut.slice(debut)) {
    if (l.cellules.every((c) => !c.trim())) continue
    const cellule = (c: keyof typeof col) => (col[c] === undefined ? undefined : l.cellules[col[c]!])
    const numero = (cellule('numero') ?? '').trim().toUpperCase()
    if (!numero) {
      erreurs.push({ ligne: l.numero, message: 'N° de facture vide : ligne ignorée' })
      continue
    }
    if (vus.has(numero)) {
      erreurs.push({ ligne: l.numero, message: `Facture ${numero} déjà lue plus haut : ligne ignorée` })
      continue
    }
    vus.add(numero)
    lignes.push({
      ligne: l.numero,
      numero,
      date: dateExcel(cellule('date')),
      echeance: dateExcel(cellule('echeance')),
      montantFacture: nombre(cellule('montant')),
      percus: nombre(cellule('percus')) ?? 0,
      reste: nombre(cellule('reste')),
      situation: situationDe(cellule('type')),
      chargeAffaires: nomPersonne(cellule('chargeAffaires')),
      etablissement: propre(cellule('etablissement'), 60)?.toUpperCase() ?? null,
    })
  }
  return { lignes, erreurs }
}

export interface LigneArticle {
  ligne: number
  code: string
  designation: string
  unite: string | null
  prixAchat: number
  pamp: number
  stock: number
  regroupement: string | null
}

/** « >< » : valeur vide dans les exports ADCI */
const valeurAdci = (v: string | undefined, max: number) => {
  const t = (v ?? '').replace(/\s+/g, ' ').trim()
  return !t || t === '><' ? null : t.slice(0, max)
}

/**
 * Bibliothèque des articles : Code, Désignation, Unité, Prix Achat, Pamp, Stock Général, Regroupement.
 * Les lignes techniques de l'ADCI (« A NE PAS SUPPRIMER », code ou désignation faits de zéros) sont écartées ;
 * un code déjà vu plus haut dans le fichier est signalé et ignoré.
 */
export function lireArticles(fichier: Buffer): { lignes: LigneArticle[]; erreurs: ErreurImport[]; techniques: number } {
  const brut = lireXlsx(fichier)
  const { debut, col } = colonnes(
    brut,
    {
      code: ['code', 'codearticle', 'reference'],
      designation: ['designation', 'libelle'],
      unite: ['unite', 'u'],
      prixAchat: ['prixachat', 'prixdachat'],
      pamp: ['pamp'],
      stock: ['stockgeneral', 'stock'],
      regroupement: ['regroupement', 'famille'],
    },
    ['code', 'designation'],
    'Colonnes « Code » et « Désignation » introuvables dans la première feuille du fichier',
  )
  const lignes: LigneArticle[] = []
  const erreurs: ErreurImport[] = []
  const vus = new Map<string, number>()
  let techniques = 0
  for (const l of brut.slice(debut)) {
    if (l.cellules.every((c) => !c.trim())) continue
    const cellule = (c: keyof typeof col) => (col[c] === undefined ? undefined : l.cellules[col[c]!])
    const code = valeurAdci(cellule('code'), 50)
    const designation = valeurAdci(cellule('designation'), 300)
    if (!code || !designation || cle(designation) === 'anepassupprimer' || /^0+$/.test(code) || /^0+$/.test(designation)) {
      techniques++
      continue
    }
    const k = code.toUpperCase()
    const avant = vus.get(k)
    if (avant) {
      erreurs.push({ ligne: l.numero, message: `Code ${code} déjà présent ligne ${avant} : ligne ignorée` })
      continue
    }
    vus.set(k, l.numero)
    // Trois décimales, comme dans l'ADCI (0,290)
    const montant = (c: keyof typeof col) => {
      const n = Number((cellule(c) ?? '').replace(/[\s  €]/g, '').replace(',', '.'))
      return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0
    }
    lignes.push({
      ligne: l.numero,
      code,
      designation,
      unite: valeurAdci(cellule('unite'), 20)?.toUpperCase() ?? null,
      prixAchat: montant('prixAchat'),
      pamp: montant('pamp'),
      stock: montant('stock'),
      regroupement: valeurAdci(cellule('regroupement'), 20)?.toUpperCase() ?? null,
    })
  }
  return { lignes, erreurs, techniques }
}
