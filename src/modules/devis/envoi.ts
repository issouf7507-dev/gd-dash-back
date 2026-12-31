// Envoi d'un devis au client par mail : l'utilisateur dépose le PDF (Devis client › Imprimer / PDF), l'API vérifie que
// c'est bien celui du devis validé, puis l'envoie en pièce jointe. Le devis passe à « Envoyé » seulement si le mail est
// parti ; le PDF envoyé est gardé.
import { randomUUID } from 'node:crypto'
import { access, mkdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { calculerDevis, TAILLE_MAX_MAIL, type EnvoiDevisSaisie, type PdfDevis, type PieceLigneDevis, type PreparationEnvoi } from '@gd/shared/devis-chiffrage'
import express, { Router } from 'express'
import { z } from 'zod'
import { env } from '../../config/env.ts'
import { StatutADCI, TypeSuiviDevis, type DevisPdf, type Prisma, type Utilisateur } from '../../generated/prisma/client.ts'
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { email } from '../../lib/email.ts'
import { envoiParServeur, envoyerMail, expediteur } from '../../lib/envoi-mail.ts'
import { logger } from '../../lib/logger.ts'
import { dansPerimetre } from '../../lib/perimetre.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { texteDuPdf } from '../import-mail/lecture.ts'
import { enHtml, enTexte } from '../preparations/mails.ts'
import { signaturesDe } from '../signatures/routes.ts'
import { contactsDuDevis, dossierDe, ECRIVAINS } from './chiffrage.ts'
import { AVEC_SUIVI, toDevisDto } from './dto.ts'
import { corpsPiece, lireNom } from '../interventions/pieces.ts'
import { dossierPiecesLignes, ecrirePieceLigne } from './pieces-lignes.ts'
import { transition } from './routes.ts'

export const envoiDevisRouter = Router()
envoiDevisRouter.use(requireAuth, requirePage('devis'))
const peutEnvoyer = requireRole(...ECRIVAINS)

const dossier = () => path.resolve(env.DEVIS_STOCKAGE)
const idParams = z.object({ id: z.string().min(1) })

const lire = async (id: string, u: Utilisateur) => {
  const d = await prisma.devis.findFirst({
    where: { id, ...dansPerimetre(u, 'devis') },
    include: { client: true, chiffrage: { include: { lignes: { orderBy: { ordre: 'asc' } } } }, pdfs: { where: { envoyeLe: { not: null } }, orderBy: { envoyeLe: 'desc' } } },
  })
  if (!d) throw new NotFoundError('Devis introuvable')
  return d
}
type DevisAEnvoyer = Awaited<ReturnType<typeof lire>>

const empechement = (d: { statutADCI: StatutADCI }) =>
  d.statutADCI === StatutADCI.VALIDE || d.statutADCI === StatutADCI.ENVOYE ? null : 'Le devis doit être validé par la Direction avant d’être envoyé au client'

/** Total TTC du chiffrage (null : devis non chiffré dans GKF) */
function totalTTC(d: DevisAEnvoyer) {
  const c = d.chiffrage
  if (!c) return null
  const lignes = c.lignes.map((l) => ({
    type: l.type === 'LIGNE' ? ('ligne' as const) : ('note' as const),
    reference: null,
    descriptif: '',
    unite: null,
    quantite: Number(l.quantite),
    heures: 0,
    debourse: Number(l.debourse),
    prixForce: l.prixForce === null ? null : Number(l.prixForce),
    tauxTVA: Number(l.tauxTVA),
  }))
  return calculerDevis(lignes, { coefFraisGeneraux: Number(c.coefFraisGeneraux), coefMarge: Number(c.coefMarge) }).totaux.montantTTC
}

const toDto = (p: DevisPdf): PdfDevis => ({
  id: p.id,
  nom: p.nom,
  taille: p.taille,
  deposeLe: p.deposeLe.toISOString(),
  envoyeLe: p.envoyeLe?.toISOString() ?? null,
  destinataires: p.destinataires as string[],
})

/** Mail proposé, à relire avant l'envoi */
envoiDevisRouter.get('/:id', peutEnvoyer, validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const d = await lire(res.locals.params.id as string, u)
  const lieu = [d.adresse, d.codePostal, d.ville].filter(Boolean).join(' ')
  const objet = d.chiffrage?.objet ?? ''
  const [contact] = await contactsDuDevis(dossierDe(d.chiffrage?.dossier), d.clientId)
  const r: PreparationEnvoi = {
    parServeur: envoiParServeur(),
    expediteur: expediteur(),
    empechement: empechement(d),
    mail: {
      a: contact?.email ?? d.client.email ?? '',
      objet: `Devis ${d.numero}${lieu ? ` · ${lieu}` : ''}`.slice(0, 255),
      corps: `Madame, Monsieur,\n\nVeuillez trouver ci-joint notre devis ${d.numero}${objet ? ` : ${objet.replace(/\.$/, '')}` : ''}${lieu ? `, au ${lieu}` : ''}.\n\nPour nous donner votre accord, il suffit de nous le retourner signé par retour de mail. Nous restons à votre disposition pour toute question.`,
      signature: (await signaturesDe(u)).texte,
    },
    envoyes: d.pdfs.map(toDto),
  }
  ok(res, r)
})

