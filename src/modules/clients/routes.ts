import { STATUTS_CLIENT, TYPES_CLIENT } from '@gd/shared/types'
import { avecCorrespondance, contexteImport } from '../../lib/correspondance.ts'
import express, { Router } from 'express'
import { z } from 'zod'
import { montant, partielSansDefauts } from '../../lib/crud.ts'
import type { Client, Prisma } from '../../generated/prisma/client.ts'
import { StatutClient, TypeClient } from '../../generated/prisma/client.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { lireBibliotheque, parPaquets, planifierImport, resumeImport, nouveauxSeulement } from '../../lib/import-referentiel.ts'
import { Role, statutClient, typeClient } from '../../lib/labels.ts'
import { isForeignKeyViolation, isUniqueViolation } from '../../lib/prisma-errors.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole, requireDroit } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { emailOptionnel } from '../../lib/email.ts'

export const toClientDto = (c: Client) => ({
  id: c.id,
  nom: c.nom,
  type: typeClient.label(c.type),
  email: c.email,
  telephone: c.telephone,
  code: c.code,
  famille: c.famille,
  adresse: c.adresse,
  codePostal: c.codePostal,
  ville: c.ville,
  actif: c.actif,
  statut: statutClient.label(c.statut),
  groupeId: c.groupeId,
  siret: c.siret,
  delaiPaiementJours: c.delaiPaiementJours,
  emailFacturation: c.emailFacturation,
  domaineEmail: c.domaineEmail,
  remisePct: montant(c.remisePct),
  chargeAffairesId: c.chargeAffairesId,
  notesInternes: c.notesInternes,
  plafondEncours: montant(c.plafondEncours),
  acomptePct: montant(c.acomptePct),
  acompteSeuilHT: montant(c.acompteSeuilHT),
  retenueGarantiePct: montant(c.retenueGarantiePct),
  commandeObligatoire: c.commandeObligatoire,
})

export const clientsRouter = Router()
clientsRouter.use(requireAuth)

// Création / modification : direction, admin, et ADCI (qui crée les clients à l'import des devis)
const canWrite = requireRole(Role.DIRECTION, Role.ADMIN, Role.ADCI)
// Suppression définitive : habilitation « suppression » (Direction et Admin par défaut)
const canDelete = requireDroit('suppression')

const idParams = z.object({ id: z.string().min(1) })
const pct = z.number().min(0).max(100).nullable().default(null)
const texte = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable().optional()
const createSchema = z.object({
  nom: z.string().trim().min(1).max(191),
  type: z.enum(TYPES_CLIENT).default('Syndic / Gestionnaire'),
  email: emailOptionnel().default(null),
  telephone: z.string().trim().max(30).nullable().default(null),
  code: texte(30),
  famille: texte(60),
  adresse: texte(191),
  codePostal: texte(10),
  ville: texte(100),
  actif: z.boolean().optional(),
  statut: z.enum(STATUTS_CLIENT).default('Client'),
  groupeId: z.string().min(1).nullable().default(null),
  siret: z
    .string()
    .transform((s) => s.replace(/\s/g, ''))
    .pipe(z.string().regex(/^(\d{14})?$/, 'Le SIRET compte 14 chiffres'))
    .transform((s) => s || null)
    .nullable()
    .default(null),
  delaiPaiementJours: z.number().int().min(0).max(365).default(45),
  emailFacturation: emailOptionnel().default(null),
  domaineEmail: z
    .string()
    .trim()
    .toLowerCase()
    .transform((s) => s.replace(/^.*@/, '') || null)
    .pipe(z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'Domaine invalide (ex. foncia.com)').nullable())
    .nullable()
    .default(null),
  remisePct: pct,
  chargeAffairesId: z.string().min(1).nullable().default(null),
  notesInternes: texte(10_000),
  plafondEncours: z.number().nonnegative().max(9_999_999_999).nullable().default(null),
  acomptePct: pct,
  acompteSeuilHT: z.number().nonnegative().max(9_999_999_999).nullable().default(null),
  retenueGarantiePct: pct,
  commandeObligatoire: z.boolean().default(false),
})
const updateSchema = partielSansDefauts(createSchema)
type ClientInput = Partial<z.infer<typeof createSchema>>

/** Libellés → valeurs Prisma ; « actif » suit le statut (et l'inverse pour les anciens écrans qui n'envoient que actif) */
function toClientData({ type, statut, actif, groupeId, chargeAffairesId, ...v }: ClientInput) {
  const st = statut ? statutClient.key(statut) : actif === undefined ? undefined : actif ? StatutClient.CLIENT : StatutClient.INACTIF
  return {
    ...v,
    ...(type && { type: typeClient.key(type) }),
    ...(st && { statut: st, actif: st !== StatutClient.INACTIF }),
    ...(groupeId !== undefined && { groupeId }),
    ...(chargeAffairesId !== undefined && { chargeAffairesId }),
  } satisfies Prisma.ClientUncheckedUpdateInput
}

