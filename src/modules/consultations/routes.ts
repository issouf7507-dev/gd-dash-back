// Consultations fournisseurs (@gd/shared/consultations) : demande de prix à plusieurs fournisseurs pour un chantier
// ou pour le stock. Brouillon (#n) → validation (CF-AA00001) → envoi d'un mail par fournisseur → saisie des prix
// reçus et choix des offres → une commande par fournisseur retenu (BC-AA00001), envoyée par mail → clôture.
// Lecture : périmètre des chantiers (un chargé d'affaires voit les consultations de ses chantiers et les siennes).
// Le budget du chantier (prévu, engagé, droit à dépenses) n'est donné qu'avec l'habilitation « Marges et déboursés ».
import { POSTE_BUDGET_ACHAT, POSTES_ACHAT, type BudgetChantier, type PosteAchat } from '@gd/shared/budget'
import {
  ACHETEURS,
  bloquantsCommandes,
  bloquantsValidation,
  enRetard,
  libelleConsultation,
  montantRetenu,
  NB_FOURNISSEURS_MAX,
  NB_LIGNES_MAX,
  recapParticipant,
  totalLigne,
  TYPES_ACHAT,
  type CommandeConsultation,
  type Consultation,
  type ConsultationLigne,
  type LigneConsultation,
  type ParticipantConsultation,
  type StatutConsultation,
  type TypeAchat,
} from '@gd/shared/consultations'
import { Router } from 'express'
import { z } from 'zod'
import type { Prisma, Utilisateur } from '../../generated/prisma/client.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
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
import { contenuCommande, contenuDemande } from './mails.ts'

export const consultationsRouter = Router()
consultationsRouter.use(requireAuth, requirePage('chantiers'))

const nomDe = (u: Pick<Utilisateur, 'prenom' | 'nom'>) => `${u.prenom} ${u.nom}`.trim()
const acheteur = (u: Pick<Utilisateur, 'role'>) => (ACHETEURS as readonly string[]).includes(roleLabel(u.role))
const aujourdhui = () => new Date().toISOString().slice(0, 10)
const adresse = (c: { adresse: string; codePostal: string | null; ville: string | null }) => [c.adresse, c.codePostal, c.ville].filter(Boolean).join(' ')

