// Contenu des événements Google Agenda : visite de devis, intervention ou chantier d'un jour à l'heure de sa plage horaire
// (journée entière sans heure) ; chantier de plusieurs jours en journées entières, ses horaires dans la description.
// Jamais de montant ni de budget : un agenda se partage facilement et Google en garde une copie.
import { createHash } from 'node:crypto'

export type SourceAgenda = 'intervention' | 'chantier' | 'devis'

/** Début ou fin : journée entière (date) ou heure précise (heure de Paris) */
export type MomentGoogle = { date: string } | { dateTime: string; timeZone: string }

/** Événement tel qu'envoyé à l'API Google Agenda (ressource Events) */
export interface EvenementGoogle {
  id: string
  summary: string
  location: string
  description: string
  start: MomentGoogle
  end: MomentGoogle
  status: 'confirmed'
  /** N'occupe pas l'agenda (« disponible ») : ce sont des repères, pas des réunions */
  transparency: 'transparent'
  colorId: string
  source: { title: string; url: string }
  extendedProperties: { private: { gd: SourceAgenda; gdId: string } }
  /** Fichiers du Drive rattachés (« Joindre depuis le Drive ») : pièces jointes de l'événement, absentes s'il n'y en a pas */
  attachments?: PieceJointeGoogle[]
}

export interface PieceJointeGoogle {
  fileUrl: string
  title: string
  mimeType: string
  fileId: string
  iconLink?: string
}

/** Google accepte 25 pièces jointes au plus par événement */
export const MAX_PIECES_JOINTES = 25

/** Fichiers du Drive → pièces jointes Google (ordre de rattachement, 25 au plus) */
export function piecesJointes(fichiers: { fichierId: string; nom: string; typeMime: string; url: string; icone: string | null }[]): PieceJointeGoogle[] {
  return fichiers.slice(0, MAX_PIECES_JOINTES).map((f) => ({
    fileUrl: f.url,
    title: f.nom,
    mimeType: f.typeMime,
    fileId: f.fichierId,
    ...(f.icone && { iconLink: f.icone }),
  }))
}

/** Ajoute les pièces jointes à l'événement s'il y en a (sans fichier, l'événement reste identique : pas de réécriture) */
export function avecPiecesJointes(e: EvenementGoogle, fichiers: Parameters<typeof piecesJointes>[0]): EvenementGoogle {
  return fichiers.length ? { ...e, attachments: piecesJointes(fichiers) } : e
}

/**
 * Identifiant Google stable, dérivé de l'id GD : Google n'accepte que les caractères a–v et 0–9 (base32hex),
 * on prend donc l'hexadécimal de l'id, préfixé par la source. Le même enregistrement donne toujours le même événement.
 */
const PREFIXES: Record<SourceAgenda, string> = { intervention: 'gdi', chantier: 'gdc', devis: 'gdd' }
export const idEvenement = (source: SourceAgenda, id: string) => `${PREFIXES[source]}${Buffer.from(id, 'utf8').toString('hex')}`

const iso = (d: Date) => d.toISOString().slice(0, 10)
/** Fin d'un événement « journée entière » : le lendemain (la date de fin est exclue chez Google) */
const lendemain = (d: Date) => iso(new Date(d.getTime() + 86_400_000))

const adresse = (x: { adresse: string; codePostal: string | null; ville: string | null }) =>
  [x.adresse, [x.codePostal, x.ville].filter(Boolean).join(' ')].filter(Boolean).join(', ')

const lignes = (l: (string | null | false | undefined)[]) => l.filter(Boolean).join('\n')