const conflict = (err: unknown) => {
  if (isUniqueViolation(err)) throw new ConflictError('Un client existe déjà avec ce nom ou ce code')
  if (isForeignKeyViolation(err)) throw new ValidationError({}, 'Groupe ou chargé d’affaires introuvable')
  throw err
}

/** Un groupe est un client « tête » : pas lui-même, ni une agence d'un autre groupe (un seul niveau). */
async function verifierGroupe(id: string, groupeId: string) {
  if (groupeId === id) throw new ValidationError({ champs: { groupeId: 'Un client ne peut pas être son propre groupe' } }, 'Groupe : un client ne peut pas être son propre groupe')
  const g = await prisma.client.findUnique({ where: { id: groupeId }, select: { groupeId: true } })
  if (!g) throw new ValidationError({ champs: { groupeId: 'Groupe introuvable' } }, 'Groupe introuvable')
  if (g.groupeId) throw new ValidationError({ champs: { groupeId: 'Ce client est lui-même l’agence d’un groupe' } }, 'Groupe : ce client est lui-même l’agence d’un groupe')
  if (id && (await prisma.client.count({ where: { groupeId: id } })))
    throw new ValidationError({ champs: { groupeId: 'Ce client est déjà un groupe (il a des agences)' } }, 'Groupe : ce client est déjà un groupe (il a des agences)')
}

/** Type de client déduit de la famille de la bibliothèque (« Organismes et syndicats », « Tertiaire »…) */
export function typeDepuisFamille(famille: string | null): TypeClient {
  const f = (famille ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  if (/particulier/.test(f)) return TypeClient.PARTICULIER
  if (/archi/.test(f)) return TypeClient.ARCHITECTE
  if (/tertiai|tertiare|entreprise|pme|tpe|societe|commerce/.test(f)) return TypeClient.ENTREPRISE
  if (/bailleur|hlm|habitat|mairie|institution|collectivit|administration/.test(f)) return TypeClient.BAILLEUR
  return TypeClient.SYNDIC
}

clientsRouter.get('/', async (_req, res) => {
  const clients = await prisma.client.findMany({ orderBy: { nom: 'asc' } })
  ok(res, clients.map(toClientDto))
})

/**
 * Import de la bibliothèque clients (.xlsx, fichier brut dans le corps).
 * ?simulation=1 : renvoie ce qui serait fait, sans rien écrire.
 */
clientsRouter.post('/import', canWrite, express.raw({ type: () => true, limit: '15mb' }), avecCorrespondance('clients'), async (req, res) => {
  const simulation = req.query.simulation === '1'
  const { lignes, erreurs, colonnes } = lireBibliotheque(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), contexteImport(res).correspondance)
  contexteImport(res).colonnes = colonnes
  const existants = await prisma.client.findMany({
    select: { id: true, code: true, nom: true, famille: true, email: true, telephone: true, adresse: true, codePostal: true, ville: true },
  })
  const plan = planifierImport(lignes, existants, { nomUnique: true })
  if (nouveauxSeulement(req)) {
    plan.inchanges += plan.misesAJour.length
    plan.misesAJour = []
  }
  if (!simulation) {
    await parPaquets(plan.creations, 200, (paquet) =>
      prisma.client.createMany({ data: paquet.map(({ ligne: _ligne, ...f }) => ({ ...f, type: typeDepuisFamille(f.famille) })) }),
    ).catch(conflict)
    await parPaquets(plan.misesAJour, 100, (paquet) =>
      prisma.$transaction(paquet.map((m) => prisma.client.update({ where: { id: m.id }, data: m.data }))),
    ).catch(conflict)
  }
  ok(res, resumeImport(simulation, lignes.length + erreurs.length, plan, erreurs))
})

clientsRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const c = await prisma.client.findUnique({ where: { id: res.locals.params.id } })
  if (!c) throw new NotFoundError('Client introuvable')
  ok(res, toClientDto(c))
})

clientsRouter.post('/', canWrite, validate({ body: createSchema }), async (_req, res) => {
  const body = res.locals.body as ClientInput
  if (body.groupeId) await verifierGroupe('', body.groupeId)
  const c = await prisma.client.create({ data: toClientData(body) as Prisma.ClientUncheckedCreateInput }).catch(conflict)
  ok(res, toClientDto(c), { status: 201 })
})

clientsRouter.patch('/:id', canWrite, validate({ params: idParams, body: updateSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const body = res.locals.body as ClientInput
  if (!(await prisma.client.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundError('Client introuvable')
  if (body.groupeId) await verifierGroupe(id, body.groupeId)
  const c = await prisma.client.update({ where: { id }, data: toClientData(body) }).catch(conflict)
  ok(res, toClientDto(c))
})

// Refusée tant que le client a des devis, interventions ou chantiers
clientsRouter.delete('/:id', canDelete, validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  if (!(await prisma.client.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundError('Client introuvable')
  await prisma.client.delete({ where: { id } }).catch((err) => {
    if (isForeignKeyViolation(err)) throw new ConflictError('Ce client a encore des devis, interventions ou chantiers : supprimez-les d’abord')
    throw err
  })
  ok(res, { id })
})
