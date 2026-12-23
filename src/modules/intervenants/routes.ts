import { CATEGORIES, TYPES_INTERVENANT, type Categorie } from '@gd/shared/types'
import { alertes, coutHoraire, MODES_TARIF, NATURES_HEURE, THEMES_SUIVI, venteHoraire, type ContratTechnicien, type ModeTarif } from '@gd/shared/techniciens'
import { profilEmploi } from '@gd/shared/absences'
import { normaliserHabilitation } from '@gd/shared/habilitations'
import { Router } from 'express'
import { randomInt } from 'node:crypto'
import { LONGUEUR_PIN } from '@gd/shared/terrain'
import { hashPassword } from '../../lib/password.ts'
import path from 'node:path'
import { z } from 'zod'
import type { Intervenant, Prisma, Utilisateur } from '../../generated/prisma/client.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { partielSansDefauts, defini } from '../../lib/crud.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { natureHeure, Role, themeSuivi, typeIntervenant } from '../../lib/labels.ts'
import { isUniqueViolation } from '../../lib/prisma-errors.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { CHAMPS_COUTS_TECHNICIEN, ignorer, masquer, voitCouts as aLesCouts } from '../../lib/confidentiel.ts'
import { validate } from '../../middleware/validate.ts'
import { corpsPiece, lireNom, TYPES_AFFICHABLES } from '../interventions/pieces.ts'
import { CLE_HABILITATIONS_EXIGEES, controlerHabilitations, dateControle, habilitationsExigeesSchema, lireHabilitationsExigees } from './habilitations-exigees.ts'
import { DOCUMENTS_MAX_PAR_TECHNICIEN, dossierDocuments, ecrireDocument, effacerDocuments } from './documents.ts'

/** Direction et administrateurs : fiche complète (données administratives, documents) et modification */
const estGestionnaire = (u: Utilisateur | undefined) => u?.role === Role.DIRECTION || u?.role === Role.ADMIN
const aujourdhui = () => new Date().toISOString().slice(0, 10)
/**
 * Coût horaire et prix de vente (choix d'une équipe) : aussi les chargés d'affaires, qui suivent les budgets ;
 * et seulement avec l'habilitation « Coûts et coefficients » (E51, appliquée par l'API).
 */
const voitCouts = (u: Utilisateur | undefined) => (estGestionnaire(u) || u?.role === Role.CHARGE_AFFAIRES) && aLesCouts(u)

const decimal = (d: Prisma.Decimal | null) => (d === null ? null : Number(d))
export const contratDto = (t: Intervenant): ContratTechnicien => ({
  contrat: t.contrat,
  categorieSalarie: t.categorieSalarie,
  qualification: t.qualification,
  qualificationComplement: t.qualificationComplement,
  nature: t.nature,
  modeTarif: (MODES_TARIF as readonly string[]).includes(t.modeTarif) ? (t.modeTarif as ModeTarif) : 'Horaire',
  tauxBrut: decimal(t.tauxBrut),
  coefCharge: decimal(t.coefCharge),
  prixVente: decimal(t.prixVente),
  panier: decimal(t.panier),
  panierComplementaire: decimal(t.panierComplementaire),
  transport: decimal(t.transport),
})

type AvecHabilitations = Intervenant & { habilitations?: { libelle: string; dateExpiration: Date | null }[] }

/** gestionnaire : contrat complet et alertes ; couts : coût horaire et prix de vente à l'heure */
export const toIntervenantDto = (t: AvecHabilitations, gestionnaire = false, couts = gestionnaire) => ({
  id: t.id,
  nom: t.nom,
  type: typeIntervenant.label(t.type),
  specialites: t.specialites as Categorie[],
  telephone: t.telephone,
  actif: t.actif,
  pseudo: t.pseudo,
  email: t.email,
  poste: t.poste,
  /** Intérim ou alternant (lu sur le poste ou le contrat) : visible de tous, sans le détail du contrat */
  profil: profilEmploi({ poste: t.poste, contrat: { contrat: t.contrat } }),
  societe: t.societe,
  dateEntree: isoDate(t.dateEntree),
  vehiculeType: t.vehiculeType,
  vehiculeImmatriculation: t.vehiculeImmatriculation,
  heuresHebdo: Number(t.heuresHebdo),
  // Taux, coefficient de charges, prix de vente et indemnités : null sans l'habilitation « coûts »
  ...(gestionnaire && { contrat: couts ? contratDto(t) : masquer(contratDto(t), CHAMPS_COUTS_TECHNICIEN) }),
  ...(couts && { coutHoraire: coutHoraire(contratDto(t), Number(t.heuresHebdo)), venteHoraire: venteHoraire(contratDto(t), Number(t.heuresHebdo)) }),
  ...(gestionnaire && t.habilitations && { alertes: alertes(administratifDto(t), habilitationsDto(t.habilitations), aujourdhui()).length }),
})

