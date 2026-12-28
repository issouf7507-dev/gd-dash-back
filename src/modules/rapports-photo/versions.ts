// Rapports photo, lot 1b (demande GD Couverture du 15/12/2026, pages 1, 2, 8 et 9) :
// - création depuis la fiche Devis : choix imposé de l'intervention quand plusieurs sont liées (site et date affichés),
//   aucune liée : le dire et faire choisir une intervention par recherche ; jamais d'OS inventé ;
// - circuit Brouillon → À valider → Validé par le responsable (règle réglable : rôles, référent chargé d'affaires) ;
//   chaque validation archive une VERSION figée (contenu imprimé complet, photos comprises, référent et paramètres
//   de la société) ; une révision repart en brouillon avec le n° suivant sans écraser la version remise ;
// - historique (fiche client, intervention, chantier, devis, dossier SAV) ;
// - mail préparé (destinataires, objet, corps et signature) : JAMAIS envoyé ici ; l'utilisateur joint le PDF et
//   envoie lui-même par le circuit existant (/demandes-devis/envoyer, qui respecte ENVOI_MAIL) ;
// - lien vers le devis ADCI par sa référence (référence inconnue : signalée, aucun devis créé) ;
// - guide technicien : lien d'un chantier vers UNE version validée (« Guide joint »), sans doublon, site contrôlé.
// Un rapport photo ne crée JAMAIS de devis ni de facture et ne modifie aucun statut d'intervention, de devis ou de
// facture : ce fichier n'écrit que dans rapports_photo, versions_rapport_photo, liens_rapport_chantier et les réglages.
// Routeur monté AVANT celui du lot 1a sur /rapports-photo (ses chemins à un segment, /historique…, passent avant /:id).
import path from 'node:path'
import { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import {
  REGLAGE_VALIDATION_RAPPORT,
  VALIDATION_RAPPORT_DEFAUT,
  manquesRapportPhoto,
  motifSiteIncompatible,
  ouvrageDeLaPhoto,
  ouvragesDe,
  peutValiderRapportPhoto,
  referenceRapport,
  type ChantierProposeRapport,
  type ContenuVersionRapportPhoto,
  type GuideChantier,
  type InterventionsDuDevis,
  type MailRapportPhoto,
  type RapportPhotoHistorique,
  type RapportProposeChantier,
  type RegleValidationRapport,
  type VersionRapportPhoto as VersionDto,
} from '@gd/shared/rapports-photo'
import { ROLES } from '@gd/shared/types'
import type { Prisma, Utilisateur } from '../../generated/prisma/client.ts'
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { isoDate } from '../../lib/dates.ts'
import { modeleRapportPhoto, Role, roleLabel, statutChantier, statutRapportPhoto } from '../../lib/labels.ts'
import { dansPerimetre } from '../../lib/perimetre.ts'
import { isUniqueViolation } from '../../lib/prisma-errors.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import {
  creerRapport,
  dossierDto,
  dossierPhotosRapport,
  interventionVisible,
  modifiable,
  nomDe,
  peutComposer,
  rapportVisible,
  siteDe,
  societeRapport,
  toDto,
  versionResumeDto,
  versionResumeSelect,
  visible,
  type Lecteur,
} from './routes.ts'

export const rapportsPhotoSuiteRouter = Router()
/** Mêmes accès que le module du lot 1a (posés route par route : ce routeur laisse passer ce qu'il ne traite pas) */
const acces: RequestHandler[] = [requireAuth, requirePage('interventions')]
const peutRegler = requireRole(Role.DIRECTION, Role.ADMIN)

const idParams = z.object({ id: z.string().min(1) })
const nomUtilisateur = (u: Pick<Utilisateur, 'prenom' | 'nom'>) => `${u.prenom} ${u.nom}`.trim()
const journal = (userId: string, entiteId: string, changements: Prisma.InputJsonValue, action = 'UPDATE') =>
  prisma.auditLog.create({ data: { userId, action, entite: 'rapportPhoto', entiteId, changements } })

// ─── Qui valide (réglable) ───────────────────────────────────

const regleSchema = z
  .object({ roles: z.array(z.enum(ROLES)).max(ROLES.length), referent: z.boolean(), auteurPeutValider: z.boolean() })
  .refine((r) => r.roles.length > 0 || r.referent, 'Au moins un rôle ou le référent doit pouvoir valider')

