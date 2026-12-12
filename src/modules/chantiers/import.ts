// Import de la bibliothèque chantiers exportée de l'ancien logiciel (Code, Désignation, Client, Chargé d'Affaires,
// Conducteur Trx, Adresse, Démarrage, Livraison, Montant Marché).
// Règles retenues :
// - lignes de service ignorées (codes autres que CHT…/CHTP…, formations CFA, réservations « A NE PAS SUPPRIMER ») ;
// - catégorie déduite de la colonne Activité si elle existe, sinon des mots de la désignation (Couverture par défaut) ;
// - statut déduit de l'étape si elle existe, sinon des dates (livré : Terminé, démarré : En cours, sinon À venir) ;
// - adresse manquante : « À compléter » ; client manquant : client « À COMPLÉTER » ;
// - client inconnu : créé ; chargé d'affaires et conducteur rapprochés des utilisateurs par leur nom.
// Un chantier déjà en base (même numéro) est seulement complété : client, catégorie et statut ne sont pas modifiés.
import { detecterColonnes, type ColonnesImport, type Correspondance, type DefColonnes } from '../../lib/correspondance.ts'
import { Categorie, StatutChantier } from '../../generated/prisma/client.ts'
import type { ErreurImport } from '../../lib/import-referentiel.ts'
import { lireXlsx } from '../../lib/xlsx.ts'

export const ADRESSE_A_COMPLETER = 'À compléter'
export const CLIENT_A_COMPLETER = 'À COMPLÉTER'

/** Comparaison de libellés : sans accents, casse, espaces ni ponctuation */
export const cle = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')

const mots = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

const ENTETES = {
  numero: ['code', 'numero', 'nchantier', 'numerochantier', 'codechantier'],
  designation: ['designation', 'libelle', 'objet'],
  client: ['client', 'raisonsociale'],
  chargeAffaires: ['chargedaffaires', 'chargeaffaires', 'chargedaffaire'],
  conducteur: ['conducteurtrx', 'conducteurtravaux', 'conducteurdetravaux', 'conducteur'],
  adresse: ['adresse', 'adressechantier', 'adressedestravaux'],
  codePostal: ['cp', 'codepostal'],
  ville: ['commune', 'ville'],
  dateDebut: ['demarrage', 'datededemarrage', 'debut', 'datededebut'],
  dateFin: ['livraison', 'datedelivraison', 'fin', 'datedefin'],
  montant: ['montantmarche', 'montantmarcheht', 'montantht', 'montant'],
  activite: ['activite', 'categorie', 'service'],
  etape: ['etape', 'statut', 'etat'],
} as const
type Colonne = keyof typeof ENTETES

/** Colonnes pour la correspondance : libellés affichés, champs indispensables */
const DEF_COLONNES: DefColonnes<Colonne> = {
  synonymes: ENTETES,
  libelles: {
    numero: 'Code chantier',
    designation: 'Désignation',
    client: 'Client',
    chargeAffaires: "Chargé d'affaires",
    conducteur: 'Conducteur de travaux',
    adresse: 'Adresse',
    codePostal: 'Code postal',
    ville: 'Commune',
    dateDebut: 'Date de début',
    dateFin: 'Date de fin',
    montant: 'Montant',
    activite: 'Activité',
    etape: 'Étape',
  },
  obligatoires: ['numero'],
  requis: (t) => t.numero !== undefined && (t.client !== undefined || t.designation !== undefined),
  introuvable: 'Colonnes « Code » et « Client » (ou « Désignation ») introuvables dans la première feuille du fichier',
}

export interface LigneChantier {
  ligne: number
  numero: string
  designation: string | null
  /** Nom du client tel qu'écrit dans le fichier (null : à compléter) */
  client: string | null
  chargeAffaires: string | null
  conducteur: string | null
  adresse: string | null
  codePostal: string | null
  ville: string | null
  dateDebut: Date | null
  dateFin: Date | null
  montantMarcheHT: number | null
  categorie: Categorie
  statut: StatutChantier
}

