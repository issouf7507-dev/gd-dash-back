// Signatures des mails rédigés dans l'application (Paramètres › Signatures mail) :
// chacun gère la sienne ; la Direction et l'Admin gèrent aussi celles des autres et le modèle de l'entreprise.
import { libelleRole } from '@gd/shared/types'
import { SIGNATURE_DEFAUT, SIGNATURE_MAX, signatureEffective } from '@gd/shared/signatures'
import { Router } from 'express'
import { z } from 'zod'
import type { Utilisateur } from '../../generated/prisma/client.ts'
import { NotFoundError } from '../../lib/app-error.ts'
import { Role, roleLabel } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'

const CLE_MODELE = 'mails.signatureDefaut'

/** Modèle de l'entreprise (réglage), ou celui d'origine */
export async function modeleSignature(): Promise<string> {
  const r = await prisma.reglage.findUnique({ where: { cle: CLE_MODELE } })
  return typeof r?.valeur === 'string' && r.valeur.trim() ? r.valeur : SIGNATURE_DEFAUT
}

const personne = (u: Pick<Utilisateur, 'prenom' | 'nom' | 'email' | 'role'>) => ({ prenom: u.prenom, nom: u.nom, email: u.email, fonction: libelleRole(roleLabel(u.role)) })

/** Signature qu'utilise la personne dans ses mails */
export async function signatureDe(u: Pick<Utilisateur, 'prenom' | 'nom' | 'email' | 'role' | 'signatureMail'>) {
  return signatureEffective(u.signatureMail, await modeleSignature(), personne(u))
}

const gere = (u: Pick<Utilisateur, 'role'>) => u.role === Role.DIRECTION || u.role === Role.ADMIN

export const signaturesRouter = Router()
signaturesRouter.use(requireAuth)

/** Sa signature, le modèle ; et, pour la Direction et l'Admin, celle de chaque utilisateur actif */
signaturesRouter.get('/', async (_req, res) => {
  const me = res.locals.user!
  const modele = await modeleSignature()
  const utilisateurs = gere(me)
    ? await prisma.utilisateur.findMany({ where: { actif: true }, orderBy: [{ nom: 'asc' }, { prenom: 'asc' }], select: { id: true, prenom: true, nom: true, email: true, role: true, signatureMail: true } })
    : null
  ok(res, {
    modele,
    modeleOrigine: SIGNATURE_DEFAUT,
    maSignature: me.signatureMail ?? null,
    signature: signatureEffective(me.signatureMail, modele, personne(me)),
    peutGerer: gere(me),
    utilisateurs: utilisateurs?.map((u) => ({
      id: u.id,
      prenom: u.prenom,
      nom: u.nom,
      email: u.email,
      role: libelleRole(roleLabel(u.role)),
      signatureMail: u.signatureMail,
      signature: signatureEffective(u.signatureMail, modele, personne(u)),
    })),
  })
})

/** Vide ou null : la personne reprend le modèle de l'entreprise */
const corps = z.object({ signature: z.string().max(SIGNATURE_MAX).nullable() })
const nettoyer = (s: string | null) => (s?.trim() ? s.replace(/\r\n/g, '\n').trimEnd() : null)

signaturesRouter.put('/moi', validate({ body: corps }), async (_req, res) => {
  const { signature } = res.locals.body as z.infer<typeof corps>
  await prisma.utilisateur.update({ where: { id: res.locals.user!.id }, data: { signatureMail: nettoyer(signature) } })
  ok(res, { signatureMail: nettoyer(signature) })
})

signaturesRouter.put('/modele', requireRole(Role.DIRECTION, Role.ADMIN), validate({ body: corps }), async (_req, res) => {
  const { signature } = res.locals.body as z.infer<typeof corps>
  const valeur = nettoyer(signature)
  if (valeur) await prisma.reglage.upsert({ where: { cle: CLE_MODELE }, create: { cle: CLE_MODELE, valeur }, update: { valeur } })
  else await prisma.reglage.deleteMany({ where: { cle: CLE_MODELE } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: CLE_MODELE, changements: { valeur } } })
  ok(res, { modele: await modeleSignature() })
})

signaturesRouter.put(
  '/utilisateurs/:id',
  requireRole(Role.DIRECTION, Role.ADMIN),
  validate({ params: z.object({ id: z.string().min(1) }), body: corps }),
  async (_req, res) => {
    const { signature } = res.locals.body as z.infer<typeof corps>
    const u = await prisma.utilisateur.findUnique({ where: { id: res.locals.params.id }, select: { id: true } })
    if (!u) throw new NotFoundError('Utilisateur introuvable')
    await prisma.utilisateur.update({ where: { id: u.id }, data: { signatureMail: nettoyer(signature) } })
    ok(res, { signatureMail: nettoyer(signature) })
  },
)
