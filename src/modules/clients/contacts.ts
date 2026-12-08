// Agences et contacts des clients (gestionnaires, comptables…), contacts proposés d'après les mails reçus,
// départ d'un contact, groupes (FONCIA → ses agences) et fusion de clients en double.
import { FONCTIONS_CONTACT } from '@gd/shared/types'
import { Router } from 'express'
import { z } from 'zod'
import type { Agence, Contact, Prisma } from '../../generated/prisma/client.ts'
import { ResultatDevis } from '../../generated/prisma/client.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { partielSansDefauts } from '../../lib/crud.ts'
import { emailOptionnel } from '../../lib/email.ts'
import { boiteDemande, fonctionContact, Role, statutDemande } from '../../lib/labels.ts'
import { isUniqueViolation } from '../../lib/prisma-errors.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { emailDe } from '../demandes-mail/fils.ts'
import { toClientDto } from './routes.ts'

const canWrite = requireRole(Role.DIRECTION, Role.ADMIN, Role.ADCI)
const canMerge = requireRole(Role.DIRECTION, Role.ADMIN)

const isoDate = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null)
const texte = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => s || null)
    .nullable()
    .default(null)

// ─── DTO ─────────────────────────────────────────────────────

export const toAgenceDto = (a: Agence) => ({
  id: a.id,
  clientId: a.clientId,
  nom: a.nom,
  adresse: a.adresse,
  codePostal: a.codePostal,
  ville: a.ville,
  telephone: a.telephone,
})

export const toContactDto = (c: Contact) => ({
  id: c.id,
  clientId: c.clientId,
  agenceId: c.agenceId,
  nom: c.nom,
  fonction: fonctionContact.label(c.fonction),
  email: c.email,
  telDirect: c.telDirect,
  telPortable: c.telPortable,
  principal: c.principal,
  preferences: c.preferences,
  actif: c.actif,
  aQuitteLe: isoDate(c.aQuitteLe),
  remplacantId: c.remplacantId,
})

// ─── Schémas ─────────────────────────────────────────────────

const agenceSchema = z.object({
  nom: z.string().trim().min(1, 'Le nom de l’agence est obligatoire').max(191),
  adresse: texte(191),
  codePostal: texte(10),
  ville: texte(100),
  telephone: texte(30),
})

const contactSchema = z.object({
  nom: z.string().trim().min(1, 'Le nom est obligatoire').max(191),
  agenceId: z.string().min(1).nullable().default(null),
  fonction: z.enum(FONCTIONS_CONTACT).default('Gestionnaire'),
  email: emailOptionnel().default(null),
  telDirect: texte(30),
  telPortable: texte(30),
  principal: z.boolean().default(false),
  preferences: texte(2000),
  actif: z.boolean().default(true),
})
type ContactInput = Partial<z.infer<typeof contactSchema>>

const idParams = z.object({ id: z.string().min(1) })
const agenceParams = z.object({ id: z.string().min(1), agenceId: z.string().min(1) })
const contactParams = z.object({ id: z.string().min(1), contactId: z.string().min(1) })

// ─── Rattachement des mails ──────────────────────────────────

/** Mails reçus de cette adresse (« Nom <email> » ou « email ») : filtre Prisma. */
const mailsDe = (email: string): Prisma.DemandeMailWhereInput => ({ OR: [{ expediteur: email }, { expediteur: { endsWith: `<${email}>` } }] })

/** Rattache au contact les mails déjà reçus de son adresse (sans écraser un autre contact). */
export async function rattacherMails(contact: { id: string; email: string | null }, db: Prisma.TransactionClient = prisma) {
  if (!contact.email) return
  await db.demandeMail.updateMany({ where: { contactId: null, ...mailsDe(contact.email) }, data: { contactId: contact.id } })
}

/** Contact d'un expéditeur (le contact en poste d'abord), pour rattacher un mail à la relève. */
export async function contactDeExpediteur(expediteur: string) {
  const email = emailDe(expediteur)
  if (!email.includes('@')) return null
  const c = await prisma.contact.findFirst({ where: { email }, orderBy: [{ actif: 'desc' }, { createdAt: 'asc' }], select: { id: true } })
  return c?.id ?? null
}

