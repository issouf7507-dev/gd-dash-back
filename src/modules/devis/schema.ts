import { CATEGORIES, ORIGINES_DEVIS, TYPES_DEVIS, PLANIFICATIONS_DEVIS, RELANCES_DEVIS, RESULTATS_DEVIS, STATUTS_ADCI, STATUTS_CONDUCTEUR } from '@gd/shared/types'
import { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client.ts'
import { siteSchema } from '../../lib/site.ts'
import { ValidationError } from '../../lib/app-error.ts'
import { email } from '../../lib/email.ts'
import { categorie, origineDevis, typeDevis, planification, relanceDevis, resultatDevis, statutADCI, statutConducteur } from '../../lib/labels.ts'

const date = z.iso.date().nullable()
const texte = (max: number) => z.string().trim().max(max)
/** Heure « HH:MM » ; vide : aucune */
export const heure = z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure invalide (HH:MM)').nullable())

/** Champs d'un devis tels que le front les envoie (libellés). */
export const devisSchema = z.object({
  numero: texte(50).min(1, 'Le numéro est obligatoire'),
  dateReception: date.default(null),
  planification: z.enum(PLANIFICATIONS_DEVIS).default('À planifier'),
  categorie: z.enum(CATEGORIES),
  clientId: z.string().min(1, 'Le client est obligatoire'),
  adresse: texte(500).min(1, 'L’adresse est obligatoire'),
  ...siteSchema,
  descriptif: texte(10_000).default(''),
  conducteurId: z.string().min(1).nullable().default(null),
  chargeAffairesId: z.string().min(1).nullable().default(null),
  origine: z.enum(ORIGINES_DEVIS).nullable().default(null),
  /** Rénovation, Réparation, Dépannage (chantier) ou Contrat (contrat d'entretien) */
  typeDevis: z.enum(TYPES_DEVIS).nullable().default(null),
  interventionOrigineId: z.string().min(1).nullable().default(null),
  datePassage: date.default(null),
  /** Plage horaire du passage, facultative */
  heureDebut: heure.default(null),
  heureFin: heure.default(null),
  statutConducteur: z.enum(STATUTS_CONDUCTEUR).nullable().default(null),
  statutADCI: z.enum(STATUTS_ADCI).default('Non traité'),
  validePar: texte(100).nullable().default(null),
  relance: z.enum(RELANCES_DEVIS).nullable().default(null),
  commentaires: texte(10_000).default(''),
  montantHT: z.number().nonnegative().max(9_999_999_999).nullable().default(null),
  resultat: z.enum(RESULTATS_DEVIS).default('En attente'),
  resultatLe: date.default(null),
  /** Date d'envoi au client ; à défaut, la date du jour au passage à « Envoyé » */
  envoyeLe: date.optional(),
  motifRefus: texte(500).nullable().default(null),
  /** Suivi : utilisateurs à notifier à l'enregistrement (non stocké sur le devis) */
  notifier: z.array(z.string().min(1)).max(50).optional(),
  /** Suivi : techniciens / sous-traitants à prévenir par mail (adresse de leur fiche) */
  notifierIntervenants: z.array(z.string().min(1)).max(50).optional(),
  /** Suivi : autres adresses e-mail à prévenir */
  notifierEmails: z.array(email()).max(20).optional(),
  /** Message joint à la notification */
  messageNotification: texte(1000).nullable().optional(),
})
export type DevisInput = z.infer<typeof devisSchema>

/** Plage horaire cohérente : l'heure de fin après celle de début */
export function verifierPlage(v: { heureDebut?: string | null; heureFin?: string | null }) {
  if (v.heureDebut && v.heureFin && v.heureFin <= v.heureDebut) throw new ValidationError(null, 'L’heure de fin doit être après l’heure de début')
}

export const toDate = (d: string | null | undefined) => (d === undefined ? undefined : d === null ? null : new Date(`${d}T00:00:00Z`))

const aujourdhui = () => new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)