const administratifDto = (t: Intervenant) => ({
  dateNaissance: isoDate(t.dateNaissance),
  titreSejourExpiration: isoDate(t.titreSejourExpiration),
  autorisationTravailExpiration: isoDate(t.autorisationTravailExpiration),
  visiteMedicaleDerniere: isoDate(t.visiteMedicaleDerniere),
  visiteMedicaleProchaine: isoDate(t.visiteMedicaleProchaine),
})

const habilitationsDto = (l: { libelle: string; dateExpiration: Date | null; id?: string; dateObtention?: Date | null }[]) =>
  l.map((h) => ({ id: h.id ?? '', libelle: h.libelle, dateObtention: isoDate(h.dateObtention ?? null), dateExpiration: isoDate(h.dateExpiration) }))

const nomUtilisateur = (u: Pick<Utilisateur, 'prenom' | 'nom'> | null) => (u ? `${u.prenom} ${u.nom}`.trim() : null)

const avecAuteurs = { saisiePar: { select: { prenom: true, nom: true } }, validePar: { select: { prenom: true, nom: true } } } satisfies Prisma.HeureTechnicienInclude
type HeureAvecAuteurs = Prisma.HeureTechnicienGetPayload<{ include: typeof avecAuteurs }>

const toHeureDto = (h: HeureAvecAuteurs) => ({
  id: h.id,
  intervenantId: h.intervenantId,
  date: isoDate(h.date)!,
  heures: Number(h.heures),
  nature: natureHeure.label(h.nature),
  interventionId: h.interventionId,
  chantierId: h.chantierId,
  commentaire: h.commentaire,
  saisiePar: nomUtilisateur(h.saisiePar),
  validee: h.validee,
  validePar: nomUtilisateur(h.validePar),
})

export const intervenantsRouter = Router()
intervenantsRouter.use(requireAuth)

// Référentiel et fiche : écriture réservée à la direction et aux administrateurs
const canWrite = requireRole(Role.DIRECTION, Role.ADMIN)
// Feuilles d'heures et commentaires de suivi : aussi tenus par l'encadrement de terrain
const canSuivre = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.CONDUCTEUR)
const idParams = z.object({ id: z.string().min(1) })
const date = z.iso.date().nullable()
const texte = (max: number) => z.string().trim().max(max).nullable().transform((v) => v || null)

const createSchema = z.object({
  nom: z.string().trim().min(1, 'Le nom est obligatoire').max(100),
  type: z.enum(TYPES_INTERVENANT).default('Interne'),
  specialites: z.array(z.enum(CATEGORIES)).default([]),
  telephone: texte(30).default(null),
  actif: z.boolean().default(true),
  pseudo: texte(50).default(null),
  email: z.union([z.email('Adresse e-mail invalide').max(191), z.literal('')]).nullable().transform((v) => v || null).default(null),
  poste: texte(60).default(null),
  societe: texte(100).default(null),
  dateEntree: date.default(null),
  vehiculeType: texte(100).default(null),
  vehiculeImmatriculation: texte(20).default(null),
  heuresHebdo: z.number().min(0).max(80).default(35),
  dateNaissance: date.default(null),
  titreSejourExpiration: date.default(null),
  autorisationTravailExpiration: date.default(null),
  visiteMedicaleDerniere: date.default(null),
  visiteMedicaleProchaine: date.default(null),
  contrat: texte(40).default(null),
  categorieSalarie: texte(40).default(null),
  qualification: texte(100).default(null),
  qualificationComplement: texte(200).default(null),
  nature: texte(100).default(null),
  modeTarif: z.enum(MODES_TARIF).default('Horaire'),
  tauxBrut: z.number().nonnegative().max(99_999).nullable().default(null),
  coefCharge: z.number().min(0.5).max(5).nullable().default(null),
  prixVente: z.number().nonnegative().max(99_999).nullable().default(null),
  panier: z.number().nonnegative().max(9_999).nullable().default(null),
  panierComplementaire: z.number().nonnegative().max(9_999).nullable().default(null),
  transport: z.number().nonnegative().max(9_999).nullable().default(null),
})
/** Modification : seuls les champs envoyés changent (sans les valeurs par défaut de la création) */
const updateSchema = z.object(
  Object.fromEntries(Object.entries(createSchema.shape).map(([k, sc]) => [k, (sc instanceof z.ZodDefault ? sc.unwrap() : sc).optional()])),
) as unknown as ReturnType<typeof createSchema.partial>
type Input = Partial<z.infer<typeof createSchema>>