// ─── Agences et contacts d'un client (/clients/:id/…) ────────

export const clientContactsRouter = Router({ mergeParams: true })
clientContactsRouter.use(requireAuth)

async function clientOu404(id: string) {
  if (!(await prisma.client.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundError('Client introuvable')
}

async function agenceDuClient(clientId: string, agenceId: string | null | undefined) {
  if (!agenceId) return
  const a = await prisma.agence.findUnique({ where: { id: agenceId }, select: { clientId: true } })
  if (!a || a.clientId !== clientId) throw new ValidationError({ champs: { agenceId: 'Agence introuvable pour ce client' } }, 'Agence introuvable pour ce client')
}

const agenceConflit = (err: unknown): never => {
  if (isUniqueViolation(err)) throw new ConflictError('Ce client a déjà une agence de ce nom')
  throw err
}

clientContactsRouter.get('/:id/agences', validate({ params: idParams }), async (_req, res) => {
  const agences = await prisma.agence.findMany({ where: { clientId: res.locals.params.id }, orderBy: { nom: 'asc' } })
  ok(res, agences.map(toAgenceDto))
})

clientContactsRouter.post('/:id/agences', canWrite, validate({ params: idParams, body: agenceSchema }), async (_req, res) => {
  await clientOu404(res.locals.params.id)
  const a = await prisma.agence.create({ data: { ...res.locals.body, clientId: res.locals.params.id } }).catch(agenceConflit)
  ok(res, toAgenceDto(a), { status: 201 })
})

clientContactsRouter.patch('/:id/agences/:agenceId', canWrite, validate({ params: agenceParams, body: partielSansDefauts(agenceSchema) }), async (_req, res) => {
  const { id, agenceId } = res.locals.params
  const a = await prisma.agence.findUnique({ where: { id: agenceId } })
  if (!a || a.clientId !== id) throw new NotFoundError('Agence introuvable')
  ok(res, toAgenceDto(await prisma.agence.update({ where: { id: agenceId }, data: res.locals.body }).catch(agenceConflit)))
})

// Ses contacts restent, sans agence
clientContactsRouter.delete('/:id/agences/:agenceId', canWrite, validate({ params: agenceParams }), async (_req, res) => {
  const { id, agenceId } = res.locals.params
  const a = await prisma.agence.findUnique({ where: { id: agenceId } })
  if (!a || a.clientId !== id) throw new NotFoundError('Agence introuvable')
  await prisma.$transaction([
    prisma.contact.updateMany({ where: { agenceId }, data: { agenceId: null, principal: false } }),
    prisma.agence.delete({ where: { id: agenceId } }),
  ])
  ok(res, { id: agenceId })
})

clientContactsRouter.get('/:id/contacts', validate({ params: idParams }), async (_req, res) => {
  const contacts = await prisma.contact.findMany({ where: { clientId: res.locals.params.id }, orderBy: [{ actif: 'desc' }, { principal: 'desc' }, { nom: 'asc' }] })
  ok(res, contacts.map(toContactDto))
})

/** Libellés → Prisma */
const toContactData = ({ fonction, ...v }: ContactInput) => ({ ...v, ...(fonction && { fonction: fonctionContact.key(fonction) }) })

/** Un seul contact principal par agence (ou par client, hors agence) : les autres cessent de l'être. */
async function seulPrincipal(tx: Prisma.TransactionClient, c: Contact) {
  if (!c.principal) return
  await tx.contact.updateMany({ where: { clientId: c.clientId, agenceId: c.agenceId, principal: true, id: { not: c.id } }, data: { principal: false } })
}

clientContactsRouter.post('/:id/contacts', canWrite, validate({ params: idParams, body: contactSchema }), async (_req, res) => {
  const clientId = res.locals.params.id as string
  const body = res.locals.body as ContactInput
  await clientOu404(clientId)
  await agenceDuClient(clientId, body.agenceId)
  const c = await prisma.$transaction(async (tx) => {
    const cree = await tx.contact.create({ data: { ...toContactData(body), clientId } as Prisma.ContactUncheckedCreateInput })
    await seulPrincipal(tx, cree)
    await rattacherMails(cree, tx)
    return cree
  })
  ok(res, toContactDto(c), { status: 201 })
})

clientContactsRouter.patch('/:id/contacts/:contactId', canWrite, validate({ params: contactParams, body: partielSansDefauts(contactSchema) }), async (_req, res) => {
  const { id, contactId } = res.locals.params
  const body = res.locals.body as ContactInput
  const actuel = await prisma.contact.findUnique({ where: { id: contactId } })
  if (!actuel || actuel.clientId !== id) throw new NotFoundError('Contact introuvable')
  await agenceDuClient(id, body.agenceId)
  const c = await prisma.$transaction(async (tx) => {
    // Changement d'agence : il n'est plus le principal de l'ancienne
    const changeAgence = body.agenceId !== undefined && body.agenceId !== actuel.agenceId
    const maj = await tx.contact.update({
      where: { id: contactId },
      data: { ...toContactData(body), ...(changeAgence && body.principal === undefined && { principal: false }) } as Prisma.ContactUncheckedUpdateInput,
    })
    await seulPrincipal(tx, maj)
    if (body.email !== undefined) await rattacherMails(maj, tx)
    return maj
  })
  ok(res, toContactDto(c))
})

// Ses mails restent, sans contact
clientContactsRouter.delete('/:id/contacts/:contactId', canWrite, validate({ params: contactParams }), async (_req, res) => {
  const { id, contactId } = res.locals.params
  const c = await prisma.contact.findUnique({ where: { id: contactId } })
  if (!c || c.clientId !== id) throw new NotFoundError('Contact introuvable')
  await prisma.contact.delete({ where: { id: contactId } })
  ok(res, { id: contactId })
})

// ─── Contacts (/contacts) ────────────────────────────────────

export const contactsRouter = Router()
contactsRouter.use(requireAuth)

/** Messageries grand public : leur domaine ne désigne aucun client */
const DOMAINES_PUBLICS = new Set(['gmail.com', 'yahoo.fr', 'yahoo.com', 'hotmail.fr', 'hotmail.com', 'outlook.fr', 'outlook.com', 'live.fr', 'orange.fr', 'wanadoo.fr', 'free.fr', 'sfr.fr', 'laposte.net', 'icloud.com'])

/** Nom affiché d'un expéditeur « Nom <email> », ou null */
const nomDe = (expediteur: string) => expediteur.match(/^\s*"?([^"<]+?)"?\s*</)?.[1]?.trim() || null
/** À défaut de nom dans les mails : la partie avant @ */
const nomDepuisEmail = (email: string) => email.split('@')[0]!.replace(/[._-]+/g, ' ')

/**
 * Contacts proposés : expéditeurs des mails reçus dont le domaine est celui d'un client, pas encore contacts.
 * Un domaine partagé par plusieurs clients (ex. ATRIUM, IFNOR) : tous sont proposés, le plus probable
 * (client des devis issus de ses mails) en premier.
 */
contactsRouter.get('/suggestions', validate({ query: z.object({ clientId: z.string().min(1).optional() }) }), async (_req, res) => {
  const filtre = res.locals.query.clientId as string | undefined
  const clients = await prisma.client.findMany({ where: { domaineEmail: { not: null } }, select: { id: true, domaineEmail: true } })
  const parDomaine = new Map<string, string[]>()
  for (const c of clients) if (!DOMAINES_PUBLICS.has(c.domaineEmail!)) parDomaine.set(c.domaineEmail!, [...(parDomaine.get(c.domaineEmail!) ?? []), c.id])
  if (!parDomaine.size) return ok(res, [])

  const connus = new Set((await prisma.contact.findMany({ where: { email: { not: null } }, select: { email: true } })).map((c) => c.email!.toLowerCase()))
  const mails = await prisma.demandeMail.findMany({
    where: { contactId: null },
    select: { expediteur: true, recuLe: true, devis: { select: { clientId: true } } },
    orderBy: { recuLe: 'desc' },
  })
  const parEmail = new Map<string, { email: string; nom: string | null; nbMails: number; dernierMail: string; clientIds: string[]; votes: Map<string, number> }>()
  for (const m of mails) {
    const email = emailDe(m.expediteur)
    const domaine = email.split('@')[1]
    const candidats = domaine && parDomaine.get(domaine)
    if (!candidats || connus.has(email)) continue
    let s = parEmail.get(email)
    if (!s) parEmail.set(email, (s = { email, nom: null, nbMails: 0, dernierMail: m.recuLe.toISOString(), clientIds: candidats, votes: new Map() }))
    // Le nom le plus récent donné par un mail (certains mails n'ont que l'adresse)
    s.nom ??= nomDe(m.expediteur)
    s.nbMails++
    if (m.devis && candidats.includes(m.devis.clientId)) s.votes.set(m.devis.clientId, (s.votes.get(m.devis.clientId) ?? 0) + 1)
  }
  const suggestions = [...parEmail.values()]
    .map(({ votes, clientIds, ...s }) => ({ ...s, nom: s.nom ?? nomDepuisEmail(s.email), clientIds: [...clientIds].sort((a, b) => (votes.get(b) ?? 0) - (votes.get(a) ?? 0)) }))
    .filter((s) => !filtre || s.clientIds.includes(filtre))
    .sort((a, b) => b.nbMails - a.nbMails)
  ok(res, suggestions)
})

/** Fiche contact : coordonnées, mails reçus et indicateurs (demandes, taux d'acceptation, délai de réponse). */
contactsRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const c = await prisma.contact.findUnique({ where: { id: res.locals.params.id } })
  if (!c) throw new NotFoundError('Contact introuvable')
  const mails = await prisma.demandeMail.findMany({
    where: { contactId: c.id },
    orderBy: { recuLe: 'desc' },
    select: { id: true, recuLe: true, objet: true, statut: true, boite: true, devis: { select: { id: true, numero: true, resultat: true, envoyeLe: true } } },
  })
  const devis = [...new Map(mails.filter((m) => m.devis).map((m) => [m.devis!.id, { ...m.devis!, recuLe: m.recuLe }])).values()]
  const tranches = devis.filter((d) => d.resultat !== ResultatDevis.EN_ATTENTE)
  const delais = devis.filter((d) => d.envoyeLe).map((d) => (d.envoyeLe!.getTime() - d.recuLe.getTime()) / 86_400_000)
  ok(res, {
    contact: toContactDto(c),
    stats: {
      demandes: mails.length,
      devis: devis.length,
      tauxAcceptation: tranches.length ? Math.round((tranches.filter((d) => d.resultat === ResultatDevis.ACCEPTE).length / tranches.length) * 100) : null,
      delaiReponseJours: delais.length ? Math.max(0, Math.round(delais.reduce((a, b) => a + b, 0) / delais.length)) : null,
    },
    mails: mails.map((m) => ({ id: m.id, recuLe: m.recuLe.toISOString(), objet: m.objet, statut: statutDemande.label(m.statut), boite: boiteDemande.label(m.boite ?? 'DEVIS'), devisId: m.devis?.id ?? null, devisNumero: m.devis?.numero ?? null })),
  })
})

