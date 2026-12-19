// Synchronisation avec Google Agenda par comparaison : ce qui doit être dans l'agenda (interventions datées, visites de devis planifiées, chantiers
// avec une plage, hors annulés et hors historique de plus de HORIZON_JOURS) face à ce qui y a déjà été envoyé (table evenements_agenda).
// - nouveau ou modifié : écrit chez Google (identifiant stable, donc jamais de doublon) ;
// - supprimé, annulé ou sans date : retiré de l'agenda ;
// - inchangé : aucun appel.
// Lancée juste après chaque enregistrement (regroupée sur 2 s), et toutes les AGENDA_INTERVALLE_MIN minutes en rattrapage :
// un échec chez Google n'empêche jamais d'enregistrer, il est noté puis réessayé au tour suivant.
import { env } from '../../config/env.ts'
import { Planification, StatutADCI, StatutChantier, type EvenementAgenda } from '../../generated/prisma/client.ts'
import { erreurGoogle, jetonGoogle, lireCompteService } from '../../lib/google.ts'
import { categorie, planification, statutChantier, typeChantier, validationIntervention } from '../../lib/labels.ts'
import { logger } from '../../lib/logger.ts'
import { prisma } from '../../lib/prisma.ts'
import { avecPiecesJointes, empreinte, evenementChantier, evenementDevis, evenementIntervention, type EvenementGoogle, type SourceAgenda } from './evenements.ts'

const API = 'https://www.googleapis.com/calendar/v3'
const SCOPE = 'https://www.googleapis.com/auth/calendar.events'

export interface ConfigAgenda {
  token: () => Promise<string>
  /** Adresse du compte de service (à partager sur l'agenda) */
  compte: string
  agendaInterventions: string
  /** Vide : chantiers non synchronisés */
  agendaChantiers: string
  /** Visites de devis planifiées ; vide : dans l'agenda des interventions */
  agendaDevis?: string
  appUrl: string
  /** false (AGENDA_SYNC=lecture) : on lit les rendez-vous Google, rien n'est écrit dans l'agenda */
  ecriture?: boolean
  /** Date du jour (tests) ; par défaut maintenant */
  aujourdhui?: Date
}

/**
 * Ce qui est passé depuis plus de HORIZON_JOURS ne part pas dans l'agenda : l'historique importé de l'ancien
 * logiciel (interventions facturées, chantiers terminés) n'a pas à y être recopié.
 */
export const HORIZON_JOURS = 60

let configEnv: ConfigAgenda | null | undefined
/** Configuration lue dans .env (null : AGENDA_SYNC=off ; lecture seule : AGENDA_SYNC=lecture) */
export function configDepuisEnv(): ConfigAgenda | null {
  if (configEnv !== undefined) return configEnv
  if (env.AGENDA_SYNC === 'off') return (configEnv = null)
  const compte = lireCompteService(env.GOOGLE_COMPTE_SERVICE)
  configEnv = {
    token: jetonGoogle(compte, SCOPE),
    compte: compte.client_email,
    agendaInterventions: env.GOOGLE_AGENDA_INTERVENTIONS,
    agendaChantiers: env.GOOGLE_AGENDA_CHANTIERS,
    agendaDevis: env.GOOGLE_AGENDA_DEVIS,
    appUrl: env.APP_URL,
    ecriture: env.AGENDA_SYNC === 'google' && ecritureAutorisee(env.APP_URL),
  }
  if (env.AGENDA_SYNC === 'google' && !configEnv.ecriture)
    logger.warn({ appUrl: env.APP_URL }, 'Agenda Google : version locale, écriture désactivée (lecture seule)')
  return configEnv
}

/** Garde-fou : une version locale (fiches en localhost) n'écrit jamais dans l'agenda de production */
export const ecritureAutorisee = (appUrl: string) => !/^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(appUrl)

// ─── Appels Google ───────────────────────────────────────────

