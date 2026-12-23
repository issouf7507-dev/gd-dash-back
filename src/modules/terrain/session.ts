// Session de l'appli terrain : cookie distinct de celui du bureau (gd_terrain), limité à /api/terrain.
// Le jeton porte l'id de la fiche technicien (Intervenant) et sa version de session terrain : un nouveau code PIN
// ou une coupure d'accès par le bureau l'incrémente et coupe les téléphones déjà connectés.
import type { CookieOptions, NextFunction, Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { env, isProd } from '../../config/env.ts'
import { UnauthenticatedError } from '../../lib/app-error.ts'
import { prisma } from '../../lib/prisma.ts'

export const TERRAIN_COOKIE = 'gd_terrain'
/** Le téléphone reste connecté 60 jours (renouvelés à chaque ouverture de la journée) */
const DUREE_JOURS = 60
const AUDIENCE = 'terrain'

const options = (avecDuree: boolean): CookieOptions => ({
  httpOnly: true,
  secure: isProd,
  sameSite: 'lax',
  path: '/api/terrain',
  ...(avecDuree && { maxAge: DUREE_JOURS * 86_400_000 }),
})

export function ouvrirSessionTerrain(res: Response, t: { id: string; sessionTerrainVersion: number }) {
  const token = jwt.sign({ v: t.sessionTerrainVersion }, env.JWT_SECRET, { subject: t.id, audience: AUDIENCE, expiresIn: DUREE_JOURS * 86_400, algorithm: 'HS256' })
  res.cookie(TERRAIN_COOKIE, token, options(true))
}

export const fermerSessionTerrain = (res: Response) => res.clearCookie(TERRAIN_COOKIE, options(false))

function lire(token: string | undefined): { id: string; v: number } | null {
  if (!token) return null
  try {
    const p = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'], audience: AUDIENCE })
    if (typeof p !== 'object' || typeof p.sub !== 'string' || typeof p.v !== 'number') return null
    return { id: p.sub, v: p.v }
  } catch {
    return null
  }
}

/** Exige une session terrain valide ; la fiche est relue à chaque requête (accès coupé : refus immédiat) */
export async function requireTerrain(req: Request, res: Response, next: NextFunction) {
  const s = lire(req.cookies?.[TERRAIN_COOKIE])
  const t = s ? await prisma.intervenant.findUnique({ where: { id: s.id } }) : null
  if (!t || !t.actif || !t.pinTerrain || !t.identifiantTerrain || t.sessionTerrainVersion !== s!.v) return next(new UnauthenticatedError('Connectez-vous avec votre identifiant et votre code'))
  res.locals.technicien = t
  next()
}
