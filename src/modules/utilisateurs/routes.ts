import { memesPages, PAGE_CLES } from '@gd/shared/acces'
import { DROIT_CLES, FONCTION_CLES } from '@gd/shared/profils'
import { ROLES, type Role as RoleLabel } from '@gd/shared/types'
import { Prisma } from '../../generated/prisma/client.ts'
import { Router } from 'express'
import { z } from 'zod'
import { partielSansDefauts } from '../../lib/crud.ts'
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { env } from '../../config/env.ts'
import { envoyerMail } from '../../lib/envoi-mail.ts'
import { Role, roleKey, roleLabel } from '../../lib/labels.ts'
import { hashPassword, motDePasseProvisoire, PASSWORD_RULE, PASSWORD_RULE_MESSAGE } from '../../lib/password.ts'
import { isForeignKeyViolation, isUniqueViolation } from '../../lib/prisma-errors.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireDroit } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { openSession } from '../auth/session.ts'
import { toUtilisateurDto } from './dto.ts'
import { htmlInvitation, objetInvitation, texteInvitation } from './mail-invitation.ts'
import { email, emailOptionnel } from '../../lib/email.ts'

export const utilisateursRouter = Router()

utilisateursRouter.use(requireAuth)

/** Annuaire des collaborateurs, ouvert à tout utilisateur connecté (choix d'un conducteur, d'un chargé d'affaires…). */
utilisateursRouter.get('/annuaire', async (_req, res) => {
  const users = await prisma.utilisateur.findMany({ orderBy: [{ prenom: 'asc' }, { nom: 'asc' }] })
  // Le second e-mail (souvent personnel) n'est pas montré dans l'annuaire : réservé à la gestion des utilisateurs
  ok(
    res,
    users.map(({ id, prenom, nom, email, role, actif, fonctions }) => ({ id, prenom, nom, email, role: roleLabel(role), actif, fonctions: Array.isArray(fonctions) ? (fonctions as string[]) : [] })),
  )
})

// Gestion des utilisateurs : habilitation « Comptes et habilitations » (l'Admin, toujours)
utilisateursRouter.use(requireDroit('administration'))

const idParams = z.object({ id: z.string().min(1) })
const motDePasse = z.string().regex(PASSWORD_RULE, PASSWORD_RULE_MESSAGE)

const createSchema = z.object({
  prenom: z.string().trim().min(1).max(100),
  nom: z.string().trim().max(100).default(''),
  email: email(),
  /** Second e-mail facultatif (ex. Gmail) */
  emailSecondaire: emailOptionnel().default(null),
  role: z.enum(ROLES),
  actif: z.boolean().default(true),
  /** Mot de passe initial (en attendant l'invitation par email) */
  motDePasse: motDePasse.optional(),
  /** Pages ouvertes à la personne ; null : celles de son rôle */
  pages: z.array(z.enum(PAGE_CLES)).max(PAGE_CLES.length).nullable().optional(),
  /** Fonctions (profils) cumulées ; vide : habilitations du rôle */
  fonctions: z.array(z.enum(FONCTION_CLES)).max(FONCTION_CLES.length).optional(),
  /** Habilitations accordées ou retirées en plus des fonctions */
  droits: z
    .object({ accordes: z.array(z.enum(DROIT_CLES)).max(DROIT_CLES.length), retires: z.array(z.enum(DROIT_CLES)).max(DROIT_CLES.length) })
    .refine((d) => !d.accordes.some((c) => d.retires.includes(c)), 'Une habilitation ne peut pas être à la fois accordée et retirée')
    .optional(),
})

/** Fonctions et ajustements à enregistrer (rien : null) */
const fonctionsAEnregistrer = (f: string[] | undefined) => (f === undefined ? undefined : f.length ? [...new Set(f)] : Prisma.DbNull)
const droitsAEnregistrer = (d: { accordes: string[]; retires: string[] } | undefined) =>
  d === undefined ? undefined : d.accordes.length || d.retires.length ? { accordes: [...new Set(d.accordes)], retires: [...new Set(d.retires)] } : Prisma.DbNull

/** Pages à enregistrer : rien (null) si ce sont exactement celles du rôle */
function pagesAEnregistrer(pages: string[] | null | undefined, role: RoleLabel | undefined) {
  if (pages === undefined) return undefined
  if (pages === null || (role && memesPages(role, pages))) return Prisma.DbNull
  return [...new Set(pages)]
}
const updateSchema = partielSansDefauts(createSchema)
const json = (v: unknown) => v as Prisma.InputJsonValue

