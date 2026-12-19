import { dansPerimetre } from '../../lib/perimetre.ts'
import { avecCorrespondance, contexteImport } from '../../lib/correspondance.ts'
import { CATEGORIES, STATUTS_CHANTIER, TYPES_CHANTIER } from '@gd/shared/types'
import { POSTES_SAISIS, prevuDepuisBudget, syntheseBudget, type BudgetChantier } from '@gd/shared/budget'
import express, { Router } from 'express'
import path from 'node:path'
import { z } from 'zod'
import type { Observation, PhotoObservation, Prisma, Utilisateur } from '../../generated/prisma/client.ts'
import { ValidationIntervention } from '../../generated/prisma/client.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { defini, erreurEcriture, montant } from '../../lib/crud.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { categorie, Role, statutChantier, typeChantier, validationIntervention } from '../../lib/labels.ts'
import { isForeignKeyViolation } from '../../lib/prisma-errors.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole, requireDroit } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { effacerPieces } from '../interventions/pieces.ts'
import { dossierPhotos, ecrirePhoto, effacerPhotos, PHOTOS_MAX_PAR_OBSERVATION, TAILLE_MAX_PHOTO, typeImage } from './photos.ts'
import { siteDto, siteSchema } from '../../lib/site.ts'
import { heure, verifierPlage } from '../devis/schema.ts'
import { parPaquets, nouveauxSeulement } from '../../lib/import-referentiel.ts'
import { typeDepuisFamille } from '../clients/routes.ts'
import { avecEquipe, changeValidation, demanderValidation, devisValide, informerDecision, VALIDEURS, validationCreation, valideChantier, verifierValideur, type ChantierAvecEquipe } from './validation.ts'
import { ADRESSE_A_COMPLETER, CLIENT_A_COMPLETER, cle as cleImport, lireChantiers } from './import.ts'
import { resolveurPersonnes } from '../../lib/correspondances.ts'
import { aControler, verifierHabilitationsExigees } from '../intervenants/habilitations-exigees.ts'
import { CHAMPS_MARGES_CHANTIER, ignorer, masquer, voitMarges } from '../../lib/confidentiel.ts'

const nombre = (d: Prisma.Decimal | null) => (d === null ? null : Number(d))

export const toChantierDto = (c: ChantierAvecEquipe) => ({
  id: c.id,
  numero: c.numero,
  immeubleId: c.immeubleId,
  type: typeChantier.label(c.type),
  designation: c.designation,
  devisNumeros: c.devisNumeros as string[],
  adresse: c.adresse,
  ...siteDto(c),
  clientId: c.clientId,
  categorie: categorie.label(c.categorie),
  equipes: c.equipes,
  statut: statutChantier.label(c.statut),
  chargeAffairesId: c.chargeAffairesId,
  conducteurId: c.conducteurId,
  dateDebut: isoDate(c.dateDebut),
  dateFin: isoDate(c.dateFin),
  heureDebut: c.heureDebut,
  heureFin: c.heureFin,
  montantMarcheHT: montant(c.montantMarcheHT),
  budgetSousTraitance: montant(c.budgetSousTraitance),
  deboursePrevu: montant(c.deboursePrevu),
  debourseReel: montant(c.debourseReel),
  budget: (c.budget ?? null) as BudgetChantier | null,
  technicienId: c.technicienId,
  equipeIds: (c.equipe ?? []).map((e) => e.id),
  heuresPrevues: nombre(c.heuresPrevues),
  budgetAlloue: nombre(c.budgetAlloue),
  validation: validationIntervention.label(c.validation),
  validationMotif: c.validationMotif,
  valideParId: c.valideParId,
  valideLe: c.valideLe?.toISOString() ?? null,
  valideurDemandeId: c.valideurDemandeId,
})

/**
 * Chantier tel que la personne peut le voir : sans l'habilitation « marges », déboursés, grille budgétaire et budget
 * alloué valent null (exigence E51).
 */
