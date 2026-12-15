// Référentiel des immeubles (adresses de chantier uniques) et des secteurs.
// Codes d'accès chiffrés en base, jamais renvoyés dans la fiche : chaque affichage passe par POST /:id/acces et est journalisé.
import { cleImmeuble, codePostalDe, DTA_AMIANTE, TYPES_COUVERTURE } from '@gd/shared/immeubles'
import { Router } from 'express'
import { z } from 'zod'
import { Role, type Prisma } from '../../generated/prisma/client.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { chiffrer, dechiffrer } from '../../lib/chiffrement.ts'
import { categorie, resultatDevis, statutADCI, statutChantier, statutFacture } from '../../lib/labels.ts'
import { dansPerimetre } from '../../lib/perimetre.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { alerteGarantie } from '../sav/garantie.ts'
import { contexte, rattacherImmeubles, recalculerSecteurs, relierDossier, secteurIdDe, type TypeDossier } from './rattachement.ts'

export const immeublesRouter = Router()
immeublesRouter.use(requireAuth, requirePage('immeubles'))

const canWrite = requireRole(Role.DIRECTION, Role.ADMIN, Role.ADCI, Role.CHARGE_AFFAIRES, Role.CONDUCTEUR)
const canAdmin = requireRole(Role.DIRECTION, Role.ADMIN)
const idParams = z.object({ id: z.string().min(1) })
const texte = (max: number) => z.string().trim().max(max).nullable().transform((v) => v || null)

const avecLiens = { secteur: { select: { id: true, code: true, libelle: true } }, client: { select: { id: true, nom: true } } } satisfies Prisma.ImmeubleInclude

type ImmeubleLu = Prisma.ImmeubleGetPayload<{ include: typeof avecLiens }>
const toDto = (i: ImmeubleLu) => ({
  id: i.id,
  adresse: i.adresse,
  codePostal: i.codePostal,
  ville: i.ville,
  latitude: i.latitude,
  longitude: i.longitude,
  nom: i.nom,
  client: i.client,
  secteur: i.secteur,
  secteurManuel: i.secteurManuel,
  aCodesAcces: !!i.codesAcces,
  gardien: i.gardien,
  accesToiture: i.accesToiture,
  typeCouverture: i.typeCouverture,
  dtaAmiante: i.dtaAmiante,
  notesTechniques: i.notesTechniques,
  modifieLe: i.updatedAt.toISOString(),
})

/* ─── Secteurs ─────────────────────────────────────────── */

immeublesRouter.get('/secteurs', async (_req, res) => {
  const s = await prisma.secteur.findMany({ orderBy: [{ ordre: 'asc' }, { libelle: 'asc' }], include: { _count: { select: { immeubles: true } } } })
  ok(
    res,
    s.map((x) => ({ id: x.id, code: x.code, libelle: x.libelle, codesPostaux: x.codesPostaux as string[], immeubles: x._count.immeubles })),
  )
})

const secteursSchema = z.object({
  secteurs: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(30).toUpperCase(),
        libelle: z.string().trim().min(1).max(100),
        codesPostaux: z.array(z.string().trim().regex(/^\d{2,5}$/, 'Code postal ou début de code postal (2 à 5 chiffres)')).max(200),
      }),
    )
    .max(100),
})

/** Remplace la liste des secteurs, puis recalcule le secteur des immeubles (sauf choix manuel) */
immeublesRouter.put('/secteurs', canAdmin, validate({ body: secteursSchema }), async (_req, res) => {
  const { secteurs } = res.locals.body as z.infer<typeof secteursSchema>
  const codes = secteurs.map((s) => s.code)
  if (new Set(codes).size !== codes.length) throw new ValidationError({ secteurs: ['Deux secteurs ont le même code'] }, 'Deux secteurs ont le même code')
  const recalcules = await prisma.$transaction(async (db) => {
    await db.secteur.deleteMany({ where: { code: { notIn: codes } } })
    for (const [i, s] of secteurs.entries()) {
      await db.secteur.upsert({ where: { code: s.code }, update: { libelle: s.libelle, codesPostaux: s.codesPostaux, ordre: i + 1 }, create: { ...s, ordre: i + 1 } })
    }
    return recalculerSecteurs(db)
  })
  ok(res, { recalcules })
})

/* ─── Rattachement en masse (reprise) ───────────────────── */

