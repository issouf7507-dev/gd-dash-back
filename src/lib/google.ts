// Accès aux API Google avec un compte de service (flux « JWT bearer »), sans bibliothèque :
// on signe un jeton JWT avec la clé privée du compte, que Google échange contre un jeton d'accès d'une heure.
import { createSign } from 'node:crypto'

export interface CompteServiceGoogle {
  client_email: string
  private_key: string
  token_uri?: string
}

/** Clé du compte de service : contenu du fichier JSON, brut ou encodé en base64 (plus simple à mettre dans .env) */
export function lireCompteService(valeur: string): CompteServiceGoogle {
  const texte = valeur.trim().startsWith('{') ? valeur : Buffer.from(valeur, 'base64').toString('utf8')
  let cle: Partial<CompteServiceGoogle>
  try {
    cle = JSON.parse(texte) as Partial<CompteServiceGoogle>
  } catch {
    throw new Error('GOOGLE_COMPTE_SERVICE illisible : collez le contenu du fichier JSON de la clé (ou ce contenu en base64)')
  }
  if (!cle.client_email || !cle.private_key) throw new Error('GOOGLE_COMPTE_SERVICE : client_email ou private_key manquant (est-ce bien une clé de compte de service ?)')
  return { client_email: cle.client_email, private_key: cle.private_key, token_uri: cle.token_uri }
}

const base64url = (b: Buffer | string) => Buffer.from(b).toString('base64url')

/** Renvoie une fonction qui fournit un jeton d'accès valide, renouvelé une minute avant son expiration. */
export function jetonGoogle(compte: CompteServiceGoogle, scope: string) {
  let jeton: { valeur: string; expire: number } | null = null
  const aud = compte.token_uri ?? 'https://oauth2.googleapis.com/token'
  return async function token() {
    if (jeton && jeton.expire > Date.now() + 60_000) return jeton.valeur
    const maintenant = Math.floor(Date.now() / 1000)
    const entete = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
    const charge = base64url(JSON.stringify({ iss: compte.client_email, scope, aud, iat: maintenant, exp: maintenant + 3600 }))
    const signature = createSign('RSA-SHA256').update(`${entete}.${charge}`).sign(compte.private_key)
    const r = await fetch(aud, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${entete}.${charge}.${base64url(signature)}` }),
    })
    const corps = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string }
    if (!r.ok || !corps.access_token) throw new Error(`Connexion Google refusée : ${corps.error_description ?? corps.error ?? r.status}`)
    jeton = { valeur: corps.access_token, expire: Date.now() + (corps.expires_in ?? 3600) * 1000 }
    return jeton.valeur
  }
}

/** Message d'erreur lisible à partir d'une réponse Google en échec. */
export async function erreurGoogle(r: Response) {
  const detail = ((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message
  return new Error(`Google ${r.status} : ${detail ?? r.statusText}`)
}