async function appel(cfg: ConfigAgenda, method: string, chemin: string, corps?: unknown) {
  return fetch(`${API}${chemin}`, {
    method,
    headers: { Authorization: `Bearer ${await cfg.token()}`, ...(corps ? { 'Content-Type': 'application/json' } : {}) },
    body: corps ? JSON.stringify(corps) : undefined,
    signal: AbortSignal.timeout(20_000),
  })
}

const evenements = (agendaId: string) => `/calendars/${encodeURIComponent(agendaId)}/events`

/** Pièces jointes (fichiers du Drive) : Google les ignore sans ce paramètre */
const PJ = '?supportsAttachments=true'

/** Crée ou remplace l'événement (même identifiant : un événement supprimé chez Google est restauré) */
async function ecrire(cfg: ConfigAgenda, agendaId: string, e: EvenementGoogle) {
  // Sans pièce jointe, on l'écrit vide : un fichier retiré dans l'application disparaît aussi de l'agenda
  const corps = { ...e, attachments: e.attachments ?? [] }
  let r = await appel(cfg, 'PUT', `${evenements(agendaId)}/${e.id}${PJ}`, corps)
  if (r.status === 404) {
    r = await appel(cfg, 'POST', `${evenements(agendaId)}${PJ}`, corps)
    // Identifiant déjà connu de Google (événement supprimé puis recréé) : on le remplace
    if (r.status === 409) r = await appel(cfg, 'PUT', `${evenements(agendaId)}/${e.id}${PJ}`, corps)
  }
  if (!r.ok) throw await erreurGoogle(r)
}

/** Retire l'événement ; déjà absent n'est pas une erreur */
async function retirer(cfg: ConfigAgenda, agendaId: string, eventId: string) {
  const r = await appel(cfg, 'DELETE', `${evenements(agendaId)}/${eventId}`)
  if (!r.ok && r.status !== 404 && r.status !== 410) throw await erreurGoogle(r)
}

// ─── Ce qui doit être dans l'agenda ─────────────────────────

interface Attendu {
  source: SourceAgenda
  sourceId: string
  agendaId: string
  evenement: EvenementGoogle
}

const nomsEquipe = (l: { nom: string; pseudo: string | null }[]) => l.map((t) => t.pseudo || t.nom)