const rattacherQuery = z.object({ simulation: z.stringbool().default(true), tous: z.stringbool().default(false) })
immeublesRouter.post('/rattacher', canAdmin, validate({ query: rattacherQuery }), async (_req, res) => {
  const q = res.locals.query as z.infer<typeof rattacherQuery>
  ok(res, await rattacherImmeubles({ simulation: q.simulation, tous: q.tous }))
})

/** Rattacher un dossier à la main (adresse imprécise) ; null le détache */
const dossierParams = z.object({ type: z.enum(['devis', 'interventions', 'chantiers', 'contrats']), dossierId: z.string().min(1) })
immeublesRouter.put('/dossiers/:type/:dossierId', canWrite, validate({ params: dossierParams, body: z.object({ immeubleId: z.string().min(1).nullable() }) }), async (_req, res) => {
  const { type, dossierId } = res.locals.params as z.infer<typeof dossierParams>
  const { immeubleId } = res.locals.body as { immeubleId: string | null }
  if (immeubleId && !(await prisma.immeuble.count({ where: { id: immeubleId } }))) throw new NotFoundError('Immeuble introuvable')
  const where = { id: dossierId }
  const data = { immeubleId }
  const n =
    type === 'devis'
      ? await prisma.devis.updateMany({ where: { ...where, ...dansPerimetre(res.locals.user, 'devis') }, data })
      : type === 'interventions'
        ? await prisma.intervention.updateMany({ where: { ...where, ...dansPerimetre(res.locals.user, 'interventions') }, data })
        : type === 'chantiers'
          ? await prisma.chantier.updateMany({ where: { ...where, ...dansPerimetre(res.locals.user, 'chantiers') }, data })
          : await prisma.contrat.updateMany({ where: { ...where, ...dansPerimetre(res.locals.user, 'contrats') }, data })
  if (!n.count) throw new NotFoundError('Dossier introuvable')
  if (type === 'chantiers') await prisma.facture.updateMany({ where: { chantierId: dossierId }, data })
  if (type === 'interventions') await prisma.facture.updateMany({ where: { interventionId: dossierId, chantierId: null }, data })
  ok(res, { immeubleId })
})

/* ─── Liste et fiche ────────────────────────────────────── */

immeublesRouter.get('/', async (_req, res) => {
  const user = res.locals.user
  const liste = await prisma.immeuble.findMany({
    where: dansPerimetre(user, 'immeubles'),
    orderBy: [{ codePostal: 'asc' }, { adresse: 'asc' }],
    include: {
      ...avecLiens,
      _count: {
        select: {
          devis: { where: dansPerimetre(user, 'devis') },
          interventions: { where: dansPerimetre(user, 'interventions') },
          chantiers: { where: dansPerimetre(user, 'chantiers') },
          contrats: { where: dansPerimetre(user, 'contrats') },
          factures: { where: dansPerimetre(user, 'factures') },
        },
      },
    },
  })
  ok(
    res,
    liste.map((i) => ({ ...toDto(i), dossiers: i._count })),
  )
})

const nombre = (d: Prisma.Decimal | null) => (d == null ? null : Number(d))

immeublesRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const user = res.locals.user
  const id = res.locals.params.id as string
  const i = await prisma.immeuble.findFirst({
    where: { id, ...dansPerimetre(user, 'immeubles') },
    include: {
      ...avecLiens,
      devis: {
        where: dansPerimetre(user, 'devis'),
        orderBy: { dateReception: 'desc' },
        select: { id: true, numero: true, dateReception: true, montantHT: true, statutADCI: true, resultat: true, client: { select: { nom: true } } },
      },
      interventions: {
        where: dansPerimetre(user, 'interventions'),
        orderBy: [{ datePassage: 'desc' }, { numero: 'desc' }],
        select: { id: true, numero: true, datePassage: true, categorie: true, descriptif: true, client: { select: { nom: true } } },
      },
      chantiers: {
        where: dansPerimetre(user, 'chantiers'),
        orderBy: { numero: 'desc' },
        select: { id: true, numero: true, statut: true, dateDebut: true, montantMarcheHT: true, client: { select: { nom: true } } },
      },
      contrats: { where: dansPerimetre(user, 'contrats'), orderBy: { numero: 'desc' }, select: { id: true, numero: true, etat: true, metier: true, client: { select: { nom: true } } } },
      factures: {
        where: dansPerimetre(user, 'factures'),
        orderBy: { dateFacture: 'desc' },
        select: { id: true, numero: true, dateFacture: true, montantHT: true, montantTTC: true, statut: true },
      },
    },
  })
  if (!i) throw new NotFoundError('Immeuble introuvable')
  const jour = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null
  ok(res, {
    ...toDto(i),
    devis: i.devis.map((d) => ({ id: d.id, numero: d.numero, date: jour(d.dateReception), montantHT: nombre(d.montantHT), statut: statutADCI.label(d.statutADCI), resultat: resultatDevis.label(d.resultat), client: d.client.nom })),
    interventions: i.interventions.map((x) => ({ id: x.id, numero: x.numero, date: jour(x.datePassage), categorie: categorie.label(x.categorie), descriptif: x.descriptif.slice(0, 200), client: x.client.nom })),
    chantiers: i.chantiers.map((c) => ({ id: c.id, numero: c.numero, statut: statutChantier.label(c.statut), date: jour(c.dateDebut), montantHT: nombre(c.montantMarcheHT), client: c.client.nom })),
    contrats: i.contrats.map((c) => ({ id: c.id, numero: c.numero, etat: c.etat, metier: c.metier, client: c.client?.nom ?? null })),
    factures: i.factures.map((f) => ({ id: f.id, numero: f.numero, date: jour(f.dateFacture), montantHT: nombre(f.montantHT), montantTTC: nombre(f.montantTTC), statut: statutFacture.label(f.statut) })),
  })
})