export const chantierDtoPour = (u: Utilisateur | undefined) => {
  const marges = voitMarges(u)
  return (c: ChantierAvecEquipe) => (marges ? toChantierDto(c) : masquer(toChantierDto(c), CHAMPS_MARGES_CHANTIER))
}

/** Écriture sans l'habilitation « marges » : déboursés, grille et budget alloué envoyés sont ignorés */
export const sansMargesSiNonHabilite = <T extends object>(v: T, u: Utilisateur | undefined) => (voitMarges(u) ? v : ignorer(v, CHAMPS_MARGES_CHANTIER))

export const nomAuteur = (u: Pick<Utilisateur, 'prenom' | 'nom'> | null) => (u ? `${u.prenom} ${u.nom}`.trim() : 'Utilisateur supprimé')

const avecAuteurEtPhotos = { auteur: true, photos: { orderBy: { createdAt: 'asc' } } } satisfies Prisma.ObservationInclude

const toObservationDto = (o: Observation & { auteur: Utilisateur | null; photos: PhotoObservation[] }) => ({
  id: o.id,
  chantierId: o.chantierId,
  date: isoDate(o.date)!,
  auteur: nomAuteur(o.auteur),
  texte: o.texte,
  photos: o.photos.map((p) => ({ id: p.id })),
})

export const chantiersRouter = Router()
chantiersRouter.use(requireAuth)

