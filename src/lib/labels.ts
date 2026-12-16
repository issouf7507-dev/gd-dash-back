// Correspondance clés Prisma ↔ libellés affichés par le front (@gd/shared/types).
// Le client Prisma manipule les clés (ex. CHARGE_AFFAIRES) ; l'API n'expose que les libellés.
import {
  type Categorie as CategorieLabel,
  type Planification as PlanificationLabel,
  type OrigineDevis as OrigineDevisLabel,
  type TypeDevis as TypeDevisLabel,
  type StatutADCI as StatutADCILabel,
  type StatutConducteur as StatutConducteurLabel,
  type TypeClient as TypeClientLabel,
  type StatutClient as StatutClientLabel,
  type FonctionContact as FonctionContactLabel,
  type Role as RoleLabel,
  type NiveauRelance as NiveauRelanceLabel,
  type Relance,
  type StatutChantier as StatutChantierLabel,
  type StatutFactureSaisi,
  type TypeIntervenant as TypeIntervenantLabel,
  type TypeChantier as TypeChantierLabel,
  type ValidationIntervention as ValidationInterventionLabel,
} from '@gd/shared/types'
import {
  Categorie,
  DestinataireRelance,
  NiveauRelance,
  Planification,
  RelanceDevis,
  ResultatDevis,
  OrigineDevis,
  TypeDevis,
  Role,
  StatutClient,
  FonctionContact,
  StatutADCI,
  StatutChantier,
  StatutConducteur,
  StatutFacture,
  StatutDemande,
  BoiteDemande,
  StatutSav,
  PriseEnChargeSav,
  StatutImport,
  TypeSuiviDevis,
  TypeClient,
  TypeIntervenant,
  TypeChantier,
  ValidationIntervention,
  NatureHeure,
  ThemeSuivi,
} from '../generated/prisma/client.ts'
import type { NatureHeure as NatureHeureLabel, ThemeSuivi as ThemeSuiviLabel } from '@gd/shared/techniciens'
import type { PrioriteTache as PrioriteTacheLabel, StatutTache as StatutTacheLabel } from '@gd/shared/taches'
import type { PrioriteTache as PrioriteTacheCle, StatutTache as StatutTacheCle } from '../generated/prisma/client.ts'
import type {
  IssueIntervention as IssueInterventionLabel,
  OrigineIntervention as OrigineInterventionLabel,
  TypeIntervention as TypeInterventionLabel,
} from '@gd/shared/interventions'
import type {
  IssueIntervention as IssueInterventionCle,
  OrigineIntervention as OrigineInterventionCle,
  TypeIntervention as TypeInterventionCle,
} from '../generated/prisma/client.ts'
import type { StatutRetenue as StatutRetenueCle } from '../generated/prisma/client.ts'
import type { StatutRetenue as StatutRetenueLabel } from '@gd/shared/retenues'
import type { EtatRapport as EtatRapportCle } from '../generated/prisma/client.ts'
import type { EtatRapport as EtatRapportLabel } from '@gd/shared/rapports'

export const ROLE_LABELS: Record<Role, RoleLabel> = {
  DIRECTION: 'Direction',
  ADMIN: 'Admin',
  CHARGE_AFFAIRES: "Chargé d'affaires",
  CONDUCTEUR: 'Conducteur de travaux',
  ADCI: 'ADCI',
}

const ROLE_KEYS = Object.fromEntries(Object.entries(ROLE_LABELS).map(([k, v]) => [v, k])) as Record<RoleLabel, Role>

export const roleLabel = (r: Role): RoleLabel => ROLE_LABELS[r]
export const roleKey = (label: RoleLabel): Role => ROLE_KEYS[label]
export { Role }

// ─── Devis ───────────────────────────────────────────────────

/** Table clé Prisma ↔ libellé, dans les deux sens. */
function mapping<K extends string, L extends string>(labels: Record<K, L>) {
  const keys = Object.fromEntries(Object.entries(labels).map(([k, v]) => [v, k])) as Record<L, K>
  return { label: (k: K): L => labels[k], key: (l: L): K => keys[l] }
}

