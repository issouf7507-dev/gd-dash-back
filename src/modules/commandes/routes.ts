// Commandes fournisseurs (@gd/shared/commandes) : pour un chantier ou pour le stock, saisies directement ou
// générées par une consultation. Brouillon (#n) → validation (BC-AA00001) → envoi par mail, relances →
// confirmation → bons de livraison (reliquat, livrée) → clôture ; annulation avant toute livraison.
// Lecture : périmètre des chantiers (un chargé d'affaires voit les commandes de ses chantiers et les siennes).
// Le budget du chantier (prévu, engagé, droit à dépenses) n'est donné qu'avec l'habilitation « Marges et déboursés ».
import { POSTE_BUDGET_ACHAT, POSTES_ACHAT, type BudgetChantier, type PosteAchat } from '@gd/shared/budget'
import {
  articlesCommande,
  bloquantsCommande,
  enRetardCommande,
  libelleCommande,
  NB_LIGNES_COMMANDE_MAX,
  quantitesLivrees,
  statutLivraison,
  STATUTS_OUVERTS,
  tauxLivraison,
  totalLignes,
  type Commande,
  type CommandeLigne,
  type LigneCommande,
  type LivraisonCommande,
  type StatutCommande,
} from '@gd/shared/commandes'
import { ACHETEURS, libelleConsultation, TYPES_ACHAT, type TypeAchat } from '@gd/shared/consultations'
import { Router } from 'express'
import { z } from 'zod'
import type { Prisma, Utilisateur } from '../../generated/prisma/client.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { numeroAnnuel, prochain } from '../../lib/compteurs.ts'
import { voitMarges } from '../../lib/confidentiel.ts'
import { montant } from '../../lib/crud.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { envoyerMail } from '../../lib/envoi-mail.ts'
import { roleLabel } from '../../lib/labels.ts'
import { logger } from '../../lib/logger.ts'
import { perimetre } from '../../lib/perimetre.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { aLeDroit, requireAuth, requirePage } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { enHtml, enTexte, type Contenu } from '../preparations/mails.ts'
import { signaturesDe } from '../signatures/routes.ts'
import { contenuCommande, contenuRelance } from './mails.ts'

export const commandesRouter = Router()
commandesRouter.use(requireAuth, requirePage('chantiers'))

const nomDe = (u: Pick<Utilisateur, 'prenom' | 'nom'>) => `${u.prenom} ${u.nom}`.trim()
export const acheteur = (u: Pick<Utilisateur, 'role'>) => (ACHETEURS as readonly string[]).includes(roleLabel(u.role))
const aujourdhui = () => new Date().toISOString().slice(0, 10)
const adresse = (c: { adresse: string; codePostal: string | null; ville: string | null }) => [c.adresse, c.codePostal, c.ville].filter(Boolean).join(' ')
const arrondi = (n: number) => Math.round(n * 100) / 100

/** Budget du poste sur le chantier : prévu (étude + avenants), engagé (commandes validées, non annulées), droit à dépenses */
export async function budgetPoste(chantier: { id: string; budget: Prisma.JsonValue | null }, poste: string) {
  const cle = POSTE_BUDGET_ACHAT[poste as PosteAchat] ?? 'fournitures'
  const b = chantier.budget as BudgetChantier | null
  const prevu = (b?.etude?.[cle] ?? 0) + (b?.avenants?.[cle] ?? 0)
  const s = await prisma.commandeFournisseur.aggregate({
    where: { chantierId: chantier.id, poste, statut: { notIn: ['Brouillon', 'Annulée'] } },
    _sum: { montantHT: true, fraisPort: true },
  })
  const engageTotal = arrondi(Number(s._sum.montantHT ?? 0) + Number(s._sum.fraisPort ?? 0))
  return { prevu, engage: engageTotal, droit: arrondi(prevu - engageTotal) }
}

const inclure = {
  chantier: { select: { id: true, numero: true, adresse: true, codePostal: true, ville: true, budget: true, client: { select: { nom: true } } } },
  fournisseur: { select: { id: true, nom: true, email: true, telephone: true } },
  consultation: { select: { id: true, numero: true, provisoire: true } },
  livraisons: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] },
  suivi: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.CommandeFournisseurInclude