/**
 * Le contact a quitté l'agence : il n'est plus actif ni principal, son historique reste consultable.
 * Le remplaçant (même client) devient principal à sa place s'il l'était ; ses futurs dossiers lui reviennent.
 */
contactsRouter.post(
  '/:id/quitter',
  canWrite,
  validate({ params: idParams, body: z.object({ remplacantId: z.string().min(1).nullable().default(null), le: z.iso.date().optional() }) }),
  async (_req, res) => {
    const c = await prisma.contact.findUnique({ where: { id: res.locals.params.id } })
    if (!c) throw new NotFoundError('Contact introuvable')
    const { remplacantId, le } = res.locals.body as { remplacantId: string | null; le?: string }
    if (remplacantId) {
      const r = await prisma.contact.findUnique({ where: { id: remplacantId }, select: { clientId: true, actif: true } })
      if (!r || r.clientId !== c.clientId || remplacantId === c.id || !r.actif)
        throw new ValidationError({ champs: { remplacantId: 'Remplaçant introuvable parmi les contacts actifs du client' } }, 'Remplaçant introuvable parmi les contacts actifs du client')
    }
    const maj = await prisma.$transaction(async (tx) => {
      if (remplacantId && c.principal) {
        const r = await tx.contact.update({ where: { id: remplacantId }, data: { principal: true, agenceId: c.agenceId } })
        await seulPrincipal(tx, r)
      }
      return tx.contact.update({
        where: { id: c.id },
        data: { actif: false, principal: false, aQuitteLe: new Date(`${le ?? new Date().toISOString().slice(0, 10)}T00:00:00Z`), remplacantId },
      })
    })
    ok(res, toContactDto(maj))
  },
)