export const categorie = mapping<Categorie, CategorieLabel>({
  COUVERTURE: 'Couverture',
  PLOMBERIE: 'Plomberie',
  ETANCHEITE: 'Étanchéité',
  RAVALEMENT_PEINTURE: 'Ravalement / Peinture',
})
export const planification = mapping<Planification, PlanificationLabel>({
  A_PLANIFIER: 'À planifier',
  PLANIFIE: 'Planifié',
  EN_ATTENTE: 'En attente',
  ANNULE: 'Annulé',
  SANS_OBJET: 'Sans objet',
})
export const statutADCI = mapping<StatutADCI, StatutADCILabel>({
  NON_TRAITE: 'Non traité',
  EN_COURS: 'En cours',
  EN_ATTENTE_VALIDATION: 'En attente validation',
  VALIDE: 'Validé',
  ENVOYE: 'Envoyé',
  EN_ATTENTE_ACOMPTE: 'En attente d’acompte',
  ACOMPTE_RECU: 'Acompte reçu',
  TRANSFERE: 'Transféré',
  A_VENIR: 'À venir',
  ANNULE: 'Annulé',
  FACTURE: 'Facturé',
  TERMINE: 'Terminé',
})
export const statutConducteur = mapping<StatutConducteur, StatutConducteurLabel>({ A_VERIFIER: 'À vérifier', VALIDE: 'Validé' })
export const relanceDevis = mapping<RelanceDevis, 'OUI' | 'NON' | 'RAS'>({ OUI: 'OUI', NON: 'NON', RAS: 'RAS' })
export const origineDevis = mapping<OrigineDevis, OrigineDevisLabel>({
  MAIL_CLIENT: 'Mail client',
  TELEPHONE: 'Téléphone',
  VISITE_COMMERCIALE: 'Visite commerciale',
  SUITE_INTERVENTION: 'Suite à intervention',
})
export const typeDevis = mapping<TypeDevis, TypeDevisLabel>({
  RENOVATION: 'Rénovation',
  REPARATION: 'Réparation',
  DEPANNAGE: 'Dépannage',
  CONTRAT: 'Contrat',
})
export const resultatDevis = mapping<ResultatDevis, 'En attente' | 'Accepté' | 'Refusé' | 'Sans suite'>({
  EN_ATTENTE: 'En attente',
  ACCEPTE: 'Accepté',
  REFUSE: 'Refusé',
  SANS_SUITE: 'Sans suite',
})
export const typeSuiviDevis = mapping<TypeSuiviDevis, 'Validation demandée' | 'Validé' | 'Validation refusée' | 'Envoyé au client' | 'Relance'>({
  DEMANDE_VALIDATION: 'Validation demandée',
  VALIDE: 'Validé',
  VALIDATION_REFUSEE: 'Validation refusée',
  ENVOYE: 'Envoyé au client',
  RELANCE: 'Relance',
})
export const statutImport = mapping<StatutImport, 'À vérifier' | 'Importé' | 'Ignoré' | 'Erreur'>({
  A_VERIFIER: 'À vérifier',
  IMPORTE: 'Importé',
  IGNORE: 'Ignoré',
  ERREUR: 'Erreur',
})
export const statutDemande = mapping<StatutDemande, 'À traiter' | 'Devis créé' | 'Intervention créée' | 'Chantier créé' | 'Facture rattachée' | 'Ignorée' | 'Erreur' | 'Dossier SAV'>({
  A_TRAITER: 'À traiter',
  DEVIS_CREE: 'Devis créé',
  INTERVENTION_CREEE: 'Intervention créée',
  CHANTIER_CREE: 'Chantier créé',
  FACTURE_RATTACHEE: 'Facture rattachée',
  IGNOREE: 'Ignorée',
  ERREUR: 'Erreur',
  SAV_RATTACHE: 'Dossier SAV',
})
export const boiteDemande = mapping<BoiteDemande, 'Devis' | 'Intervention' | 'Chantier' | 'Facture' | 'Règlement' | 'Relance devis' | 'CR chantier' | 'SAV'>({
  DEVIS: 'Devis',
  INTERVENTION: 'Intervention',
  CHANTIER: 'Chantier',
  FACTURE: 'Facture',
  REGLEMENT: 'Règlement',
  RELANCE_DEVIS: 'Relance devis',
  CR_CHANTIER: 'CR chantier',
  SAV: 'SAV',
})
export const statutSav = mapping<StatutSav, 'Ouvert' | 'Planifié' | 'Résolu' | 'Clos'>({
  OUVERT: 'Ouvert',
  PLANIFIE: 'Planifié',
  RESOLU: 'Résolu',
  CLOS: 'Clos',
})
export const priseEnChargeSav = mapping<PriseEnChargeSav, 'À définir' | 'Sous garantie' | 'Facturable'>({
  A_DEFINIR: 'À définir',
  GARANTIE: 'Sous garantie',
  FACTURABLE: 'Facturable',
})
export const typeClient = mapping<TypeClient, TypeClientLabel>({
  SYNDIC: 'Syndic / Gestionnaire',
  ARCHITECTE: 'Architecte',
  PARTICULIER: 'Particulier',
  ENTREPRISE: 'Entreprise',
  BAILLEUR: 'Bailleur / Institution',
})
export const statutClient = mapping<StatutClient, StatutClientLabel>({
  PROSPECT: 'Prospect',
  CLIENT: 'Client',
  INACTIF: 'Inactif',
})
export const fonctionContact = mapping<FonctionContact, FonctionContactLabel>({
  GESTIONNAIRE: 'Gestionnaire',
  COMPTABILITE: 'Comptabilité',
  ASSISTANTE: 'Assistante',
  DIRECTION: 'Direction',
  AUTRE: 'Autre',
})

