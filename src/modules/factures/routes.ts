import { STATUTS_FACTURE_SAISIS } from '@gd/shared/types'
import { Router } from 'express'
import path from 'node:path'
import { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client.ts'
import { NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { defini, erreurEcriture, partielSansDefauts } from '../../lib/crud.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { destinataireRelance, niveauRelance, Role, statutFacture } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { nomAuteur } from '../chantiers/routes.ts'
import { cle } from '../chantiers/import.ts'
import { corpsPiece, lireNom } from '../interventions/pieces.ts'
import { deposerFichier, dossierFactures, effacerSiInutilises, fichierDepose } from './fichiers.ts'
import { formatDe, lireFacture } from './lecture.ts'

/** Une facture est toujours renvoyée avec ses règlements et ses relances (du plus ancien au plus récent). */
const avecDetails = {
  reglements: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] },
  relances: { orderBy: { date: 'asc' }, include: { envoyePar: true } },
} satisfies Prisma.FactureInclude
type FactureComplete = Prisma.FactureGetPayload<{ include: typeof avecDetails }>

export const toFactureDto = (f: FactureComplete) => ({
  id: f.id,
  numero: f.numero,
  chantierId: f.chantierId,
  situation: f.situation,
  dateFacture: isoDate(f.dateFacture)!,
  montantTTC: Number(f.montantTTC),
  montantHT: f.montantHT === null ? null : Number(f.montantHT),
  /** Nom d'origine du fichier importé (servi par GET /factures/:id/fichier) */
  fichierNom: f.fichier ? f.fichierNom : null,
  delaiPaiementJours: f.delaiPaiementJours,
  statut: statutFacture.label(f.statut),
  reglements: f.reglements.map((r) => ({ id: r.id, date: isoDate(r.date)!, montant: Number(r.montant), mode: r.mode })),
  relances: f.relances.map((r) => ({
    id: r.id,
    date: isoDate(r.date)!,
    niveau: niveauRelance.label(r.niveau),
    destinataire: destinataireRelance.label(r.destinataire),
    auteur: nomAuteur(r.envoyePar),
    email: r.email,
    statutEnvoi: r.statutEnvoi === 'ENVOYE' ? ('envoyé' as const) : ('échec' as const),
    erreur: r.erreur,
  })),
})

export const charger = async (id: string) => {
  const f = await prisma.facture.findUnique({ where: { id }, include: avecDetails })
  if (!f) throw new NotFoundError('Facture introuvable')
  return f
}

export const facturesRouter = Router()
facturesRouter.use(requireAuth)

export const canWrite = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.ADCI)
const canDelete = requireRole(Role.DIRECTION, Role.ADMIN)
const idParams = z.object({ id: z.string().min(1) })

const schema = z.object({
  numero: z.string().trim().min(1, 'Le numéro est obligatoire').max(50),
  chantierId: z.string().min(1, 'Le chantier est obligatoire'),
  situation: z.string().trim().min(1).max(100),
  dateFacture: z.iso.date(),
  montantTTC: z.number().positive('Le montant TTC doit être positif').max(9_999_999_999),
  delaiPaiementJours: z.number().int().min(0).max(365).default(15),
  statut: z.enum(STATUTS_FACTURE_SAISIS).default('À valider'),
  montantHT: z.number().min(-9_999_999_999).max(9_999_999_999).nullable().default(null),
  /** Fichier déposé par POST /factures/lire */
  fichier: z.string().max(100).nullable().default(null),
  fichierNom: z.string().max(255).nullable().default(null),
})
type Input = z.infer<typeof schema>

const toData = ({ fichier: _f, fichierNom: _n, ...v }: Partial<Input>) =>
  defini({ ...v, dateFacture: toDate(v.dateFacture) ?? undefined, statut: v.statut && statutFacture.key(v.statut) }) satisfies Prisma.FactureUncheckedUpdateInput

const mapError = erreurEcriture('Ce numéro de facture existe déjà', 'chantierId', 'Chantier introuvable')

facturesRouter.get('/', async (_req, res) => {
  const list = await prisma.facture.findMany({ orderBy: [{ dateFacture: 'desc' }, { numero: 'desc' }], include: avecDetails })
  ok(res, list.map(toFactureDto))
})

// Règlements et relances sont supprimés avec la facture (cascade)
const idsSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) })
facturesRouter.post('/supprimer', canDelete, validate({ body: idsSchema }), async (_req, res) => {
  const { ids } = res.locals.body as z.infer<typeof idsSchema>
  const fichiers = (await prisma.facture.findMany({ where: { id: { in: ids } }, select: { fichier: true } })).map((f) => f.fichier)
  const { count } = await prisma.facture.deleteMany({ where: { id: { in: ids } } })
  await effacerSiInutilises(fichiers)
  ok(res, { count })
})