export async function regleValidation(): Promise<RegleValidationRapport> {
  const r = await prisma.reglage.findUnique({ where: { cle: REGLAGE_VALIDATION_RAPPORT } })
  const lu = regleSchema.safeParse(r?.valeur)
  return lu.success ? lu.data : VALIDATION_RAPPORT_DEFAUT
}

rapportsPhotoSuiteRouter.get('/reglages/validation', ...acces, async (_req, res) => {
  ok(res, { regle: await regleValidation(), defaut: VALIDATION_RAPPORT_DEFAUT })
})

rapportsPhotoSuiteRouter.put('/reglages/validation', ...acces, peutRegler, validate({ body: regleSchema }), async (_req, res) => {
  const valeur = res.locals.body as RegleValidationRapport
  await prisma.reglage.upsert({ where: { cle: REGLAGE_VALIDATION_RAPPORT }, create: { cle: REGLAGE_VALIDATION_RAPPORT, valeur: { ...valeur } }, update: { valeur: { ...valeur } } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: REGLAGE_VALIDATION_RAPPORT, changements: { ...valeur } } })
  ok(res, { regle: await regleValidation(), defaut: VALIDATION_RAPPORT_DEFAUT })
})

const peutValider = (regle: RegleValidationRapport, user: Utilisateur, r: { suiviParId: string | null; soumisParId: string | null }) =>
  peutValiderRapportPhoto(regle, { id: user.id, role: roleLabel(user.role) }, r)

// ─── Création depuis la fiche Devis ──────────────────────────

/** Interventions liées au devis : rattachées, portant son n°, ou à l'origine du devis (visite avant devis ADCI) */
async function interventionsDuDevis(devisId: string, user: Lecteur) {
  const d = await prisma.devis.findFirst({ where: { id: devisId, ...dansPerimetre(user, 'devis') }, include: { client: { select: { nom: true } } } })
  if (!d) throw new NotFoundError('Devis introuvable')
  const liste = await prisma.intervention.findMany({
    where: {
      AND: [
        dansPerimetre(user, 'interventions'),
        { OR: [{ devisId: d.id }, { numeroDevis: d.numero }, ...(d.interventionOrigineId ? [{ id: d.interventionOrigineId }] : [])] },
      ],
    },
    orderBy: [{ datePassage: { sort: 'desc', nulls: 'last' } }, { numero: 'desc' }],
    include: { client: { select: { nom: true } }, devis: { select: { numero: true } } },
  })
  return { d, liste }
}

rapportsPhotoSuiteRouter.get('/devis/:id/interventions', ...acces, validate({ params: idParams }), async (_req, res) => {
  const { d, liste } = await interventionsDuDevis(res.locals.params.id as string, res.locals.user)
  const r: InterventionsDuDevis = { devis: { id: d.id, numero: d.numero, clientNom: d.client.nom }, interventions: liste.map(dossierDto) }
  ok(res, r)
})

/** Seulement quand la création part d'un devis ; sinon la création classique (lot 1a) prend la main */
const depuisUnDevis: RequestHandler = (req, _res, next) => next(req.body && typeof req.body === 'object' && 'devisId' in req.body ? undefined : 'route')

const creationDevisSchema = z.object({ devisId: z.string().min(1), interventionId: z.string().min(1).optional() }).strict()

rapportsPhotoSuiteRouter.post('/', depuisUnDevis, ...acces, peutComposer, validate({ body: creationDevisSchema }), async (_req, res) => {
  const { devisId, interventionId } = res.locals.body as z.infer<typeof creationDevisSchema>
  const { d, liste } = await interventionsDuDevis(devisId, res.locals.user)
  let choisie = interventionId
  if (!choisie) {
    if (liste.length === 1) choisie = liste[0].id
    else if (liste.length > 1)
      throw new AppError('Plusieurs interventions sont liées à ce devis : choisissez celle du rapport (site et date)', 409, 'CONFLICT', { interventions: liste.map(dossierDto) })
    else throw new ValidationError(null, 'Aucune intervention n’est liée à ce devis : choisissez l’intervention du rapport par recherche (aucun OS n’est inventé)')
  } else if (liste.length && !liste.some((x) => x.id === choisie)) {
    throw new ValidationError(null, 'Cette intervention n’est pas liée au devis : choisissez parmi les interventions du devis')
  }
  const i = await interventionVisible(choisie, res.locals.user)
  if (i.clientId !== d.clientId) throw new ValidationError(null, 'L’intervention choisie concerne un autre client que le devis')
  ok(res, toDto(await creerRapport(i, res.locals.user!.id, d.id)), { status: 201 })
})