type Fiche = Prisma.CommandeFournisseurGetPayload<{ include: typeof inclure }>

function lisibles(u: Utilisateur): Prisma.CommandeFournisseurWhereInput {
  const p = perimetre(u)
  return p ? { OR: [{ chantier: p.chantiers }, { creeParId: u.id }] } : {}
}

async function trouver(id: string, u: Utilisateur) {
  const c = await prisma.commandeFournisseur.findFirst({ where: { id, ...lisibles(u) }, include: inclure })
  if (!c) throw new NotFoundError('Commande introuvable')
  return c
}

export async function noterCommande(commandeId: string, u: Pick<Utilisateur, 'prenom' | 'nom'>, texte: string) {
  await prisma.suiviCommande.create({ data: { commandeId, auteurNom: nomDe(u), texte: texte.slice(0, 1000) } })
}

export const lignesCommande = (c: { lignes: unknown }): LigneCommande[] => (Array.isArray(c.lignes) ? (c.lignes as LigneCommande[]) : [])
const livraisonsDe = (c: Fiche): LivraisonCommande[] =>
  c.livraisons.map((b) => ({
    id: b.id,
    numeroBL: b.numeroBL,
    date: isoDate(b.date) ?? '',
    lignes: Array.isArray(b.lignes) ? (b.lignes as LivraisonCommande['lignes']) : [],
    remarque: b.remarque,
    par: b.creeParNom,
    le: b.createdAt.toISOString(),
  }))

async function dto(c: Fiche, u: Utilisateur): Promise<Commande> {
  const statut = c.statut as StatutCommande
  const a = acheteur(u)
  const livre = c.livraisons.length > 0
  const ouvert = STATUTS_OUVERTS.includes(statut)
  return {
    id: c.id,
    numero: c.numero,
    provisoire: c.provisoire,
    type: c.type as TypeAchat,
    statut,
    objet: c.objet,
    chantierId: c.chantierId,
    chantier: c.chantier ? { id: c.chantier.id, numero: c.chantier.numero, adresse: adresse(c.chantier), client: c.chantier.client?.nom ?? null } : null,
    fournisseurId: c.fournisseurId,
    fournisseur: c.fournisseur,
    fournisseurNom: c.fournisseur?.nom ?? c.fournisseurNom,
    consultation: c.consultation ? { id: c.consultation.id, libelle: libelleConsultation(c.consultation) } : null,
    contact: c.contact,
    poste: c.poste as PosteAchat,
    demandeur: c.demandeur,
    dateCommande: isoDate(c.dateCommande),
    dateLivraison: isoDate(c.dateLivraison),
    adresseLivraison: c.adresseLivraison,
    ouverte: c.ouverte,
    paiementDirect: c.paiementDirect,
    mentions: c.mentions,
    fraisPort: montant(c.fraisPort),
    lignes: lignesCommande(c),
    montantHT: Number(c.montantHT),
    livraisons: livraisonsDe(c),
    envoi: {
      le: c.envoyeeLe?.toISOString() ?? null,
      par: c.envoyeeParNom,
      aRenvoyer: c.aRenvoyer,
      relances: c.relances,
      relanceeLe: c.relanceeLe?.toISOString() ?? null,
      confirmeeLe: c.confirmeeLe?.toISOString() ?? null,
    },
    suivi: c.suivi.map((e) => ({ id: e.id, texte: e.texte, auteur: e.auteurNom, le: e.createdAt.toISOString() })),
    budget: voitMarges(u) && c.chantier ? await budgetPoste(c.chantier, c.poste) : null,
    creePar: c.creeParNom,
    creeLe: c.createdAt.toISOString(),
    modifieLe: c.updatedAt.toISOString(),
    droits: {
      modifier: a && (statut === 'Brouillon' || ((statut === 'Commandée' || statut === 'Confirmée') && !livre)),
      supprimer: statut === 'Brouillon' && !c.consultationId && (c.creeParId === u.id || aLeDroit(u, 'suppression')),
      valider: a && statut === 'Brouillon',
      envoyer: a && (ouvert || statut === 'Livrée'),
      relancer: a && ouvert && !!c.envoyeeLe,
      confirmer: a && statut === 'Commandée' && !c.confirmeeLe,
      livrer: a && (ouvert || (statut === 'Livrée' && c.ouverte)),
      cloturer: a && (ouvert || statut === 'Livrée'),
      annuler: a && (statut === 'Brouillon' || ((statut === 'Commandée' || statut === 'Confirmée') && !livre)),
      retablir: a && (statut === 'Clôturée' || statut === 'Annulée'),
    },
  }
}

