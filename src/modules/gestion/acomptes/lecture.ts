// Lecture d'un classeur d'acomptes de démarrage. Deux cas :
// - reprise de l'historique (onglets « Acomptes auto » et « Détail reprise acomptes » du classeur définitif) :
//   montants mensuels réellement saisis, en colonnes par mois ou une ligne par mois ;
// - nouveaux acomptes (modèle GKF) : facture, chantier, date, montant HT, début et durée de ventilation.
// Les colonnes sont reconnues par leur en-tête (sans accents, casse ni ponctuation), pas par leur position.
import { moisDe, type Mois } from '@gd/shared/acomptes'
import { ValidationError } from '../../../lib/app-error.ts'
import { lireClasseur, type FeuilleTableur } from '../../../lib/xlsx.ts'
import { cle, dateExcel } from '../../chantiers/import.ts'
import { colonnesImport, synonymesAvec, type ColonnesImport, type Correspondance, type DefColonnes } from '../../../lib/correspondance.ts'

export interface AcompteLu {
  facture: string
  chantier: string | null
  dateFacture: Date | null
  montantHT: number | null
  /** Premier mois de ventilation */
  debut: Mois | null
  duree: number | null
  /** Montants mensuels lus dans le fichier (reprise) */
  mensuels: { mois: Mois; montant: number }[]
  /** Anomalies signalées dans le classeur */
  anomalies: string[]
  source: { feuille: string; ligne: number }
}

export interface LectureAcomptes {
  mode: 'reprise' | 'nouveaux'
  feuilles: string[]
  acomptes: AcompteLu[]
  /** Lignes écartées : facture ou montant illisible */
  erreurs: { feuille: string; ligne: number; message: string }[]
  /** Facture présente plusieurs fois dans une même feuille (seule la première ligne est gardée) */
  doublons: { facture: string; feuille: string; lignes: number[] }[]
  /** Colonnes reconnues dans la première feuille lue, pour la correspondance */
  colonnes: ColonnesImport
}

type Champ = 'facture' | 'chantier' | 'dateFacture' | 'montant' | 'debut' | 'duree' | 'anomalie' | 'mois' | 'quotePart' | 'typeLigne' | 'ajustement'

/** En-têtes acceptés pour chaque champ (comparés par `cle`) */
export const ENTETES_ACOMPTES: Record<Champ, string[]> = {
  facture: ['facture', 'nfacture', 'nofacture', 'numfacture', 'numerofacture', 'numerodefacture', 'reffacture', 'referencefacture', 'factureacompte', 'nfactureacompte'],
  chantier: ['chantier', 'nchantier', 'nochantier', 'numerochantier', 'affaire', 'naffaire', 'codechantier', 'dossier'],
  dateFacture: ['datefacture', 'datedefacture', 'date', 'datefactureacompte'],
  montant: ['montantht', 'montant', 'acompteht', 'montantacompteht', 'montantacompte', 'montantdorigine', 'montantorigineht', 'montantaventiler', 'montanthtaventiler', 'ht'],
  debut: ['debutventilation', 'datedebutventilation', 'moisdebut', 'debut', 'datedebut', 'debuttravaux', 'travauxapartirde', 'apartirde', 'premiermois'],
  duree: ['duree', 'dureemois', 'dureeenmois', 'dureedeventilation', 'nbmois', 'nombredemois', 'dureetravaux'],
  anomalie: ['anomalie', 'anomalies', 'commentaire', 'commentaires', 'observation', 'observations', 'remarque', 'controle', 'averifier'],
  mois: ['mois', 'periode', 'moisdeventilation', 'moisventilation', 'moisdereprise'],
  quotePart: ['quotepart', 'quotepartht', 'montantmensuel', 'ventilation', 'montantventile', 'montantdumois', 'quotepartmensuelle'],
  typeLigne: ['typedeligne', 'typeligne', 'naturedeligne'],
  ajustement: ['ajustement', 'ajustementht', 'ajustementsht'],
}