// ─── Groupes et fusion (/clients/…) ──────────────────────────

export const clientsGroupesRouter = Router()
clientsGroupesRouter.use(requireAuth)

/** Mots qui ne désignent pas un groupe (« CABINET DUPONT », « SARL … ») */
const MOTS_GENERIQUES = new Set(['CABINET', 'SARL', 'SAS', 'SCI', 'AGENCE', 'SYNDIC', 'SOCIETE', 'MONSIEUR', 'MADAME', 'COPROPRIETE', 'RESIDENCE', 'MAIRIE', 'GROUPE', 'IMMOBILIER', 'IMMOBILIERE', 'GESTION'])
const premierMot = (nom: string) =>
  nom
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .match(/^[A-Z0-9]+/)?.[0] ?? ''

/**
 * Groupes proposés par préfixe de nom : un client nommé exactement « FONCIA » et les clients « FONCIA … »
 * sans groupe. Validés à l'écran (POST /clients/groupes).
 */
clientsGroupesRouter.get('/groupes/propositions', async (_req, res) => {
  const clients = await prisma.client.findMany({ select: { id: true, nom: true, groupeId: true, _count: { select: { membres: true } } }, orderBy: { nom: 'asc' } })
  const tetes = new Map<string, (typeof clients)[number]>()
  for (const c of clients) {
    const mot = premierMot(c.nom)
    if (mot.length >= 4 && !MOTS_GENERIQUES.has(mot) && !c.groupeId && c.nom.trim().toUpperCase() === mot) tetes.set(mot, c)
  }
  const propositions = [...tetes.entries()]
    .map(([mot, tete]) => ({
      groupeId: tete.id,
      groupeNom: tete.nom,
      agences: clients.filter((c) => c.id !== tete.id && !c.groupeId && !c._count.membres && premierMot(c.nom) === mot).map((c) => ({ id: c.id, nom: c.nom })),
    }))
    .filter((p) => p.agences.length > 0)
  ok(res, propositions)
})