/**
 * Un e-mail ne sert qu'à un seul compte, qu'il y soit principal ou secondaire
 * (l'index unique de chaque colonne ne voit pas l'autre colonne).
 */
async function verifierEmails(id: string | null, emails: (string | null | undefined)[]) {
  const liste = emails.filter((e): e is string => !!e)
  if (new Set(liste).size < liste.length) throw new ValidationError(null, 'Les deux adresses e-mail doivent être différentes')
  if (!liste.length) return
  const pris = await prisma.utilisateur.findFirst({
    where: { OR: [{ email: { in: liste } }, { emailSecondaire: { in: liste } }], ...(id && { NOT: { id } }) },
    select: { id: true },
  })
  if (pris) throw new ConflictError('Un utilisateur existe déjà avec cet email')
}

/** Mode d'envoi des emails d'accès */
const modeAcces = () => env.INVITATIONS_ENVOI ?? env.ENVOI_MAIL

/** Envoie l'email d'accès (identifiant + mot de passe) ; ne fait rien si le serveur n'envoie pas les emails. Lève une erreur lisible en cas d'échec. */
async function envoyerAcces(user: { prenom: string; email: string; role: Role }, motDePasse: string, invitant: { prenom: string; nom: string }, renvoi: boolean) {
  const mode = modeAcces()
  if (mode === 'off') return false
  const donnees = {
    prenom: user.prenom,
    email: user.email,
    motDePasse,
    role: roleLabel(user.role),
    invitant: `${invitant.prenom} ${invitant.nom}`.trim(),
    lienConnexion: `${env.APP_URL}/connexion`,
    renvoi,
  }
  await envoyerMail({ a: user.email, objet: objetInvitation(donnees), corps: texteInvitation(donnees), html: htmlInvitation(donnees) }, mode)
  return true
}

/** Les accès des nouveaux utilisateurs partent-ils par email ? (INVITATIONS_ENVOI, sinon ENVOI_MAIL) */
utilisateursRouter.get('/envoi-acces', (_req, res) => {
  ok(res, { actif: modeAcces() !== 'off' })
})

utilisateursRouter.get('/', async (_req, res) => {
  const users = await prisma.utilisateur.findMany({ orderBy: [{ prenom: 'asc' }, { nom: 'asc' }] })
  ok(res, users.map(toUtilisateurDto))
})

utilisateursRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const user = await prisma.utilisateur.findUnique({ where: { id: res.locals.params.id } })
  if (!user) throw new NotFoundError('Utilisateur introuvable')
  ok(res, toUtilisateurDto(user))
})

utilisateursRouter.post('/', validate({ body: createSchema }), async (_req, res) => {
  const { motDePasse: mdp, role, pages, fonctions, droits, ...data } = res.locals.body as z.infer<typeof createSchema>
  await verifierEmails(null, [data.email, data.emailSecondaire])
  try {
    const user = await prisma.utilisateur.create({
      data: {
        ...data,
        role: roleKey(role),
        pages: pagesAEnregistrer(pages, role),
        fonctions: fonctionsAEnregistrer(fonctions),
        droits: droitsAEnregistrer(droits), passwordHash: mdp ? await hashPassword(mdp) : null, choixMotDePasse: !!mdp },
    })
    // Mot de passe choisi à la création : la personne le reçoit par email avec son identifiant.
    // Un échec d'envoi n'annule pas la création : l'administrateur transmet alors les accès lui-même.
    let accesEnvoye = false
    let erreurAcces: string | null = null
    if (mdp && user.actif) {
      try {
        accesEnvoye = await envoyerAcces(user, mdp, res.locals.user!, false)
      } catch (err) {
        erreurAcces = err instanceof Error ? err.message : String(err)
      }
    }
    ok(res, { ...toUtilisateurDto(user), accesEnvoye, erreurAcces }, { status: 201 })
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError('Un utilisateur existe déjà avec cet email')
    throw err
  }
})

