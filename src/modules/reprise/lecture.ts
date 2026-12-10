// Reprise des données de l'ancien logiciel (ADCI) : reconnaître chaque export Excel d'après son en-tête,
// et lire les deux exports qui n'ont pas d'import ailleurs (contacts des clients, règlements en cours).
import { ValidationError } from '../../lib/app-error.ts'
import type { ErreurImport } from '../../lib/import-referentiel.ts'
import { lireXlsx, type LigneTableur } from '../../lib/xlsx.ts'
import { cle, dateExcel } from '../chantiers/import.ts'

/** Les fichiers de la reprise, dans l'ordre où les charger (chaque étape s'appuie sur les précédentes) */
export const TYPES_REPRISE = ['clients', 'contacts', 'chantiers', 'devis', 'factures', 'reglements', 'interventions'] as const
export type TypeReprise = (typeof TYPES_REPRISE)[number]

/** En-têtes qui signent chaque export (comparés sans accents ni ponctuation) ; le premier type reconnu l'emporte */
const SIGNATURES: [TypeReprise, string[][]][] = [
  ['reglements', [['reglementspercus'], ['resteaencaisser']]],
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

export interface LigneReglement {
  ligne: number
  numero: string
  date: Date | null
  echeance: Date | null
  montantFacture: number | null
  percus: number
  reste: number | null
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
    })
  }
  return { lignes, erreurs }
}
