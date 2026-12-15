// Retenues de garantie sur nos factures (cahier des charges, section 20, exigence E24) : montant retenu par le client
// sur un chantier ou une facture, date de réception, date de libération calculée (réception + 12 mois, réglable),
// statut (Retenue, À réclamer, Réclamée, Libérée) et lettre de demande de libération préparée à l'échéance.
// La lettre n'est qu'un brouillon : GKF ne l'envoie jamais ; l'envoi fait, l'utilisateur le note (POST /:id/reclamation).
import { Router } from 'express'
import { z } from 'zod'
import { today } from '@gd/shared/dates'
import {
  aRelancer,
  dateLiberationCalculee,
  DELAI_LIBERATION_MOIS_DEFAUT,
  RELANCE_RETENUE_JOURS_DEFAUT,
  STATUTS_RETENUE,
  statutEffectif,
  TAUX_RETENUE_MAX,
} from '@gd/shared/retenues'
import { StatutFacture, StatutRetenue, type Prisma, type RetenueGarantie } from '../../generated/prisma/client.ts'
import { NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { defini, erreurEcriture, montant, partielSansDefauts } from '../../lib/crud.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { Role, statutRetenue } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireDroit, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { canWrite } from '../factures/routes.ts'
import { signatureDe } from '../signatures/routes.ts'

const idNul = z.string().min(1).nullable().default(null)
const dateNulle = z.iso.date().nullable().default(null)
// Défaut posé en dernier : un PATCH sans le champ ne l'efface pas (partielSansDefauts retire le défaut)
const texteNul = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => v || null)
    .default(null)

export const retenueSchema = z.object({
  /** Chantier ou facture : l'un des deux au moins */
  chantierId: idNul,
  factureId: idNul,
  /** Client qui retient ; à défaut, celui de la facture ou du chantier */
  clientId: idNul,
  montant: z.number().positive('Le montant retenu doit être positif').max(9_999_999_999),
  tauxPct: z.number().min(0).max(TAUX_RETENUE_MAX, `La retenue de garantie est de ${TAUX_RETENUE_MAX} % au plus`).nullable().default(null),
  dateReception: dateNulle,
  /** Vide : calculée (réception + délai réglé) ; saisie : gardée telle quelle (réserves notifiées…) */
  dateLiberation: dateNulle,
  reserves: texteNul(5000),
  cautionBancaire: z.boolean().default(false),
  cautionReference: texteNul(100),
  statut: z.enum(STATUTS_RETENUE).default('Retenue'),
  reclameeLe: dateNulle,
  relanceLe: dateNulle,
  libereeLe: dateNulle,
  notes: texteNul(5000),
})
type Input = z.infer<typeof retenueSchema>
const modificationSchema = partielSansDefauts(retenueSchema)

const avecLiens = {
  chantier: { select: { numero: true, designation: true, adresse: true, codePostal: true, ville: true, chargeAffairesId: true } },
  facture: { select: { numero: true, situation: true, dateFacture: true } },
  client: { select: { nom: true, email: true, emailFacturation: true, adresse: true, codePostal: true, ville: true } },
} satisfies Prisma.RetenueGarantieInclude
type RetenueComplete = Prisma.RetenueGarantieGetPayload<{ include: typeof avecLiens }>

/**
 * Délais réglés par la Direction (table Reglage, servis par GET/PATCH /retenues-garantie/reglages) :
 * libération = réception + `mois` ; une réclamation sans effet est à relancer après `relance` jours.
 */
export const REGLAGES_RETENUES = {
  'retenues.delaiLiberationMois': { schema: z.number().int().min(1).max(120), defaut: DELAI_LIBERATION_MOIS_DEFAUT },
  'retenues.relanceJours': { schema: z.number().int().min(1).max(365), defaut: RELANCE_RETENUE_JOURS_DEFAUT },
} as const
type CleRetenue = keyof typeof REGLAGES_RETENUES

async function lireReglage(cle: CleRetenue): Promise<number> {
  const r = await prisma.reglage.findUnique({ where: { cle } })
  const lu = REGLAGES_RETENUES[cle].schema.safeParse(r?.valeur)
  return lu.success ? lu.data : REGLAGES_RETENUES[cle].defaut
}

