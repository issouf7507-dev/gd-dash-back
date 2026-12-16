// Lecture du Google Drive de l'entreprise pour l'import des photos des rapports (maquette du 15/12/2026, page 4).
// Même compte de service que l'agenda (GOOGLE_COMPTE_SERVICE), en LECTURE SEULE (drive.readonly) : l'entreprise partage
// le dossier racine des photos avec l'adresse du compte, aucun mot de passe n'est partagé et rien n'est jamais écrit,
// déplacé ni modifié dans le Drive. Le client est remplaçable (tests : aucun appel réseau).
import { env } from '../../config/env.ts'
import { jetonGoogle, lireCompteService } from '../../lib/google.ts'
import { logger } from '../../lib/logger.ts'

const API = 'https://www.googleapis.com/drive/v3'
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly'
export const TYPE_DOSSIER = 'application/vnd.google-apps.folder'
const CHAMPS = 'id,name,mimeType,parents,size,modifiedTime,trashed,thumbnailLink'

/** Fiche d'un fichier ou d'un dossier Drive (champs utiles seulement) */
export interface MetaDrive {
  id: string
  name: string
  mimeType: string
  parents?: string[]
  size?: string
  modifiedTime?: string
  trashed?: boolean
  thumbnailLink?: string
}

export interface ClientDrive {
  /** Adresse du compte de service (à qui partager le dossier racine) */
  compte: string
  meta(id: string): Promise<MetaDrive>
  /** Sous-dossiers et images d'un dossier (hors corbeille) */
  enfants(dossierId: string): Promise<MetaDrive[]>
  /** Dossiers visibles par le compte dont le nom contient le texte */
  chercherDossiers(texte: string): Promise<MetaDrive[]>
  /** Contenu d'origine du fichier (lecture seule) */
  contenu(id: string): Promise<Buffer>
  /** Image réduite (JPEG) produite par Google, côté le plus long `taille` px ; null si Google n'en propose pas */
  miniature(id: string, taille: number): Promise<Buffer | null>
}

/** Échec d'un appel Google avec son statut HTTP (403 / 404 : accès refusé ou fichier non partagé) */
export class ErreurDrive extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'ErreurDrive'
    this.status = status
  }
}

async function erreur(r: Response) {
  const detail = ((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message
  return new ErreurDrive(`Google Drive ${r.status} : ${detail ?? r.statusText}`, r.status)
}

/** Texte placé dans une requête Drive (q=…) : apostrophes et barres obliques inverses échappées */
export const echapperDrive = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

export function creerClientDrive(compte: { client_email: string; private_key: string; token_uri?: string }): ClientDrive {
  const token = jetonGoogle(compte, SCOPE)
  const appel = async (url: string) => {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${await token()}` } })
    if (!r.ok) throw await erreur(r)
    return r
  }
  const liste = async (q: string, max: number) => {
    const fichiers: MetaDrive[] = []
    let page: string | undefined
    do {
      const params = new URLSearchParams({
        q,
        fields: `nextPageToken,files(${CHAMPS})`,
        pageSize: String(Math.min(max, 1000)),
        orderBy: 'folder,name',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      })
      if (page) params.set('pageToken', page)
      const corps = (await (await appel(`${API}/files?${params}`)).json()) as { files?: MetaDrive[]; nextPageToken?: string }
      fichiers.push(...(corps.files ?? []))
      page = corps.nextPageToken
    } while (page && fichiers.length < max)
    return fichiers.slice(0, max)
  }
  return {
    compte: compte.client_email,
    meta: async (id) => (await (await appel(`${API}/files/${encodeURIComponent(id)}?fields=${CHAMPS}&supportsAllDrives=true`)).json()) as MetaDrive,
    enfants: (dossierId) =>
      liste(`'${echapperDrive(dossierId)}' in parents and trashed = false and (mimeType = '${TYPE_DOSSIER}' or mimeType contains 'image/')`, 2000),
    chercherDossiers: (texte) => liste(`mimeType = '${TYPE_DOSSIER}' and trashed = false and name contains '${echapperDrive(texte)}'`, 50),
    contenu: async (id) => Buffer.from(await (await appel(`${API}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`)).arrayBuffer()),
    miniature: async (id, taille) => {
      const m = (await (await appel(`${API}/files/${encodeURIComponent(id)}?fields=thumbnailLink&supportsAllDrives=true`)).json()) as MetaDrive
      if (!m.thumbnailLink) return null
      const r = await fetch(m.thumbnailLink.replace(/=s\d+$/, '') + `=s${taille}`, { headers: { Authorization: `Bearer ${await token()}` } })
      return r.ok ? Buffer.from(await r.arrayBuffer()) : null
    },
  }
}

// ─── Client en service ───────────────────────────────────────

let remplace: ClientDrive | null | undefined
let reel: { client: ClientDrive } | { raison: string } | undefined

/** Tests : remplace le client Google (null : clé absente) ; undefined : revient au client réel */
export function definirClientDrive(c: ClientDrive | null | undefined) {
  remplace = c
}

/** Client Drive prêt, ou la raison pour laquelle il ne l'est pas (clé absente ou illisible) */
export function etatClientDrive(): { client: ClientDrive } | { raison: string } {
  if (remplace !== undefined) return remplace ? { client: remplace } : { raison: 'La clé du compte de service Google n’est pas installée sur le serveur (GOOGLE_COMPTE_SERVICE).' }
  if (!reel) {
    if (!env.GOOGLE_COMPTE_SERVICE) reel = { raison: 'La clé du compte de service Google n’est pas installée sur le serveur (GOOGLE_COMPTE_SERVICE).' }
    else
      try {
        reel = { client: creerClientDrive(lireCompteService(env.GOOGLE_COMPTE_SERVICE)) }
      } catch (err) {
        logger.warn({ err }, 'import Drive : clé du compte de service illisible')
        reel = { raison: 'La clé du compte de service Google est illisible (GOOGLE_COMPTE_SERVICE).' }
      }
  }
  return reel
}