facturesRouter.post('/', canWrite, validate({ body: schema }), async (_req, res) => {
  const v = res.locals.body as Input
  const data = { ...toData(v), ...(await fichierDepose(v.fichier, v.fichierNom)) } as Prisma.FactureUncheckedCreateInput
  const f = await prisma.facture.create({ data, include: avecDetails }).catch(mapError)
  ok(res, toFactureDto(f), { status: 201 })
})

facturesRouter.patch('/:id', canWrite, validate({ params: idParams, body: partielSansDefauts(schema) }), async (_req, res) => {
  const id = res.locals.params.id as string
  await charger(id)
  const f = await prisma.facture.update({ where: { id }, data: toData(res.locals.body as Partial<Input>), include: avecDetails }).catch(mapError)
  ok(res, toFactureDto(f))
})

facturesRouter.delete('/:id', canDelete, validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const avant = await prisma.facture.findUnique({ where: { id }, select: { fichier: true } })
  const { count } = await prisma.facture.deleteMany({ where: { id } })
  if (!count) throw new NotFoundError('Facture introuvable')
  await effacerSiInutilises([avant?.fichier ?? null])
  ok(res, { id })
})

// ─── Import d'une facture (vente ou achat) ───────────────────

/**
 * Lecture d'une facture déposée (PDF, Excel .xlsx ou CSV, corps brut, nom dans X-Nom-Fichier) :
 * le fichier est gardé et ce qui a été lu est renvoyé pour vérification, sans rien enregistrer.
 * Achat : le fournisseur lu est rapproché de la bibliothèque des fournisseurs.
 */
facturesRouter.post('/lire', canWrite, corpsPiece, async (req, res) => {
  const contenu = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  if (!contenu.length) throw new ValidationError(null, 'Fichier vide')
  const { nom } = lireNom(req.get('X-Nom-Fichier'))
  const format = formatDe(nom, contenu)
  const fournisseurs = await prisma.fournisseur.findMany({ select: { id: true, nom: true, famille: true } })
  const lecture = await lireFacture(contenu, nom, fournisseurs.map((f) => f.nom))
  const fichier = await deposerFichier(contenu, format)
  const factures = lecture.factures.map((f) => {
    const k = f.tiers ? cle(f.tiers) : ''
    const fournisseur = k.length >= 3 ? (fournisseurs.find((x) => cle(x.nom) === k) ?? fournisseurs.find((x) => cle(x.nom).length >= 4 && (k.includes(cle(x.nom)) || cle(x.nom).includes(k)))) : undefined
    return { ...f, fournisseurId: fournisseur?.id ?? null, fournisseurNom: fournisseur?.nom ?? f.tiers }
  })
  ok(res, { ...lecture, factures, fichier, fichierNom: nom })
})

/** Fichier d'une facture importée : PDF affiché dans le navigateur, Excel et CSV téléchargés */
facturesRouter.get('/:id/fichier', validate({ params: idParams }), async (_req, res) => {
  const f = await prisma.facture.findUnique({ where: { id: res.locals.params.id as string }, select: { fichier: true, fichierNom: true, fichierType: true } })
  if (!f?.fichier) throw new NotFoundError('Pas de fichier pour cette facture')
  envoyerFichier(res, f.fichier, f.fichierNom, f.fichierType)
})

export function envoyerFichier(res: import('express').Response, fichier: string, nom: string | null, type: string | null) {
  res.type(type ?? 'application/octet-stream')
  const disposition = type === 'application/pdf' ? 'inline' : 'attachment'
  res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(nom ?? fichier)}`)
  res.sendFile(path.join(dossierFactures(), path.basename(fichier)))
}

// ─── Règlements ──────────────────────────────────────────────

const reglementSchema = z.object({
  date: z.iso.date(),
  montant: z.number().positive('Le montant doit être positif').max(9_999_999_999),
  mode: z.string().trim().min(1).max(30),
})

facturesRouter.post('/:id/reglements', canWrite, validate({ params: idParams, body: reglementSchema }), async (_req, res) => {
  const factureId = res.locals.params.id as string
  await charger(factureId)
  const { date, ...r } = res.locals.body as z.infer<typeof reglementSchema>
  await prisma.reglement.create({ data: { ...r, factureId, date: toDate(date)! } })
  ok(res, toFactureDto(await charger(factureId)), { status: 201 })
})

/** Suppression d'un règlement saisi par erreur : renvoie la facture mise à jour. */
export const reglementsRouter = Router()
reglementsRouter.use(requireAuth)

reglementsRouter.delete('/:id', canWrite, validate({ params: idParams }), async (_req, res) => {
  const r = await prisma.reglement.findUnique({ where: { id: res.locals.params.id }, select: { id: true, factureId: true } })
  if (!r) throw new NotFoundError('Règlement introuvable')
  await prisma.reglement.delete({ where: { id: r.id } })
  ok(res, toFactureDto(await charger(r.factureId)))
})