/** « A NE PAS SUPPRIMER » sert de valeur bidon dans l'ancien logiciel */
const bidon = (s: string) => cle(s) === 'anepassupprimer' || s.trim() === '><'

function texte(v: string | undefined, max: number): string | null {
  const s = (v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').replace(/\s+/g, ' ').trim()
  return s && !bidon(s) ? s.slice(0, max) : null
}

/** Date Excel (numéro de série, JJ/MM/AAAA ou JJ/MM/AA) → minuit UTC */
export function dateExcel(v: string | undefined): Date | null {
  const s = (v ?? '').trim()
  if (!s) return null
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Math.floor(Number(s))
    // Numéro de série Excel : en dessous de 1900 (« 1 », « 0 »), une date vide
    return n > 366 ? new Date(Date.UTC(1899, 11, 30) + n * 86_400_000) : null
  }
  // JJ/MM/AAAA ou JJ/MM/AA (« 16/10/25 00:00 » : années 2000)
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/.exec(s)
  if (m) {
    const an = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])
    return an >= 1900 ? new Date(Date.UTC(an, Number(m[2]) - 1, Number(m[1]))) : null
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  return iso && Number(iso[1]) >= 1900 ? new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))) : null
}

function montant(v: string | undefined): number | null {
  const n = Number((v ?? '').replace(/[\s €]/g, '').replace(',', '.'))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null
}

/** Mots-clés de chaque catégorie : la première trouvée dans le texte l'emporte. */
const MOTS_CATEGORIE: [Categorie, RegExp][] = [
  [Categorie.PLOMBERIE, /plomberie|plombier|chauff|sanitaire|chaudiere|canalisation|robinet|\bwc\b|\beaux?\b|evacuation|vidage|vidange|baignoire|collecteur|tuyau|\btube\b|egout|vanne|ballon/],
  [Categorie.ETANCHEITE, /etancheite|etanche|toiture terrasse|toiture-terrasse|releves?\b/],
  [Categorie.RAVALEMENT_PEINTURE, /ravalement|peinture|facade|fissure|revernissage|enduit/],
  [Categorie.COUVERTURE, /couverture|couvreur|toiture|zinc|zinguerie|ardoise|cheneau|gouttiere|lucarne|velux|cheminee|tuile|comble|souche|chatiere/],
]

export function categorieDepuis(...textes: (string | null)[]): Categorie {
  for (const t of textes) {
    if (!t) continue
    const s = t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    let meilleure: { cat: Categorie; pos: number } | null = null
    for (const [cat, re] of MOTS_CATEGORIE) {
      const m = re.exec(s)
      if (m && (!meilleure || m.index < meilleure.pos)) meilleure = { cat, pos: m.index }
    }
    if (meilleure) return meilleure.cat
  }
  return Categorie.COUVERTURE
}

export function statutDepuis(etape: string | null, debut: Date | null, fin: Date | null, aujourdhui = new Date()): StatutChantier {
  const e = cle(etape ?? '')
  if (e.startsWith('prepa')) return StatutChantier.A_VENIR
  if (e.startsWith('demarr') || e === 'encours') return StatutChantier.EN_COURS
  if (e.startsWith('termin') || e.startsWith('archiv')) return StatutChantier.TERMINE
  if (e.startsWith('annul')) return StatutChantier.ANNULE
  if (fin && fin <= aujourdhui) return StatutChantier.TERMINE
  if (debut && debut <= aujourdhui) return StatutChantier.EN_COURS
  return StatutChantier.A_VENIR
}

const NUMERO_CHANTIER = /^CHTP?\d{2}-\d+$/i