const inclure = {
  chantier: { select: { id: true, numero: true, adresse: true, codePostal: true, ville: true, budget: true, client: { select: { nom: true } } } },
  acheteur: { select: { id: true, prenom: true, nom: true } },
  participants: { orderBy: [{ ordre: 'asc' }, { createdAt: 'asc' }], include: { fournisseur: { select: { email: true, telephone: true } } } },
  commandes: { orderBy: { createdAt: 'asc' }, include: { fournisseur: { select: { email: true } } } },
  suivi: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.ConsultationFournisseurInclude
type Fiche = Prisma.ConsultationFournisseurGetPayload<{ include: typeof inclure }>

/** Consultations lisibles : chantier dans le périmètre, ou créées par la personne, ou dont elle est l'acheteur */
function lisibles(u: Utilisateur): Prisma.ConsultationFournisseurWhereInput {
  const p = perimetre(u)
  return p ? { OR: [{ chantier: p.chantiers }, { creeParId: u.id }, { acheteurId: u.id }] } : {}
}

async function trouver(id: string, u: Utilisateur) {
  const c = await prisma.consultationFournisseur.findFirst({ where: { id, ...lisibles(u) }, include: inclure })
  if (!c) throw new NotFoundError('Consultation introuvable')
  return c
}

/** Prochain numéro d'une série (compteur par préfixe et par année) */
async function prochain(prefixe: string, annee: number) {
  const c = await prisma.compteur.upsert({
    where: { prefixe_annee: { prefixe, annee } },
    create: { prefixe, annee, valeur: 1 },
    update: { valeur: { increment: 1 } },
  })
  return c.valeur
}
const numeroAnnuel = async (prefixe: string) => {
  const aa = new Date().getFullYear() % 100
  return `${prefixe}-${String(aa).padStart(2, '0')}${String(await prochain(prefixe, aa)).padStart(5, '0')}`
}

async function noter(consultationId: string, u: Utilisateur, texte: string) {
  await prisma.suiviConsultation.create({ data: { consultationId, auteurNom: nomDe(u), texte: texte.slice(0, 1000) } })
}

const lignesDe = (c: { lignes: unknown }): LigneConsultation[] => (Array.isArray(c.lignes) ? (c.lignes as LigneConsultation[]) : [])

function participantDto(p: Fiche['participants'][number]): ParticipantConsultation {
  return {
    id: p.id,
    fournisseurId: p.fournisseurId,
    nom: p.nom,
    email: p.fournisseur?.email ?? null,
    telephone: p.fournisseur?.telephone ?? null,
    fraisPort: montant(p.fraisPort),
    envoyeLe: p.envoyeLe?.toISOString() ?? null,
    reponduLe: p.reponduLe?.toISOString() ?? null,
    remarque: p.remarque,
  }
}

function commandeDto(k: Fiche['commandes'][number]): CommandeConsultation {
  return {
    id: k.id,
    numero: k.numero,
    participantId: k.participantId,
    fournisseurNom: k.fournisseurNom,
    email: k.fournisseur?.email ?? null,
    montantHT: Number(k.montantHT),
    fraisPort: Number(k.fraisPort),
    lignes: Array.isArray(k.lignes) ? (k.lignes as CommandeConsultation['lignes']) : [],
    statut: k.statut as CommandeConsultation['statut'],
    envoyeeLe: k.envoyeeLe?.toISOString() ?? null,
    envoyeePar: k.envoyeeParNom,
    creeLe: k.createdAt.toISOString(),
  }
}

/** Budget du poste sur le chantier : prévu (étude + avenants), engagé (commandes générées), droit à dépenses */
async function budgetDe(c: Fiche) {
  if (!c.chantier) return null
  const poste = POSTE_BUDGET_ACHAT[c.poste as PosteAchat] ?? 'fournitures'
  const b = c.chantier.budget as BudgetChantier | null
  const prevu = (b?.etude?.[poste] ?? 0) + (b?.avenants?.[poste] ?? 0)
  const s = await prisma.commandeFournisseur.aggregate({ where: { chantierId: c.chantier.id, poste: c.poste }, _sum: { montantHT: true, fraisPort: true } })
  const engage = Number(s._sum.montantHT ?? 0) + Number(s._sum.fraisPort ?? 0)
  return { prevu, engage, droit: Math.round((prevu - engage) * 100) / 100 }
}

async function dto(c: Fiche, u: Utilisateur): Promise<Consultation> {
  const statut = c.statut as StatutConsultation
  const a = acheteur(u)
  const commandesEnvoyees = c.commandes.some((k) => k.statut === 'Envoyée')
  return {
    id: c.id,
    numero: c.numero,
    provisoire: c.provisoire,
    type: c.type as TypeAchat,
    statut,
    objet: c.objet,
    chantierId: c.chantierId,
    chantier: c.chantier ? { id: c.chantier.id, numero: c.chantier.numero, adresse: adresse(c.chantier), client: c.chantier.client?.nom ?? null } : null,
    acheteurId: c.acheteurId,
    acheteur: c.acheteur ? nomDe(c.acheteur) : null,
    demandeur: c.demandeur,
    poste: c.poste as PosteAchat,
    dateLivraison: isoDate(c.dateLivraison),
    dateReponse: isoDate(c.dateReponse),
    adresseLivraison: c.adresseLivraison,
    remarques: c.remarques,
    participants: c.participants.map(participantDto),
    lignes: lignesDe(c),
    commandes: c.commandes.map(commandeDto),
    suivi: c.suivi.map((e) => ({ id: e.id, texte: e.texte, auteur: e.auteurNom, le: e.createdAt.toISOString() })),
    budget: voitMarges(u) ? await budgetDe(c) : null,
    creePar: c.creeParNom,
    creeLe: c.createdAt.toISOString(),
    modifieLe: c.updatedAt.toISOString(),
    droits: {
      modifier: a && (statut === 'Brouillon' || statut === 'En cours'),
      supprimer: statut === 'Brouillon' && (c.creeParId === u.id || aLeDroit(u, 'suppression')),
      valider: a && statut === 'Brouillon',
      envoyer: a && statut === 'En cours',
      generer: a && statut === 'En cours',
      cloturer: a && (statut === 'En cours' || statut === 'En commande'),
      rouvrir: a && (statut === 'Clôturée' || (statut === 'En commande' && !commandesEnvoyees)),
    },
  }
}

const exiger = (ok: boolean, message = 'Action non autorisée à cette étape') => {
  if (!ok) throw new ForbiddenError(message)
}

const idParams = z.object({ id: z.string().min(1) })
const pidParams = z.object({ pid: z.string().min(1) })
const kidParams = z.object({ kid: z.string().min(1) })
const texte = (max: number) => z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.string().trim().max(max).nullable())
const date = z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide').nullable())
const prixSchema = z.number().min(0).max(100_000_000)

