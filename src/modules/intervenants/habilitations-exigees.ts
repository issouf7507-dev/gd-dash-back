// Habilitations exigées (E34, sections 10 et 29) : refus d'affecter à une intervention ou à un chantier une personne
// dont une habilitation exigée par la catégorie des travaux est expirée (ou absente de sa fiche) à la date des travaux.
// Les habilitations exigées se règlent par la Direction (table Reglage, clé « habilitations.exigees ») : rien n'est exigé par défaut.
import { exigeesPour, HABILITATIONS_EXIGEES_DEFAUT, manquesHabilitation, messageManques, type HabilitationsExigees, type ManqueHabilitation } from '@gd/shared/habilitations'
import { CATEGORIES, type Categorie, type IsoDate } from '@gd/shared/types'
import { z } from 'zod'
import { TypeIntervenant } from '../../generated/prisma/client.ts'
import { ValidationError } from '../../lib/app-error.ts'
import { isoDate } from '../../lib/dates.ts'
import { prisma } from '../../lib/prisma.ts'

export const CLE_HABILITATIONS_EXIGEES = 'habilitations.exigees'

export const habilitationsExigeesSchema = z.object({
  categories: z.partialRecord(z.enum(CATEGORIES), z.array(z.string().trim().min(1).max(150)).max(20)),
  sousTraitants: z.boolean().default(false),
})

/** Réglage lu en base (valeur par défaut, rien d'exigé, s'il est absent ou illisible) */
export async function lireHabilitationsExigees(): Promise<HabilitationsExigees> {
  const r = await prisma.reglage.findUnique({ where: { cle: CLE_HABILITATIONS_EXIGEES } })
  const lu = habilitationsExigeesSchema.safeParse(r?.valeur)
  return lu.success ? lu.data : HABILITATIONS_EXIGEES_DEFAUT
}

export interface ControleHabilitation {
  intervenantId: string
  nom: string
  manques: ManqueHabilitation[]
}

const aujourdhui = (): IsoDate => new Date().toISOString().slice(0, 10)

/** Date retenue pour le contrôle : celle des travaux, jamais avant aujourd'hui */
export const dateControle = (date: IsoDate | null | undefined): IsoDate => {
  const j = aujourdhui()
  return date && date > j ? date : j
}

/** Personnes (parmi ids) à qui manque une habilitation exigée pour des travaux de cette catégorie à cette date */
export async function controlerHabilitations(categorie: Categorie | null | undefined, date: IsoDate | null | undefined, ids: string[]): Promise<ControleHabilitation[]> {
  const uniques = [...new Set(ids.filter(Boolean))]
  if (!uniques.length) return []
  const r = await lireHabilitationsExigees()
  const exigees = exigeesPour(r, categorie)
  if (!exigees.length) return []
  const jour = dateControle(date)
  const personnes = await prisma.intervenant.findMany({
    where: { id: { in: uniques }, ...(!r.sousTraitants && { type: { not: TypeIntervenant.SOUS_TRAITANT } }) },
    select: { id: true, nom: true, habilitations: { select: { libelle: true, dateExpiration: true } } },
  })
  return personnes
    .map((p) => ({
      intervenantId: p.id,
      nom: p.nom,
      manques: manquesHabilitation(
        exigees,
        p.habilitations.map((h) => ({ libelle: h.libelle, dateExpiration: isoDate(h.dateExpiration) })),
        jour,
      ),
    }))
    .filter((c) => c.manques.length)
}

/**
 * Refuse l'affectation (erreur 400, message clair) si une personne affectée n'a pas l'habilitation exigée valable.
 * `ids` : personnes à contrôler (en modification, seulement les nouvelles, sauf changement de catégorie ou de date).
 */
export async function verifierHabilitationsExigees(p: {
  categorie: Categorie | null | undefined
  date: IsoDate | null | undefined
  ids: string[]
  technicienId?: string | null
}) {
  const refus = await controlerHabilitations(p.categorie, p.date, p.ids)
  if (!refus.length) return
  const message = `Affectation refusée : habilitation exigée en ${p.categorie} non valable le ${dateControle(p.date).split('-').reverse().join('/')} — ${refus
    .map((c) => messageManques(c.nom, c.manques))
    .join(' — ')}`
  // Le message porte tout le détail (affiché tel quel par les formulaires) ; le détail structuré suit pour qui en a besoin
  throw new ValidationError({ habilitations: refus.map((c) => ({ ...c, responsable: c.intervenantId === p.technicienId })) }, message)
}

/**
 * Personnes à contrôler lors d'une modification : celles qui arrivent sur le dossier ; toute l'équipe si la catégorie
 * ou la date des travaux change (l'habilitation doit valoir pour les nouveaux travaux).
 */
export function aControler(avant: { ids: string[]; categorie: string; date: IsoDate | null }, apres: { ids: string[]; categorie: string; date: IsoDate | null }) {
  if (avant.categorie !== apres.categorie || avant.date !== apres.date) return apres.ids
  const deja = new Set(avant.ids)
  return apres.ids.filter((id) => !deja.has(id))
}
