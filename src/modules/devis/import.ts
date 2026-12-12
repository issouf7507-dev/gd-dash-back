// Import de la liste des devis exportée de l'ancien logiciel (Pièces de ventes › Devis) :
// Date, Statut, Etat, N°Devis, Service, Site, Désignation, Client, Chargé d'Affaires, Conducteur Trx, Montant HT,
// Chantier, Date Remise, Référence/Objet, Activité…
// Statut et état de l'ancien logiciel → étape interne (statut ADCI) et réponse du client :
//   Accepté ou GAGNE → envoyé, accepté · Perdu ou PERDU → envoyé, refusé · état « Annuler » → annulé, sans suite
//   Expédié → envoyé · Chiffré « OK <nom> » → validé · À valider → en attente de validation · Chiffré, Brouillon → non traité
import { detecterColonnes, type ColonnesImport, type Correspondance, type DefColonnes } from '../../lib/correspondance.ts'
import { Categorie, ResultatDevis, StatutADCI } from '../../generated/prisma/client.ts'
import type { ErreurImport } from '../../lib/import-referentiel.ts'
import { lireXlsx } from '../../lib/xlsx.ts'
import { ADRESSE_A_COMPLETER, categorieDepuis, cle, dateExcel } from '../chantiers/import.ts'

const ENTETES = {
  numero: ['ndevis', 'numerodevis', 'devis', 'numero'],
  date: ['date', 'datedevis'],
  statut: ['statut'],
  etat: ['etat'],
  service: ['service'],
  site: ['site', 'adresse', 'adressechantier'],
  designation: ['designation'],
  client: ['client'],
  chargeAffaires: ['chargedaffaires', 'chargeaffaires'],
  conducteur: ['conducteurtrx', 'conducteurtravaux', 'conducteur'],
  designationChantier: ['designationchantier'],
  montant: ['montantht', 'montant'],
  chantier: ['chantier'],
  dateRemise: ['dateremise'],
  objet: ['referenceobjet', 'objet', 'reference'],
  activite: ['activite'],
  etablissement: ['etablissement'],
} as const
type Colonne = keyof typeof ENTETES

/** Colonnes pour la correspondance : libellés affichés, champs indispensables */
const DEF_COLONNES: DefColonnes<Colonne> = {
  synonymes: ENTETES,
  libelles: {
    numero: 'N° de devis',
    date: 'Date',
    statut: 'Statut',
    etat: 'État',
    service: 'Service (métier)',
    site: 'Site (adresse)',
    designation: 'Désignation',
    client: 'Client',
    chargeAffaires: "Chargé d'affaires",
    conducteur: 'Conducteur de travaux',
    designationChantier: 'Désignation du chantier',
    montant: 'Montant HT',
    chantier: 'Chantier',
    dateRemise: 'Date de remise',
    objet: 'Objet',
    activite: 'Activité',
    etablissement: 'Établissement',
  },
  obligatoires: ['numero', 'client'],
  requis: (t) => t.numero !== undefined && t.client !== undefined,
  introuvable: 'Colonnes « N°Devis » et « Client » introuvables dans la première feuille du fichier',
}

export interface LigneDevis {
  ligne: number
  numero: string
  dateReception: Date | null
  categorie: Categorie
  /** Nom du client tel qu'écrit dans le fichier (null : à compléter) */
  client: string | null
  adresse: string
  codePostal: string | null
  ville: string | null
  descriptif: string
  commentaires: string
  /** Conducteur de travaux, sinon chargé d'affaires : rapproché des utilisateurs */
  conducteur: string | null
  montantHT: number | null
  statutADCI: StatutADCI
  resultat: ResultatDevis
  resultatLe: Date | null
  valideLe: Date | null
  envoyeLe: Date | null
  /** Code du chantier lié dans l'ancien logiciel (CHT…) */
  chantier: string | null
  /** Chargé d'affaires ADCI (nom tel quel) */
  chargeAffaires: string | null
  /** Statut et état tels que dans ADCI */
  statutOrigine: string | null
  etatOrigine: string | null
  etablissement: string | null
}

