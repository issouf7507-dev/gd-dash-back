import { dansPerimetre } from '../../lib/perimetre.ts'
import { avecCorrespondance, contexteImport } from '../../lib/correspondance.ts'
import { devisLieIntervention } from '../../lib/interventions-cycle.ts'
import express, { Router } from 'express'
import { z } from 'zod'
import { partielSansDefauts } from '../../lib/crud.ts'
import { Planification, Prisma, ResultatDevis, StatutADCI, TypeSuiviDevis } from '../../generated/prisma/client.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { envoiParServeur, envoyerMail } from '../../lib/envoi-mail.ts'
import { resultatDevis, Role, statutADCI } from '../../lib/labels.ts'
import { logger } from '../../lib/logger.ts'
import { isUniqueViolation } from '../../lib/prisma-errors.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole, requireDroit } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { AVEC_SUIVI, toDevisDto } from './dto.ts'
import { devisSchema, toDate, toDevisCreate, toDevisData, verifierPlage, type DevisInput } from './schema.ts'
import { prevenirAffectesDevis, prevenirSuiviDevis } from './affectation.ts'
import { avance, lireDevis } from './import.ts'
import { alignerPlanification, doitEtreSansObjet, STATUTS_ACOMPTE, statutApresReponse } from './planification.ts'
import { CLIENT_A_COMPLETER, cle as cleImport } from '../chantiers/import.ts'
import { typeDepuisFamille } from '../clients/routes.ts'
import { parPaquets, nouveauxSeulement } from '../../lib/import-referentiel.ts'
import { categorie as categorieLabel } from '../../lib/labels.ts'
import { email } from '../../lib/email.ts'
import { resolveurPersonnes } from '../../lib/correspondances.ts'

export const devisRouter = Router()
devisRouter.use(requireAuth)

const canWrite = requireRole(Role.DIRECTION, Role.ADMIN, Role.CONDUCTEUR, Role.ADCI)
// Suppression définitive : habilitation « suppression » (Direction et Admin par défaut)
const canDelete = requireDroit('suppression')
/** Validation interne d'un devis avant son envoi au client : Direction et Admin */
const VALIDATEURS: Role[] = [Role.DIRECTION, Role.ADMIN]
const estValidateur = (role: Role) => VALIDATEURS.includes(role)
const idParams = z.object({ id: z.string().min(1) })

const aujourdhui = () => new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)
type Utilisateur = { id: string; role: Role }

const charger = async (id: string) => {
  const d = await prisma.devis.findUnique({ where: { id }, include: AVEC_SUIVI })
  if (!d) throw new NotFoundError('Devis introuvable')
  return d
}

/**
 * Changement du statut ADCI : le circuit de validation est respecté (seules la Direction et l'Admin valident ;
 * un devis n'est envoyé au client qu'une fois validé, sauf par elles) et chaque étape est notée dans l'historique.
 * Renvoie les champs à mettre à jour avec le statut.
 */
const ACOMPTE_SANS_ACCORD = 'L’étape d’acompte suppose un devis accepté par le client : renseignez d’abord sa réponse « Accepté »'

export async function transition(
  actuel: { statutADCI: StatutADCI; envoyeLe: Date | null },
  nouveau: StatutADCI,
  user: Utilisateur,
  { commentaire = null, envoyeLe }: { commentaire?: string | null; envoyeLe?: Date } = {},
): Promise<Prisma.DevisUpdateInput> {
  if (nouveau === actuel.statutADCI) return {}
  const noter = (type: TypeSuiviDevis) => ({ suivi: { create: { type, commentaire, auteur: { connect: { id: user.id } } } } })
  if (nouveau === StatutADCI.VALIDE) {
    if (!estValidateur(user.role)) throw new ForbiddenError('Seules la Direction et l’Admin peuvent valider un devis')
    const u = await prisma.utilisateur.findUniqueOrThrow({ where: { id: user.id }, select: { prenom: true, nom: true } })
    return {
      statutADCI: nouveau,
      valideParUser: { connect: { id: user.id } },
      valideLe: new Date(),
      validePar: `${u.prenom} ${u.nom}`.trim(),
      ...noter(TypeSuiviDevis.VALIDE),
    }
  }
  if (nouveau === StatutADCI.ENVOYE) {
    // Un devis clos (facturé / terminé) qu'on rouvre a déjà été envoyé : pas de nouvelle validation
    const rouvert = actuel.statutADCI === StatutADCI.FACTURE || actuel.statutADCI === StatutADCI.TERMINE
    if (actuel.statutADCI !== StatutADCI.VALIDE && !rouvert && !estValidateur(user.role))
      throw new ConflictError('Le devis doit être validé par la Direction avant d’être envoyé au client')
    return { statutADCI: nouveau, envoyeLe: envoyeLe ?? actuel.envoyeLe ?? aujourdhui(), ...noter(TypeSuiviDevis.ENVOYE) }
  }
  if (nouveau === StatutADCI.EN_ATTENTE_VALIDATION) return { statutADCI: nouveau, ...noter(TypeSuiviDevis.DEMANDE_VALIDATION) }
  // Étapes de l'acompte : après l'envoi au client (sauf Direction et Admin, pour une reprise d'historique)
  if (STATUTS_ACOMPTE.includes(nouveau) && !([StatutADCI.ENVOYE, StatutADCI.TRANSFERE, ...STATUTS_ACOMPTE] as StatutADCI[]).includes(actuel.statutADCI) && !estValidateur(user.role))
    throw new ConflictError('Le devis doit avoir été envoyé au client avant l’étape d’acompte')
  return { statutADCI: nouveau }
}