/** Écriture sans l'habilitation « coûts » : taux, coefficient, prix de vente et indemnités envoyés sont ignorés */
const sansCoutsSiNonHabilite = (v: Input, u: Utilisateur | undefined) => (aLesCouts(u) ? v : ignorer(v, CHAMPS_COUTS_TECHNICIEN))

const toData = ({ type, dateEntree, dateNaissance, titreSejourExpiration, autorisationTravailExpiration, visiteMedicaleDerniere, visiteMedicaleProchaine, ...v }: Input) =>
  defini({
    ...v,
    type: type && typeIntervenant.key(type),
    dateEntree: toDate(dateEntree),
    dateNaissance: toDate(dateNaissance),
    titreSejourExpiration: toDate(titreSejourExpiration),
    autorisationTravailExpiration: toDate(autorisationTravailExpiration),
    visiteMedicaleDerniere: toDate(visiteMedicaleDerniere),
    visiteMedicaleProchaine: toDate(visiteMedicaleProchaine),
  })

const conflict = (err: unknown): never => {
  if (isUniqueViolation(err)) throw new ConflictError('Un technicien existe déjà avec ce nom')
  throw err
}

async function existe(id: string) {
  if (!(await prisma.intervenant.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundError('Technicien introuvable')
}

/** Refuse la suppression d'un technicien encore affecté à des interventions (on propose de le désactiver). */
async function supprimer(ids: string[]) {
  const utilises = await prisma.intervenant.findMany({ where: { id: { in: ids }, interventions: { some: {} } }, select: { nom: true } })
  if (utilises.length) {
    throw new ConflictError(`${utilises.map((t) => t.nom).join(', ')} : encore affecté à des interventions. Désactivez-le plutôt.`)
  }
  const documents = await prisma.documentTechnicien.findMany({ where: { intervenantId: { in: ids } }, select: { fichier: true } })
  const r = await prisma.intervenant.deleteMany({ where: { id: { in: ids } } })
  await effacerDocuments(documents.map((d) => d.fichier))
  return r
}

intervenantsRouter.get('/', async (_req, res) => {
  const gestionnaire = estGestionnaire(res.locals.user)
  const list = await prisma.intervenant.findMany({
    orderBy: { nom: 'asc' },
    include: gestionnaire ? { habilitations: { select: { libelle: true, dateExpiration: true } } } : undefined,
  })
  ok(res, list.map((t) => toIntervenantDto(t, gestionnaire, voitCouts(res.locals.user))))
})

/** Habilitations exigées par catégorie (E34) : lues par tous, réglées par la Direction et l'Admin (rien d'exigé par défaut) */
intervenantsRouter.get('/habilitations-exigees', async (_req, res) => {
  ok(res, await lireHabilitationsExigees())
})

intervenantsRouter.put('/habilitations-exigees', canWrite, validate({ body: habilitationsExigeesSchema }), async (_req, res) => {
  const lu = res.locals.body as z.infer<typeof habilitationsExigeesSchema>
  // Libellés vides ou en double retirés, catégories sans habilitation omises
  const categories = Object.fromEntries(
    Object.entries(lu.categories)
      .map(([c, l = []]) => [c, l.filter((x, k) => l.findIndex((y) => normaliserHabilitation(y) === normaliserHabilitation(x)) === k)] as const)
      .filter(([, l]) => l.length),
  )
  const valeur = { categories, sousTraitants: lu.sousTraitants }
  await prisma.reglage.upsert({ where: { cle: CLE_HABILITATIONS_EXIGEES }, create: { cle: CLE_HABILITATIONS_EXIGEES, valeur }, update: { valeur } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: CLE_HABILITATIONS_EXIGEES, changements: { valeur } } })
  ok(res, await lireHabilitationsExigees())
})

/**
 * Contrôle des habilitations exigées (E34) avant l'enregistrement d'une intervention ou d'un chantier :
 * personnes à qui manque une habilitation exigée par la catégorie à la date des travaux (liste vide : rien à signaler).
 */
const controleSchema = z.object({
  categorie: z.enum(CATEGORIES),
  date: z.iso.date().nullable().default(null),
  ids: z.array(z.string().min(1)).max(50).default([]),
})
intervenantsRouter.post('/controle-habilitations', validate({ body: controleSchema }), async (_req, res) => {
  const { categorie, date, ids } = res.locals.body as z.infer<typeof controleSchema>
  ok(res, { date: dateControle(date), refus: await controlerHabilitations(categorie, date, ids) })
})

const idsSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) })
intervenantsRouter.post('/supprimer', canWrite, validate({ body: idsSchema }), async (_req, res) => {
  const { count } = await supprimer((res.locals.body as z.infer<typeof idsSchema>).ids)
  ok(res, { count })
})

