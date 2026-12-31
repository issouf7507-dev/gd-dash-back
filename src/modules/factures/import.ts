// Import de la liste des factures clients exportée de l'ancien logiciel (Pièces de ventes › Factures) :
// Statut, Date, Type, N°Facture, Client, Site, Désignation, Chargé d'Affaires, Conducteur Trx, Désignation Chantier,
// Service, Montant HT, Règlement, Montant TTC, Chantier, Échéance, Référence/Objet, Activité…
// Règles retenues :
// - factures sans numéro, sans date ou à 0 € ignorées ; un numéro en double n'est lu qu'une fois ;
// - Type : Facture, Acompte ou Avoir (tout montant négatif est un avoir) ; vide : Facture ;
// - statut : « Annulée » reste annulée (aucun règlement) ; Validée, Expédiée et Soldée sont des factures émises ;
//   le statut ADCI est gardé tel quel ; délai de paiement = échéance − date ;
// - réglé : tout le TTC si « Soldée », sinon la colonne Règlement ;
// - établissement : G.D. PEINTURE RAVALEMENT pour les numéros FGDP…, sinon G.D. COUVERTURE ;
// - aucun chantier n'est créé : le code chantier (CHT…, SAV…) et les infos utiles sont gardés sur la facture
//   pour la rattacher au chantier existant, ou le créer plus tard depuis la facture.
import { detecterColonnes, type ColonnesImport, type Correspondance, type DefColonnes } from '../../lib/correspondance.ts'
import type { ErreurImport } from '../../lib/import-referentiel.ts'
import { lireXlsx } from '../../lib/xlsx.ts'
import { categorie } from '../../lib/labels.ts'
import { categorieDepuis, cle, dateExcel } from '../chantiers/import.ts'

const ENTETES = {
  numero: ['nfacture', 'numerofacture', 'facture', 'numero'],
  statut: ['statut'],
  date: ['date', 'datefacture'],
  type: ['type'],
  client: ['client'],
  site: ['site', 'adresse'],
  designation: ['designation'],
  chargeAffaires: ['chargedaffaires', 'chargeaffaires'],
  conducteur: ['conducteurtrx', 'conducteurtravaux', 'conducteur'],
  designationChantier: ['designationchantier'],
  service: ['service'],
  montantHT: ['montantht'],
  reglement: ['reglement', 'regle'],
  montantTTC: ['montantttc'],
  chantier: ['chantier'],
  echeance: ['echeance'],
  reference: ['referenceobjet', 'reference', 'objet'],
  activite: ['activite'],
} as const
type Colonne = keyof typeof ENTETES

/** Colonnes pour la correspondance : libellés affichés, champs indispensables */
const DEF_COLONNES: DefColonnes<Colonne> = {
  synonymes: ENTETES,
  libelles: {
    numero: 'N° de facture',
    statut: 'Statut',
    date: 'Date',
    type: 'Type (Facture, Acompte, Avoir)',
    client: 'Client',
    site: 'Site (adresse)',
    designation: 'Désignation',
    chargeAffaires: "Chargé d'affaires",
    conducteur: 'Conducteur de travaux',
    designationChantier: 'Désignation du chantier',
    service: 'Service (métier)',
    montantHT: 'Montant HT',
    reglement: 'Réglé',
    montantTTC: 'Montant TTC',
    chantier: 'Chantier',
    echeance: 'Échéance',
    reference: 'Référence / objet',
    activite: 'Activité',
  },
  obligatoires: ['numero', 'montantTTC'],
  requis: (t) => t.numero !== undefined && t.montantTTC !== undefined,
  introuvable: 'Colonnes « N°Facture » et « Montant TTC » introuvables dans la première feuille du fichier',
}

/** Ce qui sert à préremplir le chantier à créer depuis la facture */
export interface InfosImport {
  designation: string | null
  site: string | null
  client: string | null
  chargeAffaires: string | null
  conducteur: string | null
  /** Libellé de catégorie (Couverture, Plomberie…) déduit de l'activité et de la désignation */
  categorie: string
  reference: string | null
}

export const ETABLISSEMENTS = { couverture: 'G.D. COUVERTURE', peinture: 'G.D. PEINTURE RAVALEMENT' } as const

export interface LigneFacture {
  ligne: number
  numero: string
  /** Annulée dans ADCI : reprise comme annulée, sans règlement */
  annulee: boolean
  /** Statut ADCI tel quel (Validée, Expédiée, Soldée, Annulée) */
  statutOrigine: string | null
  etablissement: string
  dateFacture: Date
  situation: string
  montantTTC: number
  montantHT: number | null
  delaiPaiementJours: number
  /** Montant déjà réglé, du même signe que le TTC */
  regle: number
  /** Nom du client tel qu'écrit dans le fichier */
  client: string | null
  /** Code chantier tel que dans le fichier (CHT26-2979, SAV26…), null si vide */
  chantierCode: string | null
  infos: InfosImport
}