utilisateursRouter.patch('/:id', validate({ params: idParams, body: updateSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const { motDePasse: mdp, role, pages, fonctions, droits, ...data } = res.locals.body as z.infer<typeof updateSchema>
  const me = res.locals.user!
  // Une personne habilitée aux comptes sans être Admin ne s'accorde pas elle-même des droits
  if (id === me.id && me.role !== Role.ADMIN && (fonctions !== undefined || droits !== undefined)) {
    throw new ForbiddenError('Vos propres fonctions et habilitations sont modifiées par un autre administrateur')
  }

  // Garde-fou : un administrateur ne peut pas se bloquer lui-même
  if (id === me.id && (data.actif === false || (role && roleKey(role) !== Role.ADMIN))) {
    throw new ForbiddenError('Vous ne pouvez pas désactiver votre propre compte ni retirer votre rôle Admin')
  }
  const avant = await prisma.utilisateur.findUnique({ where: { id }, select: { email: true, emailSecondaire: true, fonctions: true, droits: true } })
  if (!avant) throw new NotFoundError('Utilisateur introuvable')
  if (data.email !== undefined || data.emailSecondaire !== undefined) {
    await verifierEmails(id, [data.email ?? avant.email, data.emailSecondaire === undefined ? avant.emailSecondaire : data.emailSecondaire])
  }

  try {
    const user = await prisma.utilisateur.update({
      where: { id },
      data: {
        ...data,
        ...(role && { role: roleKey(role) }),
        ...(pages !== undefined && { pages: pagesAEnregistrer(pages, role ?? roleLabel((await prisma.utilisateur.findUniqueOrThrow({ where: { id }, select: { role: true } })).role)) }),
        // Nouveau mot de passe : les sessions déjà ouvertes (peut-être par un tiers) sont coupées
        ...(mdp && { passwordHash: await hashPassword(mdp), sessionVersion: { increment: 1 } }),
        fonctions: fonctionsAEnregistrer(fonctions),
        droits: droitsAEnregistrer(droits),
      },
    })
    // Traçabilité des habilitations : qui, quand, anciennes et nouvelles valeurs
    if (fonctions !== undefined || droits !== undefined) {
      await prisma.auditLog.create({
        data: {
          userId: me.id,
          action: 'UPDATE',
          entite: 'habilitations',
          entiteId: id,
          changements: json({ avant: { fonctions: avant.fonctions, droits: avant.droits }, apres: { fonctions: user.fonctions, droits: user.droits } }),
        },
      })
    }
    // L'administrateur qui change son propre mot de passe reste connecté sur ce navigateur
    if (mdp && id === me.id) openSession(res, user)
    ok(res, toUtilisateurDto(user))
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError('Un utilisateur existe déjà avec cet email')
    throw err
  }
})

// Invitation (ou renvoi des accès) : un mot de passe provisoire est créé et envoyé par email avec l'identifiant.
// À la première connexion, la personne choisit de le garder ou d'en mettre un autre (choixMotDePasse).
// Si le serveur n'envoie pas les emails, les accès sont renvoyés à l'administrateur, qui les transmet lui-même.
utilisateursRouter.post('/:id/inviter', validate({ params: idParams }), async (_req, res) => {
  const user = await prisma.utilisateur.findUnique({ where: { id: res.locals.params.id } })
  if (!user) throw new NotFoundError('Utilisateur introuvable')
  if (!user.actif) throw new ConflictError("Ce compte est désactivé : réactivez-le avant d'envoyer une invitation")

  const motDePasse = motDePasseProvisoire()
  // Envoi d'abord : si l'email ne part pas, l'ancien mot de passe reste valable
  let envoye: boolean
  try {
    envoye = await envoyerAcces(user, motDePasse, res.locals.user!, user.passwordHash !== null)
  } catch (err) {
    throw new AppError(`L'invitation n'a pas pu être envoyée : ${err instanceof Error ? err.message : err}`, 502, 'SERVICE_UNAVAILABLE')
  }
  // Nouveau mot de passe : les sessions déjà ouvertes sont coupées
  await prisma.utilisateur.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(motDePasse), choixMotDePasse: true, sessionVersion: { increment: 1 } },
  })
  // Sans envoi par le serveur : l'administrateur transmet lui-même les accès
  ok(res, envoye ? { envoye: true, email: user.email, motDePasse: null } : { envoye: false, email: user.email, motDePasse })
})

// Refusée si l'utilisateur a un historique (devis, chantiers, observations…) : on le désactive à la place
utilisateursRouter.delete('/:id', validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  if (id === res.locals.user!.id) throw new ForbiddenError('Vous ne pouvez pas supprimer votre propre compte')
  const user = await prisma.utilisateur.findUnique({ where: { id }, select: { _count: { select: { devisConduits: true } } } })
  if (!user) throw new NotFoundError('Utilisateur introuvable')
  const historique = 'Cet utilisateur a un historique (devis, chantiers…) : désactivez-le plutôt'
  // Les devis passeraient sinon sans conducteur (onDelete: SetNull) : on refuse aussi ce cas
  if (user._count.devisConduits > 0) throw new ConflictError(historique)
  await prisma.utilisateur.delete({ where: { id } }).catch((err) => {
    if (isForeignKeyViolation(err)) throw new ConflictError(historique)
    throw err
  })
  ok(res, { id })
})
