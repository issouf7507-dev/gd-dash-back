// Équipe, heures prévues et budget d'un chantier : comme pour les interventions, validés par la Direction ou l'Admin.
// Créés par la Direction ou l'Admin : validés d'office. Modifiés par quelqu'un d'autre : à valider de nouveau.
// Un valideur peut être choisi sur le chantier : lui seul est prévenu (notification et email) ; sinon toute la Direction et l'Admin.
// La personne qui a demandé la validation est prévenue de la décision.
import type { Chantier, Prisma } from '../../generated/prisma/client.ts'
import { ResultatDevis, Role, ValidationIntervention } from '../../generated/prisma/client.ts'
import { env } from '../../config/env.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { envoyerMail } from '../../lib/envoi-mail.ts'
import { typeChantier } from '../../lib/labels.ts'
import { logger } from '../../lib/logger.ts'
import { prisma } from '../../lib/prisma.ts'
import { notifier } from '../notifications/routes.ts'
import { htmlValidation, objetValidation, texteValidation, type DonneesValidation } from './mail-validation.ts'

export const VALIDEURS: Role[] = [Role.DIRECTION, Role.ADMIN]
export const valideChantier = (role: Role) => VALIDEURS.includes(role)

export const avecEquipe = { equipe: { select: { id: true } } } satisfies Prisma.ChantierInclude
export type ChantierAvecEquipe = Chantier & { equipe?: { id: string }[] }

/** Créé par la Direction ou l'Admin : validé d'office, sauf s'il désigne quelqu'un d'autre pour valider */
export function validationCreation(user: { id: string; role: Role }, valideurDemandeId: string | null = null) {
  return valideChantier(user.role) && (!valideurDemandeId || valideurDemandeId === user.id)
    ? { validation: ValidationIntervention.VALIDEE, valideParId: user.id, valideLe: new Date() }
    : { validation: ValidationIntervention.A_VALIDER }
}

/** Le valideur choisi doit être un compte actif de la Direction ou de l'Admin */
export async function verifierValideur(id: string | null | undefined) {
  if (!id) return
  const u = await prisma.utilisateur.findUnique({ where: { id }, select: { role: true, actif: true } })
  if (!u || !u.actif || !VALIDEURS.includes(u.role))
    throw new ValidationError({ body: { fieldErrors: { valideurDemandeId: ['Choisissez un membre actif de la Direction ou de l’Admin'] } } })
}

const jourFr = (d: Date | null) => (d ? d.toLocaleDateString('fr-FR', { timeZone: 'UTC' }) : null)

/** Détails du chantier pour l'email */
async function donneesMail(id: string): Promise<Omit<DonneesValidation, 'prenom' | 'par' | 'decision'>> {
  const c = await prisma.chantier.findUniqueOrThrow({
    where: { id },
    include: { client: { select: { nom: true } }, technicien: { select: { nom: true } }, equipe: { select: { nom: true } } },
  })
  const debut = jourFr(c.dateDebut)
  return {
    numero: c.numero,
    designation: c.designation,
    client: c.client.nom,
    adresse: [c.adresse, c.codePostal, c.ville].filter(Boolean).join(' '),
    type: typeChantier.label(c.type),
    chef: c.technicien?.nom ?? null,
    equipe: c.equipe.map((e) => e.nom).filter((n) => n !== c.technicien?.nom),
    heures: c.heuresPrevues === null ? null : Number(c.heuresPrevues),
    budget: c.budgetAlloue === null ? null : Number(c.budgetAlloue),
    plage: debut ? `du ${debut} au ${jourFr(c.dateFin ?? c.dateDebut)}` : null,
    lien: `${env.APP_URL}/chantiers/${c.id}`,
  }
}

/** Email d'une demande ou d'une décision ; un échec d'envoi n'empêche rien (il est journalisé) */
async function envoyer(destinataire: { prenom: string; email: string }, d: DonneesValidation) {
  const mode = env.VALIDATIONS_ENVOI ?? env.ENVOI_MAIL
  if (mode === 'off') return
  try {
    const donnees = { ...d, prenom: destinataire.prenom }
    await envoyerMail({ a: destinataire.email, objet: objetValidation(donnees), corps: texteValidation(donnees), html: htmlValidation(donnees) }, mode)
  } catch (err) {
    logger.warn({ err, chantier: d.numero }, 'Email de validation du chantier non envoyé')
  }
}

/**
 * Demande de validation : au valideur choisi sur le chantier, sinon à toute la Direction et l'Admin
 * (notification et email). Retient qui l'a demandée, pour la prévenir de la décision.
 */
export async function demanderValidation(c: { id: string; numero: string; valideurDemandeId?: string | null }, par: { id?: string; prenom: string; nom: string }, modifie: boolean) {
  if (par.id) await prisma.chantier.update({ where: { id: c.id }, data: { validationDemandeParId: par.id } })
  const valideurs = await prisma.utilisateur.findMany({
    where: c.valideurDemandeId ? { id: c.valideurDemandeId, actif: true } : { role: { in: VALIDEURS }, actif: true },
    select: { id: true, prenom: true, email: true },
  })
  const nomPar = `${par.prenom} ${par.nom}`.trim()
  const details = await donneesMail(c.id)
  for (const v of valideurs) {
    await notifier({
      utilisateurId: v.id,
      type: 'validation-chantier',
      titre: `Chantier ${c.numero} à valider`,
      texte: modifie ? 'Équipe, heures, budget ou plage modifiés : à valider de nouveau' : c.valideurDemandeId ? 'Vous avez été choisi pour valider l’équipe, les heures, le budget et la plage' : 'Nouveau chantier : équipe, heures, budget et plage à valider',
      lien: `/chantiers/${c.id}`,
      par: nomPar,
    })
    await envoyer(v, { ...details, prenom: v.prenom, par: nomPar, decision: null, modifie })
  }
}

/** Décision : la personne qui a demandé la validation est prévenue (sauf si c'est elle qui décide) */
export async function informerDecision(id: string, decision: 'Validée' | 'Refusée', motif: string | null, par: { id: string; prenom: string; nom: string }) {
  const c = await prisma.chantier.findUnique({ where: { id }, select: { numero: true, validationDemandePar: { select: { id: true, prenom: true, email: true, actif: true } } } })
  const demandeur = c?.validationDemandePar
  if (!c || !demandeur || !demandeur.actif || demandeur.id === par.id) return
  const nomPar = `${par.prenom} ${par.nom}`.trim()
  await notifier({
    utilisateurId: demandeur.id,
    type: 'validation-chantier',
    titre: `Chantier ${c.numero} ${decision === 'Validée' ? 'validé' : 'refusé'}`,
    texte: decision === 'Validée' ? 'Équipe, heures, budget et plage validés' : `Motif : ${motif ?? '—'}`,
    lien: `/chantiers/${id}`,
    par: nomPar,
  })
  await envoyer(demandeur, { ...(await donneesMail(id)), prenom: demandeur.prenom, par: nomPar, decision, motif })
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