intervenantsRouter.post('/', canWrite, validate({ body: createSchema }), async (_req, res) => {
  const t = await prisma.intervenant.create({ data: toData(sansCoutsSiNonHabilite(res.locals.body as Input, res.locals.user)) as Prisma.IntervenantCreateInput }).catch(conflict)
  ok(res, toIntervenantDto(t, true, voitCouts(res.locals.user)), { status: 201 })
})

intervenantsRouter.patch('/:id', canWrite, validate({ params: idParams, body: updateSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  await existe(id)
  const t = await prisma.intervenant
    .update({ where: { id }, data: toData(sansCoutsSiNonHabilite(res.locals.body as Input, res.locals.user)), include: { habilitations: { select: { libelle: true, dateExpiration: true } } } })
    .catch(conflict)
  ok(res, toIntervenantDto(t, true, voitCouts(res.locals.user)))
})

intervenantsRouter.delete('/:id', canWrite, validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const { count } = await supprimer([id])
  if (!count) throw new NotFoundError('Technicien introuvable')
  ok(res, { id })
})

// ─── Fiche complète ──────────────────────────────────────────

/**
 * Fiche d'un technicien : habilitations, commentaires de suivi, feuilles d'heures et heures prévues sur ses interventions.
 * Données administratives (naissance, titre de séjour, visites médicales) et documents : direction et administrateurs seulement.
 */