// ─── Circuit de validation et versions ───────────────────────

/** Contenu stocké d'une version : celui du document, plus le fichier de chaque photo (jamais renvoyé tel quel) */
type ContenuStocke = Omit<ContenuVersionRapportPhoto, 'photos'> & { photos: { etape: string; commentaire: string; fichier: string; type: string; ouvrageId?: string }[] }

rapportsPhotoSuiteRouter.post('/:id/soumettre', ...acces, peutComposer, validate({ params: idParams }), async (_req, res) => {
  const user = res.locals.user!
  const r = await rapportVisible(res.locals.params.id as string, user)
  modifiable(r)
  const ouvrages = ouvragesDe(r.ouvrages)
  const manques = manquesRapportPhoto({ ...r, datePassage: isoDate(r.datePassage), ouvrages })
  if (manques.length) throw new ValidationError(null, `Avant de soumettre le rapport : ${manques.join(' ; ')}`)
  const { count } = await prisma.rapportPhoto.updateMany({
    where: { id: r.id, statut: 'BROUILLON' },
    data: { statut: 'A_VALIDER', soumisLe: new Date(), soumisParId: user.id, soumisParNom: nomUtilisateur(user), renvoiMotif: null },
  })
  if (!count) throw new ConflictError('Ce rapport a déjà été soumis')
  await journal(user.id, r.id, { statut: 'À valider', version: r.version })
  ok(res, toDto(await rapportVisible(r.id, user)))
})

/** Le rapport doit attendre la validation, et la personne pouvoir valider */
async function aValider(id: string, user: Utilisateur) {
  const r = await rapportVisible(id, user)
  if (r.statut !== 'A_VALIDER') throw new ConflictError(r.statut === 'VALIDE' ? 'Ce rapport est déjà validé' : 'Ce rapport n’a pas été soumis au responsable')
  if (!peutValider(await regleValidation(), user, r)) throw new ForbiddenError('La validation revient au responsable (Direction, Admin ou chargé d’affaires référent selon le réglage)')
  return r
}

rapportsPhotoSuiteRouter.post(
  '/:id/renvoyer',
  ...acces,
  validate({ params: idParams, body: z.object({ motif: z.string().trim().min(1, 'Indiquez ce qu’il faut reprendre').max(500) }) }),
  async (_req, res) => {
    const user = res.locals.user!
    const r = await aValider(res.locals.params.id as string, user)
    const motif = (res.locals.body as { motif: string }).motif
    const { count } = await prisma.rapportPhoto.updateMany({ where: { id: r.id, statut: 'A_VALIDER' }, data: { statut: 'BROUILLON', renvoiMotif: motif } })
    if (!count) throw new ConflictError('Ce rapport a déjà été traité')
    await journal(user.id, r.id, { statut: 'Brouillon', renvoi: motif })
    ok(res, toDto(await rapportVisible(r.id, user)))
  },
)

/**
 * Validation : le rapport est figé et la version archivée (contenu imprimé complet, photos comprises, référent et
 * paramètres de la société), pour régénérer le PDF à l'identique. Aucune autre table n'est touchée.
 */
rapportsPhotoSuiteRouter.post('/:id/valider', ...acces, validate({ params: idParams }), async (_req, res) => {
  const user = res.locals.user!
  const r = await aValider(res.locals.params.id as string, user)
  await archiver(r, user, 'A_VALIDER', {})
  ok(res, toDto(await rapportVisible(r.id, user)))
})

/**
 * Régénérer le PDF après des rajouts (demande du 28/12/2026) : la révision en cours (brouillon ou à valider) est
 * validée en un clic par le responsable, comme une soumission suivie d'une validation ; nouvelle version archivée.
 */