const canWrite = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES)
// Import du fichier de l'ancien logiciel : l'ADCI importe aussi devis, interventions et factures
const canImport = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.ADCI)
// Le journal est aussi tenu par les conducteurs de travaux
const canWriteJournal = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.CONDUCTEUR)
// Suppression définitive : habilitation « suppression » (Direction et Admin par défaut)
const canDelete = requireDroit('suppression')
const idParams = z.object({ id: z.string().min(1) })
const date = z.iso.date().nullable()
const euros = z.number().nonnegative().max(9_999_999_999).nullable()
/** Une colonne de la grille budgétaire : correctifs et retenues peuvent être négatifs */
const valeursBudget = z.partialRecord(z.enum(POSTES_SAISIS), z.number().min(-9_999_999_999).max(9_999_999_999))
const budgetSchema = z.object({
  avancement: z.number().min(0).max(1).nullable().default(null),
  etude: valeursBudget.default({}),
  avenants: valeursBudget.default({}),
  engagement: valeursBudget.default({}),
  realise: z.record(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois AAAA-MM attendu'), valeursBudget).default({}),
})

export const chantierSchema = z.object({
  numero: z.string().trim().min(1, 'Le numéro est obligatoire').max(50),
  type: z.enum(TYPES_CHANTIER).default('Gros chantier'),
  designation: z.string().trim().max(500).nullable().default(null),
  devisNumeros: z.array(z.string().trim().min(1).max(50)).max(50).default([]),
  adresse: z.string().trim().min(1, 'L’adresse est obligatoire').max(500),
  ...siteSchema,
  clientId: z.string().min(1, 'Le client est obligatoire'),
  categorie: z.enum(CATEGORIES),
  equipes: z.string().trim().max(500).default(''),
  statut: z.enum(STATUTS_CHANTIER).default('À venir'),
  chargeAffairesId: z.string().min(1).nullable().default(null),
  conducteurId: z.string().min(1).nullable().default(null),
  dateDebut: date.default(null),
  dateFin: date.default(null),
  /** Horaires de travail, facultatifs (les mêmes chaque jour) */
  heureDebut: heure.default(null),
  heureFin: heure.default(null),
  montantMarcheHT: euros.default(null),
  budgetSousTraitance: euros.default(null),
  deboursePrevu: euros.default(null),
  debourseReel: euros.default(null),
  technicienId: z.string().min(1).nullable().default(null),
  equipeIds: z.array(z.string().min(1)).max(30).default([]),
  heuresPrevues: z.number().nonnegative().max(999_999).nullable().default(null),
  budgetAlloue: euros.default(null),
  /** Personne choisie pour valider (Direction ou Admin) ; null : toute la Direction et l'Admin */
  valideurDemandeId: z.string().min(1).nullable().default(null),
  /** Grille budgétaire : quand elle est envoyée, marché et déboursés en sont tirés */
  budget: budgetSchema.optional(),
})
export type ChantierInput = z.infer<typeof chantierSchema>
type Input = ChantierInput

/** Plage : la fin ne peut pas précéder le début */
const plageValide = (v: { dateDebut?: string | null; dateFin?: string | null }) => !v.dateDebut || !v.dateFin || v.dateFin >= v.dateDebut
const erreurPlage = { message: 'La date de fin précède la date de début', path: ['dateFin'] }
const creationSchema = chantierSchema
  .extend({
    devisId: z.string().min(1).nullable().default(null),
    /** Chantier créé depuis des factures ou des contrats importés sans chantier : ils lui sont rattachés */
    factureIds: z.array(z.string().min(1)).max(500).default([]),
    contratIds: z.array(z.string().min(1)).max(500).default([]),
  })
  .refine(plageValide, erreurPlage)

/**
 * Factures et contrats importés en attente de ce chantier : ceux qui citent son numéro, et ceux d'où il a été créé.
 * Les factures SAV (« SAV26 »…) ne sont rattachées que si on les désigne : leur code regroupe plusieurs chantiers.
 */
export async function rattacherEnAttente(
  chantier: { id: string; numero: string; clientId: string },
  { factureIds = [], contratIds = [] }: { factureIds?: string[]; contratIds?: string[] } = {},
) {
  const parCode = /^CHT/i.test(chantier.numero) ? [{ chantierCode: chantier.numero.toUpperCase() }] : []
  const ou = (ids: string[]) => [...parCode, ...(ids.length ? [{ id: { in: ids } }] : [])]
  if (parCode.length || factureIds.length) {
    // Le client de la facture n'est pas remplacé : sans client saisi, elle affiche celui du chantier
    await prisma.facture.updateMany({ where: { chantierId: null, OR: ou(factureIds) }, data: { chantierId: chantier.id } })
  }
  if (parCode.length || contratIds.length) await prisma.contrat.updateMany({ where: { chantierId: null, OR: ou(contratIds) }, data: { chantierId: chantier.id } })
}

/** Modification : seuls les champs envoyés changent (sans les valeurs par défaut de la création, qui videraient l'équipe) */
const modificationSchema = z
  .object(Object.fromEntries(Object.entries(chantierSchema.shape).map(([k, sc]) => [k, (sc instanceof z.ZodDefault ? sc.unwrap() : sc).optional()])))
  .refine(plageValide, erreurPlage) as unknown as ReturnType<typeof chantierSchema.partial>

export const toChantierData = (v: Partial<Input>, creation = false) => {
  const { equipeIds, ...reste } = v
  // Le chef d'équipe n'est pas répété dans l'équipe
  const equipe = equipeIds === undefined ? undefined : [...new Set(equipeIds)].filter((id) => id !== v.technicienId).map((id) => ({ id }))
  return defini({
    ...reste,
    ...(v.budget && syntheseBudget(v.budget)),
    type: v.type && typeChantier.key(v.type),
    categorie: v.categorie && categorie.key(v.categorie),
    statut: v.statut && statutChantier.key(v.statut),
    dateDebut: toDate(v.dateDebut),
    dateFin: toDate(v.dateFin),
    // Sans date de début, pas d'horaires
    ...(v.dateDebut === null && { heureDebut: null, heureFin: null }),
    equipe: equipe && (creation ? { connect: equipe } : { set: equipe }),
  }) satisfies Prisma.ChantierUncheckedUpdateInput
}

/**
 * Budget alloué et heures prévues suivent la grille (étude + avenants) quand elle les prévoit : la saisie manuelle
 * est alors remplacée. Appliqué avant la détection des changements, un avenant relance donc la validation.
 */
function lierAuBudget(v: Partial<Input>, grilleEnregistree: unknown = null) {
  const grille = v.budget ?? (grilleEnregistree as BudgetChantier | null)
  if (!grille) return
  const p = prevuDepuisBudget(grille)
  if (p.budgetAlloue !== null) v.budgetAlloue = p.budgetAlloue
  if (p.heuresPrevues !== null) v.heuresPrevues = p.heuresPrevues
}

export const mapChantierError = erreurEcriture('Ce numéro de chantier existe déjà', 'clientId', 'Client, chargé d’affaires ou technicien introuvable')

/** Supprime des chantiers (et leur journal, photos comprises) ; refusé tant qu'il reste des factures. */
async function supprimer(ids: string[]) {
  const photos = await prisma.photoObservation.findMany({ where: { observation: { chantierId: { in: ids } } }, select: { fichier: true } })
  const pieces = await prisma.piecePreparation.findMany({ where: { preparation: { chantierId: { in: ids } } }, select: { fichier: true } })
  const resultat = await prisma.chantier.deleteMany({ where: { id: { in: ids } } }).catch((err) => {
    if (isForeignKeyViolation(err)) throw new ConflictError('Ce chantier a encore des factures ou des contrats : supprimez-les ou rattachez-les ailleurs d’abord')
    throw err
  })
  await effacerPhotos(photos.map((p) => p.fichier))
  await effacerPieces(pieces.map((p) => p.fichier))
  return resultat
}

chantiersRouter.get('/', async (_req, res) => {
  const list = await prisma.chantier.findMany({ where: dansPerimetre(res.locals.user, 'chantiers'), orderBy: { numero: 'desc' }, include: avecEquipe })
  ok(res, list.map(chantierDtoPour(res.locals.user)))
})

/**
 * Import de la bibliothèque chantiers de l'ancien logiciel (.xlsx, fichier brut dans le corps).
 * ?simulation=1 : renvoie ce qui serait fait, sans rien écrire.
 */
chantiersRouter.post('/import', canImport, express.raw({ type: () => true, limit: '15mb' }), avecCorrespondance('chantiers'), async (req, res) => {
  const simulation = req.query.simulation === '1'
  const nouveaux = nouveauxSeulement(req)
  const { lignes, erreurs, colonnes } = lireChantiers(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), new Date(), contexteImport(res).correspondance)
  contexteImport(res).colonnes = colonnes
  const [existants, clients] = await Promise.all([
    prisma.chantier.findMany({ select: { id: true, numero: true, designation: true, adresse: true, chargeAffairesId: true, conducteurId: true, dateDebut: true, dateFin: true, montantMarcheHT: true, budget: true } }),
    prisma.client.findMany({ select: { id: true, nom: true } }),
  ])
  const parNumero = new Map(existants.map((c) => [c.numero.toUpperCase(), c]))
  const clientParCle = new Map(clients.map((c) => [cleImport(c.nom), c]))
  const nomClient = (l: (typeof lignes)[number]) => l.client ?? CLIENT_A_COMPLETER

  // Clients à créer (premier nom rencontré gardé tel quel)
  const nouveauxClients = new Map<string, string>()
  for (const l of lignes) {
    const nom = nomClient(l)
    if (!parNumero.has(l.numero) && !clientParCle.has(cleImport(nom)) && !nouveauxClients.has(cleImport(nom))) nouveauxClients.set(cleImport(nom), nom)
  }

  // Noms de personnes non retrouvés parmi les utilisateurs
  const { personne, inconnus, enregistrer } = await resolveurPersonnes()

  const creations: (Prisma.ChantierCreateManyInput & { ligne: number; nomClient: string })[] = []
  const misesAJour: { id: string; data: Prisma.ChantierUncheckedUpdateInput }[] = []
  let inchanges = 0
  const memeJour = (a: Date | null, b: Date | null) => a?.getTime() === b?.getTime()
  for (const l of lignes) {
    const chargeAffairesId = personne(l.chargeAffaires)
    const conducteurId = personne(l.conducteur)
    const existant = parNumero.get(l.numero)
    if (existant) {
      const data: Prisma.ChantierUncheckedUpdateInput = {}
      if (l.designation && l.designation !== existant.designation) data.designation = l.designation
      if (l.adresse && l.adresse !== existant.adresse) Object.assign(data, defini({ adresse: l.adresse, codePostal: l.codePostal ?? undefined, ville: l.ville ?? undefined }))
      if (chargeAffairesId && chargeAffairesId !== existant.chargeAffairesId) data.chargeAffairesId = chargeAffairesId
      if (conducteurId && conducteurId !== existant.conducteurId) data.conducteurId = conducteurId
      if (l.dateDebut && !memeJour(l.dateDebut, existant.dateDebut)) data.dateDebut = l.dateDebut
      if (l.dateFin && !memeJour(l.dateFin, existant.dateFin)) data.dateFin = l.dateFin
      // Le montant du marché vient de la grille budgétaire quand elle existe
      if (l.montantMarcheHT !== null && !existant.budget && l.montantMarcheHT !== existant.montantMarcheHT?.toNumber()) data.montantMarcheHT = l.montantMarcheHT
      if (Object.keys(data).length && !nouveaux) misesAJour.push({ id: existant.id, data })
      else inchanges++
      continue
    }
    creations.push({
      ligne: l.ligne,
      nomClient: nomClient(l),
      numero: l.numero,
      // Ancien logiciel : CHTP… = petit chantier ; chantiers déjà en cours, donc considérés comme validés
      type: l.numero.startsWith('CHTP') ? 'PETIT' : 'GROS',
      validation: ValidationIntervention.VALIDEE,
      designation: l.designation,
      devisNumeros: [],
      adresse: l.adresse ?? ADRESSE_A_COMPLETER,
      codePostal: l.codePostal,
      ville: l.ville,
      clientId: '',
      categorie: l.categorie,
      equipes: '',
      statut: l.statut,
      chargeAffairesId,
      conducteurId,
      dateDebut: l.dateDebut,
      dateFin: l.dateFin,
      montantMarcheHT: l.montantMarcheHT,
    })
  }

  if (!simulation) {
    await enregistrer()
    if (nouveauxClients.size) {
      await prisma.client.createMany({ data: [...nouveauxClients.values()].map((nom) => ({ nom, type: typeDepuisFamille(null) })), skipDuplicates: true })
      for (const c of await prisma.client.findMany({ where: { nom: { in: [...nouveauxClients.values()] } }, select: { id: true, nom: true } }))
        clientParCle.set(cleImport(c.nom), c)
    }
    await parPaquets(creations, 200, (paquet) =>
      prisma.chantier.createMany({
        data: paquet.map(({ ligne: _ligne, nomClient: n, ...c }) => ({ ...c, clientId: clientParCle.get(cleImport(n))!.id })),
      }),
    ).catch(mapChantierError)
    await parPaquets(misesAJour, 100, (paquet) => prisma.$transaction(paquet.map((m) => prisma.chantier.update({ where: { id: m.id }, data: m.data }))))
    // Factures et contrats importés qui attendaient ces chantiers
    if (creations.length)
      for (const c of await prisma.chantier.findMany({ where: { numero: { in: creations.map((c) => c.numero) } }, select: { id: true, numero: true, clientId: true } }))
        await rattacherEnAttente(c)
  }

  const sansAdresse = creations.filter((c) => c.adresse === ADRESSE_A_COMPLETER).length
  const sansClient = creations.filter((c) => c.nomClient === CLIENT_A_COMPLETER).length
  const notes = [
    nouveauxClients.size && `${nouveauxClients.size} client(s) absent(s) de la base ${simulation ? 'seront créés' : 'ont été créés'} : ${[...nouveauxClients.values()].slice(0, 15).join(', ')}${nouveauxClients.size > 15 ? '…' : ''}`,
    sansClient && `${sansClient} chantier(s) sans client rattaché(s) au client « ${CLIENT_A_COMPLETER} »`,
    sansAdresse && `${sansAdresse} chantier(s) sans adresse : « ${ADRESSE_A_COMPLETER} »`,
    inconnus.size && `Personnes non retrouvées parmi les utilisateurs (laissées vides) : ${[...inconnus].join(', ')}`,
    creations.length && 'Catégorie et statut déduits de la désignation et des dates : à vérifier sur chaque fiche.',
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
    apercu: creations.slice(0, 8).map((c) => ({
      ligne: c.ligne,
      code: c.numero,
      nom: c.designation ?? '—',
      famille: categorie.label(c.categorie),
      ville: c.nomClient,
    })),
  })
})

const idsSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) })
chantiersRouter.post('/supprimer', canDelete, validate({ body: idsSchema }), async (_req, res) => {
  const { count } = await supprimer((res.locals.body as z.infer<typeof idsSchema>).ids)
  ok(res, { count })
})

/**
 * Création. `devisId` : chantier ouvert depuis un devis, qui doit être validé (en interne ou accepté par le client).
 * Équipe, heures, budget et plage : validés d'office si la Direction ou l'Admin crée le chantier, sinon à valider.
 */
chantiersRouter.post('/', canWrite, validate({ body: creationSchema }), async (_req, res) => {
  const user = res.locals.user!
  const { devisId, factureIds, contratIds, ...v } = res.locals.body as Input & { devisId: string | null; factureIds: string[]; contratIds: string[] }
  verifierPlage(v)
  if (devisId) {
    const numero = await devisValide(devisId)
    if (!v.devisNumeros.includes(numero)) v.devisNumeros = [numero, ...v.devisNumeros]
  }
  sansMargesSiNonHabilite(v, user)
  await verifierValideur(v.valideurDemandeId)
  // Habilitation exigée par la catégorie expirée à la fin du chantier : affectation refusée (E34)
  await verifierHabilitationsExigees({
    categorie: v.categorie,
    date: v.dateFin ?? v.dateDebut,
    ids: [...(v.technicienId ? [v.technicienId] : []), ...(v.equipeIds ?? [])],
    technicienId: v.technicienId,
  })
  lierAuBudget(v)
  const data = { ...toChantierData(v, true), ...validationCreation(user, v.valideurDemandeId) } as Prisma.ChantierUncheckedCreateInput
  const c = await prisma.chantier.create({ data, include: avecEquipe }).catch(mapChantierError)
  await rattacherEnAttente(c, { factureIds, contratIds })
  if (c.validation === ValidationIntervention.A_VALIDER) await demanderValidation(c, user, false)
  ok(res, chantierDtoPour(user)(c), { status: 201 })
})

