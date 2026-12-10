// Périmètre de lecture : un chargé d'affaires ne voit que les dossiers qui le concernent
// (devis et chantiers dont il est chargé d'affaires ou conducteur, et ce qui en dépend).
// Les listes de l'API filtrent avec ces conditions : l'accueil, les tableaux de bord et leurs totaux suivent.
// Les autres rôles voient tout (null : aucun filtre).
import { Role, type Prisma } from '../generated/prisma/client.ts'

type Lecteur = { id: string; role: Role } | undefined

export interface Perimetre {
  devis: Prisma.DevisWhereInput
  chantiers: Prisma.ChantierWhereInput
  interventions: Prisma.InterventionWhereInput
  factures: Prisma.FactureWhereInput
  contrats: Prisma.ContratWhereInput
  immeubles: Prisma.ImmeubleWhereInput
}

/** Conditions de lecture de la personne ; null : elle voit tout */
export function perimetre(user: Lecteur): Perimetre | null {
  if (!user || user.role !== Role.CHARGE_AFFAIRES) return null
  const moi = user.id
  const devis: Prisma.DevisWhereInput = { OR: [{ chargeAffairesId: moi }, { conducteurId: moi }] }
  const chantiers: Prisma.ChantierWhereInput = { OR: [{ chargeAffairesId: moi }, { conducteurId: moi }] }
  const contrats: Prisma.ContratWhereInput = { chargeAffairesId: moi }
  // Intervention : rattachée à l'un de ses devis ou contrats, ou à l'origine de l'un de ses devis
  const interventions: Prisma.InterventionWhereInput = { OR: [{ devis }, { devisIssus: { some: devis } }, { contrat: contrats }] }
  // Facture : de l'un de ses chantiers ou de l'une de ses interventions
  const factures: Prisma.FactureWhereInput = { OR: [{ chantier: chantiers }, { intervention: interventions }] }
  // Immeuble : celui de l'un de ses dossiers
  const immeubles: Prisma.ImmeubleWhereInput = {
    OR: [{ devis: { some: devis } }, { chantiers: { some: chantiers } }, { interventions: { some: interventions } }, { contrats: { some: contrats } }],
  }
  return { devis, chantiers, interventions, factures, contrats, immeubles }
}

/** Condition de la collection pour la personne ({} : tout) */
export const dansPerimetre = <K extends keyof Perimetre>(user: Lecteur, k: K): Perimetre[K] => (perimetre(user)?.[k] ?? {}) as Perimetre[K]