const modificationSchema = z
  .object({
    adresse: z.string().trim().min(1).max(500),
    codePostal: texte(10),
    ville: texte(100),
    latitude: z.number().min(-90).max(90).nullable(),
    longitude: z.number().min(-180).max(180).nullable(),
    nom: texte(191),
    clientId: z.string().min(1).nullable(),
    /** Secteur choisi à la main ; null avec secteurAuto pour revenir au calcul par code postal */
    secteurId: z.string().min(1).nullable(),
    secteurAuto: z.literal(true),
    codesAcces: texte(2000),
    gardien: texte(255),
    accesToiture: texte(5000),
    typeCouverture: z.enum(TYPES_COUVERTURE).nullable(),
    dtaAmiante: z.enum(DTA_AMIANTE).nullable(),
    notesTechniques: texte(10_000),
  })
  .partial()

/** Alerte « garantie possible » : travaux de GD encore sous garantie à cet immeuble (ou à son adresse, dossiers non rattachés) */
immeublesRouter.get('/:id/garantie', validate({ params: idParams }), async (_req, res) => {
  const i = await prisma.immeuble.findFirst({ where: { id: res.locals.params.id, ...dansPerimetre(res.locals.user, 'immeubles') }, select: { id: true, adresse: true, codePostal: true } })
  if (!i) throw new NotFoundError('Immeuble introuvable')
  ok(res, await alerteGarantie({ immeubleId: i.id, adresse: i.adresse, codePostal: i.codePostal }))
})

immeublesRouter.patch('/:id', canWrite, validate({ params: idParams, body: modificationSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const v = res.locals.body as z.infer<typeof modificationSchema>
  const actuel = await prisma.immeuble.findFirst({ where: { id, ...dansPerimetre(res.locals.user, 'immeubles') } })
  if (!actuel) throw new NotFoundError('Immeuble introuvable')
  const { secteurAuto, codesAcces, ...champs } = v
  const data: Prisma.ImmeubleUncheckedUpdateInput = { ...champs }
  // Adresse corrigée : nouvelle clé, qui ne doit pas désigner un autre immeuble (sinon : fusionner)
  if (v.adresse !== undefined || v.codePostal !== undefined) {
    const adresse = v.adresse ?? actuel.adresse
    const codePostal = codePostalDe(adresse, v.codePostal === undefined ? actuel.codePostal : v.codePostal)
    const cle = cleImmeuble(adresse, codePostal)
    if (!cle) throw new ValidationError({ adresse: ['Indiquez le numéro et la voie'] }, 'Adresse sans numéro de voie')
    const autre = await prisma.immeuble.findUnique({ where: { cle }, select: { id: true } })
    if (autre && autre.id !== id) throw new ConflictError('Un autre immeuble a déjà cette adresse : fusionnez-les')
    Object.assign(data, { cle, codePostal })
    if (!actuel.secteurManuel && v.secteurId === undefined) data.secteurId = secteurIdDe(codePostal, await contexte(prisma))
  }
  if (v.secteurId !== undefined) {
    if (v.secteurId && !(await prisma.secteur.count({ where: { id: v.secteurId } }))) throw new NotFoundError('Secteur introuvable')
    data.secteurManuel = v.secteurId !== null || !secteurAuto
    if (v.secteurId === null && secteurAuto) data.secteurId = secteurIdDe(actuel.codePostal, await contexte(prisma))
  }
  if (codesAcces !== undefined) data.codesAcces = chiffrer(codesAcces)
  const maj = await prisma.$transaction(async (db) => {
    const i = await db.immeuble.update({ where: { id }, data, include: avecLiens })
    if (codesAcces !== undefined) {
      await db.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'Immeuble', entiteId: id, changements: { codesAcces: 'modifiés' } } })
    }
    return i
  })
  ok(res, toDto(maj))
})