/** Traduit les erreurs Prisma courantes en erreurs lisibles. */
function mapError(err: unknown): never {
  if (isUniqueViolation(err)) throw new ConflictError('Ce numéro de devis existe déjà')
  // Client ou conducteur inexistant (connect sur un id inconnu)
  if (err instanceof Prisma.PrismaClientKnownRequestError && (err.code === 'P2025' || err.code === 'P2003')) {
    throw new ValidationError({ body: { fieldErrors: { clientId: ['Client, responsable ou intervention introuvable'] } } }, 'Client, responsable ou intervention introuvable')
  }
  throw err
}

// Liste complète : les filtres, le tri et la pagination restent côté écran pour l'instant (volume faible)
devisRouter.get('/', async (_req, res) => {
  const devis = await prisma.devis.findMany({ where: dansPerimetre(res.locals.user, 'devis'), orderBy: [{ dateReception: 'desc' }, { numero: 'desc' }], include: AVEC_SUIVI })
  ok(res, devis.map(toDevisDto))
})

/**
 * Import de la liste des devis de l'ancien logiciel (.xlsx, fichier brut dans le corps) ; ?simulation=1 : sans rien écrire.
 * Devis nouveaux : créés avec leur étape et la réponse du client. Devis déjà présents (même numéro) : seulement complétés,
 * sans jamais faire reculer leur étape ni effacer ce qui a été saisi dans l'application.
 */