/** Texte sans espaces ni variantes typographiques : « 21 413,98 € » se retrouve quel que soit l'espace du PDF */
const compact = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase()

const TAILLE_MAX = '15mb'
envoiDevisRouter.post('/:id/pdf', peutEnvoyer, validate({ params: idParams }), express.raw({ type: () => true, limit: TAILLE_MAX }), async (req, res) => {
  const d = await lire(res.locals.params.id as string, res.locals.user!)
  const motif = empechement(d)
  if (motif) throw new ConflictError(motif)
  const contenu = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  if (contenu.subarray(0, 5).toString('latin1') !== '%PDF-') throw new ValidationError(undefined, 'Ce fichier n’est pas un PDF')
  const texte = compact(await texteDuPdf(contenu).catch(() => ''))
  if (!texte) throw new ValidationError(undefined, 'PDF illisible (image ou fichier abîmé) : enregistrez-le depuis « Devis client › Imprimer / PDF »')
  // Le numéro ne doit pas être le début d'un autre (DGD27-0001 et DGD27-0001-2)
  const numero = compact(d.numero).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!new RegExp(`${numero}(?!-?\\d)`).test(texte)) throw new ValidationError(undefined, `Ce PDF n’est pas celui du devis ${d.numero}`)
  if (texte.includes(compact('non validé, ne pas envoyer'))) throw new ValidationError(undefined, 'Ce PDF est un projet, enregistré avant la validation : refaites-le depuis « Devis client »')
  const ttc = totalTTC(d)
  const montant = ttc === null ? null : ttc.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (montant && !texte.includes(`montantttc${compact(montant)}`)) throw new ValidationError(undefined, `Le total du PDF ne correspond pas au chiffrage (${montant} € TTC) : refaites-le depuis « Devis client »`)

  // Un seul PDF en attente par devis : le précédent, jamais envoyé, est remplacé
  const anciens = await prisma.devisPdf.findMany({ where: { devisId: d.id, envoyeLe: null } })
  await mkdir(dossier(), { recursive: true })
  const fichier = `${randomUUID()}.pdf`
  await writeFile(path.join(dossier(), fichier), contenu)
  const [pdf] = await prisma.$transaction([
    prisma.devisPdf.create({ data: { devisId: d.id, nom: `Devis ${d.numero}.pdf`, fichier, taille: contenu.length, destinataires: [] } }),
    prisma.devisPdf.deleteMany({ where: { id: { in: anciens.map((a) => a.id) }, envoyeLe: null } }),
  ])
  for (const a of anciens) await unlink(path.join(dossier(), path.basename(a.fichier))).catch(() => undefined)
  ok(res, toDto(pdf), { status: 201 })
})

/** Autre pièce jointe du mail (plan, photos, attestation…) : rangée avec les fichiers des devis, rattachée à l'envoi */
envoiDevisRouter.post('/:id/piece', peutEnvoyer, validate({ params: idParams }), corpsPiece, async (req, res) => {
  await lire(res.locals.params.id as string, res.locals.user!)
  const { nom, type, ext } = lireNom(req.header('x-nom-fichier'))
  const contenu = req.body as Buffer
  if (!Buffer.isBuffer(contenu) || !contenu.length) throw new ValidationError(undefined, 'Fichier vide')
  if (contenu.length > TAILLE_MAX_MAIL) throw new ValidationError(undefined, 'Fichier trop lourd pour un mail (20 Mo au plus)')
  const fichier = await ecrirePieceLigne(contenu, ext)
  const p = await prisma.pieceLigneDevis.create({ data: { nom, type, taille: contenu.length, fichier, ajouteParId: res.locals.user!.id }, select: { id: true, nom: true, type: true, taille: true } })
  ok(res, p satisfies PieceLigneDevis, { status: 201 })
})

const envoiSchema = z.object({
  pdfId: z.string().min(1),
  pieces: z.array(z.string().min(1).max(50)).max(10, '10 pièces jointes au plus').default([]),
  a: z.array(email()).min(1, 'Indiquez un destinataire').max(10),
  cc: z.array(email()).max(10),
  objet: z.string().trim().min(1, 'À renseigner').max(255),
  corps: z.string().trim().min(1, 'À renseigner').max(20_000),
})

