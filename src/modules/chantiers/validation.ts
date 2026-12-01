// Équipe, heures prévues et budget d'un chantier : comme pour les interventions, validés par la Direction ou l'Admin.
// Créés par la Direction ou l'Admin : validés d'office. Modifiés par quelqu'un d'autre : à valider de nouveau.
import type { Chantier, Prisma } from '../../generated/prisma/client.ts'
import { ResultatDevis, Role, ValidationIntervention } from '../../generated/prisma/client.ts'
import { ConflictError, NotFoundError } from '../../lib/app-error.ts'
import { prisma } from '../../lib/prisma.ts'
import { notifier } from '../notifications/routes.ts'

export const VALIDEURS: Role[] = [Role.DIRECTION, Role.ADMIN]
export const valideChantier = (role: Role) => VALIDEURS.includes(role)

export const avecEquipe = { equipe: { select: { id: true } } } satisfies Prisma.ChantierInclude
export type ChantierAvecEquipe = Chantier & { equipe?: { id: string }[] }

export function validationCreation(user: { id: string; role: Role }) {
  return valideChantier(user.role)
    ? { validation: ValidationIntervention.VALIDEE, valideParId: user.id, valideLe: new Date() }
    : { validation: ValidationIntervention.A_VALIDER }
}

/** Prévient la Direction et l'Admin qu'un chantier attend leur validation */
export async function demanderValidation(c: { id: string; numero: string }, par: { prenom: string; nom: string }, modifie: boolean) {
  const valideurs = await prisma.utilisateur.findMany({ where: { role: { in: VALIDEURS }, actif: true }, select: { id: true } })
  for (const v of valideurs)
    await notifier({
      utilisateurId: v.id,
      type: 'validation-chantier',
      titre: `Chantier ${c.numero} à valider`,
      texte: modifie ? 'Équipe, heures, budget ou plage modifiés : à valider de nouveau' : 'Nouveau chantier : équipe, heures, budget et plage à valider',
      lien: `/chantiers/${c.id}`,
      par: `${par.prenom} ${par.nom}`.trim(),
    })
}

export interface ChangementsEquipe {
  technicienId?: string | null
  equipeIds?: string[]
  heuresPrevues?: number | null
  budgetAlloue?: number | null
  dateDebut?: string | null
  dateFin?: string | null
}

/** Équipe, heures, budget ou plage changés : la validation est à refaire */
export function changeValidation(avant: ChantierAvecEquipe, v: ChangementsEquipe) {
  const egal = (a: Prisma.Decimal | null, b: number | null | undefined) => b === undefined || (a === null ? b === null : b !== null && Number(a) === b)
  const jour = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null)
  const equipeAvant = new Set((avant.equipe ?? []).map((e) => e.id))
  const equipe = v.equipeIds && [...new Set(v.equipeIds)].filter((id) => id !== (v.technicienId ?? avant.technicienId))
  return (
    (v.technicienId !== undefined && v.technicienId !== avant.technicienId) ||
    (equipe !== undefined && (equipe.length !== equipeAvant.size || equipe.some((id) => !equipeAvant.has(id)))) ||
    !egal(avant.heuresPrevues, v.heuresPrevues) ||
    !egal(avant.budgetAlloue, v.budgetAlloue) ||
    (v.dateDebut !== undefined && v.dateDebut !== jour(avant.dateDebut)) ||
    (v.dateFin !== undefined && v.dateFin !== jour(avant.dateFin))
  )
}

/**
 * Devis d'origine d'un chantier : il doit être validé en interne (Direction ou Admin) ou accepté par le client.
 * Renvoie son numéro, à ajouter aux devis du chantier.
 */
export async function devisValide(devisId: string) {
  const d = await prisma.devis.findUnique({ where: { id: devisId }, select: { numero: true, valideLe: true, resultat: true } })
  if (!d) throw new NotFoundError('Devis introuvable')
  if (!d.valideLe && d.resultat !== ResultatDevis.ACCEPTE)
    throw new ConflictError(`Le devis ${d.numero} n’est pas encore validé : faites-le valider (ou notez l’accord du client) avant d’ouvrir le chantier`)
  return d.numero
}
