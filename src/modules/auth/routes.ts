import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { env } from '../../config/env.ts'
import { AppError, ForbiddenError, NotFoundError, UnauthenticatedError } from '../../lib/app-error.ts'
import { envoiParServeur, envoyerMail } from '../../lib/envoi-mail.ts'
import { consommerJeton, creerJeton, lienMotDePasse, lireJeton } from '../../lib/jetons.ts'
import { logger } from '../../lib/logger.ts'
import { hashPassword, PASSWORD_RULE, PASSWORD_RULE_MESSAGE, verifyPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { avecEssai, essaiDe, requireAuth } from '../../middleware/auth.ts'
import { essaiRoleOuvert } from '../../config/env.ts'
import { FONCTION_CLES } from '@gd/shared/profils'
import { ROLES } from '@gd/shared/types'
import { Role, roleKey, roleLabel } from '../../lib/labels.ts'
import { Prisma, type Utilisateur } from '../../generated/prisma/client.ts'

const DbNull = Prisma.DbNull
import { validate } from '../../middleware/validate.ts'
import { toUtilisateurDto } from '../utilisateurs/dto.ts'
import { closeSession, openSession, readSession, SESSION_COOKIE } from './session.ts'
import { email } from '../../lib/email.ts'

export const authRouter = Router()

const loginSchema = z.object({
  email: email(),
  password: z.string().min(1).max(128),
  /** « Se souvenir de moi » : session gardée SESSION_SOUVENIR_JOURS, même après fermeture du navigateur */
  seSouvenir: z.boolean().default(false),
})

// 5 essais par minute et par adresse IP (désactivé pendant les tests)
const limiter = () =>
  rateLimit({
    windowMs: 60_000,
    limit: 5,
    skip: () => env.NODE_ENV === 'test',
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError('Trop de tentatives, réessayez dans une minute', 429, 'TOO_MANY_REQUESTS')),
  })
const loginLimiter = limiter()
const jetonLimiter = limiter()

authRouter.post('/login', loginLimiter, validate({ body: loginSchema }), async (_req, res) => {
  const { email, password, seSouvenir } = res.locals.body as z.infer<typeof loginSchema>
  // Connexion avec l'e-mail principal ou le second e-mail
  const user = await prisma.utilisateur.findFirst({ where: { OR: [{ email }, { emailSecondaire: email }] } })
  const valid = await verifyPassword(user?.passwordHash, password)
  // Même message quel que soit le cas (email inconnu, mauvais mot de passe, compte désactivé)
  if (!user || !valid || !user.actif) throw new UnauthenticatedError('Email ou mot de passe incorrect')
  openSession(res, user, seSouvenir)
  ok(res, compte(user))
})

authRouter.post('/logout', (_req, res) => {
  closeSession(res)
  ok(res, { deconnecte: true })
})

/**
 * Compte de la personne connectée, avec le rôle essayé s'il y en a un. `essai` : l'Admin peut essayer les autres rôles
 * (staging), et celui qu'il essaie.
 */
function compte(u: Utilisateur) {
  const e = essaiDe(u)
  const admin = u.role === Role.ADMIN && essaiRoleOuvert()
  return {
    ...toUtilisateurDto(avecEssai(u)),
    essai: admin ? { disponible: true, role: e ? roleLabel(e.role) : null, fonctions: e?.fonctions ?? [] } : null,
  }
}

authRouter.get('/me', requireAuth, async (_req, res) => {
  ok(res, compte(await prisma.utilisateur.findUniqueOrThrow({ where: { id: res.locals.user!.id } })))
})

// ─── Essai d'un autre rôle (Admin, hors production) ──────────
// L'Admin voit et utilise l'application comme le rôle choisi (pages, habilitations, contrôles de l'API), jusqu'à son retour.

const essaiSchema = z.object({ role: z.enum(ROLES), fonctions: z.array(z.enum(FONCTION_CLES)).max(10).default([]) })

const adminReel = async (id: string) => {
  const u = await prisma.utilisateur.findUniqueOrThrow({ where: { id } })
  if (u.role !== Role.ADMIN || !essaiRoleOuvert()) throw new ForbiddenError('Réservé à l’Admin, hors production')
  return u
}

authRouter.put('/essai-role', requireAuth, validate({ body: essaiSchema }), async (_req, res) => {
  const u = await adminReel(res.locals.user!.id)
  const v = res.locals.body as z.infer<typeof essaiSchema>
  const essai = roleKey(v.role) === Role.ADMIN && !v.fonctions.length ? null : { role: roleKey(v.role), fonctions: v.fonctions }
  const maj = await prisma.utilisateur.update({ where: { id: u.id }, data: { essaiRole: essai ?? DbNull } })
  ok(res, compte(maj))
})