/** Lignes du classeur : l'en-tête (avec une colonne Code) est cherché dans les 10 premières lignes. */
export function lireChantiers(fichier: Buffer, aujourdhui = new Date(), correspondance: Correspondance = {}): { lignes: LigneChantier[]; erreurs: ErreurImport[]; colonnes: ColonnesImport } {
  const brut = lireXlsx(fichier)
  const { indexEntete, col, colonnes } = detecterColonnes(brut, DEF_COLONNES, correspondance)

  const lignes: LigneChantier[] = []
  const erreurs: ErreurImport[] = []
  const vus = new Map<string, number>()
  for (const l of brut.slice(indexEntete + 1)) {
    if (l.cellules.every((c) => !c.trim())) continue
    const brute = (c: Colonne) => (col[c] === undefined ? '' : (l.cellules[col[c]!] ?? ''))
    const ignorer = (message: string) => erreurs.push({ ligne: l.numero, message })

    const numero = brute('numero').trim()
    if (!NUMERO_CHANTIER.test(numero)) {
      ignorer(numero ? `« ${numero} » n’est pas un numéro de chantier (CHT…) : ligne de service ignorée` : 'Code vide : ligne ignorée')
      continue
    }
    const designation = texte(brute('designation'), 500)
    if (designation && /\b(cfa|formation)\b/i.test(designation)) {
      ignorer(`${numero} : formation (${designation}) ignorée`)
      continue
    }
    if (!designation && bidon(brute('client'))) {
      ignorer(`${numero} : réservation « A NE PAS SUPPRIMER » ignorée`)
      continue
    }
    const deja = vus.get(numero.toUpperCase())
    if (deja) {
      ignorer(`${numero} déjà présent ligne ${deja} : ligne ignorée`)
      continue
    }
    vus.set(numero.toUpperCase(), l.numero)

    const dateDebut = dateExcel(brute('dateDebut'))
    const dateFin = dateExcel(brute('dateFin'))
    const cp = texte(brute('codePostal'), 10)
    lignes.push({
      ligne: l.numero,
      numero: numero.toUpperCase(),
      designation,
      client: texte(brute('client'), 191),
      chargeAffaires: texte(brute('chargeAffaires'), 200),
      conducteur: texte(brute('conducteur'), 200),
      adresse: texte(brute('adresse'), 500),
      codePostal: cp && /^\d{4}$/.test(cp) ? `0${cp}` : cp,
      ville: texte(brute('ville'), 100),
      dateDebut,
      dateFin,
      montantMarcheHT: montant(brute('montant')),
      categorie: categorieDepuis(texte(brute('activite'), 200), designation),
      statut: statutDepuis(texte(brute('etape'), 50), dateDebut, dateFin, aujourdhui),
    })
  }
  return { lignes, erreurs, colonnes }
}

export interface Personne {
  id: string
  prenom: string
  nom: string
}

/**
 * Utilisateur désigné par un nom de l'ancien logiciel (« M TRAORE », « HAMADY TRAORE », « GANDEGA Kassa ») :
 * tous les mots de son prénom + nom doivent s'y retrouver (une initiale suffit), dont au moins un en entier.
 * Plusieurs candidats aussi bons : aucun (on ne devine pas).
 */
export function trouverPersonne(nom: string | null, personnes: Personne[]): string | null {
  if (!nom) return null
  const cherches = mots(nom)
  let meilleur: { id: string; score: number } | null = null
  let ex = false
  for (const p of personnes) {
    const siens = mots(`${p.prenom} ${p.nom}`)
    if (!siens.length) continue
    let entiers = 0
    const ok = siens.every((t) =>
      cherches.some((c) => {
        if (c === t) return ++entiers > 0
        return (c.length === 1 && t.startsWith(c)) || (t.length === 1 && c.startsWith(t))
      }),
    )
    if (!ok || !entiers) continue
    const score = entiers * 10 + siens.length
    if (!meilleur || score > meilleur.score) {
      meilleur = { id: p.id, score }
      ex = false
    } else if (score === meilleur.score) ex = true
  }
  return meilleur && !ex ? meilleur.id : null
}
