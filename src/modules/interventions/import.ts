// Import de la liste des interventions exportée de l'ancien logiciel :
// Type, Code, Etat, Date Prévisionnelle, Client Désignation, Site Client Designation, Ville, Etablissement,
// Contrat Code, Métier, Motif, Dernier Passage.
// Règles retenues :
// - état → planification et statut ADCI : Facturée → Facturé, Clôturée → Terminé, Annulée → Annulé,
//   Non Planifiée → à planifier ; les autres (Planifiée, En cours, Réalisée) → planifiée, non traitée ;
// - date de passage : le dernier passage, sinon la date prévisionnelle (aucune si « Non Planifiée ») ;
// - catégorie déduite du métier puis du motif (Couverture par défaut) ;
// - site absent ou générique (« Site défaut », « Adresse de Facturation ») : adresse du client, sinon « À compléter » ;
// - aucun contrat n'est créé : le code contrat est gardé pour rattacher l'intervention au contrat existant ou à venir.
import { detecterColonnes, type ColonnesImport, type Correspondance, type DefColonnes } from '../../lib/correspondance.ts'
import { Categorie, Planification, StatutADCI } from '../../generated/prisma/client.ts'
import type { ErreurImport } from '../../lib/import-referentiel.ts'
import { lireXlsx } from '../../lib/xlsx.ts'
import { categorieDepuis, cle, dateExcel } from '../chantiers/import.ts'

const ENTETES = {
  numero: ['code', 'nintervention', 'numero'],
  etat: ['etat', 'statut'],
  datePrevue: ['dateprevisionnelle', 'dateprevue', 'date'],
  client: ['clientdesignation', 'client'],
  site: ['siteclientdesignation', 'site', 'adresse'],
  ville: ['ville', 'commune'],
  contrat: ['contratcode', 'contrat'],
  metier: ['metier', 'activite'],
  motif: ['motif', 'objet', 'descriptif'],
  dernierPassage: ['dernierpassage'],
} as const
type Colonne = keyof typeof ENTETES

/** Colonnes pour la correspondance : libellés affichés, champs indispensables */
const DEF_COLONNES: DefColonnes<Colonne> = {
  synonymes: ENTETES,
  libelles: {
    numero: 'Code intervention',
    etat: 'État',
    datePrevue: 'Date prévue',
    client: 'Client',
    site: 'Site (adresse)',
    ville: 'Commune',
    contrat: 'Contrat',
    metier: 'Métier',
    motif: 'Motif',
    dernierPassage: 'Dernier passage',
  },
  obligatoires: ['numero', 'etat'],
  requis: (t) => t.numero !== undefined && t.etat !== undefined,
  introuvable: 'Colonnes « Code » et « Etat » introuvables dans la première feuille du fichier',
}

export interface LigneIntervention {
  ligne: number
  numero: string
  /** État dans l'ancien logiciel, gardé dans les commentaires */
  etat: string | null
  planification: Planification
  statutADCI: StatutADCI
  datePassage: Date | null
  client: string | null
  /** Site lu dans le fichier (null : absent ou générique) */
  adresse: string | null
  ville: string | null
  contratCode: string | null
  categorie: Categorie
  descriptif: string
}

const bidon = (s: string) => cle(s) === 'anepassupprimer' || s.trim() === '><'
const SITES_GENERIQUES = new Set(['sitedefaut', 'adressedefacturation', 'adressefacturation'])

function texte(v: string | undefined, max: number): string | null {
  const s = (v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').replace(/\s+/g, ' ').trim()
  return s && !bidon(s) ? s.slice(0, max) : null
}

/** « 2026-03-15T08:00:00 » ou date Excel → minuit UTC */
function datePassage(v: string | undefined): Date | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})T/.exec((v ?? '').trim())
  // « 0001-01-01T00:00:00 » : passage vide dans ADCI
  if (iso) return Number(iso[1]) >= 1900 ? new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))) : null
  return dateExcel(v)
}

export function etapeDepuis(etat: string | null): { planification: Planification; statutADCI: StatutADCI; avecDate: boolean } {
  const e = cle(etat ?? '')
  if (e.startsWith('annul')) return { planification: Planification.ANNULE, statutADCI: StatutADCI.ANNULE, avecDate: true }
  if (e.startsWith('factur')) return { planification: Planification.PLANIFIE, statutADCI: StatutADCI.FACTURE, avecDate: true }
  if (e.startsWith('clotur')) return { planification: Planification.PLANIFIE, statutADCI: StatutADCI.TERMINE, avecDate: true }
  if (e.startsWith('nonplanif')) return { planification: Planification.A_PLANIFIER, statutADCI: StatutADCI.NON_TRAITE, avecDate: false }
  return { planification: Planification.PLANIFIE, statutADCI: StatutADCI.NON_TRAITE, avecDate: true }
}

/** Lignes du classeur : l'en-tête (avec une colonne Code) est cherché dans les 10 premières lignes. */
export function lireInterventions(fichier: Buffer, correspondance: Correspondance = {}): { lignes: LigneIntervention[]; erreurs: ErreurImport[]; colonnes: ColonnesImport } {
  const brut = lireXlsx(fichier)
  const { indexEntete, col, colonnes } = detecterColonnes(brut, DEF_COLONNES, correspondance)

  const lignes: LigneIntervention[] = []
  const erreurs: ErreurImport[] = []
  const vus = new Map<string, number>()
  for (const l of brut.slice(indexEntete + 1)) {
    if (l.cellules.every((c) => !c.trim())) continue
    const brute = (c: Colonne) => (col[c] === undefined ? '' : (l.cellules[col[c]!] ?? ''))
    const numero = texte(brute('numero'), 50)?.toUpperCase()
    if (!numero) {
      erreurs.push({ ligne: l.numero, message: 'Code d’intervention vide : ligne ignorée' })
      continue
    }
    const deja = vus.get(numero)
    if (deja) {
      erreurs.push({ ligne: l.numero, message: `${numero} déjà présente ligne ${deja} : ligne ignorée` })
      continue
    }
    vus.set(numero, l.numero)

    const etat = texte(brute('etat'), 50)
    const etape = etapeDepuis(etat)
    const site = texte(brute('site'), 500)
    const metier = texte(brute('metier'), 100)
    const motif = texte(brute('motif'), 10_000)
    lignes.push({
      ligne: l.numero,
      numero,
      etat,
      planification: etape.planification,
      statutADCI: etape.statutADCI,
      datePassage: etape.avecDate ? (datePassage(brute('dernierPassage')) ?? dateExcel(brute('datePrevue'))) : null,
      client: texte(brute('client'), 191),
      adresse: site && !SITES_GENERIQUES.has(cle(site)) ? site : null,
      ville: texte(brute('ville'), 100),
      contratCode: texte(brute('contrat'), 50)?.toUpperCase().replace(/\s+/g, '') ?? null,
      categorie: categorieDepuis(metier, motif),
      descriptif: motif ?? '',
    })
  }
  return { lignes, erreurs, colonnes }
}