const bidon = (s: string) => cle(s) === 'anepassupprimer' || s.trim() === '><' || s.trim() === '//'
function texte(v: string | undefined, max: number): string | null {
  const s = (v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').replace(/\s+/g, ' ').trim()
  return s && !bidon(s) ? s.slice(0, max) : null
}

function montant(v: string | undefined): number | null {
  const n = Number((v ?? '').replace(/[\s €]/g, '').replace(',', '.'))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null
}

/** Service de l'ancien logiciel → catégorie (sinon déduite de l'activité et de la désignation) */
function categorie(service: string | null, ...autres: (string | null)[]): Categorie {
  const s = cle(service ?? '')
  if (s.startsWith('couverture')) return Categorie.COUVERTURE
  if (s.startsWith('plomberie')) return Categorie.PLOMBERIE
  if (s.startsWith('etancheite')) return Categorie.ETANCHEITE
  if (s.startsWith('ravalement') || s.startsWith('peinture')) return Categorie.RAVALEMENT_PEINTURE
  return categorieDepuis(...autres)
}

/** « 69 Rue La Boétie75008 Paris » → adresse, code postal, commune ; un site sans code postal reste tel quel */
export function decouperSite(site: string | null): { adresse: string; codePostal: string | null; ville: string | null } {
  if (!site) return { adresse: ADRESSE_A_COMPLETER, codePostal: null, ville: null }
  const sansPays = site.replace(/[,\s]*france\s*$/i, '')
  const m = /^(.*?)[\s,]*(\d{5})\s*([^\d,]*)$/.exec(sansPays)
  if (!m) return { adresse: site, codePostal: null, ville: null }
  const ville = m[3].trim()
  return { adresse: m[1].replace(/[\s,;-]+$/, '').trim() || site, codePostal: m[2], ville: ville || null }
}

/** Étape interne et réponse du client d'après le statut et l'état de l'ancien logiciel */
export function etapeDepuis(statut: string, etat: string, date: Date | null, remise: Date | null) {
  const s = cle(statut)
  const e = cle(etat)
  const envoye = remise ?? date
  if (e === 'annuler') return { statutADCI: StatutADCI.ANNULE, resultat: s === 'perdu' ? ResultatDevis.REFUSE : ResultatDevis.SANS_SUITE, resultatLe: date, valideLe: null, envoyeLe: null }
  if (s === 'accepte' || e === 'gagne') return { statutADCI: StatutADCI.ENVOYE, resultat: ResultatDevis.ACCEPTE, resultatLe: date, valideLe: envoye, envoyeLe: envoye }
  if (s === 'perdu' || e === 'perdu') return { statutADCI: StatutADCI.ENVOYE, resultat: ResultatDevis.REFUSE, resultatLe: date, valideLe: envoye, envoyeLe: envoye }
  const base = { resultat: ResultatDevis.EN_ATTENTE, resultatLe: null }
  if (s === 'expedie') return { ...base, statutADCI: StatutADCI.ENVOYE, valideLe: envoye, envoyeLe: envoye }
  if (e.startsWith('ok')) return { ...base, statutADCI: StatutADCI.VALIDE, valideLe: date, envoyeLe: null }
  if (s === 'avalider') return { ...base, statutADCI: StatutADCI.EN_ATTENTE_VALIDATION, valideLe: null, envoyeLe: null }
  return { ...base, statutADCI: StatutADCI.NON_TRAITE, valideLe: null, envoyeLe: null }
}

/** Lignes du classeur : l'en-tête (avec une colonne N°Devis) est cherché dans les 10 premières lignes. */
export function lireDevis(fichier: Buffer, correspondance: Correspondance = {}): { lignes: LigneDevis[]; erreurs: ErreurImport[]; colonnes: ColonnesImport } {
  const brut = lireXlsx(fichier)
  const { indexEntete, col, colonnes } = detecterColonnes(brut, DEF_COLONNES, correspondance)

  const lignes: LigneDevis[] = []
  const erreurs: ErreurImport[] = []
  const vus = new Map<string, number>()
  for (const l of brut.slice(indexEntete + 1)) {
    if (l.cellules.every((c) => !c.trim())) continue
    const brute = (c: Colonne) => (col[c] === undefined ? '' : (l.cellules[col[c]!] ?? ''))
    const numero = texte(brute('numero'), 50)
    if (!numero) {
      erreurs.push({ ligne: l.numero, message: 'N° de devis vide : ligne ignorée' })
      continue
    }
    const deja = vus.get(numero.toUpperCase())
    if (deja) {
      erreurs.push({ ligne: l.numero, message: `${numero} déjà présent ligne ${deja} : ligne ignorée` })
      continue
    }
    vus.set(numero.toUpperCase(), l.numero)

    const date = dateExcel(brute('date'))
    const remise = dateExcel(brute('dateRemise'))
    const designation = texte(brute('designation'), 5000)
    const objet = texte(brute('objet'), 1000)
    const activite = texte(brute('activite'), 100)
    const charge = texte(brute('chargeAffaires'), 200)
    const chantier = texte(brute('chantier'), 50)
    const designationChantier = texte(brute('designationChantier'), 300)
    const etat = texte(brute('etat'), 50) ?? ''
    const { adresse, codePostal, ville } = decouperSite(texte(brute('site'), 500))
    lignes.push({
      ligne: l.numero,
      numero,
      dateReception: date,
      categorie: categorie(texte(brute('service'), 50), activite, designation),
      client: texte(brute('client'), 191),
      adresse,
      codePostal,
      ville,
      descriptif: designation ?? objet ?? '',
      commentaires: [
        objet && objet !== designation && `Objet : ${objet}`,
        charge && `Chargé d’affaires : ${charge}`,
        chantier && `Chantier : ${chantier}${designationChantier ? ` – ${designationChantier}` : ''}`,
        activite && `Activité : ${activite}`,
        `Repris de l’ancien logiciel (statut : ${texte(brute('statut'), 50) ?? '—'}${etat ? `, état : ${etat}` : ''})`,
      ]
        .filter(Boolean)
        .join('\n'),
      conducteur: texte(brute('conducteur'), 200) ?? charge,
      montantHT: montant(brute('montant')),
      ...etapeDepuis(texte(brute('statut'), 50) ?? '', etat, date, remise),
      chantier: chantier && /^CHTP?\d{2}-\d+$/i.test(chantier) ? chantier.toUpperCase() : null,
      chargeAffaires: charge,
      statutOrigine: texte(brute('statut'), 30),
      etatOrigine: etat || null,
      etablissement: texte(brute('etablissement'), 60)?.toUpperCase() ?? (/^DGDP/i.test(numero) ? 'G.D. PEINTURE RAVALEMENT' : 'G.D. COUVERTURE'),
    })
  }
  return { lignes, erreurs, colonnes }
}

/** Ordre des étapes internes : un réimport ne fait jamais reculer un devis déjà avancé dans l'application */
const ORDRE: Record<StatutADCI, number> = {
  NON_TRAITE: 0,
  // Pris en charge dans l'application : un réimport « Non traité » ne le fait pas reculer
  EN_COURS: 0,
  A_VENIR: 0,
  EN_ATTENTE_VALIDATION: 1,
  VALIDE: 2,
  ENVOYE: 3,
  // Acompte suivi dans l'application : un réimport « Accepté » (Envoyé) ne le fait pas reculer
  EN_ATTENTE_ACOMPTE: 3,
  ACOMPTE_RECU: 3,
  TRANSFERE: 3,
  ANNULE: 4,
  FACTURE: 4,
  TERMINE: 4,
}
export const avance = (avant: StatutADCI, apres: StatutADCI) => ORDRE[apres] > ORDRE[avant]