devisRouter.post('/import', requireRole(Role.DIRECTION, Role.ADMIN, Role.ADCI), express.raw({ type: () => true, limit: '15mb' }), avecCorrespondance('devis'), async (req, res) => {
  const simulation = req.query.simulation === '1'
  const nouveaux = nouveauxSeulement(req)
  const { lignes, erreurs, colonnes } = lireDevis(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), contexteImport(res).correspondance)
  contexteImport(res).colonnes = colonnes
  const [existants, clients, chantiers] = await Promise.all([
    prisma.devis.findMany({
      select: { id: true, numero: true, statutADCI: true, resultat: true, montantHT: true, conducteurId: true, chargeAffairesId: true, valideLe: true, envoyeLe: true, statutOrigine: true, etatOrigine: true, etablissement: true },
    }),
    prisma.client.findMany({ select: { id: true, nom: true } }),
    prisma.chantier.findMany({ select: { id: true, numero: true, devisNumeros: true } }),
  ])
  const parNumero = new Map(existants.map((d) => [d.numero.toUpperCase(), d]))
  const clientParCle = new Map(clients.map((c) => [cleImport(c.nom), c]))
  const nomClient = (l: (typeof lignes)[number]) => l.client ?? CLIENT_A_COMPLETER

  const nouveauxClients = new Map<string, string>()
  const { personne, inconnus, enregistrer } = await resolveurPersonnes()
  const creations: (Prisma.DevisCreateManyInput & { ligne: number; nomClient: string })[] = []
  const misesAJour: { id: string; data: Prisma.DevisUncheckedUpdateInput }[] = []
  let inchanges = 0
  for (const l of lignes) {
    const conducteurId = personne(l.conducteur)
    const chargeAffairesId = personne(l.chargeAffaires)
    const existant = parNumero.get(l.numero.toUpperCase())
    if (existant) {
      const data: Prisma.DevisUncheckedUpdateInput = {}
      // Le statut ADCI réel est toujours repris (affiché à côté de l'étape GKF)
      if (existant.statutOrigine !== l.statutOrigine) data.statutOrigine = l.statutOrigine
      if (existant.etatOrigine !== l.etatOrigine) data.etatOrigine = l.etatOrigine
      if (existant.etablissement !== l.etablissement) data.etablissement = l.etablissement
      if (!existant.chargeAffairesId && chargeAffairesId) data.chargeAffairesId = chargeAffairesId
      if (avance(existant.statutADCI, l.statutADCI)) {
        data.statutADCI = l.statutADCI
        if (l.valideLe && !existant.valideLe) data.valideLe = l.valideLe
        if (l.envoyeLe && !existant.envoyeLe) data.envoyeLe = l.envoyeLe
      }
      if (existant.resultat === 'EN_ATTENTE' && l.resultat !== 'EN_ATTENTE') Object.assign(data, { resultat: l.resultat, resultatLe: l.resultatLe })
      if (existant.montantHT === null && l.montantHT !== null) data.montantHT = l.montantHT
      if (!existant.conducteurId && conducteurId) data.conducteurId = conducteurId
      if (Object.keys(data).length && !nouveaux) misesAJour.push({ id: existant.id, data })
      else inchanges++
      continue
    }
    const nom = nomClient(l)
    if (!clientParCle.has(cleImport(nom)) && !nouveauxClients.has(cleImport(nom))) nouveauxClients.set(cleImport(nom), nom)
    creations.push({
      ligne: l.ligne,
      nomClient: nom,
      numero: l.numero,
      dateReception: l.dateReception,
      categorie: l.categorie,
      clientId: '',
      adresse: l.adresse,
      codePostal: l.codePostal,
      ville: l.ville,
      descriptif: l.descriptif,
      commentaires: l.commentaires,
      conducteurId,
      chargeAffairesId,
      statutOrigine: l.statutOrigine,
      etatOrigine: l.etatOrigine,
      etablissement: l.etablissement,
      montantHT: l.montantHT,
      statutADCI: l.statutADCI,
      resultat: l.resultat,
      resultatLe: l.resultatLe,
      valideLe: l.valideLe,
      envoyeLe: l.envoyeLe,
    })
  }

  // Devis rattachés aux chantiers de l'ancien logiciel déjà présents (colonne Chantier)
  const chantierParNumero = new Map(chantiers.map((c) => [c.numero.toUpperCase(), c]))
  const liens = new Map<string, string[]>()
  const crees = new Set(creations.map((c) => c.numero.toUpperCase()))
  for (const l of lignes) {
    if (nouveaux && !crees.has(l.numero.toUpperCase())) continue
    const c = l.chantier && chantierParNumero.get(l.chantier)
    if (c && !(c.devisNumeros as string[]).includes(l.numero)) liens.set(c.id, [...(liens.get(c.id) ?? (c.devisNumeros as string[])), l.numero])
  }

  if (!simulation) {
    await enregistrer()
    if (nouveauxClients.size) {
      await prisma.client.createMany({ data: [...nouveauxClients.values()].map((nom) => ({ nom, type: typeDepuisFamille(null) })), skipDuplicates: true })
      for (const c of await prisma.client.findMany({ where: { nom: { in: [...nouveauxClients.values()] } }, select: { id: true, nom: true } }))
        clientParCle.set(cleImport(c.nom), c)
    }
    await parPaquets(creations, 200, (paquet) =>
      prisma.devis.createMany({ data: paquet.map(({ ligne: _l, nomClient: n, ...d }) => ({ ...d, clientId: clientParCle.get(cleImport(n))!.id })), skipDuplicates: true }),
    )
    await parPaquets(misesAJour, 100, (paquet) => prisma.$transaction(paquet.map((m) => prisma.devis.update({ where: { id: m.id }, data: m.data }))))
    // Devis créés ou avancés par l'import : plus « À planifier » s'ils sont déjà traités
    await alignerPlanification()
    await parPaquets([...liens], 100, (paquet) => prisma.$transaction(paquet.map(([id, devisNumeros]) => prisma.chantier.update({ where: { id }, data: { devisNumeros } }))))
  }

  const compte = (f: (c: (typeof creations)[number]) => boolean) => creations.filter(f).length
  const notes = [
    nouveauxClients.size &&
      `${nouveauxClients.size} client(s) absent(s) de la base ${simulation ? 'seront créés' : 'ont été créés'} : ${[...nouveauxClients.values()].slice(0, 15).join(', ')}${nouveauxClients.size > 15 ? '…' : ''}`,
    creations.length &&
      `Nouveaux devis : ${compte((c) => c.resultat === 'ACCEPTE')} acceptés, ${compte((c) => c.resultat === 'REFUSE')} refusés, ${compte((c) => c.statutADCI === 'ENVOYE' && c.resultat === 'EN_ATTENTE')} envoyés en attente de réponse, ${compte((c) => c.statutADCI === 'VALIDE')} validés, ${compte((c) => c.statutADCI === 'ANNULE')} annulés, ${compte((c) => c.statutADCI === 'NON_TRAITE' || c.statutADCI === 'EN_ATTENTE_VALIDATION')} à traiter`,
    liens.size && `${liens.size} chantier(s) existant(s) ${simulation ? 'seront reliés' : 'ont été reliés'} à leurs devis`,
    inconnus.size &&
      `Personnes non retrouvées parmi les utilisateurs (laissées vides, à associer dans Reprise des données › Correspondance des noms) : ${[...inconnus].slice(0, 15).join(', ')}`,
    'Statuts repris de l’ancien logiciel : Accepté / GAGNE → accepté, Perdu → refusé, « Annuler » → annulé, Expédié → envoyé, Chiffré « OK … » → validé, autres → à traiter.',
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
    apercu: creations.slice(0, 8).map((c) => ({ ligne: c.ligne, code: c.numero, nom: c.descriptif.slice(0, 80) || '—', famille: categorieLabel.label(c.categorie), ville: c.nomClient })),
  })
})