async function delais() {
  const [mois, relance] = await Promise.all([lireReglage('retenues.delaiLiberationMois'), lireReglage('retenues.relanceJours')])
  return { mois, relance }
}
type Delais = Awaited<ReturnType<typeof delais>>

const site = (c: { adresse: string; codePostal: string | null; ville: string | null }) => [c.adresse, [c.codePostal, c.ville].filter(Boolean).join(' ')].filter(Boolean).join(', ')

export function toRetenueDto(r: RetenueComplete, d: Delais, jour = today()) {
  const statut = statutRetenue.label(r.statut)
  const dateLiberation = isoDate(r.dateLiberation)
  const reclameeLe = isoDate(r.reclameeLe)
  const relanceLe = isoDate(r.relanceLe)
  return {
    id: r.id,
    chantierId: r.chantierId,
    chantierNumero: r.chantier?.numero ?? null,
    chantierDesignation: r.chantier?.designation ?? null,
    chantierSite: r.chantier ? site(r.chantier) : null,
    chargeAffairesId: r.chantier?.chargeAffairesId ?? null,
    factureId: r.factureId,
    factureNumero: r.facture?.numero ?? null,
    clientId: r.clientId,
    clientNom: r.client?.nom ?? null,
    montant: Number(r.montant),
    tauxPct: montant(r.tauxPct),
    dateReception: isoDate(r.dateReception),
    dateLiberation,
    dateLiberationManuelle: r.dateLiberationManuelle,
    /** Ce que donnerait le calcul (réception + délai), pour comparer à une date saisie */
    dateLiberationCalculee: dateLiberationCalculee(isoDate(r.dateReception), d.mois),
    reserves: r.reserves,
    cautionBancaire: r.cautionBancaire,
    cautionReference: r.cautionReference,
    statut,
    /** « À réclamer » dès que la date de libération est atteinte */
    statutEffectif: statutEffectif(statut, dateLiberation, jour),
    aRelancer: aRelancer({ statut, reclameeLe, relanceLe }, jour, d.relance),
    reclameeLe,
    relanceLe,
    libereeLe: isoDate(r.libereeLe),
    notes: r.notes,
    createdAt: r.createdAt.toISOString(),
  }
}

/**
 * Chantier, facture et client cohérents : la facture donne son chantier, le chantier ou la facture donnent le client.
 * Erreur sur le bon champ si l'un d'eux n'existe pas.
 */
async function rattachement(v: { chantierId: string | null; factureId: string | null; clientId: string | null }) {
  if (!v.chantierId && !v.factureId) throw new ValidationError({ body: { fieldErrors: { chantierId: ['Indiquez le chantier ou la facture'] } } })
  const [facture, chantier] = await Promise.all([
    v.factureId ? prisma.facture.findUnique({ where: { id: v.factureId }, select: { chantierId: true, clientId: true } }) : null,
    v.chantierId ? prisma.chantier.findUnique({ where: { id: v.chantierId }, select: { clientId: true } }) : null,
  ])
  if (v.factureId && !facture) throw new ValidationError({ body: { fieldErrors: { factureId: ['Facture introuvable'] } } })
  if (v.chantierId && !chantier) throw new ValidationError({ body: { fieldErrors: { chantierId: ['Chantier introuvable'] } } })
  if (v.chantierId && facture?.chantierId && facture.chantierId !== v.chantierId)
    throw new ValidationError({ body: { fieldErrors: { factureId: ['Cette facture est celle d’un autre chantier'] } } })
  const chantierId = v.chantierId ?? facture?.chantierId ?? null
  const duChantier = chantier ?? (chantierId ? await prisma.chantier.findUnique({ where: { id: chantierId }, select: { clientId: true } }) : null)
  return { chantierId, factureId: v.factureId, clientId: v.clientId ?? facture?.clientId ?? duChantier?.clientId ?? null }
}

/**
 * Données à écrire : libellés → clés ; la date de libération suit la réception (réception + délai) tant qu'elle
 * n'a pas été saisie à la main ; passer à « Réclamée » ou « Libérée » date l'événement s'il ne l'est pas.
 */