chantiersRouter.patch('/:id', canWrite, validate({ params: idParams, body: modificationSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const user = res.locals.user!
  const v = sansMargesSiNonHabilite(res.locals.body as Partial<Input>, user)
  const avant = await prisma.chantier.findUnique({ where: { id }, include: avecEquipe })
  if (!avant) throw new NotFoundError('Chantier introuvable')
  // Marché tiré de la grille budgétaire, invisible sans l'habilitation « marges » : il reste celui de la grille
  if (avant.budget && !voitMarges(user)) delete v.montantMarcheHT
  // Plage complète après modification (un seul des deux champs peut être envoyé)
  const debut = v.dateDebut !== undefined ? v.dateDebut : isoDate(avant.dateDebut)
  const fin = v.dateFin !== undefined ? v.dateFin : isoDate(avant.dateFin)
  if (debut && fin && fin < debut) throw new ValidationError({ body: { fieldErrors: { dateFin: ['La date de fin précède la date de début'] } } })
  verifierPlage({ heureDebut: v.heureDebut === undefined ? avant.heureDebut : v.heureDebut, heureFin: v.heureFin === undefined ? avant.heureFin : v.heureFin })
  await verifierValideur(v.valideurDemandeId)
  // Habilitation exigée expirée pour une personne qui arrive sur le chantier (ou toute l'équipe si catégorie ou dates changent) : refus (E34)
  const membres = (technicien: string | null, equipe: string[]) => [...new Set([...(technicien ? [technicien] : []), ...equipe])]
  const equipeAvant = (avant.equipe ?? []).map((e) => e.id)
  const avantH = { ids: membres(avant.technicienId, equipeAvant), categorie: categorie.label(avant.categorie), date: isoDate(avant.dateFin) ?? isoDate(avant.dateDebut) }
  const technicienApres = v.technicienId !== undefined ? v.technicienId : avant.technicienId
  const apresH = { ids: membres(technicienApres, v.equipeIds ?? equipeAvant), categorie: v.categorie ?? avantH.categorie, date: fin ?? debut }
  await verifierHabilitationsExigees({ categorie: apresH.categorie, date: apresH.date, ids: aControler(avantH, apresH), technicienId: technicienApres })
  lierAuBudget(v, avant.budget)
  // Équipe, heures, budget ou plage changés par quelqu'un d'autre que la Direction ou l'Admin : à valider de nouveau
  const aRevalider = !valideChantier(user.role) && avant.validation !== ValidationIntervention.A_VALIDER && changeValidation(avant, v)
  // Chantier en attente dont on change le valideur : le nouveau est prévenu
  const nouveauValideur = !aRevalider && avant.validation === ValidationIntervention.A_VALIDER && !!v.valideurDemandeId && v.valideurDemandeId !== avant.valideurDemandeId
  const data = {
    ...toChantierData(v),
    ...(aRevalider && { validation: ValidationIntervention.A_VALIDER, validationMotif: null, valideParId: null, valideLe: null }),
  }
  const c = await prisma.chantier.update({ where: { id }, data, include: avecEquipe }).catch(mapChantierError)
  if (aRevalider || nouveauValideur) await demanderValidation(c, user, aRevalider)
  ok(res, chantierDtoPour(user)(c))
})

/** Validation (ou refus, motif obligatoire) de l'équipe, des heures, du budget et de la plage par la Direction ou l'Admin */
const validationSchema = z
  .object({ decision: z.enum(['Validée', 'Refusée']), motif: z.string().trim().max(500).nullable().default(null) })
  .refine((v) => v.decision === 'Validée' || !!v.motif, { message: 'Indiquez le motif du refus', path: ['motif'] })
chantiersRouter.post('/:id/validation', requireRole(...VALIDEURS), validate({ params: idParams, body: validationSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const { decision, motif } = res.locals.body as z.infer<typeof validationSchema>
  if (!(await prisma.chantier.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundError('Chantier introuvable')
  const c = await prisma.chantier.update({
    where: { id },
    data: { validation: validationIntervention.key(decision), validationMotif: decision === 'Refusée' ? motif : null, valideParId: res.locals.user!.id, valideLe: new Date() },
    include: avecEquipe,
  })
  await informerDecision(id, decision, motif, res.locals.user!)
  ok(res, chantierDtoPour(res.locals.user)(c))
})

chantiersRouter.delete('/:id', canDelete, validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const { count } = await supprimer([id])
  if (!count) throw new NotFoundError('Chantier introuvable')
  ok(res, { id })
})

// ─── Journal d'observations ──────────────────────────────────

const observationSchema = z.object({
  date: z.iso.date(),
  texte: z.string().trim().min(1, 'L’observation est vide').max(10_000),
})

chantiersRouter.post('/:id/observations', canWriteJournal, validate({ params: idParams, body: observationSchema }), async (_req, res) => {
  const chantierId = res.locals.params.id as string
  if (!(await prisma.chantier.findUnique({ where: { id: chantierId }, select: { id: true } }))) throw new NotFoundError('Chantier introuvable')
  const { date: jour, texte } = res.locals.body as z.infer<typeof observationSchema>
  const o = await prisma.observation.create({
    data: { chantierId, date: toDate(jour)!, texte, auteurId: res.locals.user!.id },
    include: avecAuteurEtPhotos,
  })
  ok(res, toObservationDto(o), { status: 201 })
})

/** Observations de tous les chantiers (chargées une fois par le front), et suppression d'une observation. */
export const observationsRouter = Router()
observationsRouter.use(requireAuth)

observationsRouter.get('/', async (_req, res) => {
  const chantiers = dansPerimetre(res.locals.user, 'chantiers')
  const list = await prisma.observation.findMany({ where: Object.keys(chantiers).length ? { chantier: chantiers } : {}, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], include: avecAuteurEtPhotos })
  ok(res, list.map(toObservationDto))
})

observationsRouter.delete('/:id', canDelete, validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  const photos = await prisma.photoObservation.findMany({ where: { observationId: id }, select: { fichier: true } })
  const { count } = await prisma.observation.deleteMany({ where: { id } })
  if (!count) throw new NotFoundError('Observation introuvable')
  await effacerPhotos(photos.map((p) => p.fichier))
  ok(res, { id })
})

// ─── Photos du journal ───────────────────────────────────────
// Une photo par requête, envoyée telle quelle (corps binaire image/jpeg, png ou webp), déjà réduite par le front.

const photoParams = z.object({ photoId: z.string().min(1) })
const corpsImage = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: TAILLE_MAX_PHOTO })

