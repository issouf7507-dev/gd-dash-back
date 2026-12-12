// Suites automatiques du cycle d'une intervention (cahier des charges, section 9)
import { IssueIntervention } from '../generated/prisma/client.ts'
import { prisma } from './prisma.ts'
import { regleAffectationIntervention, regleDevisIntervention } from './taches.ts'

/**
 * Facture reliée à une intervention encore sans issue : l'intervention est clôturée « Facturée »
 * (une issue déjà choisie par le bureau est gardée).
 */
export async function cloturerFacturee(interventionId: string | null | undefined, parId: string | null) {
  if (!interventionId) return
  const { count } = await prisma.intervention.updateMany({
    where: { id: interventionId, issue: null },
    data: { issue: IssueIntervention.FACTUREE, issueMotif: null, clotureLe: new Date(), clotureParId: parId },
  })
  if (!count) return
  const i = await prisma.intervention.findUnique({ where: { id: interventionId } })
  if (i) {
    await regleAffectationIntervention(i)
    await regleDevisIntervention(i)
  }
}

/** Devis créé ou relié à la suite d'une intervention : la tâche « Établir le devis » est terminée */
export async function devisLieIntervention(interventionId: string | null | undefined) {
  if (!interventionId) return
  const i = await prisma.intervention.findUnique({ where: { id: interventionId } })
  if (i) await regleDevisIntervention(i)
}