intervenantsRouter.get('/:id/fiche', validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const gestionnaire = estGestionnaire(res.locals.user)
  const t = await prisma.intervenant.findUnique({
    where: { id },
    include: {
      habilitations: { orderBy: { libelle: 'asc' } },
      documents: { orderBy: { createdAt: 'desc' } },
      commentairesSuivi: { orderBy: { createdAt: 'desc' } },
      heures: { orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], include: avecAuteurs },
    },
  })
  if (!t) throw new NotFoundError('Technicien introuvable')
  // Heures prévues : interventions datées où il est technicien responsable ou dans l'équipe, partagées entre les membres
  const interventions = await prisma.intervention.findMany({
    where: { datePassage: { not: null }, heuresPrevues: { not: null }, planification: { not: 'ANNULE' }, OR: [{ technicienId: id }, { equipe: { some: { id } } }] },
    select: { id: true, numero: true, datePassage: true, heuresPrevues: true, technicienId: true, equipe: { select: { id: true } } },
  })
  const planifiees: { date: string; heures: number; interventionId: string | null; chantierId: string | null; numero: string }[] = interventions.map((i) => {
    const membres = new Set([...(i.technicienId ? [i.technicienId] : []), ...i.equipe.map((e) => e.id)])
    return { date: isoDate(i.datePassage)!, heures: Math.round((Number(i.heuresPrevues) / Math.max(1, membres.size)) * 100) / 100, interventionId: i.id, chantierId: null, numero: i.numero }
  })
  // Chantiers : heures prévues partagées entre les membres, puis réparties sur les jours ouvrés de la plage
  const chantiers = await prisma.chantier.findMany({
    where: { dateDebut: { not: null }, heuresPrevues: { not: null }, statut: { not: 'ANNULE' }, OR: [{ technicienId: id }, { equipe: { some: { id } } }] },
    select: { id: true, numero: true, dateDebut: true, dateFin: true, heuresPrevues: true, technicienId: true, equipe: { select: { id: true } } },
  })
  for (const c of chantiers) {
    const membres = new Set([...(c.technicienId ? [c.technicienId] : []), ...c.equipe.map((e) => e.id)])
    const jours: string[] = []
    const fin = c.dateFin && c.dateFin > c.dateDebut! ? c.dateFin : c.dateDebut!
    for (let d = new Date(c.dateDebut!); d <= fin && jours.length < 1000; d = new Date(d.getTime() + 86_400_000))
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) jours.push(isoDate(d)!)
    if (!jours.length) jours.push(isoDate(c.dateDebut)!)
    const parJour = Number(c.heuresPrevues) / Math.max(1, membres.size) / jours.length
    for (const j of jours) planifiees.push({ date: j, heures: Math.round(parJour * 100) / 100, interventionId: null, chantierId: c.id, numero: c.numero })
  }
  ok(res, {
    id: t.id,
    administratif: gestionnaire ? administratifDto(t) : null,
    habilitations: habilitationsDto(t.habilitations),
    documents: gestionnaire ? t.documents.map((d) => ({ id: d.id, nom: d.nom, type: d.type, taille: d.taille, ajouteLe: d.createdAt.toISOString() })) : null,
    commentaires: t.commentairesSuivi.map((c) => ({ id: c.id, theme: themeSuivi.label(c.theme), texte: c.texte, auteurId: c.auteurId, auteur: c.auteurNom, createdAt: c.createdAt.toISOString() })),
    heures: t.heures.map(toHeureDto),
    planifiees,
    terrain: gestionnaire ? accesTerrainDto(t) : null,
  })
})

// ─── Accès à l'appli terrain (identifiant + code PIN) ────────

const accesTerrainDto = (t: Intervenant) => ({
  identifiant: t.identifiantTerrain,
  actif: !!t.pinTerrain && !!t.identifiantTerrain,
  derniereConnexion: t.derniereConnexionTerrain?.toISOString() ?? null,
  bloqueJusqua: t.pinBloqueJusqua && t.pinBloqueJusqua > new Date() ? t.pinBloqueJusqua.toISOString() : null,
})

/** Identifiant proposé : pseudo ou nom, en minuscules sans accents (« adama.g ») */
export const identifiantPropose = (t: Pick<Intervenant, 'nom' | 'pseudo'>) =>
  (t.pseudo || t.nom)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 30) || 'technicien'

const accesTerrainSchema = z.object({
  identifiant: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9.-]{1,38}[a-z0-9]$/, '3 à 40 caractères : lettres, chiffres, point ou tiret')
    .optional(),
})

/**
 * Donne (ou renouvelle) l'accès à l'appli terrain : nouveau code PIN à 6 chiffres, affiché une seule fois.
 * Les téléphones déjà connectés avec l'ancien code sont déconnectés.
 */