// ─── Intervenants, chantiers, factures ───────────────────────

export const typeIntervenant = mapping<TypeIntervenant, TypeIntervenantLabel>({ INTERNE: 'Interne', SOUS_TRAITANT: 'Sous-traitant' })
export const typeChantier = mapping<TypeChantier, TypeChantierLabel>({ GROS: 'Gros chantier', PETIT: 'Petit chantier' })
export const natureHeure = mapping<NatureHeure, NatureHeureLabel>({
  PRODUCTIVE: 'Productive',
  NON_PRODUCTIVE: 'Non productive',
  ABSENCE: 'Absence',
  RECUPERATION: 'Récupération',
})
export const themeSuivi = mapping<ThemeSuivi, ThemeSuiviLabel>({
  QUALITE: 'Qualité du travail',
  RENDEMENT: 'Rendement',
  COMPORTEMENT: 'Comportement professionnel',
  COMPETENCES: 'Compétences',
  AMELIORATION: 'Axes d’amélioration',
  AUTRE: 'Autre',
})
export const validationIntervention = mapping<ValidationIntervention, ValidationInterventionLabel>({ A_VALIDER: 'À valider', VALIDEE: 'Validée', REFUSEE: 'Refusée' })
export const statutChantier = mapping<StatutChantier, StatutChantierLabel>({
  A_VENIR: 'À venir',
  EN_ATTENTE_SIGNATURE: 'En attente signature',
  EN_COURS: 'En cours',
  EN_STAND_BY: 'En stand-by',
  TERMINE: 'Terminé',
  ANNULE: 'Annulé',
  CLOTURE: 'Clôturé',
})
export const statutFacture = mapping<StatutFacture, StatutFactureSaisi>({ A_VALIDER: 'Brouillon', VALIDEE: 'Validée', ANNULEE: 'Annulée' })
export const niveauRelance = mapping<NiveauRelance, NiveauRelanceLabel>({ R1: 'R1', R2: 'R2', R3: 'R3', MD: 'MD' })
export const destinataireRelance = mapping<DestinataireRelance, Relance['destinataire']>({
  CLIENT: 'client',
  CHARGE_AFFAIRES: "chargé d'affaires",
})