/** Colonnes pour la correspondance (la reprise lit aussi des colonnes par mois, reconnues à leur en-tête de mois) */
const DEF_COLONNES: DefColonnes<Champ> = {
  synonymes: ENTETES_ACOMPTES,
  libelles: {
    facture: 'N° de facture',
    chantier: 'Chantier',
    dateFacture: 'Date de facture',
    montant: 'Montant HT',
    debut: 'Début de ventilation',
    duree: 'Durée (mois)',
    anomalie: 'Commentaire / anomalie',
    mois: 'Mois (reprise, une ligne par mois)',
    quotePart: 'Quote-part (reprise)',
    typeLigne: 'Type de ligne (reprise)',
    ajustement: 'Ajustement HT (reprise)',
  },
  obligatoires: ['facture', 'montant'],
  requis: (t) => t.facture !== undefined,
  introuvable: 'Aucune feuille avec une colonne « Facture » : vérifiez le fichier (modèle GKF ou classeur de reprise).',
}

const MOIS_COURTS: Record<string, number> = { janv: 1, jan: 1, fevr: 2, fev: 2, feb: 2, mars: 3, mar: 3, avr: 4, apr: 4, mai: 5, may: 5, juin: 6, jun: 6, juil: 7, jul: 7, aout: 8, aou: 8, aug: 8, sept: 9, sep: 9, oct: 10, nov: 11, dec: 12 }

/** En-tête de colonne mensuelle (« janv.-26 », « Janvier 2026 », « 01/2026 », date Excel…) → mois, sinon null */
export function moisEnTete(v: string): Mois | null {
  const s = v.trim()
  if (!s) return null
  // Date Excel (numéro de série) : entre 2009 et 2064
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Number(s)
    if (n > 39_800 && n < 60_000) return moisDe(new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86_400_000))
    return null
  }
  const k = s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
  const nom = /^([a-z]+)\.?[\s\-/']*(\d{4}|\d{2})$/.exec(k)
  if (nom) {
    const m = MOIS_COURTS[nom[1]] ?? MOIS_COURTS[nom[1].slice(0, 4)] ?? MOIS_COURTS[nom[1].slice(0, 3)]
    if (!m) return null
    const a = nom[2].length === 2 ? 2000 + Number(nom[2]) : Number(nom[2])
    return `${a}-${String(m).padStart(2, '0')}`
  }
  const mmaaaa = /^(\d{1,2})[/-](\d{4})$/.exec(k)
  if (mmaaaa && Number(mmaaaa[1]) >= 1 && Number(mmaaaa[1]) <= 12) return `${mmaaaa[2]}-${mmaaaa[1].padStart(2, '0')}`
  const aaaamm = /^(\d{4})[/-](\d{1,2})$/.exec(k)
  if (aaaamm && Number(aaaamm[2]) >= 1 && Number(aaaamm[2]) <= 12) return `${aaaamm[1]}-${aaaamm[2].padStart(2, '0')}`
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(k)
  if (date) return `${date[3]}-${date[2].padStart(2, '0')}`
  return null
}