/**
 * Réponse du client saisie à la main : elle remplace celle lue dans un mail (le lien au mail est retiré).
 * Date du jour par défaut ; plus de date ni de motif quand le devis repasse « En attente ».
 */
function resultatData(v: Partial<DevisInput>, creation: boolean) {
  if (v.resultat === undefined) {
    return {
      ...(v.resultatLe !== undefined && { resultatLe: toDate(v.resultatLe) }),
      ...(v.motifRefus !== undefined && { motifRefus: v.motifRefus || null }),
    }
  }
  const enAttente = v.resultat === 'En attente'
  return {
    resultat: resultatDevis.key(v.resultat),
    resultatLe: enAttente ? null : (toDate(v.resultatLe) ?? aujourdhui()),
    motifRefus: v.resultat === 'Refusé' ? v.motifRefus || null : null,
    ...(!creation && { resultatMail: { disconnect: true } }),
  }
}

/** Libellés → valeurs Prisma (n'inclut que les champs présents, pour PATCH). */
export function toDevisData(input: Partial<DevisInput>, creation = false) {
  const { clientId, conducteurId, chargeAffairesId, interventionOrigineId, ...v } = input
  const lien = (id: string | null) => (id ? { connect: { id } } : creation ? undefined : { disconnect: true })
  return {
    ...(v.numero !== undefined && { numero: v.numero }),
    ...(v.dateReception !== undefined && { dateReception: toDate(v.dateReception) }),
    ...(v.planification !== undefined && { planification: planification.key(v.planification) }),
    ...(v.categorie !== undefined && { categorie: categorie.key(v.categorie) }),
    ...(clientId !== undefined && { client: { connect: { id: clientId } } }),
    ...(v.adresse !== undefined && { adresse: v.adresse }),
    ...(v.codePostal !== undefined && { codePostal: v.codePostal }),
    ...(v.ville !== undefined && { ville: v.ville }),
    ...(v.latitude !== undefined && { latitude: v.latitude }),
    ...(v.longitude !== undefined && { longitude: v.longitude }),
    ...(v.descriptif !== undefined && { descriptif: v.descriptif }),
    ...(conducteurId !== undefined && { conducteur: lien(conducteurId) }),
    ...(chargeAffairesId !== undefined && { chargeAffaires: lien(chargeAffairesId) }),
    ...(interventionOrigineId !== undefined && { interventionOrigine: lien(interventionOrigineId) }),
    ...(v.origine !== undefined && { origine: v.origine && origineDevis.key(v.origine) }),
    ...(v.typeDevis !== undefined && { typeDevis: v.typeDevis && typeDevis.key(v.typeDevis) }),
    ...(v.datePassage !== undefined && { datePassage: toDate(v.datePassage) }),
    // Sans date de passage, pas de plage horaire
    ...(v.heureDebut !== undefined && { heureDebut: v.datePassage === null ? null : v.heureDebut }),
    ...(v.heureFin !== undefined && { heureFin: v.datePassage === null ? null : v.heureFin }),
    ...(v.datePassage === null && v.heureDebut === undefined && { heureDebut: null, heureFin: null }),
    ...(v.statutConducteur !== undefined && { statutConducteur: v.statutConducteur && statutConducteur.key(v.statutConducteur) }),
    ...(v.statutADCI !== undefined && { statutADCI: statutADCI.key(v.statutADCI) }),
    ...(v.validePar !== undefined && { validePar: v.validePar }),
    ...(v.relance !== undefined && { relance: v.relance && relanceDevis.key(v.relance) }),
    ...(v.commentaires !== undefined && { commentaires: v.commentaires }),
    ...(v.montantHT !== undefined && { montantHT: v.montantHT }),
    ...(v.envoyeLe !== undefined && { envoyeLe: toDate(v.envoyeLe) }),
    ...resultatData(v, creation),
  } satisfies Prisma.DevisUpdateInput
}

/** Données Prisma d'un nouveau devis (toutes les valeurs par défaut du schéma appliquées). */
export const toDevisCreate = (input: DevisInput) => toDevisData(input, true) as Prisma.DevisCreateInput
