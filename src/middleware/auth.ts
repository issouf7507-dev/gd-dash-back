import type { NextFunction, Request, Response } from 'express'
import { ForbiddenError, UnauthenticatedError } from '../lib/app-error.ts'
import { prisma } from '../lib/prisma.ts'
import { aAccesPage, type PageCle } from '@gd/shared/acces'
import { droitsEffectifs, type AjustementsDroits, type DroitCle } from '@gd/shared/profils'
import type { Role, Utilisateur } from '../generated/prisma/client.ts'
import { roleLabel } from '../lib/labels.ts'
import { readSession, SESSION_COOKIE } from '../modules/auth/session.ts'
import { essaiRoleOuvert } from '../config/env.ts'

/**
 * Exige une session valide. L'utilisateur est relu en base à chaque requête : un compte désactivé est coupé
 * immédiatement, et une session ouverte avant un changement de mot de passe aussi (version de session dépassée).
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const session = readSession(req.cookies?.[SESSION_COOKIE])
  const user = session ? await prisma.utilisateur.findUnique({ where: { id: session.userId } }) : null
  if (!user || !user.actif || user.sessionVersion !== session!.version) return next(new UnauthenticatedError())
  res.locals.user = avecEssai(user)
  res.locals.essaiRole = res.locals.user !== user
  next()
}

/** Rôle essayé par un Admin (staging) : ses pages et habilitations sont celles du rôle et des fonctions choisis */
export function avecEssai(user: Utilisateur): Utilisateur {
  const e = essaiDe(user)
  if (!e || user.role !== 'ADMIN' || !essaiRoleOuvert()) return user
  return { ...user, role: e.role, fonctions: e.fonctions, pages: null, droits: null }
}

export const essaiDe = (u: Pick<Utilisateur, 'essaiRole'>): { role: Role; fonctions: string[] } | null => {
  const e = u.essaiRole as { role?: Role; fonctions?: string[] } | null
  return e && typeof e === 'object' && typeof e.role === 'string' ? { role: e.role, fonctions: Array.isArray(e.fonctions) ? e.fonctions : [] } : null
}

/** La personne a-t-elle cette page (cochée pour elle, ou celles de son rôle) ? */
export const aLaPage = (user: Pick<Utilisateur, 'role' | 'pages'>, page: PageCle) =>
  aAccesPage({ role: roleLabel(user.role), pages: Array.isArray(user.pages) ? (user.pages as string[]) : null }, page)

/** Exige l'une des pages données (à placer après requireAuth) : module entier fermé sans elle. */
export function requirePage(...pages: PageCle[]) {
  return (_req: Request, res: Response, next: NextFunction) => {
    const user = res.locals.user
    if (!user) return next(new UnauthenticatedError())
    if (!pages.some((p) => aLaPage(user, p))) return next(new ForbiddenError())
    next()
  }
}

/** Habilitations réelles de la personne : celles de ses fonctions (sinon de son rôle), ajustées par l'Admin */
export const droitsDe = (user: Pick<Utilisateur, 'role' | 'pages' | 'fonctions' | 'droits'>): DroitCle[] =>
  droitsEffectifs({
    role: roleLabel(user.role),
    pages: Array.isArray(user.pages) ? (user.pages as string[]) : null,
    fonctions: Array.isArray(user.fonctions) ? (user.fonctions as string[]) : null,
    droits: user.droits && typeof user.droits === 'object' && !Array.isArray(user.droits) ? (user.droits as unknown as Partial<AjustementsDroits>) : null,
  })

export const aLeDroit = (user: Pick<Utilisateur, 'role' | 'pages' | 'fonctions' | 'droits'>, droit: DroitCle) => droitsDe(user).includes(droit)

/** Exige une habilitation (à placer après requireAuth) */
export function requireDroit(droit: DroitCle) {
  return (_req: Request, res: Response, next: NextFunction) => {
    const user = res.locals.user
    if (!user) return next(new UnauthenticatedError())
    if (!aLeDroit(user, droit)) return next(new ForbiddenError())
    next()
  }
}

/** Exige l'un des rôles donnés (à placer après requireAuth). */
export function requireRole(...roles: Role[]) {
  return (_req: Request, res: Response, next: NextFunction) => {
    const user = res.locals.user
    if (!user) return next(new UnauthenticatedError())
    if (!roles.includes(user.role)) return next(new ForbiddenError())
    next()
  }
}