rapportsPhotoSuiteRouter.post('/:id/regenerer', ...acces, peutComposer, validate({ params: idParams }), async (_req, res) => {
  const user = res.locals.user!
  const r = await rapportVisible(res.locals.params.id as string, user)
  if (r.statut === 'VALIDE') throw new ConflictError('Ce rapport est déjà validé : révisez-le pour ajouter des éléments')
  if (!peutValider(await regleValidation(), user, r)) throw new ForbiddenError('La validation revient au responsable (Direction, Admin ou chargé d’affaires référent selon le réglage)')
  const manques = manquesRapportPhoto({ ...r, datePassage: isoDate(r.datePassage), ouvrages: ouvragesDe(r.ouvrages) })
  if (manques.length) throw new ValidationError(null, `Avant de régénérer le PDF : ${manques.join(' ; ')}`)
  const soumis = r.statut === 'BROUILLON' ? { soumisLe: new Date(), soumisParId: user.id, soumisParNom: nomUtilisateur(user), renvoiMotif: null } : {}
  await archiver({ ...r, ...soumis }, user, r.statut, soumis)
  ok(res, toDto(await rapportVisible(r.id, user)))
})

/** Fige le rapport et archive sa version (contenu imprimé complet) ; `depuis` : statut attendu, contre le double clic */
async function archiver(
  r: Awaited<ReturnType<typeof rapportVisible>>,
  user: Utilisateur,
  depuis: 'BROUILLON' | 'A_VALIDER',
  enPlus: Prisma.RapportPhotoUpdateManyMutationInput,
) {
  const contenu: ContenuStocke = {
    modele: modeleRapportPhoto.label(r.modele),
    rangeesParPage: r.rangeesParPage === 1 ? 1 : 2,
    objet: r.objet,
    clientNom: r.clientNom,
    site: r.site,
    interventionNumero: r.intervention.numero,
    devisNumero: r.devis?.numero ?? null,
    ordreService: r.ordreService,
    datePassage: isoDate(r.datePassage),
    contexte: r.contexte,
    conclusion: r.conclusion,
    suiviNom: r.suiviNom,
    suiviFonction: r.suiviFonction,
    suiviTelephone: r.suiviTelephone,
    suiviEmail: r.suiviEmail,
    societe: await societeRapport(),
    ouvrages: ouvragesDe(r.ouvrages),
    photos: r.photos.map((p) => ({ etape: p.etape, commentaire: p.commentaire, fichier: p.fichier, type: p.type, ouvrageId: ouvrageDeLaPhoto(ouvragesDe(r.ouvrages), p.ouvrageId) })),
  }
  try {
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.rapportPhoto.updateMany({ where: { id: r.id, statut: depuis }, data: { ...enPlus, statut: 'VALIDE' } })
      if (!count) throw new ConflictError('Ce rapport a déjà été traité')
      await tx.versionRapportPhoto.create({
        data: {
          rapportId: r.id,
          numero: r.version,
          contenu: contenu as unknown as Prisma.InputJsonValue,
          auteurId: r.soumisParId ?? r.creeParId,
          auteurNom: r.soumisParNom || nomDe(r.creePar) || '',
          valideParId: user.id,
          valideParNom: nomUtilisateur(user),
          suiviNom: r.suiviNom,
        },
      })
    })
  } catch (err) {
    // Double clic : la même version ne peut être archivée deux fois
    if (isUniqueViolation(err)) throw new ConflictError(`La version ${r.version} de ce rapport est déjà validée`)
    throw err
  }
  await journal(user.id, r.id, { statut: 'Validé', version: r.version })
}

/** Révision : le rapport validé repasse en brouillon avec le n° suivant ; la version validée reste telle quelle */
rapportsPhotoSuiteRouter.post('/:id/reviser', ...acces, peutComposer, validate({ params: idParams }), async (_req, res) => {
  const user = res.locals.user!
  const r = await rapportVisible(res.locals.params.id as string, user)
  if (r.statut !== 'VALIDE') throw new ConflictError('Seul un rapport validé peut être révisé')
  const numero = Math.max(r.version, ...r.versions.map((v) => v.numero)) + 1
  const { count } = await prisma.rapportPhoto.updateMany({
    where: { id: r.id, statut: 'VALIDE' },
    data: { statut: 'BROUILLON', version: numero, soumisLe: null, soumisParId: null, soumisParNom: '', renvoiMotif: null },
  })
  if (!count) throw new ConflictError('Ce rapport est déjà en révision')
  await journal(user.id, r.id, { statut: 'Brouillon', revision: numero })
  ok(res, toDto(await rapportVisible(r.id, user)))
})