const exiger = (ok: boolean, message = 'Action non autorisée à cette étape') => {
  if (!ok) throw new ForbiddenError(message)
}

const idParams = z.object({ id: z.string().min(1) })
const lidParams = z.object({ lid: z.string().min(1) })
const texte = (max: number) => z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.string().trim().max(max).nullable())
const date = z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide').nullable())
const prix = z.number().min(0).max(100_000_000)

// ─── Liste ───────────────────────────────────────────────────

commandesRouter.get('/', async (_req, res) => {
  const u = res.locals.user!
  const liste = await prisma.commandeFournisseur.findMany({
    where: lisibles(u),
    orderBy: { updatedAt: 'desc' },
    include: {
      chantier: { select: { numero: true } },
      fournisseur: { select: { nom: true } },
      consultation: { select: { numero: true, provisoire: true } },
      livraisons: { select: { lignes: true } },
    },
  })
  const jour = aujourdhui()
  ok(
    res,
    liste.map((c): CommandeLigne => {
      const statut = c.statut as StatutCommande
      const dateLivraison = isoDate(c.dateLivraison)
      const livraisons = c.livraisons.map((b) => ({ lignes: Array.isArray(b.lignes) ? (b.lignes as LivraisonCommande['lignes']) : [] }))
      return {
        id: c.id,
        numero: c.numero,
        provisoire: c.provisoire,
        objet: c.objet,
        type: c.type as TypeAchat,
        statut,
        poste: c.poste as PosteAchat,
        dateCommande: isoDate(c.dateCommande),
        dateLivraison,
        chantierNumero: c.chantier?.numero ?? null,
        fournisseur: c.fournisseur?.nom ?? c.fournisseurNom,
        demandeur: c.demandeur,
        montantHT: arrondi(Number(c.montantHT) + Number(c.fraisPort)),
        tauxLivraison: tauxLivraison(lignesCommande(c), livraisons),
        envoyee: !!c.envoyeeLe,
        enRetard: enRetardCommande({ statut, dateLivraison }, jour),
        ouverte: c.ouverte,
        consultation: c.consultation ? libelleConsultation(c.consultation) : null,
        modifieLe: c.updatedAt.toISOString(),
      }
    }),
  )
})

// ─── Création ────────────────────────────────────────────────

const creationSchema = z.object({ type: z.enum(TYPES_ACHAT), chantierId: z.string().min(1).nullable().optional(), fournisseurId: z.string().min(1).nullable().optional() })

async function chantierLisible(u: Utilisateur, id: string) {
  const p = perimetre(u)
  const c = await prisma.chantier.findFirst({ where: { id, ...(p?.chantiers ?? {}) }, select: { id: true, adresse: true, codePostal: true, ville: true, designation: true } })
  if (!c) throw new NotFoundError('Chantier introuvable')
  return c
}

commandesRouter.post('/', validate({ body: creationSchema }), async (_req, res) => {
  const u = res.locals.user!
  exiger(acheteur(u), 'Réservé aux acheteurs (bureau, chargés d’affaires, conducteurs de travaux)')
  const { type, chantierId, fournisseurId } = res.locals.body as z.infer<typeof creationSchema>
  if (type === 'Chantier' && !chantierId) throw new ValidationError({ body: { fieldErrors: { chantierId: ['Chantier obligatoire'] } } }, 'Choisissez le chantier')
  const chantier = type === 'Chantier' ? await chantierLisible(u, chantierId!) : null
  const f = fournisseurId ? await prisma.fournisseur.findUnique({ where: { id: fournisseurId }, select: { id: true, nom: true } }) : null
  if (fournisseurId && !f) throw new NotFoundError('Fournisseur introuvable')
  const c = await prisma.commandeFournisseur.create({
    data: {
      provisoire: await prochain('BCP', 0),
      type,
      chantierId: chantier?.id ?? null,
      objet: chantier?.designation?.slice(0, 300) ?? '',
      fournisseurId: f?.id ?? null,
      fournisseurNom: f?.nom ?? '',
      adresseLivraison: chantier ? adresse(chantier).slice(0, 500) : null,
      lignes: [],
      creeParId: u.id,
      creeParNom: nomDe(u),
    },
  })
  await noterCommande(c.id, u, 'Commande créée')
  ok(res, await dto(await trouver(c.id, u), u), { status: 201 })
})

