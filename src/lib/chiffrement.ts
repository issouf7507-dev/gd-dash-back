// Chiffrement des données sensibles stockées en base (codes d'accès des immeubles) : AES-256-GCM.
// Clé : CLE_CHIFFREMENT (32 octets en base64), sinon dérivée de JWT_SECRET.
// Changer l'une ou l'autre rend illisibles les valeurs déjà chiffrées : à garder stable.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { env } from '../config/env.ts'

const PREFIXE = 'v1:'
let cle: Buffer | null = null
const laCle = () => {
  if (!cle) {
    const fournie = env.CLE_CHIFFREMENT ? Buffer.from(env.CLE_CHIFFREMENT, 'base64') : null
    if (fournie && fournie.length !== 32) throw new Error('CLE_CHIFFREMENT doit faire 32 octets (base64)')
    cle = fournie ?? scryptSync(env.JWT_SECRET, 'gkf-donnees-sensibles', 32)
  }
  return cle
}

/** Texte chiffré « v1:iv:tag:données » (base64) ; null reste null */
export function chiffrer(texte: string | null): string | null {
  if (texte == null || texte === '') return null
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', laCle(), iv)
  const donnees = Buffer.concat([c.update(texte, 'utf8'), c.final()])
  return PREFIXE + [iv, c.getAuthTag(), donnees].map((b) => b.toString('base64')).join(':')
}

/** Texte en clair ; une valeur non chiffrée (ancienne saisie) est rendue telle quelle */
export function dechiffrer(valeur: string | null): string | null {
  if (valeur == null) return null
  if (!valeur.startsWith(PREFIXE)) return valeur
  const [iv, tag, donnees] = valeur.slice(PREFIXE.length).split(':').map((p) => Buffer.from(p, 'base64'))
  const d = createDecipheriv('aes-256-gcm', laCle(), iv)
  d.setAuthTag(tag)
  return Buffer.concat([d.update(donnees), d.final()]).toString('utf8')
}