authRouter.delete('/essai-role', requireAuth, async (_req, res) => {
  const u = await adminReel(res.locals.user!.id)
  ok(res, compte(await prisma.utilisateur.update({ where: { id: u.id }, data: { essaiRole: DbNull } })))
})

// Première connexion avec un mot de passe provisoire : la personne le garde (corps vide) ou en choisit un autre.
// Dans les deux cas la question n'est plus posée.
const premiereConnexionSchema = z.object({ motDePasse: z.string().regex(PASSWORD_RULE, PASSWORD_RULE_MESSAGE).optional() })

authRouter.post('/premiere-connexion', requireAuth, validate({ body: premiereConnexionSchema }), async (req, res) => {
  const { motDePasse } = res.locals.body as z.infer<typeof premiereConnexionSchema>
  const user = await prisma.utilisateur.update({
    where: { id: res.locals.user!.id },
    data: {
      choixMotDePasse: false,
      // Nouveau mot de passe : les autres sessions sont coupées, celle-ci est rouverte juste après
      ...(motDePasse && { passwordHash: await hashPassword(motDePasse), sessionVersion: { increment: 1 } }),
    },
  })
  // La session rouverte garde le choix « Se souvenir de moi » de la connexion
  if (motDePasse) openSession(res, user, readSession(req.cookies?.[SESSION_COOKIE])?.souvenir)
  ok(res, compte(user))
})

// ─── Mot de passe oublié, invitation ─────────────────────────

const oubliSchema = z.object({ email: email() })

// La page de connexion n'affiche le lien « Mot de passe oublié ? » que si le serveur envoie les emails
authRouter.get('/mot-de-passe-oublie', (_req, res) => {
  ok(res, { disponible: envoiParServeur() })
})

// Réponse identique que le compte existe ou non : la page ne révèle pas quels emails ont un compte
authRouter.post('/mot-de-passe-oublie', jetonLimiter, validate({ body: oubliSchema }), async (_req, res) => {
  if (!envoiParServeur()) {
    throw new AppError("La réinitialisation par email n'est pas disponible : demandez à un administrateur", 503, 'SERVICE_UNAVAILABLE')
  }
  const { email } = res.locals.body as z.infer<typeof oubliSchema>
  const user = await prisma.utilisateur.findFirst({ where: { OR: [{ email }, { emailSecondaire: email }] } })
  if (user?.actif) {
    const jeton = await creerJeton(user.id, 'REINITIALISATION')
    await envoyerMail({
      // Envoyé à l'adresse saisie (principale ou secondaire)
      a: email,
      objet: 'GD — réinitialisation de votre mot de passe',
      corps: `Bonjour ${user.prenom},\n\nPour choisir un nouveau mot de passe, ouvrez ce lien (valable 1 heure) :\n${lienMotDePasse(jeton)}\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre mot de passe actuel reste valable.\n\nGD`,
    }).catch((err: unknown) => logger.error({ err, utilisateurId: user.id }, 'mot de passe oublié : envoi de l’email impossible'))
  }
  ok(res, { envoye: true })
})

const jetonParams = z.object({ jeton: z.string().min(20).max(100) })

/** Vérifie un lien avant d'afficher le formulaire (prénom pour l'accueil, type de lien). */
authRouter.get('/jeton/:jeton', jetonLimiter, validate({ params: jetonParams }), async (_req, res) => {
  const j = await lireJeton(res.locals.params.jeton as string)
  if (!j) throw new NotFoundError('Ce lien est invalide ou a expiré')
  ok(res, { type: j.type === 'INVITATION' ? 'invitation' : 'reinitialisation', prenom: j.utilisateur.prenom, email: j.utilisateur.email })
})

const definirSchema = z.object({
  jeton: z.string().min(20).max(100),
  motDePasse: z.string().regex(PASSWORD_RULE, PASSWORD_RULE_MESSAGE),
})

// Définit le mot de passe, coupe les autres sessions, puis connecte la personne
authRouter.post('/definir-mot-de-passe', jetonLimiter, validate({ body: definirSchema }), async (_req, res) => {
  const { jeton, motDePasse } = res.locals.body as z.infer<typeof definirSchema>
  const j = await lireJeton(jeton)
  if (!j || !(await consommerJeton(j.id))) throw new NotFoundError('Ce lien est invalide ou a expiré')
  const user = await prisma.utilisateur.update({
    where: { id: j.utilisateurId },
    data: { passwordHash: await hashPassword(motDePasse), sessionVersion: { increment: 1 } },
  })
  openSession(res, user)
  ok(res, compte(user))
})