intervenantsRouter.post('/:id/acces-terrain', canWrite, validate({ params: idParams, body: accesTerrainSchema }), async (_req, res) => {
  const t = await prisma.intervenant.findUnique({ where: { id: res.locals.params.id } })
  if (!t) throw new NotFoundError('Technicien introuvable')
  if (!t.actif) throw new ConflictError('Le technicien est inactif : réactivez-le d’abord')
  const { identifiant: demande } = res.locals.body as z.infer<typeof accesTerrainSchema>
  let identifiant = demande ?? t.identifiantTerrain ?? identifiantPropose(t)
  if (!demande && !t.identifiantTerrain) {
    // Identifiant libre : « adama.g », sinon « adama.g2 », « adama.g3 »…
    for (let n = 2; await prisma.intervenant.findFirst({ where: { identifiantTerrain: identifiant, id: { not: t.id } } }); n++) identifiant = `${identifiantPropose(t)}${n}`
  }
  const pin = Array.from({ length: LONGUEUR_PIN }, () => randomInt(10)).join('')
  try {
    const maj = await prisma.intervenant.update({
      where: { id: t.id },
      data: { identifiantTerrain: identifiant, pinTerrain: await hashPassword(pin), sessionTerrainVersion: { increment: 1 }, essaisPinTerrain: 0, pinBloqueJusqua: null },
    })
    await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'Intervenant', entiteId: t.id, changements: { accesTerrain: 'nouveau code', identifiant } } })
    ok(res, { ...accesTerrainDto(maj), pin })
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError(`L’identifiant « ${identifiant} » est déjà pris`)
    throw err
  }
})

/** Coupe l'accès à l'appli terrain : le téléphone est déconnecté à sa prochaine requête */
intervenantsRouter.delete('/:id/acces-terrain', canWrite, validate({ params: idParams }), async (_req, res) => {
  const t = await prisma.intervenant.findUnique({ where: { id: res.locals.params.id } })
  if (!t) throw new NotFoundError('Technicien introuvable')
  const maj = await prisma.intervenant.update({ where: { id: t.id }, data: { pinTerrain: null, sessionTerrainVersion: { increment: 1 } } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'Intervenant', entiteId: t.id, changements: { accesTerrain: 'coupé' } } })
  ok(res, accesTerrainDto(maj))
})

// ─── Habilitations ───────────────────────────────────────────

const habilitationSchema = z.object({
  libelle: z.string().trim().min(1, 'Le libellé est obligatoire').max(150),
  dateObtention: date.default(null),
  dateExpiration: date.default(null),
})
const habilitationParams = z.object({ id: z.string().min(1), habId: z.string().min(1) })

intervenantsRouter.post('/:id/habilitations', canWrite, validate({ params: idParams, body: habilitationSchema }), async (_req, res) => {
  const intervenantId = res.locals.params.id as string
  await existe(intervenantId)
  const b = res.locals.body as z.infer<typeof habilitationSchema>
  const h = await prisma.habilitationTechnicien.create({ data: { intervenantId, libelle: b.libelle, dateObtention: toDate(b.dateObtention), dateExpiration: toDate(b.dateExpiration) } })
  ok(res, habilitationsDto([h])[0], { status: 201 })
})

intervenantsRouter.patch('/:id/habilitations/:habId', canWrite, validate({ params: habilitationParams, body: partielSansDefauts(habilitationSchema) }), async (_req, res) => {
  const { id, habId } = res.locals.params as z.infer<typeof habilitationParams>
  const b = res.locals.body as Partial<z.infer<typeof habilitationSchema>>
  const { count } = await prisma.habilitationTechnicien.updateMany({
    where: { id: habId, intervenantId: id },
    data: defini({ libelle: b.libelle, dateObtention: toDate(b.dateObtention), dateExpiration: toDate(b.dateExpiration) }),
  })
  if (!count) throw new NotFoundError('Habilitation introuvable')
  ok(res, habilitationsDto([await prisma.habilitationTechnicien.findUniqueOrThrow({ where: { id: habId } })])[0])
})

intervenantsRouter.delete('/:id/habilitations/:habId', canWrite, validate({ params: habilitationParams }), async (_req, res) => {
  const { id, habId } = res.locals.params as z.infer<typeof habilitationParams>
  const { count } = await prisma.habilitationTechnicien.deleteMany({ where: { id: habId, intervenantId: id } })
  if (!count) throw new NotFoundError('Habilitation introuvable')
  ok(res, { id: habId })
})

// ─── Documents ───────────────────────────────────────────────

const documentParams = z.object({ id: z.string().min(1), docId: z.string().min(1) })

