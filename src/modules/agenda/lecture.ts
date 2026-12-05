// Lecture de l'agenda Google pour le Planning de l'application : les rendez-vous ajoutés directement dans Google
// (réunions, congés…). Les événements envoyés par l'application (interventions, chantiers) sont écartés : le Planning
// les affiche déjà. Lecture seule ; mise en cache quelques minutes pour ne pas interroger Google à chaque affichage.
import { erreurGoogle } from '../../lib/google.ts'
import type { ConfigAgenda } from './sync.ts'

const API = 'https://www.googleapis.com/calendar/v3'
const FUSEAU = 'Europe/Paris'
const CACHE_MS = 2 * 60_000

export interface RendezVousGoogle {
  /** Identifiant chez Google (préfixé de l'agenda si plusieurs agendas sont lus) */
  id: string
  titre: string
  /** Jours (heure de Paris), fin incluse */
  debut: string
  fin: string
  /** « 09:30 » ; null : journée entière */
  heure: string | null
  heureFin: string | null
  lieu: string
  description: string
  /** Lien vers l'événement dans Google Agenda */
  lien: string
}

interface EvenementBrut {
  id: string
  status?: string
  summary?: string
  location?: string
  description?: string
  htmlLink?: string
  start?: { date?: string; dateTime?: string }
  end?: { date?: string; dateTime?: string }
  extendedProperties?: { private?: Record<string, string> }
}

const jourParis = new Intl.DateTimeFormat('fr-CA', { timeZone: FUSEAU, year: 'numeric', month: '2-digit', day: '2-digit' })
const heureParis = new Intl.DateTimeFormat('fr-FR', { timeZone: FUSEAU, hour: '2-digit', minute: '2-digit', hour12: false })
const veille = (iso: string) => new Date(new Date(`${iso}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10)

/** Description Google (souvent en HTML) → texte brut */
export function texteBrut(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Événement Google → rendez-vous du Planning ; null : annulé, sans date, ou envoyé par l'application */
export function rendezVous(e: EvenementBrut): Omit<RendezVousGoogle, 'id'> | null {
  if (e.status === 'cancelled' || e.extendedProperties?.private?.gd) return null
  const base = { titre: e.summary?.trim() || '(Sans titre)', lieu: e.location?.trim() ?? '', description: texteBrut(e.description ?? ''), lien: e.htmlLink ?? '' }
  if (e.start?.date) {
    // Journée entière : la date de fin donnée par Google est exclue
    const fin = e.end?.date ? veille(e.end.date) : e.start.date
    return { ...base, debut: e.start.date, fin: fin < e.start.date ? e.start.date : fin, heure: null, heureFin: null }
  }
  if (!e.start?.dateTime) return null
  const debut = new Date(e.start.dateTime)
  // Un événement qui finit pile à minuit ne déborde pas sur le lendemain
  const fin = e.end?.dateTime ? new Date(new Date(e.end.dateTime).getTime() - 1) : debut
  return {
    ...base,
    debut: jourParis.format(debut),
    fin: jourParis.format(fin < debut ? debut : fin),
    heure: heureParis.format(debut),
    heureFin: e.end?.dateTime ? heureParis.format(new Date(e.end.dateTime)) : null,
  }
}

async function lireUnAgenda(cfg: ConfigAgenda, agendaId: string, du: string, au: string): Promise<EvenementBrut[]> {
  const out: EvenementBrut[] = []
  let page: string | undefined
  do {
    const p = new URLSearchParams({
      // Marge d'un jour de part et d'autre : les fuseaux horaires ne font rien perdre ; le tri se fait sur les jours de Paris
      timeMin: `${veille(du)}T00:00:00Z`,
      timeMax: new Date(new Date(`${au}T00:00:00Z`).getTime() + 2 * 86_400_000).toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '2500',
      timeZone: FUSEAU,
      fields: 'nextPageToken,items(id,status,summary,location,description,htmlLink,start,end,extendedProperties)',
    })
    if (page) p.set('pageToken', page)
    const r = await fetch(`${API}/calendars/${encodeURIComponent(agendaId)}/events?${p}`, {
      headers: { Authorization: `Bearer ${await cfg.token()}` },
      signal: AbortSignal.timeout(20_000),
    })
    if (!r.ok) throw await erreurGoogle(r)
    const corps = (await r.json()) as { items?: EvenementBrut[]; nextPageToken?: string }
    out.push(...(corps.items ?? []))
    page = corps.nextPageToken
  } while (page)
  return out
}

const cache = new Map<string, { expire: number; valeur: Promise<RendezVousGoogle[]> }>()

/** Rendez-vous Google entre `du` et `au` (jours AAAA-MM-JJ, inclus), triés par date et heure */
export function lireRendezVous(cfg: ConfigAgenda, du: string, au: string): Promise<RendezVousGoogle[]> {
  const cle = `${du}|${au}`
  const deja = cache.get(cle)
  if (deja && deja.expire > Date.now()) return deja.valeur
  const agendas = [...new Set([cfg.agendaInterventions, cfg.agendaChantiers].filter(Boolean))]
  const valeur = Promise.all(
    agendas.map(async (a) =>
      (await lireUnAgenda(cfg, a, du, au)).flatMap((e) => {
        const r = rendezVous(e)
        return r && r.fin >= du && r.debut <= au ? [{ id: agendas.length > 1 ? `${a}:${e.id}` : e.id, ...r }] : []
      }),
    ),
  ).then((l) => l.flat().sort((a, b) => a.debut.localeCompare(b.debut) || (a.heure ?? '').localeCompare(b.heure ?? '')))
  // Un échec n'est pas gardé en cache : la prochaine demande réessaie
  valeur.catch(() => cache.delete(cle))
  if (cache.size > 50) cache.clear()
  cache.set(cle, { expire: Date.now() + CACHE_MS, valeur })
  return valeur
}

/** Vide le cache (tests) */
export const viderCacheRendezVous = () => cache.clear()