const bidon = (s: string) => cle(s) === 'anepassupprimer' || s.trim() === '><'

function texte(v: string | undefined, max: number): string | null {
  const s = (v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').replace(/\s+/g, ' ').trim()
  return s && !bidon(s) ? s.slice(0, max) : null
}

function nombre(v: string | undefined): number | null {
  const s = (v ?? '').replace(/[\s €]/g, '').replace(',', '.')
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null
}

const SITUATIONS: Record<string, string> = { facture: 'Facture', acompte: 'Acompte', avoir: 'Avoir' }

/** Lignes du classeur : l'en-tête (avec une colonne N°Facture) est cherché dans les 10 premières lignes. */
export function lireFacturesVente(fichier: Buffer, correspondance: Correspondance = {}): { lignes: LigneFacture[]; erreurs: ErreurImport[]; colonnes: ColonnesImport } {
  const brut = lireXlsx(fichier)
  const { indexEntete, col, colonnes } = detecterColonnes(brut, DEF_COLONNES, correspondance)

  const lignes: LigneFacture[] = []
  const erreurs: ErreurImport[] = []
  const vus = new Map<string, number>()
  for (const l of brut.slice(indexEntete + 1)) {
    if (l.cellules.every((c) => !c.trim())) continue
    const brute = (c: Colonne) => (col[c] === undefined ? '' : (l.cellules[col[c]!] ?? ''))
    const ignorer = (message: string) => erreurs.push({ ligne: l.numero, message })

    const numero = texte(brute('numero'), 50)?.toUpperCase()
    if (!numero) {
      ignorer('N° de facture vide : ligne ignorée')
      continue
    }
    const statut = cle(brute('statut'))
    const annulee = statut.startsWith('annul')
    const deja = vus.get(numero)
    if (deja) {
      ignorer(`${numero} déjà présente ligne ${deja} : ligne ignorée`)
      continue
    }
    const dateFacture = dateExcel(brute('date'))
    if (!dateFacture) {
      ignorer(`${numero} : date de facture absente`)
      continue
    }
    // Montant TTC vide ou nul dans ADCI : la facture est reprise à 0 € (rien à encaisser), pas écartée
    const ttc = nombre(brute('montantTTC')) ?? 0
    vus.set(numero, l.numero)

    const echeance = dateExcel(brute('echeance'))
    const delai = echeance ? Math.round((echeance.getTime() - dateFacture.getTime()) / 86_400_000) : null
    const signe = Math.sign(ttc)
    const regleFichier = Math.abs(nombre(brute('reglement')) ?? 0)
    const regle = annulee ? 0 : statut.startsWith('sold') ? ttc : signe * Math.min(regleFichier, Math.abs(ttc))
    const code = texte(brute('chantier'), 50)?.toUpperCase().replace(/\s+/g, '') ?? null
    const designation = texte(brute('designationChantier'), 500) ?? texte(brute('designation'), 500)
    const activite = texte(brute('activite'), 200) ?? texte(brute('service'), 200)

    lignes.push({
      ligne: l.numero,
      numero,
      annulee,
      statutOrigine: texte(brute('statut'), 30),
      etablissement: numero.startsWith('FGDP') ? ETABLISSEMENTS.peinture : ETABLISSEMENTS.couverture,
      dateFacture,
      situation: ttc < 0 ? 'Avoir' : (SITUATIONS[cle(brute('type'))] ?? 'Facture'),
      montantTTC: ttc,
      montantHT: nombre(brute('montantHT')),
      delaiPaiementJours: delai !== null && delai >= 0 && delai <= 365 ? delai : 30,
      regle: Math.round(regle * 100) / 100,
      client: texte(brute('client'), 191),
      chantierCode: code,
      infos: {
        // Les SAV regroupent des interventions : la désignation de la facture décrit mieux les travaux
        designation: code?.startsWith('SAV') ? (texte(brute('designation'), 500) ?? designation) : designation,
        site: texte(brute('site'), 500),
        client: texte(brute('client'), 191),
        chargeAffaires: texte(brute('chargeAffaires'), 200),
        conducteur: texte(brute('conducteur'), 200),
        categorie: categorie.label(categorieDepuis(activite, designation)),
        reference: texte(brute('reference'), 500),
      },
    })
  }
  return { lignes, erreurs, colonnes }
}