function toData(v: Partial<Input>, avant: Pick<RetenueGarantie, 'dateReception' | 'dateLiberation' | 'dateLiberationManuelle' | 'reclameeLe' | 'libereeLe'> | null, mois: number) {
  const { statut, dateLiberation: saisie, dateReception, reclameeLe, libereeLe, relanceLe, ...reste } = v
  const reception = dateReception !== undefined ? dateReception : isoDate(avant?.dateReception ?? null)
  const calculee = dateLiberationCalculee(reception, mois)
  let manuelle = avant?.dateLiberationManuelle ?? false
  if (saisie !== undefined) manuelle = saisie !== null && saisie !== calculee
  const liberation = manuelle ? (saisie !== undefined ? saisie : isoDate(avant?.dateLiberation ?? null)) : calculee
  const s = statut && statutRetenue.key(statut)
  const jour = today()
  return defini({
    ...reste,
    dateReception: toDate(dateReception),
    dateLiberation: toDate(liberation),
    dateLiberationManuelle: manuelle,
    relanceLe: toDate(relanceLe),
    reclameeLe: toDate(reclameeLe ?? (s === StatutRetenue.RECLAMEE && !avant?.reclameeLe ? jour : undefined)),
    libereeLe: toDate(libereeLe ?? (s === StatutRetenue.LIBEREE && !avant?.libereeLe ? jour : undefined)),
    statut: s,
  }) satisfies Prisma.RetenueGarantieUncheckedUpdateInput
}

const mapError = erreurEcriture('Retenue déjà enregistrée', 'chantierId', 'Chantier, facture ou client introuvable')

export const retenuesRouter = Router()
retenuesRouter.use(requireAuth, requirePage('factures'))
const idParams = z.object({ id: z.string().min(1) })

retenuesRouter.get('/', async (_req, res) => {
  const [liste, d] = await Promise.all([prisma.retenueGarantie.findMany({ orderBy: [{ dateLiberation: 'asc' }, { createdAt: 'asc' }], include: avecLiens }), delais()])
  ok(res, liste.map((r) => toRetenueDto(r, d)))
})

const enReglages = (d: Delais) => ({ 'retenues.delaiLiberationMois': d.mois, 'retenues.relanceJours': d.relance })

/** Délais réglés (lecture : tous ceux qui voient la facturation) */
retenuesRouter.get('/reglages', async (_req, res) => {
  ok(res, enReglages(await delais()))
})

/** Modification des délais : Direction et Admin ; les dates de libération déjà calculées ne bougent pas */
const reglagesSchema = z
  .object({
    'retenues.delaiLiberationMois': REGLAGES_RETENUES['retenues.delaiLiberationMois'].schema.optional(),
    'retenues.relanceJours': REGLAGES_RETENUES['retenues.relanceJours'].schema.optional(),
  })
  .strict()
retenuesRouter.patch('/reglages', requireRole(Role.DIRECTION, Role.ADMIN), validate({ body: reglagesSchema }), async (_req, res) => {
  for (const [cle, valeur] of Object.entries(res.locals.body as z.infer<typeof reglagesSchema>)) {
    if (valeur === undefined) continue
    await prisma.reglage.upsert({ where: { cle }, create: { cle, valeur }, update: { valeur } })
    await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: cle, changements: { valeur } } })
  }
  ok(res, enReglages(await delais()))
})

/**
 * Montant proposé pour un chantier ou une facture : taux du client (fiche client, 5 % au plus) × base.
 * Base : TTC de la facture choisie ; sinon TTC des factures non annulées du chantier ; sinon marché HT du chantier.
 */