async function attendus(cfg: ConfigAgenda): Promise<Attendu[]> {
  const jour = new Date((cfg.aujourdhui ?? new Date()).toISOString().slice(0, 10))
  const depuis = new Date(jour.getTime() - HORIZON_JOURS * 86_400_000)
  const interventions = await prisma.intervention.findMany({
    where: { datePassage: { gte: depuis }, planification: { not: Planification.ANNULE }, statutADCI: { not: StatutADCI.ANNULE } },
    include: {
      client: { select: { nom: true } },
      technicien: { select: { nom: true, pseudo: true } },
      equipe: { select: { nom: true, pseudo: true } },
      fichiersDrive: { orderBy: { createdAt: 'asc' }, select: { fichierId: true, nom: true, typeMime: true, url: true, icone: true } },
    },
  })
  const liste: Attendu[] = interventions.map((i) => ({
    source: 'intervention',
    sourceId: i.id,
    agendaId: cfg.agendaInterventions,
    evenement: avecPiecesJointes(
      evenementIntervention(
      {
        ...i,
        datePassage: i.datePassage!,
        categorie: categorie.label(i.categorie),
        planification: planification.label(i.planification),
        validation: validationIntervention.label(i.validation),
        client: i.client.nom,
        technicien: i.technicien ? i.technicien.pseudo || i.technicien.nom : null,
        equipe: nomsEquipe(i.equipe.filter((e) => e.nom !== i.technicien?.nom)),
      },
      cfg.appUrl,
    ),
      i.fichiersDrive,
    ),
  }))

  // Visites de devis planifiées (date de passage), hors annulées
  const devis = await prisma.devis.findMany({
    where: { datePassage: { gte: depuis }, planification: { not: Planification.ANNULE }, statutADCI: { not: StatutADCI.ANNULE } },
    include: {
      client: { select: { nom: true } },
      conducteur: { select: { prenom: true, nom: true } },
      chargeAffaires: { select: { prenom: true, nom: true } },
      fichiersDrive: { orderBy: { createdAt: 'asc' }, select: { fichierId: true, nom: true, typeMime: true, url: true, icone: true } },
    },
  })
  const nom = (u: { prenom: string; nom: string } | null) => (u ? `${u.prenom} ${u.nom}`.trim() : null)
  for (const d of devis)
    liste.push({
      source: 'devis',
      sourceId: d.id,
      agendaId: cfg.agendaDevis || cfg.agendaInterventions,
      evenement: avecPiecesJointes(
        evenementDevis(
        {
          ...d,
          datePassage: d.datePassage!,
          categorie: categorie.label(d.categorie),
          planification: planification.label(d.planification),
          client: d.client.nom,
          conducteur: nom(d.conducteur),
          chargeAffaires: nom(d.chargeAffaires),
        },
        cfg.appUrl,
      ),
        d.fichiersDrive,
      ),
    })
  if (!cfg.agendaChantiers) return liste

  const chantiers = await prisma.chantier.findMany({
    // Chantier encore en cours ou fini depuis moins de HORIZON_JOURS (sans date de fin : sa date de début compte)
    where: {
      dateDebut: { not: null },
      statut: { not: StatutChantier.ANNULE },
      OR: [{ dateFin: { gte: depuis } }, { dateFin: null, dateDebut: { gte: depuis } }],
    },
    include: {
      client: { select: { nom: true } },
      technicien: { select: { nom: true, pseudo: true } },
      equipe: { select: { nom: true, pseudo: true } },
      fichiersDrive: { orderBy: { createdAt: 'asc' }, select: { fichierId: true, nom: true, typeMime: true, url: true, icone: true } },
    },
  })
  for (const c of chantiers)
    liste.push({
      source: 'chantier',
      sourceId: c.id,
      agendaId: cfg.agendaChantiers,
      evenement: avecPiecesJointes(
        evenementChantier(
        {
          ...c,
          dateDebut: c.dateDebut!,
          type: typeChantier.label(c.type),
          categorie: categorie.label(c.categorie),
          statut: statutChantier.label(c.statut),
          validation: validationIntervention.label(c.validation),
          devisNumeros: Array.isArray(c.devisNumeros) ? (c.devisNumeros as string[]) : [],
          client: c.client.nom,
          chef: c.technicien ? c.technicien.pseudo || c.technicien.nom : null,
          equipe: nomsEquipe(c.equipe),
        },
        cfg.appUrl,
      ),
        c.fichiersDrive,
      ),
    })
  return liste
}

// ─── Comparaison ─────────────────────────────────────────────

export interface BilanSynchro {
  ecrits: number
  retires: number
  inchanges: number
  erreurs: number
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500)

export async function synchroniser(cfg: ConfigAgenda): Promise<BilanSynchro> {
  const bilan: BilanSynchro = { ecrits: 0, retires: 0, inchanges: 0, erreurs: 0 }
  const [voulus, envoyes] = await Promise.all([attendus(cfg), prisma.evenementAgenda.findMany()])
  const parCle = new Map<string, EvenementAgenda>(envoyes.map((e) => [`${e.source}:${e.sourceId}`, e]))

  for (const a of voulus) {
    const cle = `${a.source}:${a.sourceId}`
    const deja = parCle.get(cle)
    parCle.delete(cle)
    const emp = empreinte(a.agendaId, a.evenement)
    if (deja && deja.empreinte === emp && !deja.erreur) {
      bilan.inchanges++
      continue
    }
    try {
      // Agenda cible changé (configuration) : on retire l'ancien événement avant d'écrire dans le nouvel agenda
      if (deja && deja.agendaId !== a.agendaId) await retirer(cfg, deja.agendaId, deja.eventId)
      await ecrire(cfg, a.agendaId, a.evenement)
      await prisma.evenementAgenda.upsert({
        where: { source_sourceId: { source: a.source, sourceId: a.sourceId } },
        create: { source: a.source, sourceId: a.sourceId, agendaId: a.agendaId, eventId: a.evenement.id, empreinte: emp, synchroLe: new Date() },
        update: { agendaId: a.agendaId, eventId: a.evenement.id, empreinte: emp, synchroLe: new Date(), erreur: null },
      })
      bilan.ecrits++
    } catch (err) {
      bilan.erreurs++
      logger.warn({ err, source: cle }, 'agenda Google : écriture en échec')
      await prisma.evenementAgenda.upsert({
        where: { source_sourceId: { source: a.source, sourceId: a.sourceId } },
        create: { source: a.source, sourceId: a.sourceId, agendaId: deja?.agendaId ?? a.agendaId, eventId: a.evenement.id, empreinte: '', erreur: message(err) },
        update: { empreinte: '', erreur: message(err) },
      })
    }
  }

  // Le reste n'a plus sa place dans l'agenda : supprimé, annulé ou sans date
  for (const e of parCle.values()) {
    try {
      await retirer(cfg, e.agendaId, e.eventId)
      await prisma.evenementAgenda.delete({ where: { id: e.id } })
      bilan.retires++
    } catch (err) {
      bilan.erreurs++
      logger.warn({ err, source: `${e.source}:${e.sourceId}` }, 'agenda Google : suppression en échec')
      await prisma.evenementAgenda.update({ where: { id: e.id }, data: { erreur: message(err) } })
    }
  }
  return bilan
}