export const statutTache = mapping<StatutTacheCle, StatutTacheLabel>({
  A_QUALIFIER: 'À qualifier',
  A_AFFECTER: 'À affecter',
  AFFECTEE: 'Affectée',
  PRISE_EN_CHARGE: 'Prise en charge',
  EN_COURS: 'En cours',
  ATTENTE_INFOS: 'En attente d’informations',
  ATTENTE_TIERS: 'En attente d’un tiers',
  BLOQUEE: 'Bloquée',
  A_CONTROLER: 'À contrôler',
  A_CORRIGER: 'À corriger',
  VALIDEE: 'Validée',
  TERMINEE: 'Terminée',
  ANNULEE: 'Annulée',
})
export const prioriteTache = mapping<PrioriteTacheCle, PrioriteTacheLabel>({
  CRITIQUE: 'Critique',
  URGENTE: 'Urgente',
  IMPORTANTE: 'Importante',
  NORMALE: 'Normale',
  FAIBLE: 'Faible',
})

export const typeIntervention = mapping<TypeInterventionCle, TypeInterventionLabel>({
  DEPANNAGE: 'Dépannage',
  RECHERCHE_FUITE: 'Recherche de fuite',
  MISE_EN_SECURITE: 'Mise en sécurité',
  ENTRETIEN: 'Entretien',
  CONSTAT_AVANT_DEVIS: 'Constat avant devis',
  SAV: 'SAV',
})
export const origineIntervention = mapping<OrigineInterventionCle, OrigineInterventionLabel>({
  DEMANDE: 'Demande',
  CONTRAT: 'Contrat d’entretien',
  CHANTIER: 'Chantier',
  CONSTAT_INTERNE: 'Constat interne',
})
export const issueIntervention = mapping<IssueInterventionCle, IssueInterventionLabel>({
  FACTUREE: 'Facturée',
  DEVIS_A_FAIRE: 'Devis à faire',
  SANS_SUITE: 'Sans suite',
  SOUS_CONTRAT: 'Sous contrat',
})

import type { MotifAbsence as MotifAbsenceLabel, PeriodeAbsence as PeriodeAbsenceLabel } from '@gd/shared/absences'
import type { MotifAbsence as MotifAbsenceCle, PeriodeAbsence as PeriodeAbsenceCle } from '../generated/prisma/client.ts'

export const motifAbsence = mapping<MotifAbsenceCle, MotifAbsenceLabel>({
  CONGES_PAYES: 'Congés payés',
  MALADIE: 'Maladie',
  FORMATION: 'Formation',
  ECOLE: 'École (alternance)',
  FIN_MISSION: 'Fin de mission (intérim)',
  AUTRE: 'Autre',
})
export const periodeAbsence = mapping<PeriodeAbsenceCle, PeriodeAbsenceLabel>({ JOURNEE: 'Journée', MATIN: 'Matin', APRES_MIDI: 'Après-midi' })

// ─── Retenues de garantie ────────────────────────────────────
export const statutRetenue = mapping<StatutRetenueCle, StatutRetenueLabel>({ RETENUE: 'Retenue', A_RECLAMER: 'À réclamer', RECLAMEE: 'Réclamée', LIBEREE: 'Libérée' })

// ─── Rapports d'intervention ─────────────────────────────────
export const etatRapport = mapping<EtatRapportCle, EtatRapportLabel>({ A_RELIRE: 'À relire', CORRIGE: 'Corrigé', TRANSFERE: 'Transféré en facture' })

// ─── Rapports photo ──────────────────────────────────────────
import type { ModeleRapportPhoto as ModeleRapportPhotoCle, StatutRapportPhoto as StatutRapportPhotoCle } from '../generated/prisma/client.ts'
import type { ModeleRapportPhoto as ModeleRapportPhotoLabel, StatutRapportPhoto as StatutRapportPhotoLabel } from '@gd/shared/rapports-photo'

export const modeleRapportPhoto = mapping<ModeleRapportPhotoCle, ModeleRapportPhotoLabel>({
  AVANT_APRES: 'Avant / Après',
  SYNTHESE: 'Synthèse de visite',
  DETAIL: 'Détail technique',
})
export const statutRapportPhoto = mapping<StatutRapportPhotoCle, StatutRapportPhotoLabel>({ BROUILLON: 'Brouillon', A_VALIDER: 'À valider', VALIDE: 'Validé' })