observationsRouter.post('/:id/photos', canWriteJournal, validate({ params: idParams }), corpsImage, async (req, res) => {
  const observationId = res.locals.params.id as string
  const o = await prisma.observation.findUnique({ where: { id: observationId }, select: { _count: { select: { photos: true } } } })
  if (!o) throw new NotFoundError('Observation introuvable')
  if (o._count.photos >= PHOTOS_MAX_PAR_OBSERVATION) throw new ConflictError(`${PHOTOS_MAX_PAR_OBSERVATION} photos au plus par observation`)
  const contenu = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  const image = typeImage(contenu)
  if (!image) throw new ValidationError(undefined, 'Le fichier doit être une photo JPEG, PNG ou WebP')
  const fichier = await ecrirePhoto(contenu, image.ext)
  await prisma.photoObservation.create({ data: { observationId, fichier, type: image.type, taille: contenu.length } }).catch(async (err) => {
    await effacerPhotos([fichier])
    throw err
  })
  const obs = await prisma.observation.findUniqueOrThrow({ where: { id: observationId }, include: avecAuteurEtPhotos })
  ok(res, toObservationDto(obs), { status: 201 })
})

observationsRouter.get('/photos/:photoId', validate({ params: photoParams }), async (_req, res) => {
  const p = await prisma.photoObservation.findUnique({ where: { id: res.locals.params.photoId } })
  if (!p) throw new NotFoundError('Photo introuvable')
  // Une photo ne change jamais (une nouvelle a un nouvel id) : le navigateur peut la garder
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
  res.type(p.type)
  res.sendFile(path.join(dossierPhotos(), path.basename(p.fichier)))
})

// L'auteur de l'observation peut retirer ses photos ; sinon direction et administrateurs
observationsRouter.delete('/photos/:photoId', canWriteJournal, validate({ params: photoParams }), async (_req, res) => {
  const p = await prisma.photoObservation.findUnique({ where: { id: res.locals.params.photoId }, include: { observation: { select: { auteurId: true } } } })
  if (!p) throw new NotFoundError('Photo introuvable')
  const user = res.locals.user!
  if (p.observation.auteurId !== user.id && user.role !== Role.DIRECTION && user.role !== Role.ADMIN) throw new ForbiddenError('Seul l’auteur de l’observation peut retirer cette photo')
  await prisma.photoObservation.delete({ where: { id: p.id } })
  await effacerPhotos([p.fichier])
  const obs = await prisma.observation.findUniqueOrThrow({ where: { id: p.observationId }, include: avecAuteurEtPhotos })
  ok(res, toObservationDto(obs))
})
