// « Sans objet » : un devis traité (envoyé, transféré, annulé, clos, ou dont le client a répondu) n'attend plus de passage.
// Il ne doit plus apparaître « À planifier ». Règle appliquée par l'API après chaque écriture d'un devis.
import { Planification, Prisma, ResultatDevis, StatutADCI } from '../../generated/prisma/client.ts'
import { prisma } from '../../lib/prisma.ts'

const TRAITES: StatutADCI[] = [StatutADCI.ENVOYE, StatutADCI.EN_ATTENTE_ACOMPTE, StatutADCI.ACOMPTE_RECU, StatutADCI.TRANSFERE, StatutADCI.ANNULE, StatutADCI.FACTURE, StatutADCI.TERMINE]

type EtatDevis = { planification: Planification; datePassage: Date | null; statutADCI: StatutADCI; resultat: ResultatDevis }

/** Le devis est « À planifier » sans date alors qu'il est déjà traité : il doit passer « Sans objet ». */
export const doitEtreSansObjet = (d: EtatDevis) =>
  d.planification === Planification.A_PLANIFIER && !d.datePassage && (TRAITES.includes(d.statutADCI) || d.resultat !== ResultatDevis.EN_ATTENTE)

/** Même condition, pour une mise à jour groupée */
const OU_SANS_OBJET: Prisma.DevisWhereInput = {
  planification: Planification.A_PLANIFIER,
  datePassage: null,
  OR: [{ statutADCI: { in: TRAITES } }, { resultat: { not: ResultatDevis.EN_ATTENTE } }],
}

/** Passe en « Sans objet » les devis concernés (tous, ou ceux donnés). Renvoie le nombre de devis modifiés. */
export async function alignerPlanification(ids?: string[]): Promise<number> {
  if (ids && !ids.length) return 0
  const { count } = await prisma.devis.updateMany({ where: { ...OU_SANS_OBJET, ...(ids && { id: { in: ids } }) }, data: { planification: Planification.SANS_OBJET } })
  return count
}

/** Étapes de l'acompte : n'existent que pour un devis accepté par le client */
export const STATUTS_ACOMPTE: StatutADCI[] = [StatutADCI.EN_ATTENTE_ACOMPTE, StatutADCI.ACOMPTE_RECU]

/**
 * Statut qui suit la réponse du client, sur un devis dont le statut n'a pas été choisi dans la même saisie :
 * accepté alors qu'il était « Envoyé » → « En attente d'acompte » ; réponse retirée ou changée → retour à « Envoyé ».
 * Renvoie le nouveau statut, ou null s'il ne change pas.
 */
export function statutApresReponse(statut: StatutADCI, resultat: ResultatDevis): StatutADCI | null {
  if (resultat === ResultatDevis.ACCEPTE && statut === StatutADCI.ENVOYE) return StatutADCI.EN_ATTENTE_ACOMPTE
  if (resultat !== ResultatDevis.ACCEPTE && STATUTS_ACOMPTE.includes(statut)) return StatutADCI.ENVOYE
  return null
}
