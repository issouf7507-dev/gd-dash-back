// Gestionnaire de tâches : création (manuelle ou par une règle), historique et format de réponse.
// Une règle (ex. intervention.affectation) ne crée qu'une tâche ouverte par dossier, et la termine elle-même
// quand l'opération est faite : le statut suit l'opération métier.
import type { EvenementTache as EvenementTacheDto, ModuleTache, MotifBlocage, Tache as TacheDto } from '@gd/shared/taches'
import { Prisma, StatutTache, type EvenementTache, type Tache } from '../generated/prisma/client.ts'
import { notifier } from '../modules/notifications/routes.ts'
import { isoDate } from './dates.ts'
import { prioriteTache, statutTache } from './labels.ts'
import { logger } from './logger.ts'
import { isUniqueViolation } from './prisma-errors.ts'
import { prisma } from './prisma.ts'

export const STATUTS_CLOS_CLES: StatutTache[] = [StatutTache.VALIDEE, StatutTache.TERMINEE, StatutTache.ANNULEE]

type AvecHistorique = Tache & { evenements?: (EvenementTache & { user: { prenom: string; nom: string } | null })[] }

export function toTacheDto(t: AvecHistorique): TacheDto {
  return {
    id: t.id,
    reference: t.reference,
    intitule: t.intitule,
    description: t.description,
    statut: statutTache.label(t.statut),
    priorite: prioriteTache.label(t.priorite),
    module: t.module as ModuleTache,
    dossierId: t.dossierId,
    dossierNumero: t.dossierNumero,
    demandeurId: t.demandeurId,
    responsableId: t.responsableId,
    suppleantId: t.suppleantId,
    associes: Array.isArray(t.associes) ? (t.associes as string[]) : [],
    debutPrevu: isoDate(t.debutPrevu),
    echeance: isoDate(t.echeance),
    dureeEstimeeMin: t.dureeEstimeeMin,
    blocageMotif: (t.blocageMotif as MotifBlocage | null) ?? null,
    regle: t.regle,
    affecteeLe: t.affecteeLe?.toISOString() ?? null,
    termineeLe: t.termineeLe?.toISOString() ?? null,
    creeLe: t.createdAt.toISOString(),
    modifieLe: t.updatedAt.toISOString(),
    ...(t.evenements && {
      historique: t.evenements.map(
        (e): EvenementTacheDto => ({
          id: e.id,
          type: e.type as EvenementTacheDto['type'],
          auteur: e.user ? `${e.user.prenom} ${e.user.nom}`.trim() : null,
          avant: e.avant,
          apres: e.apres,
          texte: e.texte,
          le: e.createdAt.toISOString(),
        }),
      ),
    }),
  }
}

/** Prochaine référence de l'année : TCH26-00001 */
async function prochaineReference() {
  const prefixe = `TCH${String(new Date().getFullYear()).slice(2)}-`
  const derniere = await prisma.tache.findFirst({ where: { reference: { startsWith: prefixe } }, orderBy: { reference: 'desc' }, select: { reference: true } })
  const n = derniere ? Number(derniere.reference.slice(prefixe.length)) + 1 : 1
  return `${prefixe}${String(n).padStart(5, '0')}`
}

export type NouvelleTache = Omit<Prisma.TacheUncheckedCreateInput, 'reference' | 'id'>

/** Crée la tâche avec sa référence (nouvel essai si deux créations prennent la même), son historique et la notification du responsable */
export async function creerTache(data: NouvelleTache, auteurId: string | null, auteurNom?: string) {
  for (let essai = 0; ; essai++) {
    try {
      const t = await prisma.tache.create({
        data: {
          ...data,
          reference: await prochaineReference(),
          ...(data.responsableId && { affecteeLe: new Date() }),
          evenements: { create: { type: 'creation', userId: auteurId, texte: data.regle ? 'Créée automatiquement' : null } },
        },
      })
      if (t.responsableId && t.responsableId !== auteurId) await notifierAffectation(t, auteurNom ?? 'GKF')
      return t
    } catch (err) {
      if (!isUniqueViolation(err) || essai >= 4) throw err
    }
  }
}

export const notifierAffectation = (t: Pick<Tache, 'id' | 'reference' | 'intitule' | 'responsableId'>, par: string) =>
  t.responsableId
    ? notifier({ utilisateurId: t.responsableId, type: 'tache', titre: `Tâche ${t.reference} : ${t.intitule}`, texte: 'Une tâche vous est affectée.', lien: `/taches/${t.id}`, par })
    : Promise.resolve()

/** Personne désignée par une fonction, si elle est seule à l'avoir (sinon la tâche reste « À affecter » pour le référent) */
async function seulTitulaire(fonction: string) {
  const actifs = await prisma.utilisateur.findMany({ where: { actif: true }, select: { id: true, fonctions: true } })
  const titulaires = actifs.filter((u) => Array.isArray(u.fonctions) && (u.fonctions as string[]).includes(fonction))
  return titulaires.length === 1 ? titulaires[0].id : null
}

export interface Regle {
  regle: string
  module: ModuleTache
  dossierId: string
  dossierNumero: string
  intitule: string
  description?: string
  /** Fonction du responsable désigné d'office (s'il est le seul à l'avoir) */
  fonction?: string
  /** Responsable désigné d'office (prioritaire sur la fonction) */
  responsableId?: string | null
  /** Faut-il une tâche ouverte ? Sinon celle qui existe est terminée (opération faite) ou annulée */
  ouverte: boolean
  /** Dossier abandonné (annulé, supprimé) : la tâche ouverte est annulée, pas terminée */
  abandon?: boolean
}