const avecVersion = {
  ...versionResumeSelect,
  contenu: true,
  rapportId: true,
  rapport: { select: { interventionId: true, versions: { select: { numero: true }, orderBy: { numero: 'desc' }, take: 1 } } },
} satisfies Prisma.VersionRapportPhotoSelect

async function versionVisible(id: string, user: Lecteur) {
  const v = await prisma.versionRapportPhoto.findFirst({ where: { id, rapport: visible(user) }, select: avecVersion })
  if (!v) throw new NotFoundError('Version du rapport introuvable')
  return v
}

const urlPhotoVersion = (versionId: string, index: number) => `/api/rapports-photo/versions/${versionId}/photos/${index}`

/** Version archivée : ce qui est imprimé, sans chemin de fichier */
rapportsPhotoSuiteRouter.get('/versions/:id', ...acces, validate({ params: idParams }), async (_req, res) => {
  const v = await versionVisible(res.locals.params.id as string, res.locals.user)
  const { photos, ...reste } = v.contenu as unknown as ContenuStocke
  const dto: VersionDto = {
    ...versionResumeDto(v),
    rapportId: v.rapportId,
    interventionId: v.rapport.interventionId,
    derniereVersion: v.rapport.versions[0]?.numero ?? v.numero,
    contenu: { ...reste, photos: photos.map((p, i) => ({ url: urlPhotoVersion(v.id, i), etape: p.etape, commentaire: p.commentaire, ouvrageId: p.ouvrageId })) },
  }
  ok(res, dto)
})

rapportsPhotoSuiteRouter.get(
  '/versions/:id/photos/:index',
  ...acces,
  validate({ params: idParams.extend({ index: z.coerce.number().int().min(0) }) }),
  async (_req, res) => {
    const v = await versionVisible(res.locals.params.id as string, res.locals.user)
    const p = (v.contenu as unknown as ContenuStocke).photos[res.locals.params.index as number]
    if (!p) throw new NotFoundError('Photo introuvable')
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
    res.type(p.type)
    res.sendFile(path.join(dossierPhotosRapport(), path.basename(p.fichier)))
  },
)

// ─── Mail préparé (jamais envoyé ici) ────────────────────────

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/
/** « Nom <a@b.fr> » → { nom, email } */
function lireAdresse(brut: string): { nom: string; email: string } | null {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>/.exec(brut)
  const email = (m?.[2] ?? brut).trim().toLowerCase()
  return EMAIL.test(email) ? { nom: m?.[1]?.trim() || email, email } : null
}

rapportsPhotoSuiteRouter.get('/versions/:id/mail', ...acces, validate({ params: idParams }), async (_req, res) => {
  const user = res.locals.user!
  const v = await versionVisible(res.locals.params.id as string, user)
  const c = v.contenu as unknown as ContenuStocke
  const i = await prisma.intervention.findUniqueOrThrow({
    where: { id: v.rapport.interventionId },
    select: {
      demandes: { select: { expediteur: true }, orderBy: { recuLe: 'asc' } },
      client: { select: { nom: true, email: true, contacts: { where: { actif: true, email: { not: null } }, orderBy: [{ principal: 'desc' }, { nom: 'asc' }], select: { nom: true, email: true } } } },
    },
  })
  // Destinataire proposé : l'auteur de la demande (contact du syndic), sinon le contact principal, sinon le client
  const vues = new Set<string>()
  const adresses: { nom: string; email: string }[] = []
  const ajouter = (a: { nom: string; email: string } | null) => {
    if (a && !vues.has(a.email)) {
      vues.add(a.email)
      adresses.push(a)
    }
  }
  for (const d of i.demandes) ajouter(lireAdresse(d.expediteur))
  for (const ct of i.client.contacts) ajouter(lireAdresse(`${ct.nom} <${ct.email}>`))
  if (i.client.email) ajouter(lireAdresse(`${i.client.nom} <${i.client.email}>`))
  const dateVisite = c.datePassage ? c.datePassage.split('-').reverse().join('/') : null
  const refs = [`intervention ${c.interventionNumero}`, c.ordreService && `OS ${c.ordreService}`, c.devisNumero && `devis ${c.devisNumero}`].filter(Boolean).join(', ')
  const corps = [
    'Bonjour,',
    '',
    `Veuillez trouver ci-joint le rapport photographique de notre intervention${dateVisite ? ` du ${dateVisite}` : ''}${c.site ? ` au ${c.site}` : ''} (${refs}).`,
    ...(c.objet ? ['', `Objet : ${c.objet}`] : []),
    '',
    'Nous restons à votre disposition pour tout renseignement complémentaire.',
  ].join('\n')
  // Sans signature : la fenêtre de rédaction affiche celle de l'expéditeur sous le message et l'envoi l'ajoute (HTML et texte)
  const mail: MailRapportPhoto = {
    a: adresses.slice(0, 1).map((x) => x.email),
    suggestions: adresses.slice(1),
    objet: [`Rapport photographique ${c.interventionNumero}`, c.objet, c.site].filter(Boolean).join(' – ').slice(0, 500),
    corps,
    nomFichier: `${referenceRapport(c.interventionNumero)} v${v.numero}.pdf`,
  }
  ok(res, mail)
})