// ─── Liste ───────────────────────────────────────────────────

consultationsRouter.get('/', async (_req, res) => {
  const u = res.locals.user!
  const liste = await prisma.consultationFournisseur.findMany({
    where: lisibles(u),
    orderBy: { updatedAt: 'desc' },
    include: {
      chantier: { select: { numero: true, adresse: true, codePostal: true, ville: true } },
      acheteur: { select: { prenom: true, nom: true } },
      participants: { select: { id: true, fraisPort: true, reponduLe: true } },
    },
  })
  const jour = aujourdhui()
  ok(
    res,
    liste.map((c): ConsultationLigne => {
      const participants = c.participants.map((p) => ({
        id: p.id,
        fournisseurId: null,
        nom: '',
        email: null,
        telephone: null,
        fraisPort: montant(p.fraisPort),
        envoyeLe: null,
        reponduLe: p.reponduLe?.toISOString() ?? null,
        remarque: null,
      }))
      const statut = c.statut as StatutConsultation
      const dateReponse = isoDate(c.dateReponse)
      return {
        id: c.id,
        numero: c.numero,
        provisoire: c.provisoire,
        objet: c.objet,
        type: c.type as TypeAchat,
        statut,
        chantierNumero: c.chantier?.numero ?? null,
        adresse: c.chantier ? adresse(c.chantier) : c.adresseLivraison,
        acheteur: c.acheteur ? nomDe(c.acheteur) : null,
        demandeur: c.demandeur,
        dateReponse,
        dateLivraison: isoDate(c.dateLivraison),
        nbFournisseurs: participants.length,
        nbReponses: participants.filter((p) => p.reponduLe).length,
        montantRetenu: montantRetenu({ participants, lignes: lignesDe(c) }),
        enRetard: enRetard({ statut, dateReponse, participants }, jour),
        modifieLe: c.updatedAt.toISOString(),
      }
    }),
  )
})

/** Fournisseurs actifs et acheteurs possibles */
consultationsRouter.get('/annuaire', async (_req, res) => {
  const [fournisseurs, utilisateurs] = await Promise.all([
    prisma.fournisseur.findMany({ where: { actif: true }, orderBy: { nom: 'asc' }, select: { id: true, nom: true, famille: true, email: true, telephone: true } }),
    prisma.utilisateur.findMany({ where: { actif: true }, orderBy: [{ prenom: 'asc' }, { nom: 'asc' }], select: { id: true, prenom: true, nom: true, role: true } }),
  ])
  ok(res, {
    fournisseurs,
    acheteurs: utilisateurs.filter(acheteur).map((x) => ({ id: x.id, nom: nomDe(x), role: roleLabel(x.role) })),
  })
})