/** Crée la tâche de la règle si elle manque, ou clôt celle qui reste ouverte. Un échec est noté sans faire échouer l'action métier. */
export async function synchroniserRegle(r: Regle) {
  try {
    const ouverte = await prisma.tache.findFirst({ where: { regle: r.regle, dossierId: r.dossierId, statut: { notIn: STATUTS_CLOS_CLES } } })
    if (r.ouverte && !ouverte) {
      const responsableId = r.responsableId || (r.fonction ? await seulTitulaire(r.fonction) : null)
      await creerTache(
        {
          intitule: `${r.intitule} · ${r.dossierNumero}`.slice(0, 200),
          description: r.description ?? '',
          module: r.module,
          dossierId: r.dossierId,
          dossierNumero: r.dossierNumero,
          regle: r.regle,
          responsableId,
          statut: responsableId ? StatutTache.AFFECTEE : StatutTache.A_AFFECTER,
        },
        null,
      )
    } else if (!r.ouverte && ouverte) {
      const statut = r.abandon ? StatutTache.ANNULEE : StatutTache.TERMINEE
      await prisma.tache.update({
        where: { id: ouverte.id },
        data: {
          statut,
          blocageMotif: null,
          termineeLe: new Date(),
          evenements: {
            create: {
              type: 'statut',
              avant: statutTache.label(ouverte.statut),
              apres: statutTache.label(statut),
              texte: r.abandon ? 'Dossier annulé ou supprimé' : 'Opération faite dans le dossier',
            },
          },
        },
      })
    }
  } catch (err) {
    logger.warn({ err, regle: r.regle, dossier: r.dossierNumero }, 'Tâche automatique non synchronisée')
  }
}

/* ─── Règles du lot 1 ───────────────────────────────────── */

type InterventionPourRegle = {
  id: string
  numero: string
  datePassage: Date | null
  technicienId: string | null
  planification: string
  statutADCI: string
  issue?: string | null
}

/** Intervention à programmer → « Affecter les ressources » (responsable planning) ; terminée dès qu'elle a une date et un technicien */
export function regleAffectationIntervention(i: InterventionPourRegle, supprimee = false) {
  const abandon = supprimee || i.planification === 'ANNULE' || i.statutADCI === 'ANNULE'
  // Facturée ou terminée dans l'ancien logiciel : plus rien à programmer (tâche terminée)
  const close = i.statutADCI === 'FACTURE' || i.statutADCI === 'TERMINE' || !!i.issue
  return synchroniserRegle({
    regle: 'intervention.affectation',
    module: 'intervention',
    dossierId: i.id,
    dossierNumero: i.numero,
    intitule: 'Affecter les ressources',
    description: 'Intervention à programmer : date de passage et technicien.',
    fonction: 'responsable-planning',
    ouverte: !abandon && !close && (!i.datePassage || !i.technicienId),
    abandon,
  })
}

/**
 * Intervention clôturée « Devis à faire » → « Établir le devis » (chargé d'affaires du client, sinon le seul chargé
 * d'affaires) ; terminée dès qu'un devis est créé à la suite de l'intervention, annulée si l'issue change ou si
 * l'intervention est annulée.
 */
export async function regleDevisIntervention(
  i: { id: string; numero: string; issue?: string | null; planification: string; statutADCI: string; clientId: string },
  supprimee = false,
) {
  const abandon = supprimee || i.planification === 'ANNULE' || i.statutADCI === 'ANNULE' || i.issue !== 'DEVIS_A_FAIRE'
  const [devis, client] = await Promise.all([
    abandon ? 0 : prisma.devis.count({ where: { interventionOrigineId: i.id } }),
    prisma.client.findUnique({ where: { id: i.clientId }, select: { chargeAffairesId: true } }),
  ])
  return synchroniserRegle({
    regle: 'intervention.devis',
    module: 'intervention',
    dossierId: i.id,
    dossierNumero: i.numero,
    intitule: 'Établir le devis',
    description: 'Intervention clôturée « Devis à faire » : chiffrer les travaux et créer le devis lié à l’intervention.',
    responsableId: client?.chargeAffairesId ?? null,
    fonction: 'charge-affaires',
    ouverte: !abandon && devis === 0,
    // Devis créé : tâche terminée ; issue changée, intervention annulée ou supprimée : tâche annulée
    abandon,
  })
}

/** Dossiers supprimés : leurs tâches ouvertes sont annulées */
export async function annulerTachesDossier(module: ModuleTache, ids: string[]) {
  const ouvertes = await prisma.tache.findMany({ where: { module, dossierId: { in: ids }, statut: { notIn: STATUTS_CLOS_CLES } }, select: { id: true, statut: true } })
  for (const t of ouvertes)
    await prisma.tache.update({
      where: { id: t.id },
      data: { statut: StatutTache.ANNULEE, termineeLe: new Date(), blocageMotif: null, evenements: { create: { type: 'statut', avant: statutTache.label(t.statut), apres: 'Annulée', texte: 'Dossier supprimé' } } },
    })
}