clientsGroupesRouter.post('/groupes', canWrite, validate({ body: z.object({ groupeId: z.string().min(1), clientIds: z.array(z.string().min(1)).min(1).max(500) }) }), async (_req, res) => {
  const { groupeId, clientIds } = res.locals.body as { groupeId: string; clientIds: string[] }
  const g = await prisma.client.findUnique({ where: { id: groupeId }, select: { groupeId: true } })
  if (!g) throw new NotFoundError('Groupe introuvable')
  if (g.groupeId) throw new ValidationError({}, 'Ce client est lui-même l’agence d’un groupe')
  if (clientIds.includes(groupeId)) throw new ValidationError({}, 'Un client ne peut pas être son propre groupe')
  // Un client qui a déjà des agences reste un groupe (un seul niveau)
  const r = await prisma.client.updateMany({ where: { id: { in: clientIds }, membres: { none: {} } }, data: { groupeId } })
  ok(res, { rattaches: r.count })
})

/**
 * Fusion de clients en double : leurs devis, interventions, chantiers, factures, contrats, agences, contacts
 * et agences de groupe passent au client gardé, qui reprend les champs qu'il n'a pas ; puis les doublons sont supprimés.
 * Tout ou rien (une transaction), journalisé dans AuditLog.
 */
clientsGroupesRouter.post(
  '/fusionner',
  canMerge,
  validate({ body: z.object({ garderId: z.string().min(1), fusionnerIds: z.array(z.string().min(1)).min(1).max(50) }) }),
  async (_req, res) => {
    const { garderId, fusionnerIds: ids } = res.locals.body as { garderId: string; fusionnerIds: string[] }
    const fusionnerIds = [...new Set(ids)]
    if (fusionnerIds.includes(garderId)) throw new ValidationError({}, 'Le client gardé ne peut pas être fusionné avec lui-même')
    const garde = await prisma.client.findUnique({ where: { id: garderId } })
    if (!garde) throw new NotFoundError('Client à garder introuvable')
    const doublons = await prisma.client.findMany({ where: { id: { in: fusionnerIds } }, include: { agences: true } })
    if (doublons.length !== fusionnerIds.length) throw new NotFoundError('Client à fusionner introuvable')

    // Champs vides du client gardé, repris du premier doublon qui les a
    const CHAMPS = ['email', 'telephone', 'code', 'adresse', 'codePostal', 'ville', 'siret', 'emailFacturation', 'domaineEmail', 'chargeAffairesId', 'notesInternes'] as const
    const complement: Partial<Record<(typeof CHAMPS)[number], string>> = {}
    for (const k of CHAMPS) if (!garde[k]) for (const d of doublons) if (d[k] && !complement[k]) complement[k] = d[k]!

    const where = { clientId: { in: fusionnerIds } }
    const data = { clientId: garderId }
    const deplaces = await prisma.$transaction(async (tx) => {
      const n = {
        devis: (await tx.devis.updateMany({ where, data })).count,
        interventions: (await tx.intervention.updateMany({ where, data })).count,
        chantiers: (await tx.chantier.updateMany({ where, data })).count,
        factures: (await tx.facture.updateMany({ where, data })).count,
        contrats: (await tx.contrat.updateMany({ where, data })).count,
        contacts: (await tx.contact.updateMany({ where, data: { ...data, principal: false } })).count,
        agences: 0,
        agencesDeGroupe: (await tx.client.updateMany({ where: { groupeId: { in: fusionnerIds } }, data: { groupeId: garderId } })).count,
      }
      // Agences : une agence de même nom chez le client gardé reçoit les contacts ; sinon elle est déplacée
      const existantes = new Map((await tx.agence.findMany({ where: { clientId: garderId } })).map((a) => [a.nom.toLowerCase(), a.id]))
      for (const a of doublons.flatMap((d) => d.agences)) {
        const meme = existantes.get(a.nom.toLowerCase())
        if (meme) {
          await tx.contact.updateMany({ where: { agenceId: a.id }, data: { agenceId: meme } })
          await tx.agence.delete({ where: { id: a.id } })
        } else {
          await tx.agence.update({ where: { id: a.id }, data: data })
          existantes.set(a.nom.toLowerCase(), a.id)
        }
        n.agences++
      }
      // Le client gardé ne peut pas rester l'agence d'un doublon supprimé
      const groupe = garde.groupeId && fusionnerIds.includes(garde.groupeId) ? { groupeId: null } : {}
      await tx.client.deleteMany({ where: { id: { in: fusionnerIds } } })
      await tx.client.update({ where: { id: garderId }, data: { ...complement, ...groupe } })
      await tx.auditLog.create({
        data: {
          userId: res.locals.user!.id,
          action: 'fusion',
          entite: 'Client',
          entiteId: garderId,
          changements: { fusionnes: doublons.map((d) => ({ id: d.id, nom: d.nom, code: d.code })), deplaces: n, complete: Object.keys(complement) },
        },
      })
      return n
    })
    const c = await prisma.client.findUniqueOrThrow({ where: { id: garderId } })
    ok(res, { client: toClientDto(c), deplaces })
  },
)