/** Consultations d'un chantier (onglet du chantier) */
consultationsRouter.get('/chantier/:id', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const liste = await prisma.consultationFournisseur.findMany({
    where: { chantierId: res.locals.params.id, ...lisibles(u) },
    orderBy: { createdAt: 'desc' },
    select: { id: true, numero: true, provisoire: true, objet: true, statut: true },
  })
  ok(res, liste.map((c) => ({ ...c, libelle: libelleConsultation(c) })))
})

// ─── Création ────────────────────────────────────────────────

const creationSchema = z.object({ type: z.enum(TYPES_ACHAT), chantierId: z.string().min(1).nullable().optional() })

consultationsRouter.post('/', validate({ body: creationSchema }), async (_req, res) => {
  const u = res.locals.user!
  exiger(acheteur(u), 'Réservé aux acheteurs (bureau, chargés d’affaires, conducteurs de travaux)')
  const { type, chantierId } = res.locals.body as z.infer<typeof creationSchema>
  let chantier: { id: string; adresse: string; codePostal: string | null; ville: string | null; designation: string | null } | null = null
  if (type === 'Chantier') {
    if (!chantierId) throw new ValidationError({ body: { fieldErrors: { chantierId: ['Chantier obligatoire'] } } }, 'Choisissez le chantier')
    const p = perimetre(u)
    chantier = await prisma.chantier.findFirst({ where: { id: chantierId, ...(p?.chantiers ?? {}) }, select: { id: true, adresse: true, codePostal: true, ville: true, designation: true } })
    if (!chantier) throw new NotFoundError('Chantier introuvable')
  }
  const c = await prisma.consultationFournisseur.create({
    data: {
      provisoire: await prochain('CFP', 0),
      type,
      chantierId: chantier?.id ?? null,
      objet: chantier?.designation?.slice(0, 300) ?? '',
      acheteurId: u.id,
      adresseLivraison: chantier ? adresse(chantier).slice(0, 500) : null,
      lignes: [],
      creeParId: u.id,
      creeParNom: nomDe(u),
    },
  })
  await noter(c.id, u, 'Consultation créée')
  ok(res, await dto(await trouver(c.id, u), u), { status: 201 })
})

/** Nouvelle consultation reprenant l'en-tête, les fournisseurs et les articles (sans prix ni choix) */
consultationsRouter.post('/:id/dupliquer', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  exiger(acheteur(u))
  const src = await trouver(res.locals.params.id, u)
  const c = await prisma.consultationFournisseur.create({
    data: {
      provisoire: await prochain('CFP', 0),
      type: src.type,
      chantierId: src.chantierId,
      objet: src.objet,
      acheteurId: u.id,
      demandeur: src.demandeur,
      poste: src.poste,
      adresseLivraison: src.adresseLivraison,
      remarques: src.remarques,
      lignes: [],
      creeParId: u.id,
      creeParNom: nomDe(u),
    },
  })
  const correspondance = new Map<string, string>()
  for (const [i, p] of src.participants.entries()) {
    const n = await prisma.participantConsultation.create({ data: { consultationId: c.id, fournisseurId: p.fournisseurId, nom: p.nom, ordre: i } })
    correspondance.set(p.id, n.id)
  }
  await prisma.consultationFournisseur.update({
    where: { id: c.id },
    data: { lignes: lignesDe(src).map((l) => ({ ...l, prix: {}, retenuId: null })) as unknown as Prisma.InputJsonValue },
  })
  await noter(c.id, u, `Consultation créée en dupliquant ${libelleConsultation(src)}`)
  ok(res, await dto(await trouver(c.id, u), u), { status: 201 })
})

consultationsRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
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
  prix: z.record(z.string(), prixSchema),
  retenuId: z.string().nullable(),
})

const saisieSchema = z
  .object({
    objet: z.string().trim().max(300),
    chantierId: z.string().min(1).nullable(),
    acheteurId: z.string().min(1).nullable(),
    demandeur: texte(120),
    poste: z.enum(POSTES_ACHAT),
    dateLivraison: date,
    dateReponse: date,
    adresseLivraison: texte(500),
    remarques: texte(5000),
    lignes: z.array(ligneSchema).max(NB_LIGNES_MAX),
  })
  .partial()

