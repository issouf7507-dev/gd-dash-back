// Signatures des mails rédigés dans l'application (Paramètres › Signatures mail) :
// chacun gère la sienne ; la Direction et l'Admin gèrent aussi celles des autres et le modèle de l'entreprise.
// Une signature est du texte simple ou du HTML (logo, trait de couleur) : le HTML est nettoyé à l'enregistrement
// (ni script, ni formulaire, ni lien javascript:) et part tel quel dans les mails, avec sa version texte.
import { libelleRole } from '@gd/shared/types'
import { estHtml, lireTelephone, SIGNATURE_DEFAUT, SIGNATURE_MAX, signatureEffective, signatureEnHtml, signatureEnTexte } from '@gd/shared/signatures'
import { Router } from 'express'
import sanitizeHtml from 'sanitize-html'
import { z } from 'zod'
import type { Utilisateur } from '../../generated/prisma/client.ts'
import { NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { Role, roleLabel } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'

const CLE_MODELE = 'mails.signatureDefaut'

/** Balises et attributs gardés : de quoi faire une signature de messagerie (tableau, styles en ligne, liens, images) */
const OPTIONS_HTML: sanitizeHtml.IOptions = {
  allowedTags: ['table', 'thead', 'tbody', 'tr', 'td', 'th', 'div', 'span', 'p', 'br', 'hr', 'b', 'strong', 'i', 'em', 'u', 's', 'small', 'font', 'a', 'img', 'ul', 'ol', 'li', 'center'],
  allowedAttributes: {
    '*': ['style', 'align', 'valign', 'width', 'height', 'bgcolor', 'class', 'dir'],
    table: ['cellpadding', 'cellspacing', 'border', 'role'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan'],
    font: ['color', 'face', 'size'],
    a: ['href', 'title', 'target'],
    img: ['src', 'alt', 'title', 'border'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['http', 'https', 'data'] },
  allowProtocolRelative: false,
}

/** HTML gardé sans rien d'exécutable ; texte simple inchangé */
export const nettoyerSignature = (s: string) => (estHtml(s) ? sanitizeHtml(s, OPTIONS_HTML).trim() : s)

/** Modèle de l'entreprise (réglage), ou celui d'origine */
export async function modeleSignature(): Promise<string> {
  const r = await prisma.reglage.findUnique({ where: { cle: CLE_MODELE } })
  return typeof r?.valeur === 'string' && r.valeur.trim() ? r.valeur : SIGNATURE_DEFAUT
}

type Personne = Pick<Utilisateur, 'prenom' | 'nom' | 'email' | 'role' | 'telephone'>
const personne = (u: Personne) => ({ prenom: u.prenom, nom: u.nom, email: u.email, fonction: libelleRole(roleLabel(u.role)), telephone: u.telephone })

type AvecSignature = Personne & Pick<Utilisateur, 'signatureMail'>

/** Signature qu'utilise la personne dans ses mails, telle qu'enregistrée (texte ou HTML) */
const signatureBrute = async (u: AvecSignature) => signatureEffective(u.signatureMail, await modeleSignature(), personne(u))

/** Signature de la personne en texte simple (courriers préparés en texte : retenues, rapports photo…) */
export async function signatureDe(u: AvecSignature) {
  return signatureEnTexte(await signatureBrute(u))
}

/** Signature de la personne pour un mail : version HTML (affichée par les messageries) et version texte (secours) */
export async function signaturesDe(u: AvecSignature) {
  const s = await signatureBrute(u)
  return { html: nettoyerSignature(signatureEnHtml(s)), texte: signatureEnTexte(s) }
}

const gere = (u: Pick<Utilisateur, 'role'>) => u.role === Role.DIRECTION || u.role === Role.ADMIN

export const signaturesRouter = Router()
signaturesRouter.use(requireAuth)

/** Sa signature, le modèle ; et, pour la Direction et l'Admin, celle de chaque utilisateur actif */
signaturesRouter.get('/', async (_req, res) => {
  const me = res.locals.user!
  const modele = await modeleSignature()
  const utilisateurs = gere(me)
    ? await prisma.utilisateur.findMany({
        where: { actif: true },
        orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
        select: { id: true, prenom: true, nom: true, email: true, role: true, signatureMail: true, telephone: true },
      })
    : null
  ok(res, {
    modele,
    modeleOrigine: SIGNATURE_DEFAUT,
    maSignature: me.signatureMail ?? null,
    monTelephone: me.telephone ?? null,
    signature: signatureEffective(me.signatureMail, modele, personne(me)),
    peutGerer: gere(me),
    utilisateurs: utilisateurs?.map((u) => ({
      id: u.id,
      prenom: u.prenom,
      nom: u.nom,
      email: u.email,
      role: libelleRole(roleLabel(u.role)),
      telephone: u.telephone,
      signatureMail: u.signatureMail,
      signature: signatureEffective(u.signatureMail, modele, personne(u)),
    })),
  })
})

/** Vide ou null : la personne reprend le modèle de l'entreprise. Téléphone absent : inchangé ; vide : effacé */
const corps = z.object({
  signature: z.string().max(SIGNATURE_MAX, `${SIGNATURE_MAX} caractères au plus`).nullable(),
  telephone: z
    .string()
    .trim()
    .max(30, '30 caractères au plus')
    .regex(/^[0-9+().\s-]*$/, 'Téléphone : chiffres, espaces, points, tirets, + et parenthèses seulement')
    .nullable()
    .optional(),
})
type Corps = z.infer<typeof corps>
const nettoyer = (s: string | null) => (s?.trim() ? nettoyerSignature(s.replace(/\r\n/g, '\n').trimEnd()) || null : null)
const telephone = (t: Corps['telephone']) => (t === undefined ? {} : { telephone: t?.trim() || null })

signaturesRouter.put('/moi', validate({ body: corps }), async (_req, res) => {
  const b = res.locals.body as Corps
  const u = await prisma.utilisateur.update({ where: { id: res.locals.user!.id }, data: { signatureMail: nettoyer(b.signature), ...telephone(b.telephone) } })
  ok(res, { signatureMail: u.signatureMail, telephone: u.telephone })
})

signaturesRouter.put('/modele', requireRole(Role.DIRECTION, Role.ADMIN), validate({ body: corps }), async (_req, res) => {
  const { signature } = res.locals.body as Corps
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
    const b = res.locals.body as Corps
    const u = await prisma.utilisateur.findUnique({ where: { id: res.locals.params.id }, select: { id: true } })
    if (!u) throw new NotFoundError('Utilisateur introuvable')
    const maj = await prisma.utilisateur.update({ where: { id: u.id }, data: { signatureMail: nettoyer(b.signature), ...telephone(b.telephone) } })
    ok(res, { signatureMail: maj.signatureMail, telephone: maj.telephone })
  },
)

/**
 * Passage des signatures en texte au modèle HTML de l'entreprise : pour chaque collaborateur actif qui a une signature
 * personnelle en texte, le téléphone qu'elle contient est repris (s'il n'en a pas déjà un), puis elle est retirée :
 * il signe avec le modèle, complété avec son nom, sa fonction, son email et son téléphone. Les signatures HTML restent.
 * Les anciennes signatures sont gardées dans le journal d'audit.
 */
signaturesRouter.post('/convertir', requireRole(Role.DIRECTION, Role.ADMIN), async (_req, res) => {
  if (!estHtml(await modeleSignature())) throw new ValidationError(null, 'Enregistrez d’abord un modèle de l’entreprise en HTML (avec le logo) : les signatures converties l’utiliseront.')
  const avec = await prisma.utilisateur.findMany({ where: { actif: true, signatureMail: { not: null } }, select: { id: true, signatureMail: true, telephone: true } })
  const texte = avec.filter((u) => u.signatureMail?.trim() && !estHtml(u.signatureMail))
  let telephones = 0
  for (const u of texte) {
    const lu = u.telephone ? null : lireTelephone(u.signatureMail!)
    if (lu) telephones++
    await prisma.utilisateur.update({ where: { id: u.id }, data: { signatureMail: null, ...(lu ? { telephone: lu } : {}) } })
  }
  await prisma.auditLog.create({
    data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: CLE_MODELE, changements: { conversion: { signatures: texte.length, telephones }, anciennes: texte.map((u) => ({ id: u.id, signatureMail: u.signatureMail })) } },
  })
  ok(res, { convertis: texte.length, telephones })
})
