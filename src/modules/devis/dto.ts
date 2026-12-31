import type { Devis, DevisChiffrage, Prisma, SuiviDevis } from '../../generated/prisma/client.ts'
import { categorie, origineDevis, typeDevis, planification, relanceDevis, resultatDevis, statutADCI, statutConducteur, typeSuiviDevis } from '../../lib/labels.ts'
import { siteDto } from '../../lib/site.ts'

const isoDate = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null)

/** Historique du devis (validation, envoi, relances), du plus ancien au plus récent, avec son auteur, et l'en-tête de son chiffrage */
export const AVEC_SUIVI = {
  suivi: { orderBy: { date: 'asc' }, include: { auteur: { select: { prenom: true, nom: true } } } },
  chiffrage: { select: { objet: true, references: true, date: true, dossier: true } },
} satisfies Prisma.DevisInclude

type Suivi = SuiviDevis & { auteur: { prenom: string; nom: string } | null }

const toSuiviDto = (s: Suivi) => ({
  id: s.id,
  date: s.date.toISOString(),
  type: typeSuiviDevis.label(s.type),
  auteur: s.auteur ? `${s.auteur.prenom} ${s.auteur.nom}`.trim() : 'Utilisateur supprimé',
  commentaire: s.commentaire,
  email: s.email,
  objet: s.objet,
  statutEnvoi: s.statutEnvoi === 'ENVOYE' ? ('envoyé' as const) : s.statutEnvoi === 'ECHEC' ? ('échec' as const) : null,
  erreur: s.erreur,
})

type EnTete = Pick<DevisChiffrage, 'objet' | 'references' | 'date' | 'dossier'>

/** En-tête du devis chiffré dans GKF, pour la liste (sans aucun prix) */
function toChiffre(c: EnTete) {
  const dossier = (c.dossier ?? {}) as Record<string, unknown>
  const texte = (k: string) => (typeof dossier[k] === 'string' && dossier[k] ? dossier[k] : null)
  return {
    objet: c.objet,
    references: c.references,
    date: c.date.toISOString().slice(0, 10),
    limiteQuestions: texte('limiteQuestions'),
    remiseOffre: texte('remiseOffre'),
    numeroMarche: texte('numeroMarche'),
    numeroEngagement: texte('numeroEngagement'),
  }
}

/** Devis au format du front (@gd/shared/types), avec les champs ajoutés par l'import mail. Sans historique chargé : [] (devis tout juste créé). */
export function toDevisDto(d: Devis & { suivi?: Suivi[]; chiffrage?: EnTete | null }) {
  return {
    id: d.id,
    numero: d.numero,
    immeubleId: d.immeubleId,
    dateReception: isoDate(d.dateReception),
    planification: planification.label(d.planification),
    categorie: categorie.label(d.categorie),
    clientId: d.clientId,
    adresse: d.adresse,
    ...siteDto(d),
    descriptif: d.descriptif,
    conducteurId: d.conducteurId,
    chargeAffairesId: d.chargeAffairesId,
    origine: d.origine ? origineDevis.label(d.origine) : null,
    typeDevis: d.typeDevis ? typeDevis.label(d.typeDevis) : null,
    interventionOrigineId: d.interventionOrigineId,
    datePassage: isoDate(d.datePassage),
    heureDebut: d.heureDebut,
    heureFin: d.heureFin,
    statutConducteur: d.statutConducteur ? statutConducteur.label(d.statutConducteur) : null,
    statutADCI: statutADCI.label(d.statutADCI),
    /** Statut et état tels que dans ADCI (Chiffré, Expédié, Accepté, Perdu · ENCOURS, GAGNE…) */
    statutOrigine: d.statutOrigine,
    etatOrigine: d.etatOrigine,
    etablissement: d.etablissement,
    validePar: d.validePar,
    relance: d.relance ? relanceDevis.label(d.relance) : null,
    commentaires: d.commentaires,
    montantHT: d.montantHT === null ? null : Number(d.montantHT),
    source: d.source === 'MAIL' ? ('Mail' as const) : ('Saisie' as const),
    resultat: resultatDevis.label(d.resultat),
    resultatLe: isoDate(d.resultatLe),
    motifRefus: d.motifRefus,
    resultatMailId: d.resultatMailId,
    valideParId: d.valideParId,
    valideLe: d.valideLe?.toISOString() ?? null,
    envoyeLe: isoDate(d.envoyeLe),
    creeLe: isoDate(d.createdAt),
    chiffre: d.chiffrage ? toChiffre(d.chiffrage) : null,
    suivi: (d.suivi ?? []).map(toSuiviDto),
  }
}