/** Garde les prix et choix des seuls fournisseurs consultés ; un texte n'a ni quantité ni prix */
function nettoyer(lignes: z.infer<typeof ligneSchema>[], participants: string[]): LigneConsultation[] {
  const ids = new Set(participants)
  const vus = new Set<string>()
  return lignes
    .filter((l) => !vus.has(l.id) && vus.add(l.id))
    .map((l) =>
      l.type === 'texte'
        ? { ...l, reference: null, quantite: null, unite: null, prix: {}, retenuId: null }
        : { ...l, prix: Object.fromEntries(Object.entries(l.prix).filter(([k]) => ids.has(k))), retenuId: l.retenuId && ids.has(l.retenuId) ? l.retenuId : null },
    )
}

consultationsRouter.patch('/:id', validate({ params: idParams, body: saisieSchema }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  const d = await dto(c, u)
  exiger(d.droits.modifier, 'Consultation non modifiable')
  const { dateLivraison, dateReponse, lignes, chantierId, ...reste } = res.locals.body as z.infer<typeof saisieSchema>
  const data: Prisma.ConsultationFournisseurUncheckedUpdateInput = { ...reste, dateLivraison: toDate(dateLivraison), dateReponse: toDate(dateReponse) }
  if (lignes) data.lignes = nettoyer(lignes, c.participants.map((p) => p.id)) as unknown as Prisma.InputJsonValue
  if (chantierId !== undefined && chantierId !== c.chantierId) {
    if (c.type === 'Stock') throw new ValidationError({}, 'Une consultation pour le stock n’a pas de chantier')
    if (!chantierId) throw new ValidationError({}, 'Chantier obligatoire')
    if (c.commandes.length) throw new ConflictError('Des commandes existent déjà : le chantier ne peut plus changer')
    const p = perimetre(u)
    if (!(await prisma.chantier.findFirst({ where: { id: chantierId, ...(p?.chantiers ?? {}) }, select: { id: true } }))) throw new NotFoundError('Chantier introuvable')
    data.chantierId = chantierId
  }
  try {
    await prisma.consultationFournisseur.update({ where: { id: c.id }, data })
  } catch (err) {
    if ((err as { code?: string }).code === 'P2003') throw new ValidationError({}, 'Acheteur introuvable')
    throw err
  }
  ok(res, await dto(await trouver(c.id, u), u))
})

// ─── Fournisseurs consultés ──────────────────────────────────

consultationsRouter.post('/:id/participants', validate({ params: idParams, body: z.object({ fournisseurId: z.string().min(1) }) }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.modifier, 'Consultation non modifiable')
  const { fournisseurId } = res.locals.body as { fournisseurId: string }
  if (c.participants.length >= NB_FOURNISSEURS_MAX) throw new ConflictError(`${NB_FOURNISSEURS_MAX} fournisseurs au plus par consultation`)
  if (c.participants.some((p) => p.fournisseurId === fournisseurId)) throw new ConflictError('Ce fournisseur est déjà consulté')
  const f = await prisma.fournisseur.findUnique({ where: { id: fournisseurId }, select: { id: true, nom: true } })
  if (!f) throw new NotFoundError('Fournisseur introuvable')
  await prisma.participantConsultation.create({ data: { consultationId: c.id, fournisseurId: f.id, nom: f.nom, ordre: c.participants.length } })
  await prisma.consultationFournisseur.update({ where: { id: c.id }, data: { updatedAt: new Date() } })
  await noter(c.id, u, `Fournisseur ajouté : ${f.nom}`)
  ok(res, await dto(await trouver(c.id, u), u))
})

async function trouverParticipant(pid: string, u: Utilisateur) {
  const p = await prisma.participantConsultation.findUnique({ where: { id: pid }, select: { id: true, consultationId: true, nom: true } })
  if (!p) throw new NotFoundError('Fournisseur introuvable dans la consultation')
  const c = await trouver(p.consultationId, u)
  return { p, c }
}