// Suppression groupée (sélection dans la liste) : déclarée avant les routes /:id
const idsSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) })
devisRouter.post('/supprimer', canDelete, validate({ body: idsSchema }), async (_req, res) => {
  const { ids } = res.locals.body as z.infer<typeof idsSchema>
  const { count } = await prisma.devis.deleteMany({ where: { id: { in: ids } } })
  ok(res, { count })
})

devisRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  if (!(await prisma.devis.count({ where: { id, ...dansPerimetre(res.locals.user, 'devis') } }))) throw new NotFoundError('Devis introuvable')
  ok(res, toDevisDto(await charger(id)))
})

devisRouter.post('/', canWrite, validate({ body: devisSchema }), async (_req, res) => {
  const input = res.locals.body as DevisInput
  verifierPlage(input)
  // Un devis créé directement « Validé » ou « Envoyé » suit les mêmes règles qu'un changement de statut
  const statut = statutADCI.key(input.statutADCI)
  if (statut === StatutADCI.VALIDE && !estValidateur(res.locals.user!.role)) throw new ForbiddenError('Seules la Direction et l’Admin peuvent valider un devis')
  if ((statut === StatutADCI.ENVOYE || STATUTS_ACOMPTE.includes(statut)) && !estValidateur(res.locals.user!.role))
    throw new ConflictError('Le devis doit être validé par la Direction avant d’être envoyé au client')
  if (STATUTS_ACOMPTE.includes(statut) && input.resultat !== 'Accepté') throw new ConflictError(ACOMPTE_SANS_ACCORD)
  // Devis demandé depuis une intervention : origine « Suite à intervention » si elle n'est pas donnée
  const data = toDevisCreate(input.interventionOrigineId && !input.origine ? { ...input, origine: 'Suite à intervention' } : input)
  if (statut === StatutADCI.ENVOYE || STATUTS_ACOMPTE.includes(statut)) data.envoyeLe = toDate(input.envoyeLe) ?? aujourdhui()
  const etat = {
    planification: data.planification ?? Planification.A_PLANIFIER,
    datePassage: (data.datePassage as Date | null | undefined) ?? null,
    statutADCI: data.statutADCI ?? StatutADCI.NON_TRAITE,
    resultat: data.resultat ?? ResultatDevis.EN_ATTENTE,
  }
  if (doitEtreSansObjet(etat)) data.planification = Planification.SANS_OBJET
  const d = await prisma.devis.create({ data, include: AVEC_SUIVI }).catch(mapError)
  await prevenirAffectesDevis(d, res.locals.user!)
  await prevenirSuiviDevis(d, res.locals.user!, { utilisateurs: input.notifier, intervenants: input.notifierIntervenants, emails: input.notifierEmails }, input.messageNotification, true)
  await devisLieIntervention(d.interventionOrigineId)
  ok(res, toDevisDto(d), { status: 201 })
})