/** Nouveau brouillon reprenant l'en-tête et les lignes (sans livraisons ni envoi) */
commandesRouter.post('/:id/dupliquer', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  exiger(acheteur(u))
  const s = await trouver(res.locals.params.id, u)
  const c = await prisma.commandeFournisseur.create({
    data: {
      provisoire: await prochain('BCP', 0),
      type: s.type,
      objet: s.objet,
      chantierId: s.chantierId,
      fournisseurId: s.fournisseurId,
      fournisseurNom: s.fournisseurNom,
      contact: s.contact,
      poste: s.poste,
      demandeur: s.demandeur,
      adresseLivraison: s.adresseLivraison,
      ouverte: s.ouverte,
      paiementDirect: s.paiementDirect,
      mentions: s.mentions,
      lignes: lignesCommande(s).map((l) => ({ ...l, id: crypto.randomUUID() })) as unknown as Prisma.InputJsonValue,
      montantHT: s.montantHT,
      fraisPort: s.fraisPort,
      creeParId: u.id,
      creeParNom: nomDe(u),
    },
  })
  await noterCommande(c.id, u, `Commande créée en dupliquant ${libelleCommande(s)}`)
  ok(res, await dto(await trouver(c.id, u), u), { status: 201 })
})

commandesRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  ok(res, await dto(await trouver(res.locals.params.id, u), u))
})

// ─── Saisie ──────────────────────────────────────────────────

const ligneSchema = z.object({
  id: z.string().min(1).max(40),
  type: z.enum(['article', 'texte']),
  designation: z.string().trim().max(300),
  reference: texte(100),
  quantite: z.number().min(0).max(10_000_000).nullable(),
  unite: texte(30),
  prixUnitaire: prix.nullable(),
  remise: z.number().min(0).max(100).nullable(),
})

const saisieSchema = z
  .object({
    objet: z.string().trim().max(300),
    chantierId: z.string().min(1).nullable(),
    fournisseurId: z.string().min(1).nullable(),
    contact: texte(191),
    poste: z.enum(POSTES_ACHAT),
    demandeur: texte(120),
    dateCommande: date,
    dateLivraison: date,
    adresseLivraison: texte(500),
    ouverte: z.boolean(),
    paiementDirect: z.boolean(),
    mentions: texte(5000),
    fraisPort: prix.nullable(),
    lignes: z.array(ligneSchema).max(NB_LIGNES_COMMANDE_MAX),
  })
  .partial()

const nettoyer = (lignes: z.infer<typeof ligneSchema>[]): LigneCommande[] => {
  const vus = new Set<string>()
  return lignes
    .filter((l) => !vus.has(l.id) && vus.add(l.id))
    .map((l) => (l.type === 'texte' ? { ...l, reference: null, quantite: null, unite: null, prixUnitaire: null, remise: null } : { ...l, remise: l.remise || null }))
}