const participantSchema = z.object({ fraisPort: prixSchema.nullable(), repondu: z.boolean(), remarque: texte(500) }).partial()

consultationsRouter.patch('/participants/:pid', validate({ params: pidParams, body: participantSchema }), async (_req, res) => {
  const u = res.locals.user!
  const { p, c } = await trouverParticipant(res.locals.params.pid, u)
  exiger((await dto(c, u)).droits.modifier, 'Consultation non modifiable')
  const { repondu, ...reste } = res.locals.body as z.infer<typeof participantSchema>
  const avant = c.participants.find((x) => x.id === p.id)!
  const data: Prisma.ParticipantConsultationUpdateInput = { ...reste }
  if (repondu !== undefined && repondu !== !!avant.reponduLe) data.reponduLe = repondu ? new Date() : null
  await prisma.participantConsultation.update({ where: { id: p.id }, data })
  await prisma.consultationFournisseur.update({ where: { id: c.id }, data: { updatedAt: new Date() } })
  if (data.reponduLe !== undefined) await noter(c.id, u, repondu ? `Offre reçue de ${p.nom}` : `Offre de ${p.nom} remise en attente`)
  ok(res, await dto(await trouver(c.id, u), u))
})

consultationsRouter.delete('/participants/:pid', validate({ params: pidParams }), async (_req, res) => {
  const u = res.locals.user!
  const { p, c } = await trouverParticipant(res.locals.params.pid, u)
  exiger((await dto(c, u)).droits.modifier, 'Consultation non modifiable')
  const restants = c.participants.filter((x) => x.id !== p.id).map((x) => x.id)
  await prisma.$transaction([
    prisma.participantConsultation.delete({ where: { id: p.id } }),
    prisma.consultationFournisseur.update({ where: { id: c.id }, data: { lignes: nettoyer(lignesDe(c), restants) as unknown as Prisma.InputJsonValue } }),
  ])
  await noter(c.id, u, `Fournisseur retiré : ${p.nom}`)
  ok(res, await dto(await trouver(c.id, u), u))
})

// ─── Cycle de vie ────────────────────────────────────────────

consultationsRouter.post('/:id/valider', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  const d = await dto(c, u)
  exiger(d.droits.valider)
  const b = bloquantsValidation(d)
  if (b.length) throw new ValidationError({ bloquants: b }, `À compléter : ${b.join(' · ')}`)
  const numero = c.numero ?? (await numeroAnnuel('CF'))
  await prisma.consultationFournisseur.update({ where: { id: c.id }, data: { statut: 'En cours', numero } })
  await noter(c.id, u, `Consultation validée : ${numero}`)
  ok(res, await dto(await trouver(c.id, u), u))
})

async function envoyer(a: string[], m: Contenu) {
  try {
    await envoyerMail({ a, objet: m.objet, corps: enTexte(m), html: enHtml(m) })
  } catch (err) {
    logger.warn({ err }, 'Mail de consultation non envoyé')
    throw new ConflictError(`Envoi impossible : ${err instanceof Error ? err.message : 'erreur inconnue'}`)
  }
}

async function demandeDe(c: Fiche, u: Utilisateur) {
  return contenuDemande(
    {
      numero: c.numero ?? libelleConsultation(c),
      objet: c.objet,
      chantier: c.chantier ? `${c.chantier.numero} · ${adresse(c.chantier)}` : null,
      adresseLivraison: c.adresseLivraison,
      dateLivraison: c.dateLivraison,
      dateReponse: c.dateReponse,
      remarques: c.remarques,
      lignes: lignesDe(c),
    },
    await signaturesDe(u),
  )
}