const propositionQuery = z.object({ chantierId: z.string().min(1).optional(), factureId: z.string().min(1).optional() })
retenuesRouter.get('/proposition', validate({ query: propositionQuery }), async (_req, res) => {
  const q = res.locals.query as z.infer<typeof propositionQuery>
  const { chantierId, factureId, clientId } = await rattachement({ chantierId: q.chantierId ?? null, factureId: q.factureId ?? null, clientId: null })
  const [client, facture, chantier, factures, d] = await Promise.all([
    clientId ? prisma.client.findUnique({ where: { id: clientId }, select: { nom: true, retenueGarantiePct: true } }) : null,
    factureId ? prisma.facture.findUnique({ where: { id: factureId }, select: { numero: true, montantTTC: true } }) : null,
    chantierId ? prisma.chantier.findUnique({ where: { id: chantierId }, select: { montantMarcheHT: true } }) : null,
    chantierId ? prisma.facture.findMany({ where: { chantierId, statut: { not: StatutFacture.ANNULEE } }, select: { montantTTC: true } }) : [],
    delais(),
  ])
  const totalFactures = factures.reduce((s, f) => s + Number(f.montantTTC), 0)
  const [base, baseLibelle] = facture
    ? [Number(facture.montantTTC), `TTC de la facture ${facture.numero}`]
    : totalFactures > 0
      ? [totalFactures, `TTC des ${factures.length} facture(s) du chantier`]
      : chantier?.montantMarcheHT != null
        ? [Number(chantier.montantMarcheHT), 'Marché HT du chantier']
        : [null, null]
  const taux = client?.retenueGarantiePct != null ? Math.min(Number(client.retenueGarantiePct), TAUX_RETENUE_MAX) : null
  ok(res, {
    chantierId,
    factureId,
    clientId,
    clientNom: client?.nom ?? null,
    tauxPct: taux,
    base,
    baseLibelle,
    montant: taux != null && base != null ? Math.round(base * taux) / 100 : null,
    delaiLiberationMois: d.mois,
  })
})

async function trouver(id: string) {
  const r = await prisma.retenueGarantie.findUnique({ where: { id }, include: avecLiens })
  if (!r) throw new NotFoundError('Retenue de garantie introuvable')
  return r
}

retenuesRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  ok(res, toRetenueDto(await trouver(res.locals.params.id), await delais()))
})

const euro = (n: number) => `${new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n).replace(/ | /g, ' ')} €`
const dateFr = (d: string | null) => (d ? d.split('-').reverse().join('/') : '…')

/**
 * Brouillon de la lettre (ou du mail) de demande de libération : objet, texte, destinataire et adresse postale du client.
 * Une retenue déjà réclamée donne une relance. Les points à vérifier avant l'envoi sont listés à part (jamais dans la lettre).
 */
retenuesRouter.get('/:id/lettre', validate({ params: idParams }), async (_req, res) => {
  const r = await trouver(res.locals.params.id)
  const dto = toRetenueDto(r, await delais())
  const relance = r.statut === StatutRetenue.RECLAMEE
  const quoi = [dto.chantierNumero && `chantier ${dto.chantierNumero}`, dto.factureNumero && `facture ${dto.factureNumero}`].filter(Boolean).join(', ')
  const objet = `${relance ? 'Relance — ' : ''}Demande de libération de la retenue de garantie${quoi ? ` — ${quoi}` : ''}`
  const travaux = [dto.chantierDesignation ? `les travaux « ${dto.chantierDesignation} »` : 'les travaux', dto.chantierSite && `réalisés au ${dto.chantierSite}`]
    .filter(Boolean)
    .join(' ')
  const references = [dto.chantierNumero && `notre chantier ${dto.chantierNumero}`, dto.factureNumero && `notre facture ${dto.factureNumero}`].filter(Boolean).join(', ')
  const demande = dto.cautionBancaire
    ? `Nous vous remercions de bien vouloir nous adresser la mainlevée de la caution bancaire${dto.cautionReference ? ` n° ${dto.cautionReference}` : ''} qui s’y substitue.`
    : `Nous vous remercions de bien vouloir procéder à son règlement dans les meilleurs délais.`
  const corps = [
    'Madame, Monsieur,',
    relance ? `Sauf erreur de notre part, notre demande du ${dateFr(dto.reclameeLe)} est restée sans suite. Nous nous permettons de vous la rappeler.` : null,
    `${travaux.charAt(0).toUpperCase()}${travaux.slice(1)}${references ? ` (${references})` : ''} ont été réceptionnés le ${dateFr(dto.dateReception)}.`,
    `Conformément à la loi n° 71-584 du 16 juillet 1971, la retenue de garantie de ${euro(dto.montant)} pratiquée sur nos situations est libérable depuis le ${dateFr(dto.dateLiberation)}, le délai d’un an suivant la réception étant écoulé.`,
    demande,
    'Nous vous prions d’agréer, Madame, Monsieur, l’expression de nos salutations distinguées.',
    await signatureDe(res.locals.user!),
  ]
    .filter((x): x is string => !!x)
    .join('\n\n')
  const jour = today()
  const avertissements = [
    !dto.dateReception && 'Date de réception non renseignée.',
    dto.dateLiberation && dto.dateLiberation > jour && `La retenue n’est libérable qu’à partir du ${dateFr(dto.dateLiberation)}.`,
    dto.reserves && `Réserves notifiées : vérifiez qu’elles sont levées avant d’envoyer (${dto.reserves}).`,
    r.statut === StatutRetenue.LIBEREE && 'Cette retenue est déjà libérée.',
    !(r.client?.emailFacturation ?? r.client?.email) && 'Aucun e-mail de facturation sur la fiche du client.',
  ].filter((x): x is string => !!x)
  ok(res, {
    relance,
    objet,
    corps,
    email: r.client?.emailFacturation ?? r.client?.email ?? '',
    destinataire: r.client ? [r.client.nom, r.client.adresse, [r.client.codePostal, r.client.ville].filter(Boolean).join(' ')].filter(Boolean) : [],
    avertissements,
  })
})