/** Montant : « 1 234,56 », « 1234.56 € », « (250,00) » ; vide ou illisible → null */
export function nombre(v: string | undefined): number | null {
  let s = (v ?? '').replace(/[\s  €]/g, '')
  if (!s || s === '-') return null
  const negatif = /^\(.*\)$/.test(s)
  if (negatif) s = s.slice(1, -1)
  s = s.includes(',') && s.includes('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(',', '.')
  const n = Number(s)
  if (!Number.isFinite(n)) return null
  return Math.round((negatif ? -n : n) * 100) / 100
}

const texte = (v: string | undefined, max: number) => {
  const s = (v ?? '').replace(/\s+/g, ' ').trim()
  return s ? s.slice(0, max) : null
}

/** Mois de début : date Excel, JJ/MM/AAAA ou en-tête de mois (« déc.-26 ») */
function moisDebut(v: string | undefined): Mois | null {
  const d = dateExcel(v)
  if (d) return moisDe(d)
  return moisEnTete(v ?? '')
}

interface Colonnes {
  entete: number
  champs: Partial<Record<Champ, number>>
  mois: { col: number; mois: Mois }[]
}

/** Ligne d'en-tête (parmi les 20 premières) : celle qui nomme la facture */
function colonnes(f: FeuilleTableur, synonymes: Record<Champ, readonly string[]>): Colonnes | null {
  for (let i = 0; i < Math.min(20, f.lignes.length); i++) {
    const cellules = f.lignes[i].cellules
    const champs: Partial<Record<Champ, number>> = {}
    const mois: Colonnes['mois'] = []
    cellules.forEach((c, j) => {
      const m = moisEnTete(c)
      if (m) {
        mois.push({ col: j, mois: m })
        return
      }
      const k = cle(c)
      for (const [champ, noms] of Object.entries(synonymes) as [Champ, readonly string[]][]) {
        if (champs[champ] === undefined && noms.includes(k)) {
          champs[champ] = j
          break
        }
      }
    })
    if (champs.facture !== undefined) return { entete: i, champs, mois }
  }
  return null
}

export function lireAcomptes(buf: Buffer, correspondance: Correspondance = {}): LectureAcomptes {
  const feuilles = lireClasseur(buf)
  const synonymes = synonymesAvec(ENTETES_ACOMPTES, correspondance)
  const lues = feuilles.map((f) => ({ f, c: colonnes(f, synonymes) })).filter((x): x is { f: FeuilleTableur; c: Colonnes } => x.c !== null)
  if (!lues.length) {
    // En-têtes de la ligne la plus remplie de la première feuille, pour les associer à la main
    const premiere = feuilles[0]?.lignes.slice(0, 20) ?? []
    const probable = premiere.reduce<string[]>((m, l) => (l.cellules.filter((c) => c.trim()).length > m.filter((c) => c.trim()).length ? l.cellules : m), [])
    throw new ValidationError({ colonnes: colonnesImport(DEF_COLONNES, probable, {}) }, DEF_COLONNES.introuvable)
  }

  const reprise = lues.some(({ f, c }) => /reprise|auto/.test(cle(f.nom)) || c.mois.length > 0 || c.champs.quotePart !== undefined)
  const parFacture = new Map<string, AcompteLu>()
  const erreurs: LectureAcomptes['erreurs'] = []
  const doublons = new Map<string, LectureAcomptes['doublons'][number]>()
  // Un même mois d'une facture peut figurer dans plusieurs feuilles (« Échéancier auto » et « Détail reprise »
  // du classeur Tableau de bord) : la première feuille qui le donne fait foi, les suivantes ne s'y ajoutent pas.
  const origineMois = new Map<string, string>()
  const ajouterMois = (a: AcompteLu, mois: Mois, montant: number, feuille: string, cumul = false) => {
    const k = `${a.facture}|${mois}`
    if (!cumul) {
      const deja = origineMois.get(k)
      if (deja !== undefined && deja !== feuille) return
      origineMois.set(k, feuille)
    }
    const existant = a.mensuels.find((m) => m.mois === mois)
    if (existant) existant.montant = Math.round((existant.montant + montant) * 100) / 100
    else a.mensuels.push({ mois, montant })
  }

  for (const { f, c } of lues) {
    const vues = new Map<string, number>()
    const cell = (cellules: string[], champ: Champ) => (c.champs[champ] === undefined ? undefined : cellules[c.champs[champ]!])
    // Une ligne par mois (« Détail ») : facture + mois + quote-part
    const parLigneDeMois =
      c.champs.mois !== undefined && (c.champs.quotePart !== undefined || c.champs.montant !== undefined || c.champs.ajustement !== undefined) && !c.mois.length
    for (const l of f.lignes.slice(c.entete + 1)) {
      const facture = texte(cell(l.cellules, 'facture'), 50)?.toUpperCase() ?? null
      // Lignes de total ou de note en bas de tableau : une référence de facture porte un chiffre et tient en trois mots au plus
      if (!facture || /^total/i.test(facture) || !/\d/.test(facture) || facture.split(' ').length > 3) continue
      // Détail de reprise : seules les quotes-parts ventilées ou prévues comptent (pas les émissions ni les archives)
      const typeLigne = cle(cell(l.cellules, 'typeLigne') ?? '')
      if (typeLigne && !/^(ventile|prevu)/.test(typeLigne)) continue
      let a = parFacture.get(facture)
      if (!a) {
        a = { facture, chantier: null, dateFacture: null, montantHT: null, debut: null, duree: null, mensuels: [], anomalies: [], source: { feuille: f.nom, ligne: l.numero } }
        parFacture.set(facture, a)
      }

      if (parLigneDeMois) {
        const mois = moisDebut(cell(l.cellules, 'mois'))
        const ajustement = c.champs.quotePart === undefined && c.champs.montant === undefined
        const montant = nombre(cell(l.cellules, c.champs.quotePart !== undefined ? 'quotePart' : ajustement ? 'ajustement' : 'montant'))
        if (!mois || montant == null) {
          erreurs.push({ feuille: f.nom, ligne: l.numero, message: `${facture} : mois ou ${ajustement ? 'ajustement' : 'quote-part'} illisible` })
          continue
        }
        // Un ajustement déplace une quote-part : il s'ajoute à ce qui a été lu ailleurs
        if (montant !== 0) ajouterMois(a, mois, montant, f.nom, ajustement)
        a.chantier ??= texte(cell(l.cellules, 'chantier'), 191)
        continue
      }

      const deja = vues.get(facture)
      if (deja !== undefined) {
        const d = doublons.get(`${f.nom}|${facture}`) ?? { facture, feuille: f.nom, lignes: [deja] }
        d.lignes.push(l.numero)
        doublons.set(`${f.nom}|${facture}`, d)
        continue
      }
      vues.set(facture, l.numero)

      a.chantier ??= texte(cell(l.cellules, 'chantier'), 191)
      a.dateFacture ??= dateExcel(cell(l.cellules, 'dateFacture'))
      a.montantHT ??= nombre(cell(l.cellules, 'montant'))
      a.debut ??= moisDebut(cell(l.cellules, 'debut'))
      const duree = nombre(cell(l.cellules, 'duree'))
      a.duree ??= duree != null && Number.isInteger(duree) && duree > 0 && duree <= 120 ? duree : null
      const anomalie = texte(cell(l.cellules, 'anomalie'), 300)
      // Colonne « Contrôle » du classeur : « Soldé sur la reprise » / « OK » disent que tout va bien
      if (anomalie && !/^(ok|soldesurlareprise|solde|conforme|rien)$/.test(cle(anomalie)) && !a.anomalies.includes(anomalie)) a.anomalies.push(anomalie)
      for (const { col, mois } of c.mois) {
        const v = nombre(l.cellules[col])
        if (v == null || v === 0) continue
        ajouterMois(a, mois, v, f.nom)
      }
    }
  }

  for (const a of parFacture.values()) a.mensuels.sort((x, y) => x.mois.localeCompare(y.mois))
  const premiere = lues[0]
  return {
    mode: reprise ? 'reprise' : 'nouveaux',
    feuilles: lues.map((x) => x.f.nom),
    acomptes: [...parFacture.values()],
    erreurs,
    doublons: [...doublons.values()],
    colonnes: colonnesImport(DEF_COLONNES, premiere.f.lignes[premiere.c.entete]?.cellules ?? [], premiere.c.champs),
  }
}