// ─── Déclenchement ───────────────────────────────────────────

export const etatSynchro: { derniere: Date | null; bilan: BilanSynchro | null; erreur: string | null } = { derniere: null, bilan: null, erreur: null }
let enCours: Promise<BilanSynchro | null> | null = null
let aRefaire = false
let minuterie: NodeJS.Timeout | null = null

/** Lance une synchronisation (une seule à la fois ; une demande pendant qu'elle tourne en relance une à la fin) */
export function lancerSynchro(cfg = configDepuisEnv()): Promise<BilanSynchro | null> {
  if (!cfg || cfg.ecriture === false) return Promise.resolve(null)
  if (enCours) {
    aRefaire = true
    return enCours
  }
  enCours = synchroniser(cfg)
    .then((bilan) => {
      Object.assign(etatSynchro, { derniere: new Date(), bilan, erreur: null })
      if (bilan.ecrits || bilan.retires || bilan.erreurs) logger.info(bilan, 'agenda Google synchronisé')
      return bilan
    })
    .catch((err) => {
      Object.assign(etatSynchro, { derniere: new Date(), erreur: message(err) })
      logger.error({ err }, 'agenda Google : synchronisation en échec')
      return null
    })
    .finally(() => {
      enCours = null
      if (aRefaire) {
        aRefaire = false
        void lancerSynchro(cfg)
      }
    })
  return enCours
}

/** Après un enregistrement : synchronisation dans 2 s (plusieurs enregistrements rapprochés n'en font qu'une) */
export function declencherSynchro() {
  if (!configDepuisEnv()?.ecriture) return
  if (minuterie) clearTimeout(minuterie)
  minuterie = setTimeout(() => {
    minuterie = null
    void lancerSynchro()
  }, 2000)
  minuterie.unref()
}

/** Synchronisation au démarrage puis toutes les AGENDA_INTERVALLE_MIN minutes ; renvoie la fonction d'arrêt. */
export function demarrerSynchroAgenda() {
  const cfg = configDepuisEnv()
  if (!cfg) return () => {}
  if (!cfg.ecriture) {
    logger.info('Agenda Google : lecture seule (AGENDA_SYNC=lecture), rien n’est envoyé dans l’agenda')
    return () => {}
  }
  logger.info(`Agenda Google : synchronisation active (compte ${cfg.compte}, toutes les ${env.AGENDA_INTERVALLE_MIN} min)`)
  const premier = setTimeout(() => void lancerSynchro(cfg), 10_000)
  const suivant = setInterval(() => void lancerSynchro(cfg), env.AGENDA_INTERVALLE_MIN * 60_000)
  premier.unref()
  suivant.unref()
  return () => {
    clearTimeout(premier)
    clearInterval(suivant)
  }
}