retenuesRouter.post('/', canWrite, validate({ body: retenueSchema }), async (_req, res) => {
  const v = res.locals.body as Input
  const liens = await rattachement(v)
  const { mois } = await delais()
  const r = await prisma.retenueGarantie
    .create({ data: { ...toData({ ...v, ...liens }, null, mois), montant: v.montant, creeParId: res.locals.user!.id } as Prisma.RetenueGarantieUncheckedCreateInput, include: avecLiens })
    .catch(mapError)
  ok(res, toRetenueDto(r, await delais()), { status: 201 })
})

retenuesRouter.patch('/:id', canWrite, validate({ params: idParams, body: modificationSchema }), async (_req, res) => {
  const avant = await trouver(res.locals.params.id)
  const v = res.locals.body as Partial<Input>
  const liensChanges = v.chantierId !== undefined || v.factureId !== undefined || v.clientId !== undefined
  const liens = liensChanges
    ? await rattachement({ chantierId: v.chantierId !== undefined ? v.chantierId : avant.chantierId, factureId: v.factureId !== undefined ? v.factureId : avant.factureId, clientId: v.clientId !== undefined ? v.clientId : null })
    : {}
  const { mois } = await delais()
  const r = await prisma.retenueGarantie.update({ where: { id: avant.id }, data: toData({ ...v, ...liens }, avant, mois), include: avecLiens }).catch(mapError)
  ok(res, toRetenueDto(r, await delais()))
})

/** L'utilisateur a envoyé la lettre préparée : première demande (statut « Réclamée ») ou relance (date de relance) */
const reclamationSchema = z.object({ date: z.iso.date().optional() })
retenuesRouter.post('/:id/reclamation', canWrite, validate({ params: idParams, body: reclamationSchema }), async (_req, res) => {
  const avant = await trouver(res.locals.params.id)
  if (avant.statut === StatutRetenue.LIBEREE) throw new ValidationError({ body: { fieldErrors: { statut: ['Cette retenue est déjà libérée'] } } })
  const date = toDate((res.locals.body as z.infer<typeof reclamationSchema>).date ?? today())
  const data = avant.statut === StatutRetenue.RECLAMEE ? { relanceLe: date } : { statut: StatutRetenue.RECLAMEE, reclameeLe: date }
  const r = await prisma.retenueGarantie.update({ where: { id: avant.id }, data, include: avecLiens })
  ok(res, toRetenueDto(r, await delais()))
})

retenuesRouter.delete('/:id', requireDroit('suppression'), validate({ params: idParams }), async (_req, res) => {
  const r = await trouver(res.locals.params.id)
  await prisma.retenueGarantie.delete({ where: { id: r.id } })
  ok(res, { id: r.id })
})
