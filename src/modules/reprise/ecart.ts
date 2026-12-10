// Rapport d'écart ADCI / GKF : pour un export ADCI (factures, règlements en cours, devis, interventions), compare
// le nombre de pièces et les montants avec GKF, liste ce qui manque de chaque côté et les montants qui diffèrent.
// Rien n'est écrit, sauf le dernier rapport de chaque module (réglage reprise.ecart.<type>) pour le revoir plus tard.
import { lireDevis } from '../devis/import.ts'
import { lireFacturesVente } from '../factures/import.ts'
import { lireInterventions } from '../interventions/import.ts'
import { prisma } from '../../lib/prisma.ts'
import { detecterType, lireReglements, type TypeReprise } from './lecture.ts'

export interface LigneEcart {
  libelle: string
  adci: number
  gkf: number
  /** Montant en euros (sinon un nombre de pièces) */
  euros?: boolean
}
export interface RapportEcart {
  type: TypeReprise
  date: string
  lignes: LigneEcart[]
  /** Dans ADCI, absentes de GKF */
  manquantes: string[]
  /** Dans GKF, absentes de ce fichier ADCI */
  absentes: string[]
  /** Même pièce, valeurs différentes */
  differences: { numero: string; champ: string; adci: string; gkf: string }[]
}

const arrondi = (n: number) => Math.round(n * 100) / 100
const euros = (n: number) => n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const somme = (t: number[]) => arrondi(t.reduce((s, n) => s + n, 0))
const MAX = 300

export const TYPES_ECART = ['factures', 'reglements', 'devis', 'interventions'] as const