// PATCH partiel : seuls les champs envoyés changent (aucune valeur par défaut appliquée)
devisRouter.patch('/:id', canWrite, validate({ params: idParams, body: partielSansDefauts(devisSchema) }), async (_req, res) => {
  const id = res.locals.params.id as string
  const actuel = await prisma.devis.findUnique({ where: { id }, select: { resultat: true, statutADCI: true, envoyeLe: true, chargeAffairesId: true, conducteurId: true, heureDebut: true, heureFin: true, montantHT: true, chiffrage: { select: { _count: { select: { lignes: { where: { type: 'LIGNE' } } } } } } } })
  if (!actuel) throw new NotFoundError('Devis introuvable')
  const body = { ...(res.locals.body as Partial<DevisInput>) }
  // Devis chiffré dans GKF : son montant vient des lignes. Le formulaire le renvoie tel quel ; une autre valeur est refusée
  if (body.montantHT !== undefined && actuel.chiffrage?._count.lignes) {
    if (body.montantHT !== (actuel.montantHT === null ? null : Number(actuel.montantHT))) throw new ConflictError('Le montant de ce devis vient de son chiffrage : modifiez les lignes du chiffrage')
    delete body.montantHT
  }
  verifierPlage({ heureDebut: body.heureDebut === undefined ? actuel.heureDebut : body.heureDebut, heureFin: body.heureFin === undefined ? actuel.heureFin : body.heureFin })
  const statut = body.statutADCI === undefined ? {} : await transition(actuel, statutADCI.key(body.statutADCI), res.locals.user!, { envoyeLe: toDate(body.envoyeLe) ?? undefined })
  const statutChoisi = body.statutADCI === undefined ? null : statutADCI.key(body.statutADCI)
  delete body.statutADCI
  // Le nom du valideur est fixé par la validation dans l'application
  if ('validePar' in statut) delete body.validePar
  // Le formulaire renvoie la réponse du client sans la changer : on garde alors celle lue dans le mail (date, motif, lien)
  // (une date de réponse envoyée explicitement est tout de même prise en compte)
  if (body.resultat !== undefined && resultatDevis.key(body.resultat) === actuel.resultat) {
    delete body.resultat
    if (body.resultatLe === null) delete body.resultatLe
    delete body.motifRefus
  }
  // Acompte : seulement sur un devis accepté ; la réponse du client fait suivre le statut s'il n'a pas été choisi
  const resultatFinal = body.resultat === undefined ? actuel.resultat : resultatDevis.key(body.resultat)
  if (statutChoisi && STATUTS_ACOMPTE.includes(statutChoisi) && resultatFinal !== ResultatDevis.ACCEPTE) throw new ConflictError(ACOMPTE_SANS_ACCORD)
  const suivant = !statutChoisi && body.resultat !== undefined ? statutApresReponse(actuel.statutADCI, resultatFinal) : null
  if (suivant) Object.assign(statut, { statutADCI: suivant })
  let d = await prisma.devis.update({ where: { id }, data: { ...toDevisData(body), ...statut }, include: AVEC_SUIVI }).catch(mapError)
  if (doitEtreSansObjet(d)) d = await prisma.devis.update({ where: { id }, data: { planification: Planification.SANS_OBJET }, include: AVEC_SUIVI })
  await prevenirAffectesDevis(d, res.locals.user!, actuel)
  await prevenirSuiviDevis(d, res.locals.user!, { utilisateurs: body.notifier, intervenants: body.notifierIntervenants, emails: body.notifierEmails }, body.messageNotification, false)
  if (body.interventionOrigineId !== undefined) await devisLieIntervention(d.interventionOrigineId)
  ok(res, toDevisDto(d))
})

// ─── Circuit de validation interne, envoi au client, relances ───

const ETAPES = {
  /** Soumet le devis à la Direction */
  demander: StatutADCI.EN_ATTENTE_VALIDATION,
  valider: StatutADCI.VALIDE,
  /** Renvoie le devis à reprendre, avec le motif */
  refuser: StatutADCI.NON_TRAITE,
  envoyer: StatutADCI.ENVOYE,
} as const
const etapeSchema = z.object({
  action: z.enum(['demander', 'valider', 'refuser', 'envoyer']),
  commentaire: z.string().trim().max(2000).nullable().optional(),
  /** Envoi : date d'envoi au client (par défaut aujourd'hui) */
  date: z.iso.date().optional(),
})