// ─── Devis ADCI relié après la visite ────────────────────────

rapportsPhotoSuiteRouter.post(
  '/:id/devis',
  ...acces,
  peutComposer,
  validate({ params: idParams, body: z.object({ reference: z.string().trim().min(1, 'Indiquez la référence du devis').max(50) }) }),
  async (_req, res) => {
    const user = res.locals.user!
    const r = await rapportVisible(res.locals.params.id as string, user)
    const reference = (res.locals.body as { reference: string }).reference
    const d = await prisma.devis.findFirst({ where: { numero: reference, ...dansPerimetre(user, 'devis') }, select: { id: true, numero: true, clientId: true } })
    // Référence inconnue : signalée, aucun devis n'est créé (les devis sont émis dans ADCI puis repris dans GKF)
    if (!d) throw new NotFoundError(`Aucun devis ne correspond à la référence « ${reference} » dans GKF : aucun devis n’est créé`)
    const i = await prisma.intervention.findUniqueOrThrow({ where: { id: r.interventionId }, select: { clientId: true } })
    if (d.clientId !== i.clientId) throw new ConflictError(`Le devis ${d.numero} concerne un autre client que l’intervention du rapport`)
    // Seul le rapport change : ni le devis, ni l'intervention, ni leurs statuts ; une version validée reste telle quelle
    await prisma.rapportPhoto.update({ where: { id: r.id }, data: { devisId: d.id } })
    await journal(user.id, r.id, { devis: d.numero })
    ok(res, toDto(await rapportVisible(r.id, user)))
  },
)

rapportsPhotoSuiteRouter.delete('/:id/devis', ...acces, peutComposer, validate({ params: idParams }), async (_req, res) => {
  const user = res.locals.user!
  const r = await rapportVisible(res.locals.params.id as string, user)
  await prisma.rapportPhoto.update({ where: { id: r.id }, data: { devisId: null } })
  await journal(user.id, r.id, { devis: null })
  ok(res, toDto(await rapportVisible(r.id, user)))
})

// ─── Historique ──────────────────────────────────────────────

const historiqueQuery = z
  .object({
    clientId: z.string().min(1).optional(),
    interventionId: z.string().min(1).optional(),
    chantierId: z.string().min(1).optional(),
    devisId: z.string().min(1).optional(),
    dossierSavId: z.string().min(1).optional(),
  })
  .refine((q) => Object.values(q).some(Boolean), 'Indiquez le dossier')