export async function rapportEcart(fichier: Buffer): Promise<RapportEcart | null> {
  const { type } = detecterType(fichier)
  const date = new Date().toISOString()
  if (type === 'factures') {
    const { lignes } = lireFacturesVente(fichier)
    const gkf = await prisma.facture.findMany({ select: { numero: true, statut: true, montantTTC: true } })
    const parNumero = new Map(gkf.map((f) => [f.numero.toUpperCase(), f]))
    const valides = lignes.filter((l) => !l.annulee)
    const gkfValides = gkf.filter((f) => f.statut !== 'ANNULEE' && /^(FGD|AGD|ADG)/i.test(f.numero))
    const lus = new Set(lignes.map((l) => l.numero))
    const differences: RapportEcart['differences'] = []
    for (const l of lignes) {
      const f = parNumero.get(l.numero)
      if (!f) continue
      if (l.annulee !== (f.statut === 'ANNULEE')) differences.push({ numero: l.numero, champ: 'Statut', adci: l.statutOrigine ?? '—', gkf: f.statut === 'ANNULEE' ? 'Annulée' : f.statut === 'VALIDEE' ? 'Validée' : 'Brouillon' })
      if (Math.abs(Number(f.montantTTC) - l.montantTTC) >= 0.01) differences.push({ numero: l.numero, champ: 'Montant TTC', adci: euros(l.montantTTC), gkf: euros(Number(f.montantTTC)) })
    }
    return {
      type,
      date,
      lignes: [
        { libelle: 'Factures (hors annulées)', adci: valides.length, gkf: gkfValides.length },
        { libelle: 'Factures annulées', adci: lignes.length - valides.length, gkf: gkf.filter((f) => f.statut === 'ANNULEE').length },
        { libelle: 'Montant TTC facturé', adci: somme(valides.map((l) => l.montantTTC)), gkf: somme(gkfValides.map((f) => Number(f.montantTTC))), euros: true },
      ],
      manquantes: valides.filter((l) => !parNumero.has(l.numero)).map((l) => l.numero).slice(0, MAX),
      absentes: gkfValides.filter((f) => !lus.has(f.numero.toUpperCase())).map((f) => f.numero).slice(0, MAX),
      differences: differences.slice(0, MAX),
    }
  }
  if (type === 'reglements') {
    const { lignes } = lireReglements(fichier)
    const gkf = await prisma.facture.findMany({ where: { statut: { not: 'ANNULEE' } }, select: { numero: true, montantTTC: true, reglements: { select: { montant: true } } } })
    const reste = new Map(gkf.map((f) => [f.numero.toUpperCase(), arrondi(Number(f.montantTTC) - f.reglements.reduce((s, r) => s + Number(r.montant), 0))]))
    const ouvertes = gkf.filter((f) => (reste.get(f.numero.toUpperCase()) ?? 0) > 0.005)
    const lus = new Set(lignes.map((l) => l.numero))
    const differences: RapportEcart['differences'] = []
    for (const l of lignes) {
      const r = reste.get(l.numero)
      if (r !== undefined && l.reste !== null && Math.abs(r - l.reste) >= 0.01) differences.push({ numero: l.numero, champ: 'Reste à encaisser', adci: euros(l.reste), gkf: euros(r) })
    }
    return {
      type,
      date,
      lignes: [
        { libelle: 'Factures restant à encaisser', adci: lignes.length, gkf: ouvertes.length },
        { libelle: 'Reste à encaisser', adci: somme(lignes.map((l) => l.reste ?? 0)), gkf: somme(ouvertes.map((f) => reste.get(f.numero.toUpperCase())!)), euros: true },
      ],
      manquantes: lignes.filter((l) => !reste.has(l.numero)).map((l) => l.numero).slice(0, MAX),
      absentes: ouvertes.filter((f) => !lus.has(f.numero.toUpperCase())).map((f) => f.numero).slice(0, MAX),
      differences: differences.slice(0, MAX),
    }
  }
  if (type === 'devis') {
    const { lignes } = lireDevis(fichier)
    const gkf = await prisma.devis.findMany({ select: { numero: true, montantHT: true, statutOrigine: true, etablissement: true } })
    const parNumero = new Map(gkf.map((d) => [d.numero.toUpperCase(), d]))
    const lus = new Set(lignes.map((l) => l.numero.toUpperCase()))
    const differences: RapportEcart['differences'] = []
    for (const l of lignes) {
      const d = parNumero.get(l.numero.toUpperCase())
      if (d?.statutOrigine && l.statutOrigine && d.statutOrigine !== l.statutOrigine) differences.push({ numero: l.numero, champ: 'Statut ADCI', adci: l.statutOrigine, gkf: d.statutOrigine })
    }
    const adciDevis = lignes.filter((l) => /^DGD/i.test(l.numero))
    return {
      type,
      date,
      lignes: [
        { libelle: 'Devis (numéros DGD…)', adci: adciDevis.length, gkf: gkf.filter((d) => /^DGD/i.test(d.numero)).length },
        { libelle: 'dont G.D. Peinture Ravalement', adci: adciDevis.filter((l) => l.etablissement?.includes('PEINTURE')).length, gkf: gkf.filter((d) => /^DGD/i.test(d.numero) && d.etablissement?.includes('PEINTURE')).length },
        { libelle: 'Montant HT', adci: somme(adciDevis.map((l) => l.montantHT ?? 0)), gkf: somme(gkf.filter((d) => /^DGD/i.test(d.numero)).map((d) => Number(d.montantHT ?? 0))), euros: true },
      ],
      manquantes: adciDevis.filter((l) => !parNumero.has(l.numero.toUpperCase())).map((l) => l.numero).slice(0, MAX),
      absentes: gkf.filter((d) => /^DGD/i.test(d.numero) && !lus.has(d.numero.toUpperCase())).map((d) => d.numero).slice(0, MAX),
      differences: differences.slice(0, MAX),
    }
  }
  if (type === 'interventions') {
    const { lignes } = lireInterventions(fichier)
    const gkf = await prisma.intervention.findMany({ select: { numero: true } })
    const connus = new Set(gkf.map((i) => i.numero.toUpperCase()))
    const lus = new Set(lignes.map((l) => l.numero))
    return {
      type,
      date,
      lignes: [{ libelle: 'Interventions', adci: lignes.length, gkf: gkf.length }],
      manquantes: lignes.filter((l) => !connus.has(l.numero)).map((l) => l.numero).slice(0, MAX),
      // Toutes les interventions de GKF : une intervention créée dans GKF seulement (ITV…, test) apparaît ici
      absentes: gkf.filter((i) => !lus.has(i.numero.toUpperCase())).map((i) => i.numero).slice(0, MAX),
      differences: [],
    }
  }
  return null
}
