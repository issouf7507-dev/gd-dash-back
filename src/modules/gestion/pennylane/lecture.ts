// Lecture d'une balance ventilée exportée de Pennylane (Excel). Deux dispositions acceptées :
// - une ligne par compte (et par axe), avec débit / crédit ou solde, et éventuellement une colonne Mois ;
// - une ligne par compte avec une colonne par mois (balance mensuelle).
// Les colonnes sont reconnues par leur en-tête ; les colonnes non reconnues sont gardées comme axes de ventilation.
import { moisDe, type Mois } from '@gd/shared/acomptes'
import { ValidationError } from '../../../lib/app-error.ts'
import { lireClasseur, type FeuilleTableur } from '../../../lib/xlsx.ts'
import { cle, dateExcel } from '../../chantiers/import.ts'
import { moisEnTete, nombre } from '../acomptes/lecture.ts'

type Champ = 'compte' | 'libelle' | 'debit' | 'credit' | 'solde' | 'mois' | 'tiers'

/** En-têtes acceptés (comparés sans accents, casse ni ponctuation) : la liste des champs Pennylane acceptés */
export const ENTETES_PENNYLANE: Record<Champ, string[]> = {
  compte: ['numerodecompte', 'numerocompte', 'ncompte', 'ndecompte', 'nodecompte', 'compte', 'comptegeneral', 'comptecomptable', 'numerodecomptegeneral', 'codecompte', 'account', 'accountnumber', 'numero'],
  libelle: ['libelledecompte', 'libelleducompte', 'libellecompte', 'libelle', 'intitule', 'intituleducompte', 'nomducompte', 'accountlabel', 'label'],
  debit: ['debit', 'totaldebit', 'mouvementsdebit', 'mouvementdebit', 'debitperiode', 'debitdelaperiode', 'soldedebiteur', 'soldedebit', 'debits'],
  credit: ['credit', 'totalcredit', 'mouvementscredit', 'mouvementcredit', 'creditperiode', 'creditdelaperiode', 'soldecrediteur', 'soldecredit', 'credits'],
  solde: ['solde', 'soldeperiode', 'soldedelaperiode', 'soldefinal', 'montant', 'montantht', 'balance', 'net', 'total'],
  mois: ['mois', 'periode', 'month', 'date', 'dateecriture', 'datedecriture'],
  tiers: ['tiers', 'comptetiers', 'nomdutiers', 'libelletiers', 'fournisseur', 'thirdparty', 'contrepartie', 'fournisseurclient'],
}

/** Libellés affichés de chaque champ (écran « Champs acceptés ») */
export const LIBELLES_CHAMPS: Record<Champ, string> = {
  compte: 'Numéro de compte (obligatoire)',
  libelle: 'Libellé du compte',
  debit: 'Débit',
  credit: 'Crédit',
  solde: 'Solde (si pas de débit / crédit)',
  mois: 'Mois ou période de la ligne',
  tiers: 'Tiers ou fournisseur',
}

export interface LignePennylane {
  /** N° de la ligne dans le fichier */
  ligne: number
  compte: string
  libelle: string
  tiers: string | null
  axes: Record<string, string>
  mois: Mois | null
  /** Débit − crédit (ou solde) : une charge est positive, un avoir négatif */
  montant: number
}

export interface LecturePennylane {
  feuille: string
  disposition: 'lignes' | 'colonnesMois'
  colonnes: { champ: string; entete: string }[]
  axes: string[]
  /** Mois présents dans le fichier */
  moisDisponibles: Mois[]
  /** En-tête ou titre indiquant des soldes cumulés (depuis le début de l'exercice) */
  cumulDetecte: boolean
  lignes: LignePennylane[]
  /** Lignes écartées : totaux, sous-totaux, comptes illisibles */
  ignorees: { ligne: number; libelle: string; raison: string }[]
}

const texte = (v: string | undefined, max: number) => {
  const s = (v ?? '').replace(/\s+/g, ' ').trim()
  return s ? s.slice(0, max) : null
}

/** Compte comptable : chiffres (éventuellement suivis de lettres, comptes auxiliaires) */
const COMPTE = /^(\d{2,}[0-9A-Z]*)\b/

/** En-têtes ressemblant à un axe analytique */
const AXE = /axe|analytique|categorie|category|ventilation|section|etiquette|tag|projet|chantier|departement|centre/

/** En-têtes de comparaison avec l'exercice précédent */
const N_MOINS_1 = /n1$|nmoins1|precedent|anterieur/

function enTete(f: FeuilleTableur) {
  for (let i = 0; i < Math.min(30, f.lignes.length); i++) {
    const cellules = f.lignes[i].cellules
    const champs: Partial<Record<Champ, number>> = {}
    const mois: { col: number; mois: Mois }[] = []
    const autres: { col: number; entete: string }[] = []
    cellules.forEach((c, j) => {
      const m = moisEnTete(c)
      if (m) return void mois.push({ col: j, mois: m })
      const k = cle(c)
      if (!k) return
      for (const [champ, noms] of Object.entries(ENTETES_PENNYLANE) as [Champ, string[]][]) {
        if (champs[champ] === undefined && noms.includes(k)) {
          champs[champ] = j
          return
        }
      }
      autres.push({ col: j, entete: c.trim() })
    })
    if (champs.compte !== undefined && (champs.debit !== undefined || champs.credit !== undefined || champs.solde !== undefined || mois.length > 0))
      return { ligne: i, champs, mois, autres, cellules }
  }
  return null
}