rapportsPhotoSuiteRouter.get('/historique', ...acces, validate({ query: historiqueQuery }), async (_req, res) => {
  const q = res.locals.query as z.infer<typeof historiqueQuery>
  const filtres: Prisma.RapportPhotoWhereInput[] = [
    ...(q.clientId ? [{ intervention: { clientId: q.clientId } }] : []),
    ...(q.interventionId ? [{ interventionId: q.interventionId }] : []),
    ...(q.chantierId ? [{ OR: [{ chantierId: q.chantierId }, { versions: { some: { liensChantier: { some: { chantierId: q.chantierId } } } } }] }] : []),
    ...(q.devisId ? [{ OR: [{ devisId: q.devisId }, { intervention: { devisId: q.devisId } }] }] : []),
    ...(q.dossierSavId ? [{ intervention: { dossierSavId: q.dossierSavId } }] : []),
  ]
  const list = await prisma.rapportPhoto.findMany({
    where: { AND: [visible(res.locals.user), ...filtres] },
    orderBy: { updatedAt: 'desc' },
    include: {
      intervention: { select: { numero: true } },
      devis: { select: { numero: true } },
      creePar: { select: { prenom: true, nom: true } },
      _count: { select: { photos: true } },
      versions: { orderBy: { numero: 'desc' }, select: versionResumeSelect },
    },
  })
  ok(
    res,
    list.map(
      (r): RapportPhotoHistorique => ({
        id: r.id,
        statut: statutRapportPhoto.label(r.statut),
        modele: modeleRapportPhoto.label(r.modele),
        objet: r.objet,
        interventionId: r.interventionId,
        interventionNumero: r.intervention.numero,
        devisNumero: r.devis?.numero ?? null,
        clientNom: r.clientNom,
        site: r.site,
        datePassage: isoDate(r.datePassage),
        nbPhotos: r._count.photos,
        creeParNom: nomDe(r.creePar),
        updatedAt: r.updatedAt.toISOString(),
        version: r.version,
        versions: r.versions.map(versionResumeDto),
      }),
    ),
  )
})

// ─── Guide technicien : rattachement au chantier ─────────────

const siteSelect = { clientId: true, adresse: true, codePostal: true, immeubleId: true } as const

async function chantierVisible(id: string, user: Lecteur) {
  const c = await prisma.chantier.findFirst({ where: { id, ...dansPerimetre(user, 'chantiers') } })
  if (!c) throw new NotFoundError('Chantier introuvable')
  return c
}

/** Pourquoi rattacher cette intervention à ce chantier est refusé (null : possible) */
function motifRefus(i: { clientId: string; adresse: string; codePostal: string | null; immeubleId: string | null }, c: typeof i) {
  if (i.clientId !== c.clientId) return 'Autre client'
  return motifSiteIncompatible(i, c)
}

/** Sur la fiche chantier : guides joints, et rapports validés du même client proposés (dernière version de chacun) */
rapportsPhotoSuiteRouter.get('/chantier/:id', ...acces, validate({ params: idParams }), async (_req, res) => {
  const user = res.locals.user
  const c = await chantierVisible(res.locals.params.id as string, user)
  const liens = await prisma.lienRapportChantier.findMany({
    where: { chantierId: c.id, version: { rapport: visible(user) } },
    orderBy: { createdAt: 'desc' },
    include: {
      version: {
        select: {
          id: true,
          numero: true,
          valideLe: true,
          rapport: { select: { id: true, objet: true, site: true, intervention: { select: { numero: true } }, versions: { select: { numero: true }, orderBy: { numero: 'desc' }, take: 1 } } },
        },
      },
    },
  })
  const guides = liens.map(
    (l): GuideChantier => ({
      lienId: l.id,
      versionId: l.version.id,
      numero: l.version.numero,
      rapportId: l.version.rapport.id,
      interventionNumero: l.version.rapport.intervention.numero,
      objet: l.version.rapport.objet,
      site: l.version.rapport.site,
      valideLe: l.version.valideLe.toISOString(),
      joinLe: l.createdAt.toISOString(),
      joinParNom: l.creeParNom,
      versionPlusRecente: (l.version.rapport.versions[0]?.numero ?? 0) > l.version.numero ? l.version.rapport.versions[0].numero : null,
    }),
  )
  const rapports = await prisma.rapportPhoto.findMany({
    where: { AND: [visible(user), { intervention: { clientId: c.clientId } }, { versions: { some: {} } }] },
    orderBy: { updatedAt: 'desc' },
    take: 50,
    include: {
      intervention: { select: { numero: true, ...siteSelect } },
      versions: { orderBy: { numero: 'desc' }, take: 1, select: { id: true, numero: true, valideLe: true, liensChantier: { where: { chantierId: c.id }, select: { id: true } } } },
    },
  })
  const proposes = rapports.map((r): RapportProposeChantier => {
    const v = r.versions[0]
    const motif = motifRefus(r.intervention, c)
    return {
      versionId: v.id,
      numero: v.numero,
      rapportId: r.id,
      interventionNumero: r.intervention.numero,
      objet: r.objet,
      site: r.site,
      valideLe: v.valideLe.toISOString(),
      compatible: !motif,
      motif,
      lienId: v.liensChantier[0]?.id ?? null,
    }
  })
  ok(res, { guides, proposes })
})