/** Aperçu de la demande de prix (la même pour chaque fournisseur) et destinataires */
consultationsRouter.get('/:id/envoi', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  const m = await demandeDe(c, u)
  ok(res, {
    a: c.participants.filter((p) => p.fournisseur?.email).map((p) => ({ nom: p.nom, email: p.fournisseur!.email! })),
    sansMail: c.participants.filter((p) => !p.fournisseur?.email).map((p) => p.nom),
    objet: m.objet,
    html: enHtml(m),
    bloquants: c.statut === 'Brouillon' ? ['Validez d’abord la consultation'] : [],
  })
})

/** Un mail par fournisseur (aucun ne voit les autres) ; par défaut, ceux qui ne l'ont pas encore reçu */
consultationsRouter.post('/:id/envoyer', validate({ params: idParams, body: z.object({ participantIds: z.array(z.string()).max(NB_FOURNISSEURS_MAX).optional() }) }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.envoyer, 'Validez d’abord la consultation')
  const { participantIds } = res.locals.body as { participantIds?: string[] }
  const cibles = c.participants.filter((p) => (participantIds ? participantIds.includes(p.id) : !p.envoyeLe))
  const avecMail = cibles.filter((p) => p.fournisseur?.email?.trim())
  if (!avecMail.length) throw new ConflictError(cibles.length ? 'Aucun des fournisseurs choisis n’a d’adresse mail' : 'Tous les fournisseurs ont déjà reçu la demande')
  const m = await demandeDe(c, u)
  const envoyes: string[] = []
  for (const p of avecMail) {
    await envoyer([p.fournisseur!.email!.trim()], m)
    await prisma.participantConsultation.update({ where: { id: p.id }, data: { envoyeLe: new Date() } })
    envoyes.push(p.nom)
  }
  await prisma.consultationFournisseur.update({ where: { id: c.id }, data: { updatedAt: new Date() } })
  const sans = cibles.filter((p) => !p.fournisseur?.email?.trim()).map((p) => p.nom)
  await noter(c.id, u, `Demande de prix envoyée par mail à ${envoyes.join(', ')}${sans.length ? ` · sans adresse mail : ${sans.join(', ')}` : ''}`)
  ok(res, await dto(await trouver(c.id, u), u))
})

/** Une commande par fournisseur retenu, avec les lignes retenues chez lui et ses frais de port */
consultationsRouter.post('/:id/generer', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  const d = await dto(c, u)
  exiger(d.droits.generer)
  const b = bloquantsCommandes(d)
  if (b.length) throw new ValidationError({ bloquants: b }, `Commandes impossibles : ${b.join(' · ')}`)
  const retenus = d.participants.filter((p) => recapParticipant(p, d.lignes).nbRetenues > 0)
  const creees: string[] = []
  for (const p of retenus) {
    const lignes = d.lignes
      .filter((l) => l.type === 'article' && l.retenuId === p.id)
      .map((l) => ({ designation: l.designation, reference: l.reference, quantite: l.quantite, unite: l.unite, prixUnitaire: l.prix[p.id]!, totalHT: totalLigne(l, p.id) ?? 0 }))
    const montantHT = Math.round(lignes.reduce((s, l) => s + l.totalHT, 0) * 100) / 100
    const numero = await numeroAnnuel('BC')
    await prisma.commandeFournisseur.create({
      data: {
        numero,
        consultationId: c.id,
        participantId: p.id,
        fournisseurId: p.fournisseurId,
        fournisseurNom: p.nom,
        chantierId: c.chantierId,
        poste: c.poste,
        lignes,
        montantHT,
        fraisPort: p.fraisPort ?? 0,
      },
    })
    creees.push(`${numero} (${p.nom})`)
  }
  await prisma.consultationFournisseur.update({ where: { id: c.id }, data: { statut: 'En commande' } })
  await noter(c.id, u, `Commandes générées : ${creees.join(', ')}`)
  ok(res, await dto(await trouver(c.id, u), u))
})

consultationsRouter.post('/:id/cloturer', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.cloturer)
  await prisma.consultationFournisseur.update({ where: { id: c.id }, data: { statut: 'Clôturée' } })
  await noter(c.id, u, 'Consultation clôturée')
  ok(res, await dto(await trouver(c.id, u), u))
})