commandesRouter.patch('/:id', validate({ params: idParams, body: saisieSchema }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.modifier, 'Commande non modifiable (déjà livrée, clôturée ou annulée)')
  const { dateCommande, dateLivraison, lignes, chantierId, fournisseurId, fraisPort, ...reste } = res.locals.body as z.infer<typeof saisieSchema>
  const data: Prisma.CommandeFournisseurUncheckedUpdateInput = { ...reste, dateCommande: toDate(dateCommande), dateLivraison: toDate(dateLivraison) }
  if (fraisPort !== undefined) data.fraisPort = fraisPort ?? 0
  if (lignes) {
    const l = nettoyer(lignes)
    data.lignes = l as unknown as Prisma.InputJsonValue
    data.montantHT = totalLignes(l)
  }
  if (chantierId !== undefined && chantierId !== c.chantierId) {
    if (c.type === 'Stock') throw new ValidationError({}, 'Une commande pour le stock n’a pas de chantier')
    if (!chantierId) throw new ValidationError({}, 'Chantier obligatoire')
    data.chantierId = (await chantierLisible(u, chantierId)).id
  }
  if (fournisseurId !== undefined && fournisseurId !== c.fournisseurId) {
    if (c.envoyeeLe) throw new ConflictError('Commande déjà envoyée : le fournisseur ne change plus (annulez-la et dupliquez-la)')
    const f = fournisseurId ? await prisma.fournisseur.findUnique({ where: { id: fournisseurId }, select: { id: true, nom: true } }) : null
    if (fournisseurId && !f) throw new NotFoundError('Fournisseur introuvable')
    data.fournisseurId = f?.id ?? null
    data.fournisseurNom = f?.nom ?? ''
  }
  // Déjà envoyée et modifiée : à renvoyer au fournisseur
  if (c.envoyeeLe && !c.aRenvoyer) data.aRenvoyer = true
  await prisma.commandeFournisseur.update({ where: { id: c.id }, data })
  if (data.aRenvoyer) await noterCommande(c.id, u, 'Commande modifiée après envoi : à renvoyer au fournisseur')
  ok(res, await dto(await trouver(c.id, u), u))
})

// ─── Cycle de vie ────────────────────────────────────────────

commandesRouter.post('/:id/valider', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  const d = await dto(c, u)
  exiger(d.droits.valider)
  const b = bloquantsCommande(d)
  if (b.length) throw new ValidationError({ bloquants: b }, `À compléter : ${b.join(' · ')}`)
  const numero = c.numero ?? (await numeroAnnuel('BC'))
  await prisma.commandeFournisseur.update({ where: { id: c.id }, data: { statut: 'Commandée', numero, dateCommande: c.dateCommande ?? toDate(aujourdhui()) } })
  await noterCommande(c.id, u, `Commande validée : ${numero}`)
  ok(res, await dto(await trouver(c.id, u), u))
})

async function envoyer(a: string, m: Contenu) {
  try {
    await envoyerMail({ a: [a], objet: m.objet, corps: enTexte(m), html: enHtml(m) })
  } catch (err) {
    logger.warn({ err }, 'Mail de commande non envoyé')
    throw new ConflictError(`Envoi impossible : ${err instanceof Error ? err.message : 'erreur inconnue'}`)
  }
}

const chantierTexte = (c: Fiche) => (c.chantier ? `${c.chantier.numero} · ${adresse(c.chantier)}` : null)

async function mailCommande(c: Fiche, u: Utilisateur) {
  return contenuCommande(
    {
      numero: c.numero ?? libelleCommande(c),
      objet: c.objet,
      consultation: c.consultation ? libelleConsultation(c.consultation) : null,
      chantier: chantierTexte(c),
      contact: c.contact,
      adresseLivraison: c.adresseLivraison,
      dateLivraison: c.dateLivraison,
      ouverte: c.ouverte,
      mentions: c.mentions,
      lignes: lignesCommande(c),
      montantHT: Number(c.montantHT),
      fraisPort: Number(c.fraisPort),
    },
    await signaturesDe(u),
    !!c.envoyeeLe && c.aRenvoyer,
  )
}

/** Aperçu de la commande telle qu'elle partira (imprimable) */
commandesRouter.get('/:id/apercu', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  const m = await mailCommande(c, u)
  const email = c.fournisseur?.email?.trim()
  const bloquants = [...(c.statut === 'Brouillon' ? ['Validez d’abord la commande'] : []), ...(email ? [] : [`Adresse mail de ${c.fournisseur?.nom ?? 'du fournisseur'} (fiche fournisseur)`])]
  ok(res, { a: email ? [{ nom: c.fournisseur!.nom, email }] : [], objet: m.objet, html: enHtml(m), bloquants })
})

