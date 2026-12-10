import type { CookieOptions, Response } from 'express'
import jwt from 'jsonwebtoken'
import { env, isProd } from '../../config/env.ts'

export const SESSION_COOKIE = 'gd_session'

/** Durée de validité du jeton, en secondes */
const dureeSession = (souvenir: boolean) => (souvenir ? env.SESSION_SOUVENIR_JOURS * 24 : env.SESSION_HOURS) * 3600

/**
 * Sans « Se souvenir de moi », le cookie n'a pas de durée : il disparaît à la fermeture du navigateur
 * (et le jeton expire de toute façon après SESSION_HOURS). Avec, il est gardé SESSION_SOUVENIR_JOURS.
 */
const cookieOptions = (souvenir = false): CookieOptions => ({
  httpOnly: true, // illisible depuis le JavaScript du navigateur
  secure: isProd, // HTTPS uniquement en production
  sameSite: 'lax',
  path: '/',
  ...(souvenir && { maxAge: dureeSession(true) * 1000 }),
})

/**
 * `v` = version de session de l'utilisateur : un changement de mot de passe l'incrémente et invalide ce jeton.
 * `r` = « Se souvenir de moi » : gardé quand la session est rouverte (nouveau mot de passe).
 */
export function openSession(res: Response, user: { id: string; sessionVersion: number }, souvenir = false) {
  const token = jwt.sign({ v: user.sessionVersion, ...(souvenir && { r: true }) }, env.JWT_SECRET, {
    subject: user.id,
    expiresIn: dureeSession(souvenir),
    algorithm: 'HS256',
  })
  res.cookie(SESSION_COOKIE, token, cookieOptions(souvenir))
}

export function closeSession(res: Response) {
  // Mêmes options que le cookie posé (sinon le navigateur ne le supprime pas), sans durée
  res.clearCookie(SESSION_COOKIE, cookieOptions())
}

/** Renvoie l'id utilisateur et la version de session du jeton, ou null si absent, expiré ou falsifié. */
export function readSession(token: string | undefined): { userId: string; version: number; souvenir: boolean } | null {
  if (!token) return null
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] })
    if (typeof payload !== 'object' || typeof payload.sub !== 'string') return null
    // Jetons émis avant l'ajout des versions : version 0
    return { userId: payload.sub, version: typeof payload.v === 'number' ? payload.v : 0, souvenir: payload.r === true }
  } catch {
    return null
  }
}