/** Depuis le rapport : chantiers du même client où joindre la dernière version validée */
rapportsPhotoSuiteRouter.get('/:id/chantiers', ...acces, validate({ params: idParams }), async (_req, res) => {
  const user = res.locals.user
  const r = await rapportVisible(res.locals.params.id as string, user)
  const v = r.versions[0]
  if (!v) throw new ConflictError('Validez le rapport avant de le rattacher à un chantier')
  const i = await prisma.intervention.findUniqueOrThrow({ where: { id: r.interventionId }, select: siteSelect })
  const chantiers = await prisma.chantier.findMany({
    where: { AND: [dansPerimetre(user, 'chantiers'), { clientId: i.clientId }] },
    orderBy: { createdAt: 'desc' },
    take: 50,
    include: { guidesRapportPhoto: { where: { versionId: v.id }, select: { id: true } } },
  })
  ok(res, {
    versionId: v.id,
    numero: v.numero,
    chantiers: chantiers.map((c): ChantierProposeRapport => {
      const motif = motifRefus(i, c)
      return {
        chantierId: c.id,
        numero: c.numero,
        designation: c.designation,
        site: siteDe(c),
        statut: statutChantier.label(c.statut),
        compatible: !motif,
        motif,
        lienId: c.guidesRapportPhoto[0]?.id ?? null,
      }
    }),
  })
})

/** Joint UNE version validée au chantier (« Guide joint ») ; déjà jointe : le lien existant est renvoyé, sans doublon */
rapportsPhotoSuiteRouter.post(
  '/guides',
  ...acces,
  peutComposer,
  validate({ body: z.object({ versionId: z.string().min(1), chantierId: z.string().min(1) }) }),
  async (_req, res) => {
    const user = res.locals.user!
    const { versionId, chantierId } = res.locals.body as { versionId: string; chantierId: string }
    const v = await prisma.versionRapportPhoto.findFirst({
      where: { id: versionId, rapport: visible(user) },
      select: { id: true, numero: true, rapportId: true, rapport: { select: { intervention: { select: siteSelect } } } },
    })
    if (!v) throw new NotFoundError('Version du rapport introuvable')
    const c = await chantierVisible(chantierId, user)
    const motif = motifRefus(v.rapport.intervention, c)
    if (motif) throw new ConflictError(`Rattachement refusé : ${motif.charAt(0).toLowerCase()}${motif.slice(1)} entre l’intervention du rapport et le chantier ${c.numero}`)
    const cle = { chantierId_versionId: { chantierId: c.id, versionId: v.id } }
    const existant = await prisma.lienRapportChantier.findUnique({ where: cle })
    if (existant) return ok(res, { id: existant.id, existant: true })
    try {
      const lien = await prisma.lienRapportChantier.create({ data: { chantierId: c.id, versionId: v.id, creeParId: user.id, creeParNom: nomUtilisateur(user) } })
      await journal(user.id, v.rapportId, { guideChantier: c.numero, version: v.numero }, 'CREATE')
      ok(res, { id: lien.id, existant: false }, { status: 201 })
    } catch (err) {
      // Double clic simultané : l'autre requête a créé le lien, on renvoie celui-ci
      if (!isUniqueViolation(err)) throw err
      const lien = await prisma.lienRapportChantier.findUniqueOrThrow({ where: cle })
      ok(res, { id: lien.id, existant: true })
    }
  },
)

rapportsPhotoSuiteRouter.delete('/guides/:id', ...acces, peutComposer, validate({ params: idParams }), async (_req, res) => {
  const user = res.locals.user!
  const l = await prisma.lienRapportChantier.findFirst({
    where: { id: res.locals.params.id as string, version: { rapport: visible(user) } },
    include: { chantier: { select: { numero: true } }, version: { select: { numero: true, rapportId: true } } },
  })
  if (!l) throw new NotFoundError('Guide introuvable')
  await prisma.lienRapportChantier.delete({ where: { id: l.id } })
  await journal(user.id, l.version.rapportId, { guideChantierRetire: l.chantier.numero, version: l.version.numero }, 'DELETE')
  ok(res, { id: l.id })
})