devisRouter.post('/:id/etape', canWrite, validate({ params: idParams, body: etapeSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const { action, commentaire = null, date } = res.locals.body as z.infer<typeof etapeSchema>
  const user = res.locals.user!
  const d = await charger(id)
  const envoye = d.statutADCI === StatutADCI.ENVOYE || STATUTS_ACOMPTE.includes(d.statutADCI)
  const dejaEnvoye = envoye || d.statutADCI === StatutADCI.ANNULE
  let data: Prisma.DevisUpdateInput
  if (action === 'refuser') {
    if (!estValidateur(user.role)) throw new ForbiddenError('Seules la Direction et l’Admin peuvent refuser un devis')
    if (d.statutADCI !== StatutADCI.EN_ATTENTE_VALIDATION) throw new ConflictError('Ce devis n’attend pas de validation')
    if (!commentaire) throw new ValidationError({ body: { fieldErrors: { commentaire: ['Indiquez ce qu’il faut reprendre'] } } })
    data = {
      statutADCI: StatutADCI.NON_TRAITE,
      suivi: { create: { type: TypeSuiviDevis.VALIDATION_REFUSEE, commentaire, auteur: { connect: { id: user.id } } } },
    }
  } else {
    if (action === 'demander' && (dejaEnvoye || d.statutADCI === StatutADCI.VALIDE)) throw new ConflictError('Ce devis est déjà validé ou envoyé')
    if (action === 'demander' && d.statutADCI === StatutADCI.EN_ATTENTE_VALIDATION) throw new ConflictError('La validation est déjà demandée')
    if (action === 'valider' && dejaEnvoye) throw new ConflictError('Ce devis est déjà envoyé')
    // Un devis sans prix ne passe pas à « Chiffré » (ni en demande de validation) : rien à valider ni à envoyer
    if ((action === 'demander' || (action === 'valider' && estValidateur(user.role))) && !dejaEnvoye && d.statutADCI !== StatutADCI.VALIDE && d.montantHT === null)
      throw new ConflictError('Chiffrez d’abord le devis : au moins une ligne avec un prix')
    if (action === 'envoyer' && envoye) throw new ConflictError('Ce devis est déjà envoyé')
    data = await transition(d, ETAPES[action], user, { commentaire, envoyeLe: date ? new Date(`${date}T00:00:00Z`) : undefined })
  }
  let maj = await prisma.devis.update({ where: { id }, data, include: AVEC_SUIVI })
  if (doitEtreSansObjet(maj)) maj = await prisma.devis.update({ where: { id }, data: { planification: Planification.SANS_OBJET }, include: AVEC_SUIVI })
  ok(res, toDevisDto(maj))
})

const relanceSchema = z.object({
  email: email(),
  objet: z.string().trim().min(1).max(255),
  corps: z.string().trim().min(1).max(20_000),
})

/**
 * Relance du client sur un devis envoyé sans réponse : l'email part par le serveur (selon ENVOI_MAIL)
 * ou depuis la messagerie de l'utilisateur, et la relance est notée dans l'historique (un échec aussi, avec sa cause).
 */
devisRouter.post('/:id/relances', canWrite, validate({ params: idParams, body: relanceSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const d = await charger(id)
  if (d.statutADCI !== StatutADCI.ENVOYE) throw new ConflictError('Seul un devis envoyé au client peut être relancé')
  const r = res.locals.body as z.infer<typeof relanceSchema>
  let erreur: string | null = null
  if (envoiParServeur()) {
    try {
      await envoyerMail({ a: r.email, objet: r.objet, corps: r.corps })
    } catch (err) {
      erreur = err instanceof Error ? err.message : String(err)
      logger.warn({ devisId: id, err: erreur }, 'relance de devis : envoi de l’email impossible')
    }
  }
  const maj = await prisma.devis.update({
    where: { id },
    data: {
      suivi: {
        create: { type: TypeSuiviDevis.RELANCE, email: r.email, objet: r.objet, statutEnvoi: erreur ? 'ECHEC' : 'ENVOYE', erreur, auteur: { connect: { id: res.locals.user!.id } } },
      },
    },
    include: AVEC_SUIVI,
  })
  ok(res, toDevisDto(maj), { status: 201 })
})

devisRouter.delete('/:id', canDelete, validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  if (!(await prisma.devis.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundError('Devis introuvable')
  await prisma.devis.delete({ where: { id } })
  ok(res, { id })
})
