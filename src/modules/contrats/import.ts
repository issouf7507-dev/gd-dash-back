// Import de la liste des contrats d'entretien exportée de l'ancien logiciel :
// Etat, Code, Désignation (site), Démarrage, Client, Chargé d'Affaires, Métier, Etablissement, Référence / Objet,
// Chantier, Créateur, Créé le.
// Règles retenues :
// - lignes sans code ou en double ignorées ;
// - aucun chantier n'est créé : le code chantier est gardé pour rattacher le contrat au chantier existant,
//   ou le créer plus tard depuis le contrat.
import { detecterColonnes, type ColonnesImport, type Correspondance, type DefColonnes } from '../../lib/correspondance.ts'
import type { ErreurImport } from '../../lib/import-referentiel.ts'
import { lireXlsx } from '../../lib/xlsx.ts'
import { cle, dateExcel } from '../chantiers/import.ts'

const ENTETES = {
  numero: ['code', 'ncontrat', 'numerocontrat', 'contrat', 'numero'],
  etat: ['etat', 'statut'],
  adresse: ['designation', 'site', 'adresse'],
  dateDemarrage: ['demarrage', 'datededemarrage', 'debut'],
  client: ['client'],
  chargeAffaires: ['chargedaffaires', 'chargeaffaires'],
  metier: ['metier', 'activite'],
  reference: ['referenceobjet', 'reference', 'objet'],
  chantier: ['chantier'],
  createur: ['createur'],
  creeLe: ['creele'],
} as const
type Colonne = keyof typeof ENTETES

/** Colonnes pour la correspondance : libellés affichés, champs indispensables */
const DEF_COLONNES: DefColonnes<Colonne> = {
  synonymes: ENTETES,
  libelles: {
    numero: 'Code contrat',
    etat: 'État',
    adresse: 'Adresse',
    dateDemarrage: 'Date de démarrage',
    client: 'Client',
    chargeAffaires: "Chargé d'affaires",
    metier: 'Métier',
    reference: 'Référence',
    chantier: 'Chantier',
    createur: 'Créé par',
    creeLe: 'Créé le',
  },
  obligatoires: ['numero'],
  requis: (t) => t.numero !== undefined && (t.client !== undefined || t.chantier !== undefined),
  introuvable: 'Colonnes « Code » et « Client » (ou « Chantier ») introuvables dans la première feuille du fichier',
}

export interface LigneContrat {
  ligne: number
  numero: string
  etat: string
  adresse: string | null
  dateDemarrage: Date | null
  client: string | null
  chargeAffaires: string | null
  metier: string | null
  reference: string | null
  chantierCode: string | null
  createur: string | null
  creeLe: Date | null
}

const bidon = (s: string) => cle(s) === 'anepassupprimer' || s.trim() === '><'

function texte(v: string | undefined, max: number): string | null {
  const s = (v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').replace(/\s+/g, ' ').trim()
  return s && !bidon(s) ? s.slice(0, max) : null
}

/** « ENTRETIEN » → « Entretien » */
const libelle = (s: string | null) => (s && s === s.toUpperCase() ? s.charAt(0) + s.slice(1).toLowerCase() : s)

/** Lignes du classeur : l'en-tête (avec une colonne Code) est cherché dans les 10 premières lignes. */
export function lireContrats(fichier: Buffer, correspondance: Correspondance = {}): { lignes: LigneContrat[]; erreurs: ErreurImport[]; colonnes: ColonnesImport } {
  const brut = lireXlsx(fichier)
  const { indexEntete, col, colonnes } = detecterColonnes(brut, DEF_COLONNES, correspondance)

  const lignes: LigneContrat[] = []
  const erreurs: ErreurImport[] = []
  const vus = new Map<string, number>()
  for (const l of brut.slice(indexEntete + 1)) {
    if (l.cellules.every((c) => !c.trim())) continue
    const brute = (c: Colonne) => (col[c] === undefined ? '' : (l.cellules[col[c]!] ?? ''))
    const numero = texte(brute('numero'), 50)?.toUpperCase()
    if (!numero) {
      erreurs.push({ ligne: l.numero, message: 'Code de contrat vide : ligne ignorée' })
      continue
    }
    const deja = vus.get(numero)
    if (deja) {
      erreurs.push({ ligne: l.numero, message: `${numero} déjà présent ligne ${deja} : ligne ignorée` })
      continue
    }
    vus.set(numero, l.numero)
    lignes.push({
      ligne: l.numero,
      numero,
      etat: texte(brute('etat'), 50) ?? 'Accepté',
      adresse: texte(brute('adresse'), 500),
      dateDemarrage: dateExcel(brute('dateDemarrage')),
      client: texte(brute('client'), 191),
      chargeAffaires: texte(brute('chargeAffaires'), 200),
      metier: libelle(texte(brute('metier'), 100)),
      reference: texte(brute('reference'), 500),
      chantierCode: texte(brute('chantier'), 50)?.toUpperCase().replace(/\s+/g, '') ?? null,
      createur: texte(brute('createur'), 100),
      creeLe: dateExcel(brute('creeLe')),
    })
  }
  return { lignes, erreurs, colonnes }
}
