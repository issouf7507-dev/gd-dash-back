import { dansPerimetre } from '../../lib/perimetre.ts'
import { STATUTS_FACTURE_SAISIS } from '@gd/shared/types'
import express, { Router } from 'express'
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
import { lireFacturesVente, type InfosImport } from './import.ts'
import { parPaquets, nouveauxSeulement } from '../../lib/import-referentiel.ts'
import { typeDepuisFamille } from '../clients/routes.ts'

/** Une facture est toujours renvoyée avec ses règlements et ses relances (du plus ancien au plus récent). */
const avecDetails = {
  reglements: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] },
  relances: { orderBy: { date: 'asc' }, include: { envoyePar: true } },
  chantier: { select: { clientId: true } },
  intervention: { select: { numero: true, clientId: true } },
} satisfies Prisma.FactureInclude
type FactureComplete = Prisma.FactureGetPayload<{ include: typeof avecDetails }>

export const toFactureDto = (f: FactureComplete) => ({
  id: f.id,
  numero: f.numero,
  immeubleId: f.immeubleId,
  chantierId: f.chantierId,
  /** Facture d'une intervention (SAV…) */
  interventionId: f.interventionId,
  interventionNumero: f.intervention?.numero ?? null,
  /** Client facturé : saisi ou lu à l'import, sinon celui de l'intervention ou du chantier */
  clientId: f.clientId ?? f.intervention?.clientId ?? f.chantier?.clientId ?? null,
  /** Facture importée sans chantier ni intervention : de quoi créer le chantier (code lu dans le fichier, désignation, site…) */
  chantierACreer: f.chantierId || f.interventionId ? null : { code: f.chantierCode, ...((f.infosImport as InfosImport | null) ?? {}) },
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
  /** Chantier ou intervention : l'un des deux au moins */
  chantierId: z.string().min(1).nullable().default(null),
  interventionId: z.string().min(1).nullable().default(null),
  /** Client facturé ; à défaut, celui de l'intervention ou du chantier */
  clientId: z.string().min(1).nullable().default(null),
  situation: z.string().trim().min(1).max(100),
  dateFacture: z.iso.date(),
  // Négatif pour un avoir ; 0 pour une facture annulée par avoir
  montantTTC: z.number().min(-9_999_999_999).max(9_999_999_999),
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

const RATTACHEMENT_OBLIGATOIRE = 'Indiquez le chantier ou l’intervention'

/** Le chantier, l'intervention et le client cités existent (message sur le bon champ sinon) */
async function verifierLiens(v: { chantierId?: string | null; interventionId?: string | null; clientId?: string | null }) {
  const [chantier, intervention, client] = await Promise.all([
    v.chantierId ? prisma.chantier.findUnique({ where: { id: v.chantierId }, select: { id: true } }) : true,
    v.interventionId ? prisma.intervention.findUnique({ where: { id: v.interventionId }, select: { id: true } }) : true,
    v.clientId ? prisma.client.findUnique({ where: { id: v.clientId }, select: { id: true } }) : true,
  ])
  const erreurs = {
    ...(!chantier && { chantierId: ['Chantier introuvable'] }),
    ...(!intervention && { interventionId: ['Intervention introuvable'] }),
    ...(!client && { clientId: ['Client introuvable'] }),
  }
  if (Object.keys(erreurs).length) throw new ValidationError({ body: { fieldErrors: erreurs } })
}

facturesRouter.get('/', async (_req, res) => {
  const list = await prisma.facture.findMany({ where: dansPerimetre(res.locals.user, 'factures'), orderBy: [{ dateFacture: 'desc' }, { numero: 'desc' }], include: avecDetails })
  ok(res, list.map(toFactureDto))
})

// Fiche d'une facture (même périmètre que la liste)
facturesRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const f = await prisma.facture.findFirst({ where: { id, ...dansPerimetre(res.locals.user, 'factures') }, include: avecDetails })
  if (!f) throw new NotFoundError('Facture introuvable')
  ok(res, toFactureDto(f))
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

/**
 * Relie les factures aux interventions d'après le n° de facture noté sur l'intervention (reprise ADCI, champ texte
 * `numeroFacture`, plusieurs numéros possibles). ?simulation=1 : rapport sans rien écrire.
 * Une facture déjà reliée à une autre intervention n'est pas déplacée (signalée).
 */
facturesRouter.post('/relier-interventions', canDelete, async (req, res) => {
  const simulation = req.query.simulation === '1'
  const [interventions, factures] = await Promise.all([
    prisma.intervention.findMany({ where: { numeroFacture: { not: null } }, select: { id: true, numero: true, numeroFacture: true } }),
    prisma.facture.findMany({ select: { id: true, numero: true, interventionId: true } }),
  ])
  const parNumero = new Map(factures.map((f) => [f.numero.toUpperCase(), f]))
  const numeroIntervention = new Map(interventions.map((i) => [i.id, i.numero]))
  const aRelier = new Map<string, string>()
  const rapport = { interventions: 0, aRelier: 0, dejaReliees: 0, introuvables: [] as string[], conflits: [] as string[] }
  for (const i of interventions) {
    const numeros = [...new Set((i.numeroFacture ?? '').toUpperCase().split(/[\s,;/+&]+|ET/).filter((n) => /\d/.test(n)))]
    if (!numeros.length) continue
    rapport.interventions++
    for (const n of numeros) {
      const f = parNumero.get(n)
      if (!f) rapport.introuvables.push(`${i.numero} : ${n}`)
      else if (f.interventionId === i.id) rapport.dejaReliees++
      else if (f.interventionId || (aRelier.has(f.id) && aRelier.get(f.id) !== i.id))
        rapport.conflits.push(`${n} : citée par ${i.numero}, déjà reliée à ${numeroIntervention.get(f.interventionId ?? aRelier.get(f.id)!) ?? 'une autre intervention'}`)
      else aRelier.set(f.id, i.id)
    }
  }
  rapport.aRelier = aRelier.size
  if (!simulation)
    await parPaquets([...aRelier], 100, (paquet) =>
      prisma.$transaction(paquet.map(([factureId, interventionId]) => prisma.facture.update({ where: { id: factureId }, data: { interventionId } }))),
    )
  ok(res, { simulation, ...rapport })
})

facturesRouter.post('/', canWrite, validate({ body: schema }), async (_req, res) => {
  const v = res.locals.body as Input
  if (!v.chantierId && !v.interventionId) throw new ValidationError({ body: { fieldErrors: { chantierId: [RATTACHEMENT_OBLIGATOIRE] } } })
  await verifierLiens(v)
  const data = { ...toData(v), ...(await fichierDepose(v.fichier, v.fichierNom)) } as Prisma.FactureUncheckedCreateInput
  const f = await prisma.facture.create({ data, include: avecDetails }).catch(mapError)
  ok(res, toFactureDto(f), { status: 201 })
})

facturesRouter.patch('/:id', canWrite, validate({ params: idParams, body: partielSansDefauts(schema) }), async (_req, res) => {
  const id = res.locals.params.id as string
  const avant = await charger(id)
  const v = res.locals.body as Partial<Input>
  // On peut retirer le chantier ou l'intervention, pas les deux (une facture « chantier à créer » importée reste permise)
  const chantierId = v.chantierId === undefined ? avant.chantierId : v.chantierId
  const interventionId = v.interventionId === undefined ? avant.interventionId : v.interventionId
  if ((v.chantierId === null || v.interventionId === null) && !chantierId && !interventionId)
    throw new ValidationError({ body: { fieldErrors: { chantierId: [RATTACHEMENT_OBLIGATOIRE] } } })
  await verifierLiens(v)
  const f = await prisma.facture.update({ where: { id }, data: toData(v), include: avecDetails }).catch(mapError)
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

// ─── Import de la liste des factures de l'ancien logiciel ─────

/**
 * Import du fichier Excel des factures clients (fichier brut dans le corps) ; ?simulation=1 : sans rien écrire.
 * Factures nouvelles : créées avec leur règlement, rattachées à leur chantier s'il existe (même numéro), sinon gardées
 * avec le code chantier et les infos pour le créer. Factures déjà présentes (même numéro) : rattachées au chantier
 * s'il existe désormais, et le règlement complété ; rien n'est effacé ni dupliqué.
 */
facturesRouter.post('/import', canWrite, express.raw({ type: () => true, limit: '15mb' }), async (req, res) => {
  const simulation = req.query.simulation === '1'
  const nouveaux = nouveauxSeulement(req)
  const { lignes, erreurs } = lireFacturesVente(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0))
  const [existantes, chantiers, clients] = await Promise.all([
    prisma.facture.findMany({ select: { id: true, numero: true, chantierId: true, clientId: true, reglements: { select: { montant: true } } } }),
    prisma.chantier.findMany({ select: { id: true, numero: true, clientId: true } }),
    prisma.client.findMany({ select: { id: true, nom: true } }),
  ])
  const parNumero = new Map(existantes.map((f) => [f.numero.toUpperCase(), f]))
  const chantierParCode = new Map(chantiers.map((c) => [c.numero.toUpperCase(), c]))
  const clientParCle = new Map(clients.map((c) => [cle(c.nom), c.id]))

  // Clients absents de la base : créés (premier nom rencontré gardé tel quel)
  const nouveauxClients = new Map<string, string>()
  for (const l of lignes)
    if (l.client && !parNumero.has(l.numero) && !clientParCle.has(cle(l.client)) && !nouveauxClients.has(cle(l.client))) nouveauxClients.set(cle(l.client), l.client)

  const aujourdhui = new Date(new Date().toISOString().slice(0, 10))
  const dateReglement = (l: (typeof lignes)[number]) => {
    const echeance = new Date(l.dateFacture.getTime() + l.delaiPaiementJours * 86_400_000)
    return echeance < aujourdhui ? echeance : aujourdhui
  }
  const reglement = (montant: number, date: Date) => ({ date, montant, mode: 'Import' })

  const creations: typeof lignes = []
  const misesAJour: { id: string; data: Prisma.FactureUncheckedUpdateInput }[] = []
  let inchanges = 0
  for (const l of lignes) {
    const chantier = l.chantierCode ? chantierParCode.get(l.chantierCode) : undefined
    const existante = parNumero.get(l.numero)
    if (!existante) {
      creations.push(l)
      continue
    }
    const data: Prisma.FactureUncheckedUpdateInput = {}
    if (!existante.chantierId && chantier) data.chantierId = chantier.id
    if (!existante.clientId && l.client && clientParCle.has(cle(l.client))) data.clientId = clientParCle.get(cle(l.client))
    const dejaRegle = existante.reglements.reduce((s, r) => s + Number(r.montant), 0)
    const manque = Math.round((l.regle - dejaRegle) * 100) / 100
    if (manque !== 0 && Math.abs(l.regle) > Math.abs(dejaRegle)) data.reglements = { create: reglement(manque, dateReglement(l)) }
    if (Object.keys(data).length && !nouveaux) misesAJour.push({ id: existante.id, data })
    else inchanges++
  }

  if (!simulation) {
    if (nouveauxClients.size) {
      await prisma.client.createMany({ data: [...nouveauxClients.values()].map((nom) => ({ nom, type: typeDepuisFamille(null) })), skipDuplicates: true })
      for (const c of await prisma.client.findMany({ where: { nom: { in: [...nouveauxClients.values()] } }, select: { id: true, nom: true } }))
        clientParCle.set(cle(c.nom), c.id)
    }
    await parPaquets(creations, 100, (paquet) =>
      prisma.$transaction(
        paquet.map((l) => {
          const chantier = l.chantierCode ? chantierParCode.get(l.chantierCode) : undefined
          return prisma.facture.create({
            data: {
              numero: l.numero,
              chantierId: chantier?.id ?? null,
              clientId: (l.client && clientParCle.get(cle(l.client))) || chantier?.clientId || null,
              chantierCode: l.chantierCode,
              infosImport: { ...l.infos },
              situation: l.situation,
              dateFacture: l.dateFacture,
              montantTTC: l.montantTTC,
              montantHT: l.montantHT,
              delaiPaiementJours: l.delaiPaiementJours,
              statut: 'VALIDEE',
              ...(l.regle !== 0 && { reglements: { create: reglement(l.regle, dateReglement(l)) } }),
            },
          })
        }),
      ),
    ).catch(mapError)
    await parPaquets(misesAJour, 100, (paquet) => prisma.$transaction(paquet.map((m) => prisma.facture.update({ where: { id: m.id }, data: m.data }))))
  }

  const sansChantier = creations.filter((l) => !l.chantierCode || !chantierParCode.has(l.chantierCode))
  const codesACreer = new Set(sansChantier.map((l) => l.chantierCode).filter((c): c is string => !!c && /^CHT/.test(c)))
  const sav = sansChantier.filter((l) => !l.chantierCode || !/^CHT/.test(l.chantierCode)).length
  const fait = simulation ? 'seront' : 'ont été'
  const notes = [
    nouveauxClients.size && `${nouveauxClients.size} client(s) absent(s) de la base ${simulation ? 'seront créés' : 'ont été créés'} : ${[...nouveauxClients.values()].slice(0, 15).join(', ')}${nouveauxClients.size > 15 ? '…' : ''}`,
    creations.length - sansChantier.length && `${creations.length - sansChantier.length} facture(s) ${fait} rattachées à leur chantier.`,
    codesACreer.size &&
      `${sansChantier.length - sav} facture(s) citent ${codesACreer.size} chantier(s) absent(s) de l’application : aucun chantier n’est créé, chaque facture propose « Créer le chantier » (prérempli).`,
    sav && `${sav} facture(s) SAV ou sans chantier : gardées avec leur client, à rattacher à un chantier si besoin.`,
    creations.some((l) => l.regle !== 0) && 'Règlements repris du fichier (factures soldées : réglées en totalité), datés de l’échéance.',
  ].filter((n): n is string => !!n)

  ok(res, {
    simulation,
    total: lignes.length + erreurs.length,
    crees: creations.length,
    misAJour: misesAJour.length,
    inchanges,
    ignores: erreurs.length,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes,
    apercu: creations.slice(0, 8).map((l) => ({
      ligne: l.ligne,
      code: l.numero,
      nom: `${l.situation} · ${l.montantTTC.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}`,
      famille: l.chantierCode,
      ville: l.client,
    })),
  })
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