export function lirePennylane(buf: Buffer): LecturePennylane {
  const feuilles = lireClasseur(buf)
  const trouvee = feuilles.map((f) => ({ f, e: enTete(f) })).find((x) => x.e)
  if (!trouvee?.e)
    throw new ValidationError(undefined, 'Balance illisible : aucune ligne d’en-tête avec un numéro de compte et des montants (débit, crédit, solde ou colonnes de mois).')
  const { f, e } = trouvee
  // Colonnes de comparaison N-1 (« Janvier 2025 » à côté de « Janvier 2026 ») : seul le mois le plus récent est gardé
  e.mois = e.mois.filter((m) => !e.mois.some((n) => n.mois.slice(5) === m.mois.slice(5) && n.mois > m.mois))
  const disposition = e.mois.length >= 2 && e.champs.debit === undefined && e.champs.credit === undefined ? 'colonnesMois' : 'lignes'
  // Colonnes restantes : axes de ventilation (colonnes vides ou purement numériques écartées)
  // (« Solde N-1 », « Exercice précédent » : comparaisons, pas des axes)
  const axes = e.autres.filter((a) => !N_MOINS_1.test(cle(a.entete)) && (AXE.test(cle(a.entete)) || a.entete.length <= 40))
  const titre = f.lignes
    .slice(0, e.ligne + 1)
    .flatMap((l) => l.cellules)
    .map(cle)
    .join(' ')
  const cumulDetecte = /cumul|debutdexercice|depuisledebut|cumule/.test(titre)

  const cell = (cellules: string[], champ: Champ) => (e.champs[champ] === undefined ? undefined : cellules[e.champs[champ]!])
  const lignes: LignePennylane[] = []
  const ignorees: LecturePennylane['ignorees'] = []
  const moisFichier = new Set<Mois>()

  for (const l of f.lignes.slice(e.ligne + 1)) {
    const brut = texte(cell(l.cellules, 'compte'), 60) ?? ''
    const libelleBrut = texte(cell(l.cellules, 'libelle'), 255) ?? ''
    if (!brut && !libelleBrut) continue
    const m = COMPTE.exec(brut.toUpperCase().replace(/\s/g, ''))
    if (!m || /total/i.test(brut) || /^(sous-?)?total/i.test(libelleBrut)) {
      if (l.cellules.some((c) => c.trim())) ignorees.push({ ligne: l.numero, libelle: brut || libelleBrut, raison: /total|classe/i.test(`${brut} ${libelleBrut}`) ? 'Total ou sous-total' : 'Numéro de compte illisible' })
      continue
    }
    const compte = m[1].slice(0, 20)
    // « 628800 - Divers » : le libellé peut suivre le numéro dans la même cellule
    const libelle = libelleBrut || brut.slice(m[0].length).replace(/^[\s\-–:]+/, '') || compte
    const axesLigne: Record<string, string> = {}
    for (const a of axes) {
      const v = texte(l.cellules[a.col], 191)
      if (v) axesLigne[a.entete] = v
    }
    const tiers = texte(cell(l.cellules, 'tiers'), 191)

    if (disposition === 'colonnesMois') {
      for (const { col, mois } of e.mois) {
        moisFichier.add(mois)
        const v = nombre(l.cellules[col])
        if (v == null) continue
        lignes.push({ ligne: l.numero, compte, libelle, tiers, axes: axesLigne, mois, montant: v })
      }
      continue
    }
    const debit = nombre(cell(l.cellules, 'debit'))
    const credit = nombre(cell(l.cellules, 'credit'))
    const solde = nombre(cell(l.cellules, 'solde'))
    const montant = debit != null || credit != null ? Math.round(((debit ?? 0) - (credit ?? 0)) * 100) / 100 : solde
    if (montant == null) {
      ignorees.push({ ligne: l.numero, libelle: `${compte} ${libelle}`, raison: 'Montant illisible' })
      continue
    }
    const brutMois = cell(l.cellules, 'mois')
    const d = dateExcel(brutMois)
    const mois = d ? moisDe(d) : moisEnTete(brutMois ?? '')
    if (mois) moisFichier.add(mois)
    lignes.push({ ligne: l.numero, compte, libelle, tiers, axes: axesLigne, mois, montant })
  }

  // Sous-totaux par début de compte (« 60 », « 601 ») quand le détail est aussi présent : comptés une seule fois
  const comptes = [...new Set(lignes.map((l) => l.compte))]
  const sousTotaux = new Set(comptes.filter((c) => comptes.some((d) => d !== c && d.startsWith(c))))
  const gardees = lignes.filter((l) => {
    if (!sousTotaux.has(l.compte)) return true
    ignorees.push({ ligne: l.ligne, libelle: `${l.compte} ${l.libelle}`, raison: 'Sous-total : le détail des comptes est compté' })
    return false
  })

  return {
    feuille: f.nom,
    disposition,
    colonnes: (Object.entries(e.champs) as [Champ, number][]).map(([champ, col]) => ({ champ, entete: e.cellules[col].trim() })),
    axes: axes.map((a) => a.entete),
    moisDisponibles: [...moisFichier].sort(),
    cumulDetecte,
    lignes: gardees,
    ignorees,
  }
}