/** Clôturée : rouverte à l'étape d'avant. En commande sans commande envoyée : retour au comparatif (commandes supprimées) */
consultationsRouter.post('/:id/rouvrir', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.rouvrir)
  if (c.statut === 'Clôturée') {
    const statut = c.commandes.length ? 'En commande' : 'En cours'
    await prisma.consultationFournisseur.update({ where: { id: c.id }, data: { statut } })
    await noter(c.id, u, `Consultation rouverte (${statut.toLowerCase()})`)
  } else {
    await prisma.$transaction([
      prisma.commandeFournisseur.deleteMany({ where: { consultationId: c.id } }),
      prisma.consultationFournisseur.update({ where: { id: c.id }, data: { statut: 'En cours' } }),
    ])
    await noter(c.id, u, `Retour au comparatif : commandes ${c.commandes.map((k) => k.numero).join(', ')} annulées`)
  }
  ok(res, await dto(await trouver(c.id, u), u))
})

consultationsRouter.delete('/:id', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const c = await trouver(res.locals.params.id, u)
  exiger((await dto(c, u)).droits.supprimer, 'Seul un brouillon se supprime, par la personne qui l’a créé ou avec l’habilitation « Suppression »')
  await prisma.consultationFournisseur.delete({ where: { id: c.id } })
  ok(res, { id: c.id })
})

// ─── Commandes ───────────────────────────────────────────────

async function trouverCommande(kid: string, u: Utilisateur) {
  const k = await prisma.commandeFournisseur.findUnique({ where: { id: kid }, select: { id: true, consultationId: true } })
  if (!k) throw new NotFoundError('Commande introuvable')
  const c = await trouver(k.consultationId, u)
  return { c, k: c.commandes.find((x) => x.id === k.id)! }
}

async function commandeMail(c: Fiche, k: Fiche['commandes'][number], u: Utilisateur) {
  const d = commandeDto(k)
  return contenuCommande(
    {
      numero: d.numero,
      consultation: c.numero ?? libelleConsultation(c),
      objet: c.objet,
      chantier: c.chantier ? `${c.chantier.numero} · ${adresse(c.chantier)}` : null,
      adresseLivraison: c.adresseLivraison,
      dateLivraison: c.dateLivraison,
      lignes: d.lignes,
      montantHT: d.montantHT,
      fraisPort: d.fraisPort,
    },
    await signaturesDe(u),
  )
}

consultationsRouter.get('/commandes/:kid/apercu', validate({ params: kidParams }), async (_req, res) => {
  const u = res.locals.user!
  const { c, k } = await trouverCommande(res.locals.params.kid, u)
  const m = await commandeMail(c, k, u)
  const email = k.fournisseur?.email?.trim()
  ok(res, { a: email ? [{ nom: k.fournisseurNom, email }] : [], objet: m.objet, html: enHtml(m), bloquants: email ? [] : [`Adresse mail de ${k.fournisseurNom} (fiche fournisseur)`] })
})

consultationsRouter.post('/commandes/:kid/envoyer', validate({ params: kidParams }), async (_req, res) => {
  const u = res.locals.user!
  const { c, k } = await trouverCommande(res.locals.params.kid, u)
  exiger(acheteur(u) && c.statut === 'En commande', 'Commande non envoyable à cette étape')
  const email = k.fournisseur?.email?.trim()
  if (!email) throw new ConflictError(`Envoi impossible : ${k.fournisseurNom} n’a pas d’adresse mail`)
  await envoyer([email], await commandeMail(c, k, u))
  await prisma.commandeFournisseur.update({ where: { id: k.id }, data: { statut: 'Envoyée', envoyeeLe: new Date(), envoyeeParNom: nomDe(u) } })
  await noter(c.id, u, `${k.statut === 'Envoyée' ? 'Commande renvoyée' : 'Commande envoyée'} par mail : ${k.numero} à ${k.fournisseurNom}`)
  ok(res, await dto(await trouver(c.id, u), u))
})