intervenantsRouter.post('/:id/documents', canWrite, validate({ params: idParams }), corpsPiece, async (req, res) => {
  const intervenantId = res.locals.params.id as string
  const t = await prisma.intervenant.findUnique({ where: { id: intervenantId }, select: { _count: { select: { documents: true } } } })
  if (!t) throw new NotFoundError('Technicien introuvable')
  if (t._count.documents >= DOCUMENTS_MAX_PAR_TECHNICIEN) throw new ConflictError(`${DOCUMENTS_MAX_PAR_TECHNICIEN} documents au plus par technicien`)
  const { nom, type, ext } = lireNom(req.get('X-Nom-Fichier'))
  const contenu = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  if (contenu.length === 0) throw new ValidationError(null, `« ${nom} » est vide`)
  const fichier = await ecrireDocument(contenu, ext)
  const d = await prisma.documentTechnicien.create({ data: { intervenantId, nom, type, taille: contenu.length, fichier } }).catch(async (err) => {
    await effacerDocuments([fichier])
    throw err
  })
  ok(res, { id: d.id, nom: d.nom, type: d.type, taille: d.taille, ajouteLe: d.createdAt.toISOString() }, { status: 201 })
})

/** PDF et images s'ouvrent dans le navigateur ; les autres fichiers sont téléchargés */
intervenantsRouter.get('/:id/documents/:docId', canWrite, validate({ params: documentParams }), async (_req, res) => {
  const { id, docId } = res.locals.params as z.infer<typeof documentParams>
  const d = await prisma.documentTechnicien.findFirst({ where: { id: docId, intervenantId: id } })
  if (!d) throw new NotFoundError('Document introuvable')
  const affichable = TYPES_AFFICHABLES.has(d.type)
  if (d.type === 'application/pdf') res.removeHeader('Content-Security-Policy')
  else res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
  res.setHeader('Content-Type', affichable ? d.type : 'application/octet-stream')
  res.setHeader('Content-Disposition', `${affichable ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(d.nom)}`)
  res.setHeader('Cache-Control', 'private, no-store')
  res.sendFile(path.join(dossierDocuments(), path.basename(d.fichier)))
})

intervenantsRouter.delete('/:id/documents/:docId', canWrite, validate({ params: documentParams }), async (_req, res) => {
  const { id, docId } = res.locals.params as z.infer<typeof documentParams>
  const d = await prisma.documentTechnicien.findFirst({ where: { id: docId, intervenantId: id } })
  if (!d) throw new NotFoundError('Document introuvable')
  await prisma.documentTechnicien.delete({ where: { id: d.id } })
  await effacerDocuments([d.fichier])
  ok(res, { id: docId })
})

// ─── Commentaires de suivi ───────────────────────────────────

const commentaireSchema = z.object({
  theme: z.enum(THEMES_SUIVI),
  texte: z.string().trim().min(1, 'Le commentaire est vide').max(5000),
})
const commentaireParams = z.object({ id: z.string().min(1), comId: z.string().min(1) })

intervenantsRouter.post('/:id/commentaires', canSuivre, validate({ params: idParams, body: commentaireSchema }), async (_req, res) => {
  const intervenantId = res.locals.params.id as string
  await existe(intervenantId)
  const { theme, texte: t } = res.locals.body as z.infer<typeof commentaireSchema>
  const u = res.locals.user!
  const c = await prisma.commentaireTechnicien.create({ data: { intervenantId, theme: themeSuivi.key(theme), texte: t, auteurId: u.id, auteurNom: nomUtilisateur(u)! } })
  ok(res, { id: c.id, theme, texte: c.texte, auteurId: c.auteurId, auteur: c.auteurNom, createdAt: c.createdAt.toISOString() }, { status: 201 })
})

// L'auteur peut retirer son commentaire ; sinon direction et administrateurs
intervenantsRouter.delete('/:id/commentaires/:comId', canSuivre, validate({ params: commentaireParams }), async (_req, res) => {
  const { id, comId } = res.locals.params as z.infer<typeof commentaireParams>
  const c = await prisma.commentaireTechnicien.findFirst({ where: { id: comId, intervenantId: id } })
  if (!c) throw new NotFoundError('Commentaire introuvable')
  if (c.auteurId !== res.locals.user!.id && !estGestionnaire(res.locals.user)) throw new ForbiddenError('Seul l’auteur peut retirer ce commentaire')
  await prisma.commentaireTechnicien.delete({ where: { id: c.id } })
  ok(res, { id: comId })
})

// ─── Feuilles d'heures ───────────────────────────────────────