const TZ = 'Europe/Paris'
/** « 09:30 » + 90 min → « 11:00 » (borné à 23:59) */
const decaler = (hhmm: string, minutes: number) => {
  const [h, m] = hhmm.split(':').map(Number)
  const t = Math.min(23 * 60 + 59, Math.max(0, h * 60 + m + minutes))
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

/** Début et fin d'un passage d'un jour : à l'heure de la plage (1 h par défaut s'il manque une borne), sinon journée entière */
function moments(jourDate: Date, heureDebut: string | null, heureFin: string | null) {
  const jour = iso(jourDate)
  const debut = heureDebut ?? (heureFin ? decaler(heureFin, -60) : null)
  const fin = heureFin ?? (heureDebut ? decaler(heureDebut, 60) : null)
  if (debut && fin)
    return { start: { dateTime: `${jour}T${debut}:00`, timeZone: TZ }, end: { dateTime: `${jour}T${fin}:00`, timeZone: TZ }, plage: `${debut} – ${fin}` as string | null }
  return { start: { date: jour }, end: { date: lendemain(jourDate) }, plage: null as string | null }
}

export interface InterventionAgenda {
  id: string
  numero: string
  categorie: string
  planification: string
  validation: string
  datePassage: Date
  /** Plage horaire (HH:MM), facultative */
  heureDebut: string | null
  heureFin: string | null
  adresse: string
  codePostal: string | null
  ville: string | null
  descriptif: string
  commentaires: string
  numeroDevis: string | null
  client: string
  technicien: string | null
  equipe: string[]
}

export function evenementIntervention(i: InterventionAgenda, appUrl: string): EvenementGoogle {
  const lien = `${appUrl}/interventions/${i.id}`
  const etat = i.validation === 'Validée' ? '' : ` (${i.validation.toLowerCase()})`
  const quand = moments(i.datePassage, i.heureDebut, i.heureFin)
  return {
    id: idEvenement('intervention', i.id),
    summary: `${i.numero} · ${i.client} · ${i.categorie}${etat}`,
    location: adresse(i),
    description: lignes([
      i.descriptif.trim(),
      '',
      `Client : ${i.client}`,
      `Catégorie : ${i.categorie}`,
      `Technicien : ${i.technicien ?? 'non assigné'}`,
      i.equipe.length > 0 && `Équipe : ${i.equipe.join(', ')}`,
      quand.plage && `Plage horaire : ${quand.plage}`,
      i.numeroDevis && `Devis : ${i.numeroDevis}`,
      `Planification : ${i.planification} · validation : ${i.validation}`,
      i.commentaires.trim() && `Commentaires : ${i.commentaires.trim()}`,
      '',
      `Fiche : ${lien}`,
    ]),
    start: quand.start,
    end: quand.end,
    status: 'confirmed',
    transparency: 'transparent',
    colorId: '6',
    source: { title: `GD Gest · ${i.numero}`, url: lien },
    extendedProperties: { private: { gd: 'intervention', gdId: i.id } },
  }
}

export interface ChantierAgenda {
  id: string
  numero: string
  type: string
  designation: string | null
  categorie: string
  statut: string
  validation: string
  dateDebut: Date
  dateFin: Date | null
  /** Horaires de travail (HH:MM), facultatifs */
  heureDebut: string | null
  heureFin: string | null
  adresse: string
  codePostal: string | null
  ville: string | null
  devisNumeros: string[]
  client: string
  chef: string | null
  equipe: string[]
}

export function evenementChantier(c: ChantierAgenda, appUrl: string): EvenementGoogle {
  const lien = `${appUrl}/chantiers/${c.id}`
  const fin = c.dateFin && c.dateFin > c.dateDebut ? c.dateFin : c.dateDebut
  const etat = c.validation === 'Validée' ? '' : ` (${c.validation.toLowerCase()})`
  // Un seul jour : à l'heure ; plusieurs jours : journées entières (un événement à l'heure couvrirait aussi les nuits)
  const unJour = iso(fin) === iso(c.dateDebut)
  const quand = unJour ? moments(c.dateDebut, c.heureDebut, c.heureFin) : null
  const horaires = c.heureDebut && c.heureFin ? `${c.heureDebut} – ${c.heureFin}` : c.heureDebut ? `dès ${c.heureDebut}` : c.heureFin ? `jusqu’à ${c.heureFin}` : null
  return {
    id: idEvenement('chantier', c.id),
    summary: `${c.numero} · ${c.client}${c.designation ? ` · ${c.designation}` : ''}${etat}`.slice(0, 250),
    location: adresse(c),
    description: lignes([
      c.designation,
      '',
      `${c.type} · ${c.categorie} · ${c.statut}`,
      `Client : ${c.client}`,
      `Chef d’équipe : ${c.chef ?? 'non désigné'}`,
      horaires && `Horaires : ${horaires}`,
      c.equipe.length > 0 && `Équipe : ${c.equipe.join(', ')}`,
      c.devisNumeros.length > 0 && `Devis : ${c.devisNumeros.join(', ')}`,
      `Validation : ${c.validation}`,
      '',
      `Fiche : ${lien}`,
    ]),
    start: quand?.start ?? { date: iso(c.dateDebut) },
    end: quand?.end ?? { date: lendemain(fin) },
    status: 'confirmed',
    transparency: 'transparent',
    colorId: c.type === 'Petit chantier' ? '7' : '10',
    source: { title: `GD Gest · ${c.numero}`, url: lien },
    extendedProperties: { private: { gd: 'chantier', gdId: c.id } },
  }
}

export interface DevisAgenda {
  id: string
  numero: string
  categorie: string
  planification: string
  datePassage: Date
  /** Plage horaire (HH:MM), facultative */
  heureDebut: string | null
  heureFin: string | null
  adresse: string
  codePostal: string | null
  ville: string | null
  descriptif: string
  client: string
  conducteur: string | null
  chargeAffaires: string | null
}

/** Visite de devis : à l'heure de la plage (1 h par défaut s'il manque une borne), sinon journée entière */
export function evenementDevis(d: DevisAgenda, appUrl: string): EvenementGoogle {
  const lien = `${appUrl}/devis/${d.id}`
  const quand = moments(d.datePassage, d.heureDebut, d.heureFin)
  return {
    id: idEvenement('devis', d.id),
    summary: `Visite devis ${d.numero} · ${d.client} · ${d.categorie}`.slice(0, 250),
    location: adresse(d),
    description: lignes([
      d.descriptif.trim(),
      '',
      `Client : ${d.client}`,
      `Catégorie : ${d.categorie}`,
      `Conducteur : ${d.conducteur ?? 'non assigné'}`,
      `Chargé d’affaires : ${d.chargeAffaires ?? 'non assigné'}`,
      `Plage horaire : ${quand.plage ?? 'non précisée'}`,
      `Planification : ${d.planification}`,
      '',
      `Fiche : ${lien}`,
    ]),
    start: quand.start,
    end: quand.end,
    status: 'confirmed',
    transparency: 'transparent',
    colorId: '9',
    source: { title: `GD Gest · ${d.numero}`, url: lien },
    extendedProperties: { private: { gd: 'devis', gdId: d.id } },
  }
}

/** Empreinte du contenu (et de l'agenda cible) : rien n'est renvoyé à Google tant qu'elle ne change pas */
export const empreinte = (agendaId: string, e: EvenementGoogle) => createHash('sha256').update(agendaId).update(JSON.stringify(e)).digest('hex')