commandesRouter.post('/:id/envoyer', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.envoyer, 'Validez d’abord la commande')
  const email = c.fournisseur?.email?.trim()
  if (!email) throw new ConflictError(`Envoi impossible : ${c.fournisseur?.nom ?? 'le fournisseur'} n’a pas d’adresse mail`)
  await envoyer(email, await mailCommande(c, u))
  await prisma.commandeFournisseur.update({ where: { id: c.id }, data: { envoyeeLe: new Date(), envoyeeParNom: nomDe(u), aRenvoyer: false } })
  await noterCommande(c.id, u, `${c.envoyeeLe ? 'Commande renvoyée' : 'Commande envoyée'} par mail à ${c.fournisseur!.nom} (${email})`)
  ok(res, await dto(await trouver(c.id, u), u))
})

/** Relance par mail : confirmation attendue, ou articles restant à livrer */
commandesRouter.post('/:id/relancer', validate({ params: idParams, body: z.object({ message: texte(1000).optional() }) }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.relancer, 'Relance possible une fois la commande envoyée, tant qu’elle n’est pas livrée')
  const email = c.fournisseur?.email?.trim()
  if (!email) throw new ConflictError(`Relance impossible : ${c.fournisseur?.nom ?? 'le fournisseur'} n’a pas d’adresse mail`)
  const livre = quantitesLivrees(livraisonsDe(c))
  const restes = articlesCommande(lignesCommande(c))
    .map((l) => ({ designation: l.designation, reference: l.reference, unite: l.unite, quantite: Math.max(0, (l.quantite ?? 0) - (livre.get(l.id) ?? 0)) }))
    .filter((l) => l.quantite > 0)
  const { message } = res.locals.body as { message?: string | null }
  await envoyer(
    email,
    contenuRelance(
      {
        numero: c.numero!,
        objet: c.objet,
        envoyeeLe: c.envoyeeLe,
        confirmee: !!c.confirmeeLe || c.livraisons.length > 0,
        chantier: chantierTexte(c),
        adresseLivraison: c.adresseLivraison,
        dateLivraison: c.dateLivraison,
        restes,
        message: message ?? null,
      },
      await signaturesDe(u),
    ),
  )
  await prisma.commandeFournisseur.update({ where: { id: c.id }, data: { relances: { increment: 1 }, relanceeLe: new Date() } })
  await noterCommande(c.id, u, `Relance n° ${c.relances + 1} envoyée par mail à ${c.fournisseur!.nom}${message ? ` : « ${message} »` : ''}`)
  ok(res, await dto(await trouver(c.id, u), u))
})

commandesRouter.post('/:id/confirmer', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.confirmer)
  await prisma.commandeFournisseur.update({ where: { id: c.id }, data: { confirmeeLe: new Date(), statut: 'Confirmée' } })
  await noterCommande(c.id, u, 'Commande confirmée par le fournisseur')
  ok(res, await dto(await trouver(c.id, u), u))
})

/** Recalcule l'état d'après les livraisons (commande validée, ni clôturée ni annulée) */
async function recalculer(id: string) {
  const c = await prisma.commandeFournisseur.findUniqueOrThrow({ where: { id }, include: { livraisons: { select: { lignes: true } } } })
  const statut = statutLivraison({
    lignes: lignesCommande(c),
    livraisons: c.livraisons.map((b) => ({ lignes: Array.isArray(b.lignes) ? (b.lignes as LivraisonCommande['lignes']) : [] })),
    ouverte: c.ouverte,
    confirmeeLe: c.confirmeeLe,
  })
  if (statut !== c.statut) await prisma.commandeFournisseur.update({ where: { id }, data: { statut } })
  return statut
}

const livraisonSchema = z.object({
  numeroBL: z.string().trim().min(1, 'Numéro du BL obligatoire').max(60),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide'),
  lignes: z.array(z.object({ ligneId: z.string().min(1), quantite: z.number().min(0).max(10_000_000) })).max(NB_LIGNES_COMMANDE_MAX),
  remarque: texte(500).optional(),
})