const heureSchema = z.object({
  date: z.iso.date(),
  heures: z.number().positive('Nombre d’heures invalide').max(24),
  nature: z.enum(NATURES_HEURE),
  interventionId: z.string().min(1).nullable().default(null),
  chantierId: z.string().min(1).nullable().default(null),
  commentaire: texte(300).default(null),
})
const heureParams = z.object({ heureId: z.string().min(1) })

/** Pas plus de 24 h saisies sur une journée pour un technicien */
async function verifierJournee(intervenantId: string, jour: string, heures: number, sauf?: string) {
  const deja = await prisma.heureTechnicien.aggregate({ where: { intervenantId, date: toDate(jour)!, ...(sauf && { id: { not: sauf } }) }, _sum: { heures: true } })
  if (Number(deja._sum.heures ?? 0) + heures > 24) throw new ValidationError({ body: { fieldErrors: { heures: ['Plus de 24 h sur cette journée'] } } })
}

const erreurLien = (err: unknown): never => {
  if (err && typeof err === 'object' && 'code' in err && err.code === 'P2003') throw new ValidationError(null, 'Intervention ou chantier introuvable')
  throw err
}

intervenantsRouter.post('/:id/heures', canSuivre, validate({ params: idParams, body: heureSchema }), async (_req, res) => {
  const intervenantId = res.locals.params.id as string
  await existe(intervenantId)
  const b = res.locals.body as z.infer<typeof heureSchema>
  await verifierJournee(intervenantId, b.date, b.heures)
  const h = await prisma.heureTechnicien
    .create({ data: { ...b, intervenantId, date: toDate(b.date)!, nature: natureHeure.key(b.nature), saisieParId: res.locals.user!.id }, include: avecAuteurs })
    .catch(erreurLien)
  ok(res, toHeureDto(h), { status: 201 })
})

/** Une ligne validée n'est plus modifiable : la direction doit d'abord retirer la validation. */
async function ligneModifiable(heureId: string) {
  const h = await prisma.heureTechnicien.findUnique({ where: { id: heureId } })
  if (!h) throw new NotFoundError('Ligne d’heures introuvable')
  if (h.validee) throw new ConflictError('Ligne déjà validée : retirez d’abord la validation')
  return h
}

intervenantsRouter.patch('/heures/:heureId', canSuivre, validate({ params: heureParams, body: partielSansDefauts(heureSchema) }), async (_req, res) => {
  const heureId = res.locals.params.heureId as string
  const avant = await ligneModifiable(heureId)
  const b = res.locals.body as Partial<z.infer<typeof heureSchema>>
  if (b.date !== undefined || b.heures !== undefined) await verifierJournee(avant.intervenantId, b.date ?? isoDate(avant.date)!, b.heures ?? Number(avant.heures), heureId)
  const h = await prisma.heureTechnicien
    .update({ where: { id: heureId }, data: defini({ ...b, date: toDate(b.date) ?? undefined, nature: b.nature && natureHeure.key(b.nature) }) as Prisma.HeureTechnicienUncheckedUpdateInput, include: avecAuteurs })
    .catch(erreurLien)
  ok(res, toHeureDto(h))
})

intervenantsRouter.delete('/heures/:heureId', canSuivre, validate({ params: heureParams }), async (_req, res) => {
  const heureId = res.locals.params.heureId as string
  await ligneModifiable(heureId)
  await prisma.heureTechnicien.delete({ where: { id: heureId } })
  ok(res, { id: heureId })
})

/** Validation (ou retrait de la validation) de lignes d'heures : seules les lignes validées alimentent le compteur */
const validationSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(1000), validee: z.boolean() })
intervenantsRouter.post('/heures/validation', canWrite, validate({ body: validationSchema }), async (_req, res) => {
  const { ids, validee } = res.locals.body as z.infer<typeof validationSchema>
  await prisma.heureTechnicien.updateMany({
    where: { id: { in: ids } },
    data: validee ? { validee: true, valideParId: res.locals.user!.id, valideLe: new Date() } : { validee: false, valideParId: null, valideLe: null },
  })
  const lignes = await prisma.heureTechnicien.findMany({ where: { id: { in: ids } }, include: avecAuteurs })
  ok(res, lignes.map(toHeureDto))
})
