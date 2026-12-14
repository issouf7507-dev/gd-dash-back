// Import d'une liste de SAV (tableau Excel tenu jusqu'ici à la main, ou export d'un autre logiciel).
// Une ligne = un dossier. Seul l'objet (ou la description) est indispensable.
// Règles retenues :
// - n° SAV présent : le dossier de même n° est complété (une cellule vide n'efface rien), sinon créé avec ce n° ;
// - sans n° : dossier créé avec le n° suivant de l'année ; une ligne déjà importée (même objet, client et date) est ignorée ;
// - statut et prise en charge lus en clair (« Clôturé », « Sous garantie », « Facturable »…).
import { PriseEnChargeSav, StatutSav } from '../../generated/prisma/client.ts'
import { detecterColonnes, type ColonnesImport, type Correspondance, type DefColonnes } from '../../lib/correspondance.ts'
import type { ErreurImport } from '../../lib/import-referentiel.ts'
import { lireXlsx } from '../../lib/xlsx.ts'
import { cle, dateExcel } from '../chantiers/import.ts'

const ENTETES = {
  numero: ['nsav', 'numerosav', 'sav', 'ndossier', 'numerodossier', 'dossier', 'numero', 'reference', 'ref'],
  date: ['date', 'datedemande', 'datedouverture', 'ouvertle', 'datereception', 'recule', 'creele', 'datedesignalement'],
  objet: ['objet', 'motif', 'probleme', 'titre', 'designation', 'sujet'],
  description: ['description', 'detail', 'details', 'descriptif', 'desordre', 'constat'],
  client: ['client', 'syndic', 'gestionnaire', 'donneurdordre'],
  chantier: ['chantier', 'codechantier', 'nchantier', 'affaire', 'naffaire'],
  adresse: ['adresse', 'site', 'adressechantier', 'adressedusite', 'lieu'],
  codePostal: ['codepostal', 'cp'],
  ville: ['ville', 'commune'],
  statut: ['statut', 'etat', 'avancement'],
  priseEnCharge: ['priseencharge', 'garantie', 'facturation', 'facturable', 'type'],
  responsable: ['responsable', 'suivipar', 'chargedaffaires', 'technicien', 'conducteur'],
  intervention: ['intervention', 'nintervention', 'numerointervention'],
  commentaires: ['commentaires', 'commentaire', 'notes', 'observations', 'suivi', 'solution'],
  dateCloture: ['datecloture', 'datedecloture', 'closle', 'cloturele', 'dateresolution', 'datefin'],
} as const
export type ColonneSav = keyof typeof ENTETES

const DEF_COLONNES: DefColonnes<ColonneSav> = {
  synonymes: ENTETES,
  libelles: {
    numero: 'N° SAV',
    date: 'Date d’ouverture',
    objet: 'Objet',
    description: 'Description',
    client: 'Client',
    chantier: 'Chantier',
    adresse: 'Adresse',
    codePostal: 'Code postal',
    ville: 'Ville',
    statut: 'Statut',
    priseEnCharge: 'Prise en charge',
    responsable: 'Responsable',
    intervention: 'N° d’intervention',
    commentaires: 'Notes',
    dateCloture: 'Date de clôture',
  },
  obligatoires: [],
  requis: (t) => t.objet !== undefined || t.description !== undefined,
  introuvable: 'Colonne « Objet » (ou « Description ») introuvable dans la première feuille du fichier',
}

export interface LigneSav {
  ligne: number
  numero: string | null
  date: Date | null
  objet: string
  description: string
  client: string | null
  chantierCode: string | null
  adresse: string | null
  codePostal: string | null
  ville: string | null
  statut: StatutSav
  priseEnCharge: PriseEnChargeSav
  responsable: string | null
  intervention: string | null
  commentaires: string
  dateCloture: Date | null
}

function texte(v: string | undefined, max: number): string | null {
  const s = (v ?? '').replace(/[ \t]+/g, ' ').replace(/\s*\r?\n\s*/g, '\n').trim()
  return s ? s.slice(0, max) : null
}
const uneLigne = (v: string | undefined, max: number) => texte(v, max)?.replace(/\n/g, ' ') ?? null