commandesRouter.post('/:id/livraisons', validate({ params: idParams, body: livraisonSchema }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.livrer, 'Livraison possible une fois la commande validée, tant qu’elle n’est pas clôturée')
  const b = res.locals.body as z.infer<typeof livraisonSchema>
  const ids = new Set(articlesCommande(lignesCommande(c)).map((l) => l.id))
  const lignes = b.lignes.filter((l) => l.quantite > 0 && ids.has(l.ligneId))
  if (!lignes.length) throw new ValidationError({}, 'Saisissez au moins une quantité livrée')
  await prisma.livraisonCommande.create({ data: { commandeId: c.id, numeroBL: b.numeroBL, date: toDate(b.date)!, lignes, remarque: b.remarque ?? null, creeParNom: nomDe(u) } })
  const statut = await recalculer(c.id)
  await noterCommande(c.id, u, `Bon de livraison ${b.numeroBL} saisi (${lignes.length} ligne(s)) · ${statut === 'Livrée' ? 'commande livrée en totalité' : 'reliquat à livrer'}`)
  ok(res, await dto(await trouver(c.id, u), u))
})

commandesRouter.delete('/livraisons/:lid', validate({ params: lidParams }), async (_req, res) => {
  const u = res.locals.user!
  const b = await prisma.livraisonCommande.findUnique({ where: { id: res.locals.params.lid }, select: { id: true, commandeId: true, numeroBL: true } })
  if (!b) throw new NotFoundError('Bon de livraison introuvable')
  const c = await trouver(b.commandeId, u)
  exiger(acheteur(u) && (STATUTS_OUVERTS.includes(c.statut as StatutCommande) || c.statut === 'Livrée'), 'Commande clôturée : rouvrez-la d’abord')
  await prisma.livraisonCommande.delete({ where: { id: b.id } })
  await recalculer(c.id)
  await noterCommande(c.id, u, `Bon de livraison ${b.numeroBL} supprimé`)
  ok(res, await dto(await trouver(c.id, u), u))
})

commandesRouter.post('/:id/cloturer', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.cloturer)
  await prisma.commandeFournisseur.update({ where: { id: c.id }, data: { statut: 'Clôturée' } })
  await noterCommande(c.id, u, c.statut === 'Livrée' ? 'Commande clôturée' : `Commande clôturée sans livraison complète (${c.statut.toLowerCase()})`)
  ok(res, await dto(await trouver(c.id, u), u))
})

commandesRouter.post('/:id/annuler', validate({ params: idParams, body: z.object({ motif: z.string().trim().min(1, 'Motif obligatoire').max(500) }) }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.annuler, 'Une commande déjà livrée ne s’annule plus : clôturez-la')
  await prisma.commandeFournisseur.update({ where: { id: c.id }, data: { statut: 'Annulée' } })
  await noterCommande(c.id, u, `Commande annulée : ${(res.locals.body as { motif: string }).motif}${c.envoyeeLe ? ' · prévenir le fournisseur' : ''}`)
  ok(res, await dto(await trouver(c.id, u), u))
})

/** Clôturée ou annulée : revient à l'état d'après ses livraisons (brouillon si jamais validée) */
commandesRouter.post('/:id/retablir', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.retablir)
  if (!c.numero) await prisma.commandeFournisseur.update({ where: { id: c.id }, data: { statut: 'Brouillon' } })
  else {
    await prisma.commandeFournisseur.update({ where: { id: c.id }, data: { statut: 'Commandée' } })
    await recalculer(c.id)
  }
  await noterCommande(c.id, u, c.statut === 'Annulée' ? 'Commande rétablie' : 'Commande rouverte')
  ok(res, await dto(await trouver(c.id, u), u))
})

commandesRouter.post('/:id/commentaires', validate({ params: idParams, body: z.object({ texte: z.string().trim().min(1).max(1000) }) }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  await noterCommande(c.id, u, (res.locals.body as { texte: string }).texte)
  await prisma.commandeFournisseur.update({ where: { id: c.id }, data: { updatedAt: new Date() } })
  ok(res, await dto(await trouver(c.id, u), u))
})

commandesRouter.delete('/:id', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.supprimer, 'Seul un brouillon saisi à la main se supprime, par la personne qui l’a créé ou avec l’habilitation « Suppression »')
  await prisma.commandeFournisseur.delete({ where: { id: c.id } })
  ok(res, { id: c.id })
})