/** Affiche les codes d'accès en clair ; chaque affichage est journalisé (qui, quand) */
immeublesRouter.post('/:id/acces', validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const i = await prisma.immeuble.findFirst({ where: { id, ...dansPerimetre(res.locals.user, 'immeubles') }, select: { codesAcces: true } })
  if (!i) throw new NotFoundError('Immeuble introuvable')
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'AFFICHAGE', entite: 'Immeuble', entiteId: id, changements: { champ: 'codesAcces' } } })
  ok(res, { codesAcces: dechiffrer(i.codesAcces) })
})

/** Journal des affichages et modifications des codes d'accès */
immeublesRouter.get('/:id/journal', canAdmin, validate({ params: idParams }), async (_req, res) => {
  const lignes = await prisma.auditLog.findMany({
    where: { entite: 'Immeuble', entiteId: res.locals.params.id as string },
    orderBy: { date: 'desc' },
    take: 200,
    include: { user: { select: { prenom: true, nom: true } } },
  })
  ok(
    res,
    lignes.map((l) => ({ date: l.date.toISOString(), action: l.action, par: l.user ? `${l.user.prenom} ${l.user.nom}` : null, details: l.changements })),
  )
})

/**
 * Fusion validée par un humain : les dossiers de l'immeuble source passent sur la cible,
 * les champs vides de la cible sont complétés, la source est supprimée. Tracé dans le journal.
 */
immeublesRouter.post('/:id/fusionner', canAdmin, validate({ params: idParams, body: z.object({ sourceId: z.string().min(1) }) }), async (_req, res) => {
  const cibleId = res.locals.params.id as string
  const { sourceId } = res.locals.body as { sourceId: string }
  if (cibleId === sourceId) throw new ValidationError({ sourceId: ['Choisissez deux immeubles différents'] }, 'Choisissez deux immeubles différents')
  const [cible, source] = await Promise.all([prisma.immeuble.findUnique({ where: { id: cibleId } }), prisma.immeuble.findUnique({ where: { id: sourceId } })])
  if (!cible || !source) throw new NotFoundError('Immeuble introuvable')
  const maj = await prisma.$transaction(async (db) => {
    const data = { immeubleId: cibleId }
    const where = { immeubleId: sourceId }
    const deplaces = {
      devis: (await db.devis.updateMany({ where, data })).count,
      interventions: (await db.intervention.updateMany({ where, data })).count,
      chantiers: (await db.chantier.updateMany({ where, data })).count,
      contrats: (await db.contrat.updateMany({ where, data })).count,
      factures: (await db.facture.updateMany({ where, data })).count,
    }
    const completer = ['nom', 'clientId', 'latitude', 'longitude', 'ville', 'codesAcces', 'gardien', 'accesToiture', 'typeCouverture', 'dtaAmiante'] as const
    const complement = Object.fromEntries(completer.filter((k) => cible[k] == null && source[k] != null).map((k) => [k, source[k]]))
    const notes = [cible.notesTechniques, source.notesTechniques].filter(Boolean).join('\n\n') || null
    await db.immeuble.delete({ where: { id: sourceId } })
    await db.auditLog.create({
      data: { userId: res.locals.user!.id, action: 'FUSION', entite: 'Immeuble', entiteId: cibleId, changements: { source: { id: sourceId, adresse: source.adresse, codePostal: source.codePostal }, deplaces } },
    })
    return db.immeuble.update({ where: { id: cibleId }, data: { ...complement, notesTechniques: notes }, include: avecLiens })
  })
  ok(res, toDto(maj))
})

/** Recalcul manuel du rattachement d'un dossier (après correction de son adresse) */
immeublesRouter.post('/dossiers/:type/:dossierId/recalculer', canWrite, validate({ params: z.object({ type: z.enum(['devis', 'interventions', 'chantiers', 'contrats', 'factures']), dossierId: z.string().min(1) }) }), async (_req, res) => {
  const { type, dossierId } = res.locals.params as { type: TypeDossier; dossierId: string }
  await relierDossier(type, dossierId)
  ok(res, { ok: true })
})