/** « Clôturé », « Terminé » → Clos ; « Résolu », « Réglé » → Résolu ; « Planifié », « RDV pris » → Planifié ; sinon Ouvert */
export function statutLu(s: string | null, cloture: Date | null): StatutSav {
  const k = cle(s ?? '')
  if (/clos|clotur|termin|fini|archiv/.test(k)) return StatutSav.CLOS
  if (/resolu|regle|repare|fait/.test(k)) return StatutSav.RESOLU
  if (/planif|rdv|rendezvous|programme|encours/.test(k)) return StatutSav.PLANIFIE
  return cloture ? StatutSav.CLOS : StatutSav.OUVERT
}

/** « Sous garantie », « Gratuit », « Garantie décennale » → garantie ; « Facturable », « Payant », « Oui » (colonne Facturable) → facturable */
export function priseEnChargeLue(s: string | null): PriseEnChargeSav {
  const k = cle(s ?? '')
  if (!k) return PriseEnChargeSav.A_DEFINIR
  if (/nonfactur|garantie|gratuit|offert|geste/.test(k)) return PriseEnChargeSav.GARANTIE
  if (/factur|payant|oui|devis/.test(k)) return PriseEnChargeSav.FACTURABLE
  if (/^non$/.test(k)) return PriseEnChargeSav.GARANTIE
  return PriseEnChargeSav.A_DEFINIR
}

/** Lignes du classeur : l'en-tête est cherché dans les 10 premières lignes. */
export function lireSav(fichier: Buffer, correspondance: Correspondance = {}): { lignes: LigneSav[]; erreurs: ErreurImport[]; colonnes: ColonnesImport } {
  const brut = lireXlsx(fichier)
  const { indexEntete, col, colonnes } = detecterColonnes(brut, DEF_COLONNES, correspondance)
  const lignes: LigneSav[] = []
  const erreurs: ErreurImport[] = []
  const vus = new Map<string, number>()
  for (const l of brut.slice(indexEntete + 1)) {
    if (l.cellules.every((c) => !c.trim())) continue
    const brute = (c: ColonneSav) => (col[c] === undefined ? '' : (l.cellules[col[c]!] ?? ''))
    const description = texte(brute('description'), 20_000) ?? ''
    const objet = uneLigne(brute('objet'), 500) ?? uneLigne(description.split('\n')[0], 500)
    if (!objet) {
      erreurs.push({ ligne: l.numero, message: 'Ni objet ni description : ligne ignorée' })
      continue
    }
    const numero = uneLigne(brute('numero'), 50)?.toUpperCase().replace(/\s+/g, '') ?? null
    if (numero) {
      const deja = vus.get(numero)
      if (deja) {
        erreurs.push({ ligne: l.numero, message: `${numero} déjà présent ligne ${deja} : ligne ignorée` })
        continue
      }
      vus.set(numero, l.numero)
    }
    const dateCloture = dateExcel(brute('dateCloture'))
    lignes.push({
      ligne: l.numero,
      numero,
      date: dateExcel(brute('date')),
      objet,
      description,
      client: uneLigne(brute('client'), 191),
      chantierCode: uneLigne(brute('chantier'), 50)?.toUpperCase().replace(/\s+/g, '') ?? null,
      adresse: uneLigne(brute('adresse'), 500),
      codePostal: uneLigne(brute('codePostal'), 10),
      ville: uneLigne(brute('ville'), 100),
      statut: statutLu(uneLigne(brute('statut'), 50), dateCloture),
      priseEnCharge: priseEnChargeLue(uneLigne(brute('priseEnCharge'), 50)),
      responsable: uneLigne(brute('responsable'), 200),
      intervention: uneLigne(brute('intervention'), 50)?.toUpperCase().replace(/\s+/g, '') ?? null,
      commentaires: texte(brute('commentaires'), 20_000) ?? '',
      dateCloture,
    })
  }
  return { lignes, erreurs, colonnes }
}