envoiDevisRouter.post('/:id', peutEnvoyer, validate({ params: idParams, body: envoiSchema }), async (_req, res) => {
  const u = res.locals.user!
  const d = await lire(res.locals.params.id as string, u)
  const v = res.locals.body as EnvoiDevisSaisie
  if (!envoiParServeur()) throw new ConflictError('L’envoi des mails par GKF n’est pas activé sur ce serveur')
  const motif = empechement(d)
  if (motif) throw new ConflictError(motif)
  const pdf = await prisma.devisPdf.findFirst({ where: { id: v.pdfId, devisId: d.id } })
  if (!pdf) throw new NotFoundError('PDF introuvable : joignez-le à nouveau')
  const chemin = path.join(dossier(), path.basename(pdf.fichier))
  await access(chemin).catch(() => {
    throw new NotFoundError('PDF introuvable : joignez-le à nouveau')
  })
  const ids = [...new Set(v.pieces ?? [])]
  const autres = ids.length ? await prisma.pieceLigneDevis.findMany({ where: { id: { in: ids } } }) : []
  if (autres.length !== ids.length) throw new NotFoundError('Pièce jointe introuvable : déposez-la à nouveau')
  const jointes = autres.map((p) => ({ nom: p.nom, type: p.type, chemin: path.join(dossierPiecesLignes(), path.basename(p.fichier)), taille: p.taille }))
  for (const j of jointes)
    await access(j.chemin).catch(() => {
      throw new NotFoundError(`${j.nom} introuvable : déposez-la à nouveau`)
    })
  if (pdf.taille + jointes.reduce((s, j) => s + j.taille, 0) > TAILLE_MAX_MAIL) throw new ValidationError(undefined, 'Pièces jointes trop lourdes : 20 Mo au plus en tout, devis compris')

  // Le PDF est réservé avant l'envoi : un double clic n'envoie pas deux mails
  const { count } = await prisma.devisPdf.updateMany({ where: { id: pdf.id, envoyeLe: null }, data: { envoyeLe: new Date(), destinataires: [...v.a, ...v.cc] } })
  if (!count) throw new ConflictError('Ce PDF a déjà été envoyé : joignez-le à nouveau pour un autre envoi')
  const contenu = { objet: v.objet, blocs: v.corps.split(/\n\s*\n/).map((p) => ({ lignes: [p] })), signature: await signaturesDe(u) }
  try {
    await envoyerMail({ a: v.a, cc: v.cc, objet: v.objet, corps: enTexte(contenu), html: enHtml(contenu), pieces: [{ nom: pdf.nom, type: 'application/pdf', chemin, taille: pdf.taille }, ...jointes] })
  } catch (err) {
    await prisma.devisPdf.update({ where: { id: pdf.id }, data: { envoyeLe: null, destinataires: [] } })
    logger.warn({ devisId: d.id, err: err instanceof Error ? err.message : String(err) }, 'envoi du devis impossible')
    throw new AppError(`Le mail n’est pas parti : ${err instanceof Error ? err.message : 'erreur inconnue'}`, 502, 'SERVICE_UNAVAILABLE')
  }

  // Le mail est parti : le devis passe à « Envoyé », ou un nouvel envoi est noté
  const etape: Prisma.DevisUpdateInput = await transition(d, StatutADCI.ENVOYE, u)
  const maj = await prisma.devis.update({
    where: { id: d.id },
    data: {
      ...etape,
      suivi: {
        create: {
          type: TypeSuiviDevis.ENVOYE,
          email: v.a.join(', ').slice(0, 191),
          objet: v.objet,
          statutEnvoi: 'ENVOYE',
          commentaire: [d.statutADCI === StatutADCI.ENVOYE && 'Nouvel envoi du devis.', `Mail envoyé à ${[...v.a, ...v.cc].join(', ')}, avec le PDF${jointes.length ? ` et ${jointes.map((j) => j.nom).join(', ')}` : ''}.`].filter(Boolean).join(' '),
          auteur: { connect: { id: u.id } },
        },
      },
    },
    include: AVEC_SUIVI,
  })
  ok(res, toDevisDto(maj))
})

/** PDF tel qu'envoyé au client */
envoiDevisRouter.get('/pdf/:id', validate({ params: idParams }), async (_req, res) => {
  const pdf = await prisma.devisPdf.findFirst({ where: { id: res.locals.params.id as string, devis: dansPerimetre(res.locals.user, 'devis') } })
  if (!pdf) throw new NotFoundError('PDF introuvable')
  const chemin = path.join(dossier(), path.basename(pdf.fichier))
  await access(chemin).catch(() => {
    throw new NotFoundError('PDF introuvable')
  })
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(pdf.nom)}`)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.sendFile(chemin)
})
