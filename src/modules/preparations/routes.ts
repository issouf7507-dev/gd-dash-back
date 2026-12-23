// Préparation des travaux d'un chantier (@gd/shared/preparations).
// Bureau : accès, contact, activité, sollicitation du référent (notification + email). Référent : avis, équipe ou
// sous-traitance, mission, moyens ; il transmet au superviseur. Superviseur (Direction, Admin, Conducteur de travaux) :
// valide si rien ne bloque, ou renvoie à corriger avec un motif. Une fois validée, le bureau envoie la fiche par mail
// à l'équipe ou au sous-traitant et saisit la réponse de ce dernier ; les bons de commande de matériaux partent au
// fournisseur par mail. Chaque étape est notée dans le fil de suivi.
// Le déboursé n'est lu et écrit qu'avec l'habilitation « Marges et déboursés ». Aucun code d'accès n'est enregistré ici.
import {
  bloquantsBon,
  bloquantsPreparation,
  estSuperviseurPreparation,
  estValidee,
  MODES_REMISE,
  piecesDiffusees,
  piecesSansCommentaire,
  type BonFournisseur,
  type DemandeAvis,
  type LigneBon,
  heuresEstimees,
  MATERIELS,
  ORGANISATIONS,
  PIECES_MAX_PREPARATION,
  POSTES_DEBOURSE,
  PREPARATEURS,
  REFERENTS_PREPARATION,
  TYPES_ACTIVITE,
  type DeboursePreparation,
  type EtapeAcces,
  type Preparation,
  type PreparationLigne,
  type PreparationSaisie,
  type StatutPreparation,
} from '@gd/shared/preparations'
import { Router } from 'express'
import path from 'node:path'
import { z } from 'zod'
import { Prisma, TypeIntervenant, type Utilisateur } from '../../generated/prisma/client.ts'
import { env } from '../../config/env.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { montant } from '../../lib/crud.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { envoyerMail } from '../../lib/envoi-mail.ts'
import { categorie, Role, roleLabel } from '../../lib/labels.ts'
import { logger } from '../../lib/logger.ts'
import { dansPerimetre, perimetre } from '../../lib/perimetre.ts'
import { voitMarges } from '../../lib/confidentiel.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { heure } from '../devis/schema.ts'
import { notifier } from '../notifications/routes.ts'
import { corpsPiece, dossierPieces, ecrirePiece, effacerPieces, lireNom, TYPES_AFFICHABLES } from '../interventions/pieces.ts'
import { signaturesDe } from '../signatures/routes.ts'
import { contenuBon, contenuMission, enHtml, enTexte, type Contenu } from './mails.ts'

export const preparationsRouter = Router()
preparationsRouter.use(requireAuth, requirePage('chantiers'))

const libelle = (u: Pick<Utilisateur, 'role'>) => roleLabel(u.role)
const preparateur = (u: Pick<Utilisateur, 'role'>) => (PREPARATEURS as readonly string[]).includes(libelle(u))
const superviseur = (u: Pick<Utilisateur, 'role'>) => estSuperviseurPreparation(libelle(u))
const nomDe = (u: Pick<Utilisateur, 'prenom' | 'nom'>) => `${u.prenom} ${u.nom}`.trim()

const inclure = {
  chantier: { include: { client: { select: { nom: true } }, immeuble: { select: { id: true, gardien: true, accesToiture: true, codesAcces: true } } } },
  referent: { select: { id: true, prenom: true, nom: true, role: true } },
  superviseur: { select: { id: true, prenom: true, nom: true, role: true } },
  chefEquipe: { select: { id: true, nom: true, email: true, habilitations: { select: { libelle: true } } } },
  sousTraitant: { select: { id: true, nom: true, societe: true, email: true } },
  suivi: { orderBy: { createdAt: 'asc' } },
  pieces: { orderBy: [{ ordre: 'asc' }, { createdAt: 'asc' }] },
  bonsFournisseur: { orderBy: { createdAt: 'asc' }, include: { fournisseur: { select: { id: true, nom: true, email: true } } } },
} satisfies Prisma.PreparationChantierInclude
type Fiche = Prisma.PreparationChantierGetPayload<{ include: typeof inclure }>

const liste = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
const nombre = (d: Prisma.Decimal | null) => montant(d)

/** Saisie telle qu'enregistrée (déboursé compris : masqué ensuite si besoin) */
function saisie(p: Fiche): PreparationSaisie {
  return {
    typeActivite: (p.typeActivite as PreparationSaisie['typeActivite']) ?? null,
    referentId: p.referentId,
    reponseAttendueLe: isoDate(p.reponseAttendueLe),
    organisation: p.organisation as PreparationSaisie['organisation'],
    propositionBureau: p.propositionBureau,
    contactSite: p.contactSite,
    telephoneSite: p.telephoneSite,
    accesTexte: p.accesTexte,
    parcoursAcces: liste<EtapeAcces>(p.parcoursAcces),
    accesConfirme: p.accesConfirme,
    avisReferent: p.avisReferent,
    chefEquipeId: p.chefEquipeId,
    membresIds: liste<string>(p.membresIds),
    dureeJours: nombre(p.dureeJours),
    heuresParJour: nombre(p.heuresParJour),
    sousTraitantId: p.sousTraitantId,
    forfaitHT: nombre(p.forfaitHT),
    bonAdci: p.bonAdci,
    bonAdciVerifie: p.bonAdciVerifie,
    repartitionFournitures: p.repartitionFournitures,
    besoinCordiste: p.besoinCordiste,
    cordisteConfirme: p.cordisteConfirme,
    dateDebut: isoDate(p.dateDebut),
    dateFin: isoDate(p.dateFin),
    heureRdv: p.heureRdv,
    descriptif: p.descriptif,
    specificites: p.specificites,
    remarquesInternes: p.remarquesInternes,
    materiel: liste<string>(p.materiel),
    autreMateriel: p.autreMateriel,
    moyensConfirmes: p.moyensConfirmes,
    materiaux: p.materiaux,
    destinatairesIds: Array.isArray(p.destinatairesIds) ? (p.destinatairesIds as string[]) : null,
    debourse: (p.debourse as DeboursePreparation | null) ?? { chiffrage: {}, preparation: {} },
  }
}

const validee = (statut: string) => estValidee(statut as StatutPreparation)

const modifiable = (statut: string, u: Utilisateur, p: { referentId: string | null }) =>
  !validee(statut) && (statut === 'À valider' ? superviseur(u) : preparateur(u) || p.referentId === u.id)

/** Relance par mail : l'avis est attendu, la personne prépare (bureau) et n'est pas elle-même la référente */
const peutRelancer = (statut: string, u: Utilisateur, p: { referentId: string | null }) => statut === 'Avis demandé' && !!p.referentId && p.referentId !== u.id && preparateur(u)
/** Photos et documents : jusqu'à la validation, par le bureau, le référent ou un superviseur */
const peutJoindre = (statut: string, u: Utilisateur, p: { referentId: string | null }) => !validee(statut) && (preparateur(u) || superviseur(u) || p.referentId === u.id)
/** Envoi de la fiche validée et réponse du sous-traitant : le bureau ou un superviseur */
const peutDiffuser = (statut: string, u: Utilisateur) => validee(statut) && (preparateur(u) || superviseur(u))
/** Bons de commande de matériaux : le bureau ou un superviseur, à toute étape */
const peutCommander = (u: Utilisateur) => preparateur(u) || superviseur(u)

type Bon = Fiche['bonsFournisseur'][number]
function bonDto(b: Bon): BonFournisseur {
  return {
    id: b.id,
    statut: b.statut as BonFournisseur['statut'],
    fournisseurId: b.fournisseurId,
    fournisseur: b.fournisseur ? { id: b.fournisseur.id, nom: b.fournisseur.nom, email: b.fournisseur.email } : null,
    modeRemise: b.modeRemise as BonFournisseur['modeRemise'],
    lieu: b.lieu,
    equipe: b.equipe,
    creneau: b.creneau,
    bonAdci: b.bonAdci,
    dateSouhaitee: isoDate(b.dateSouhaitee),
    contactLogistique: b.contactLogistique,
    // Ordre des clés fixe (MySQL réordonne celles du JSON) : les comparaisons restent justes
    lignes: liste<LigneBon>(b.lignes).map((l) => ({ article: l.article, quantite: l.quantite, unite: l.unite })),
    verifie: b.verifie,
    transmisLe: b.transmisLe?.toISOString() ?? null,
    transmisPar: b.transmisParNom,
    creeLe: b.createdAt.toISOString(),
  }
}

async function dto(p: Fiche, u: Utilisateur): Promise<Preparation> {
  const s = saisie(p)
  const membres = s.membresIds.length
    ? await prisma.intervenant.findMany({ where: { id: { in: s.membresIds } }, select: { id: true, nom: true, email: true, habilitations: { select: { libelle: true } } } })
    : []
  const c = p.chantier
  const statut = p.statut as StatutPreparation
  const marges = voitMarges(u)
  return {
    ...s,
    debourse: marges ? s.debourse : null,
    id: p.id,
    statut,
    chantier: {
      id: c.id,
      numero: c.numero,
      designation: c.designation,
      adresse: [c.adresse, c.codePostal, c.ville].filter(Boolean).join(' '),
      client: c.client.nom,
      categorie: categorie.label(c.categorie),
      devisNumeros: liste<string>(c.devisNumeros),
      heuresPrevues: nombre(c.heuresPrevues),
    },
    immeuble: c.immeuble ? { id: c.immeuble.id, gardien: c.immeuble.gardien, accesToiture: c.immeuble.accesToiture, aDesCodes: !!c.immeuble.codesAcces?.trim() } : null,
    referent: p.referent ? { id: p.referent.id, nom: nomDe(p.referent), role: libelle(p.referent) } : null,
    chefEquipe: p.chefEquipe ? { id: p.chefEquipe.id, nom: p.chefEquipe.nom, email: p.chefEquipe.email, habilitations: p.chefEquipe.habilitations.map((h) => h.libelle) } : null,
    membres: s.membresIds
      .map((id) => membres.find((m) => m.id === id))
      .filter((m) => !!m)
      .map((m) => ({ id: m.id, nom: m.nom, email: m.email, habilitations: m.habilitations.map((h) => h.libelle) })),
    sousTraitant: p.sousTraitant ? { id: p.sousTraitant.id, nom: p.sousTraitant.societe || p.sousTraitant.nom, email: p.sousTraitant.email } : null,
    superviseur: p.superviseur ? { id: p.superviseur.id, nom: nomDe(p.superviseur), role: libelle(p.superviseur) } : null,
    valideLe: p.valideLe?.toISOString() ?? null,
    motifRetour: p.motifRetour,
    bloquants: bloquantsPreparation(s),
    heuresEstimees: heuresEstimees(s),
    droits: {
      modifier: modifiable(statut, u, p),
      solliciter: ['Brouillon', 'Avis demandé', 'À corriger'].includes(statut) && preparateur(u),
      relancer: peutRelancer(statut, u, p),
      joindre: peutJoindre(statut, u, p),
      transmettre: ['Brouillon', 'Avis demandé', 'À corriger'].includes(statut) && (preparateur(u) || p.referentId === u.id),
      valider: statut === 'À valider' || validee(statut) ? superviseur(u) : false,
      voitDebourse: marges,
      diffuser: peutDiffuser(statut, u),
      commander: peutCommander(u),
    },
    demandeLueLe: p.demandeLueLe?.toISOString() ?? null,
    diffusion: { envois: p.envois, transmiseLe: p.transmiseLe?.toISOString() ?? null, transmisePar: p.transmiseParNom, reponseLe: p.reponseLe?.toISOString() ?? null, motifRefus: p.motifRefus },
    bonsFournisseur: p.bonsFournisseur.map(bonDto),
    pieces: p.pieces.map((x) => ({
      id: x.id,
      nom: x.nom,
      type: x.type,
      taille: x.taille,
      ajouteeLe: x.createdAt.toISOString(),
      ajouteePar: x.ajouteParNom,
      commentaire: x.commentaire,
      diffuserEquipe: x.diffuserEquipe,
      diffuserSousTraitant: x.diffuserSousTraitant,
    })),
    suivi: p.suivi.map((e) => ({ id: e.id, date: e.createdAt.toISOString(), auteur: e.auteurNom, etape: e.etape as StatutPreparation, texte: e.texte })),
    creeLe: p.createdAt.toISOString(),
    modifieLe: p.updatedAt.toISOString(),
  }
}

/** Fiches lisibles par la personne : chantier dans son périmètre, ou elle en est la référente ({} : toutes) */
function lisibles(u: Utilisateur): Prisma.PreparationChantierWhereInput {
  const p = perimetre(u)
  return p ? { OR: [{ chantier: p.chantiers }, { referentId: u.id }] } : {}
}

/** Fiche lisible par la personne : chantier dans son périmètre, ou elle en est la référente */
async function trouver(id: string, u: Utilisateur) {
  const p = await prisma.preparationChantier.findFirst({
    where: { id, ...lisibles(u) },
    include: inclure,
  })
  if (!p) throw new NotFoundError('Préparation introuvable')
  return p
}

async function noter(preparationId: string, u: Utilisateur, etape: string, texte: string) {
  await prisma.suiviPreparation.create({ data: { preparationId, auteurId: u.id, auteurNom: nomDe(u), etape, texte: texte.slice(0, 5000) } })
}

/** Email simple (notification doublée) ; un échec d'envoi n'empêche rien */
async function prevenir(dest: Pick<Utilisateur, 'id' | 'prenom' | 'email'>, titre: string, texte: string, lien: string, par: Utilisateur) {
  await notifier({ utilisateurId: dest.id, type: 'preparation', titre, texte, lien, par: nomDe(par) })
  const mode = env.VALIDATIONS_ENVOI ?? env.ENVOI_MAIL
  if (mode === 'off') return
  const url = `${env.APP_URL}${lien}`
  const corps = [`Bonjour ${dest.prenom},`, '', texte, '', `Ouvrir la préparation : ${url}`, '', 'Service planification · G.D. Couverture'].join('\n')
  const e = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1e293b"><p>Bonjour ${e(dest.prenom)},</p><p>${e(texte).replace(/\n/g, '<br>')}</p><p><a href="${e(url)}" style="display:inline-block;padding:8px 14px;background:#0f766e;color:#fff;border-radius:6px;text-decoration:none">Ouvrir la préparation</a></p><p style="color:#64748b">Service planification · G.D. Couverture</p></div>`
  try {
    await envoyerMail({ a: dest.email, objet: titre, corps, html }, mode)
  } catch (err) {
    logger.warn({ err }, 'Email de préparation non envoyé')
  }
}

const lienFiche = (id: string) => `/chantiers/preparations/${id}`

// ─── Liste ───────────────────────────────────────────────────

preparationsRouter.get('/', async (_req, res) => {
  const u = res.locals.user!
  const fiches = await prisma.preparationChantier.findMany({
    where: lisibles(u),
    orderBy: { updatedAt: 'desc' },
    take: 500,
    include: { chantier: { select: { id: true, numero: true, adresse: true, codePostal: true, ville: true, client: { select: { nom: true } } } }, referent: { select: { prenom: true, nom: true } } },
  })
  const lignes: PreparationLigne[] = fiches.map((p) => {
    const s = saisie(p as unknown as Fiche)
    return {
      id: p.id,
      statut: p.statut as StatutPreparation,
      chantierId: p.chantier.id,
      chantierNumero: p.chantier.numero,
      adresse: [p.chantier.adresse, p.chantier.codePostal, p.chantier.ville].filter(Boolean).join(' '),
      client: p.chantier.client.nom,
      typeActivite: s.typeActivite,
      organisation: s.organisation,
      referent: p.referent ? nomDe(p.referent) : null,
      reponseAttendueLe: s.reponseAttendueLe,
      dateDebut: s.dateDebut,
      bloquants: bloquantsPreparation(s).length,
      modifieLe: p.updatedAt.toISOString(),
    }
  })
  ok(res, lignes)
})

/** Personnes proposées : référents possibles, techniciens internes (avec habilitations), sous-traitants */
preparationsRouter.get('/annuaire', async (_req, res) => {
  const [utilisateurs, intervenants, fournisseurs] = await Promise.all([
    prisma.utilisateur.findMany({ where: { actif: true }, orderBy: [{ nom: 'asc' }, { prenom: 'asc' }], select: { id: true, prenom: true, nom: true, role: true } }),
    prisma.intervenant.findMany({ where: { actif: true }, orderBy: { nom: 'asc' }, select: { id: true, nom: true, type: true, societe: true, poste: true, email: true, habilitations: { select: { libelle: true } } } }),
    prisma.fournisseur.findMany({ where: { actif: true }, orderBy: { nom: 'asc' }, select: { id: true, nom: true, famille: true, email: true } }),
  ])
  ok(res, {
    referents: utilisateurs.filter((x) => (REFERENTS_PREPARATION as readonly string[]).includes(libelle(x))).map((x) => ({ id: x.id, nom: nomDe(x), role: libelle(x) })),
    techniciens: intervenants.filter((i) => i.type === 'INTERNE').map((i) => ({ id: i.id, nom: i.nom, role: i.poste ?? undefined, email: i.email, habilitations: i.habilitations.map((h) => h.libelle) })),
    sousTraitants: intervenants.filter((i) => i.type === 'SOUS_TRAITANT').map((i) => ({ id: i.id, nom: i.societe || i.nom, email: i.email, habilitations: i.habilitations.map((h) => h.libelle) })),
    fournisseurs: fournisseurs.map((f) => ({ id: f.id, nom: f.nom, role: f.famille ?? undefined, email: f.email })),
  })
})

/** Espace référent : les demandes d'avis reçues par la personne, les plus récentes d'abord */
preparationsRouter.get('/mes-demandes', async (_req, res) => {
  const u = res.locals.user!
  const fiches = await prisma.preparationChantier.findMany({
    where: { referentId: u.id, statut: { not: 'Brouillon' } },
    orderBy: { updatedAt: 'desc' },
    take: 200,
    include: {
      chantier: { select: { numero: true, adresse: true, codePostal: true, ville: true, client: { select: { nom: true } } } },
      // Sollicitation (« Avis technique demandé à… », ou « Relance à… » pour un nouveau référent)
      suivi: { where: { etape: 'Avis demandé', OR: [{ texte: { startsWith: 'Avis technique demandé' } }, { texte: { startsWith: 'Relance à ' } }] }, orderBy: { createdAt: 'desc' }, take: 1 },
    },
  })
  ok(
    res,
    fiches.map(
      (p): DemandeAvis => ({
        id: p.id,
        statut: p.statut as StatutPreparation,
        chantierNumero: p.chantier.numero,
        adresse: [p.chantier.adresse, p.chantier.codePostal, p.chantier.ville].filter(Boolean).join(' '),
        client: p.chantier.client.nom,
        reponseAttendueLe: isoDate(p.reponseAttendueLe),
        propositionBureau: p.propositionBureau,
        demandeePar: p.suivi[0]?.auteurNom ?? null,
        demandeeLe: p.suivi[0]?.createdAt.toISOString() ?? null,
        lue: !!p.demandeLueLe,
        attendu: p.statut === 'Avis demandé' || p.statut === 'À corriger',
      }),
    ),
  )
})

/** Préparation d'un chantier (null s'il n'en a pas encore) */
preparationsRouter.get('/chantier/:chantierId', validate({ params: z.object({ chantierId: z.string().min(1) }) }), async (_req, res) => {
  const u = res.locals.user!
  const p = await prisma.preparationChantier.findFirst({
    where: { chantierId: res.locals.params.chantierId, ...lisibles(u) },
    select: { id: true, statut: true },
  })
  ok(res, p)
})

preparationsRouter.get('/:id', validate({ params: z.object({ id: z.string().min(1) }) }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  // Le référent ouvre la demande d'avis : le bureau le voit dans le fil
  if (p.referentId === u.id && p.statut === 'Avis demandé' && !p.demandeLueLe) {
    await prisma.preparationChantier.update({ where: { id: p.id }, data: { demandeLueLe: new Date() } })
    await noter(p.id, u, 'Avis demandé', 'Demande consultée dans GKF')
    return ok(res, await dto(await trouver(p.id, u), u))
  }
  ok(res, await dto(p, u))
})

/** Nouvelle préparation, préremplie depuis l'immeuble (gardien, accès toiture) */
preparationsRouter.post('/', validate({ body: z.object({ chantierId: z.string().min(1) }) }), async (_req, res) => {
  const u = res.locals.user!
  if (!preparateur(u)) throw new ForbiddenError()
  const { chantierId } = res.locals.body as { chantierId: string }
  const c = await prisma.chantier.findFirst({ where: { id: chantierId, ...dansPerimetre(u, 'chantiers') }, include: { immeuble: { select: { gardien: true, accesToiture: true } } } })
  if (!c) throw new NotFoundError('Chantier introuvable')
  const existe = await prisma.preparationChantier.findUnique({ where: { chantierId }, select: { id: true } })
  if (existe) throw new ConflictError('Ce chantier a déjà une préparation')
  const p = await prisma.preparationChantier.create({
    data: {
      chantierId,
      creeParId: u.id,
      referentId: c.chargeAffairesId ?? c.conducteurId ?? null,
      contactSite: c.immeuble?.gardien ?? null,
      accesTexte: c.immeuble?.accesToiture ?? null,
      dateDebut: c.dateDebut,
      dateFin: c.dateFin,
      heureRdv: c.heureDebut,
      chefEquipeId: c.technicienId,
      debourse: { chiffrage: {}, preparation: {} },
    },
  })
  await noter(p.id, u, 'Brouillon', 'Préparation ouverte')
  ok(res, await dto(await trouver(p.id, u), u))
})

// ─── Saisie ──────────────────────────────────────────────────

const texte = (max: number) => z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.string().trim().max(max).nullable())
const date = z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide').nullable())
const nombrePositif = (max: number) => z.preprocess((v) => (v === '' ? null : v), z.coerce.number().min(0).max(max).nullable())
const postes = z.object(Object.fromEntries(POSTES_DEBOURSE.map((p) => [p.cle, z.number().min(0).max(100_000_000).nullable().optional()])) as Record<string, z.ZodOptional<z.ZodNullable<z.ZodNumber>>>)

const saisieSchema = z
  .object({
    typeActivite: z.enum(TYPES_ACTIVITE).nullable(),
    referentId: z.string().min(1).nullable(),
    reponseAttendueLe: date,
    organisation: z.enum(ORGANISATIONS),
    propositionBureau: texte(5000),
    contactSite: texte(200),
    telephoneSite: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(30).regex(/^[0-9+().\s-]*$/, 'Téléphone invalide').nullable()),
    accesTexte: texte(5000),
    parcoursAcces: z
      .array(z.object({ repere: z.string().trim().max(120), mode: z.string().trim().max(200) }))
      .max(20)
      // Un code n'a rien à faire ici : il reste dans la fiche immeuble
      .refine((l) => l.every((e) => !/\b\d{4,}\b/.test(`${e.repere} ${e.mode}`)), 'Ne saisissez aucun code ici : il reste dans la fiche immeuble'),
    accesConfirme: z.boolean(),
    avisReferent: texte(5000),
    chefEquipeId: z.string().min(1).nullable(),
    membresIds: z.array(z.string().min(1)).max(30),
    dureeJours: nombrePositif(365),
    heuresParJour: nombrePositif(24),
    sousTraitantId: z.string().min(1).nullable(),
    forfaitHT: nombrePositif(100_000_000),
    bonAdci: texte(50),
    bonAdciVerifie: z.boolean(),
    repartitionFournitures: texte(5000),
    besoinCordiste: z.boolean(),
    cordisteConfirme: z.boolean(),
    dateDebut: date,
    dateFin: date,
    heureRdv: heure,
    descriptif: texte(10000),
    specificites: texte(5000),
    remarquesInternes: texte(5000),
    materiel: z.array(z.enum(MATERIELS)).max(MATERIELS.length),
    autreMateriel: texte(300),
    moyensConfirmes: z.boolean(),
    materiaux: texte(5000),
    destinatairesIds: z.array(z.string().min(1)).max(31).nullable(),
    debourse: z.object({ chiffrage: postes, preparation: postes }).nullable(),
  })
  .partial()

preparationsRouter.patch('/:id', validate({ params: z.object({ id: z.string().min(1) }), body: saisieSchema }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  if (!modifiable(p.statut, u, p)) throw new ForbiddenError(validee(p.statut) ? 'Préparation validée : un superviseur doit la rouvrir pour la modifier' : 'Vous ne pouvez pas modifier cette préparation')
  const b = res.locals.body as z.infer<typeof saisieSchema>
  const { debourse, reponseAttendueLe, dateDebut, dateFin, parcoursAcces, membresIds, materiel, destinatairesIds, ...reste } = b
  // Déboursé : seulement avec l'habilitation (sinon ignoré, la valeur enregistrée reste)
  const data: Prisma.PreparationChantierUncheckedUpdateInput = {
    ...reste,
    ...(reponseAttendueLe !== undefined ? { reponseAttendueLe: toDate(reponseAttendueLe) } : {}),
    ...(dateDebut !== undefined ? { dateDebut: toDate(dateDebut) } : {}),
    ...(dateFin !== undefined ? { dateFin: toDate(dateFin) } : {}),
    ...(parcoursAcces !== undefined ? { parcoursAcces: parcoursAcces.filter((e) => e.repere || e.mode) as unknown as Prisma.InputJsonValue } : {}),
    ...(membresIds !== undefined ? { membresIds: [...new Set(membresIds)] } : {}),
    ...(materiel !== undefined ? { materiel: [...new Set(materiel)] } : {}),
    ...(destinatairesIds !== undefined ? { destinatairesIds: destinatairesIds ? [...new Set(destinatairesIds)] : Prisma.DbNull } : {}),
    ...(debourse !== undefined && voitMarges(u) && debourse ? { debourse: debourse as unknown as Prisma.InputJsonValue } : {}),
  }
  if (b.referentId) {
    const r = await prisma.utilisateur.findUnique({ where: { id: b.referentId }, select: { actif: true } })
    if (!r?.actif) throw new ValidationError({ body: { fieldErrors: { referentId: ['Choisissez un utilisateur actif'] } } })
  }
  try {
    await prisma.preparationChantier.update({ where: { id: p.id }, data })
  } catch (err) {
    if ((err as { code?: string }).code === 'P2003') throw new ValidationError({ body: { formErrors: ['Personne ou sous-traitant introuvable'] } })
    throw err
  }
  ok(res, await dto(await trouver(p.id, u), u))
})

// ─── Étapes ──────────────────────────────────────────────────

const nouvelIntervenantSchema = z.object({
  type: z.enum(['Interne', 'Sous-traitant']),
  /** Technicien : son nom ; sous-traitant : la société */
  nom: z.string().trim().min(1, 'Le nom est obligatoire').max(100),
  /** Sous-traitant : nom du contact (facultatif) */
  contact: texte(100).optional(),
  telephone: texte(30).optional(),
  email: z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.email('Adresse e-mail invalide').max(191).nullable()).optional(),
})

/** Création rapide d'un technicien ou d'un sous-traitant depuis la fiche (bureau ou superviseur), complétée ensuite dans Techniciens */
preparationsRouter.post('/intervenants', validate({ body: nouvelIntervenantSchema }), async (_req, res) => {
  const u = res.locals.user!
  if (!preparateur(u) && !superviseur(u)) throw new ForbiddenError('Réservé au bureau et aux superviseurs')
  const b = res.locals.body as z.infer<typeof nouvelIntervenantSchema>
  const st = b.type === 'Sous-traitant'
  // Le nom est unique : pour un sous-traitant, « Société » ou « Contact (Société) »
  const nom = (st && b.contact ? `${b.contact} (${b.nom})` : b.nom).slice(0, 100)
  const existant = await prisma.intervenant.findFirst({ where: { OR: [{ nom }, ...(st ? [{ societe: b.nom, type: TypeIntervenant.SOUS_TRAITANT }] : [])] }, select: { nom: true, actif: true } })
  if (existant) throw new ConflictError(`« ${existant.nom} » existe déjà${existant.actif ? '' : ' (inactif : à réactiver dans Techniciens)'}`)
  const i = await prisma.intervenant.create({
    data: {
      nom,
      type: st ? TypeIntervenant.SOUS_TRAITANT : TypeIntervenant.INTERNE,
      societe: st ? b.nom : null,
      specialites: [],
      telephone: b.telephone ?? null,
      email: b.email ?? null,
    },
  })
  logger.info({ intervenant: i.id, par: u.id }, 'Intervenant créé depuis une préparation')
  ok(res, { id: i.id, nom: st ? b.nom : i.nom, email: i.email, habilitations: [] }, { status: 201 })
})

const idParams = z.object({ id: z.string().min(1) })
const jourFr = (iso: string | null) => (iso ? iso.split('-').reverse().join('/') : null)

/** Le bureau sollicite l'avis technique du référent (notification GKF + email) */
preparationsRouter.post('/:id/solliciter', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  if (!preparateur(u) || !['Brouillon', 'Avis demandé', 'À corriger'].includes(p.statut)) throw new ForbiddenError()
  if (!p.referentId) throw new ValidationError({ body: { fieldErrors: { referentId: ['Choisissez la personne qui connaît l’affaire'] } } })
  if (!p.reponseAttendueLe) throw new ValidationError({ body: { fieldErrors: { reponseAttendueLe: ['Indiquez une date de réponse'] } } })
  const referent = await prisma.utilisateur.findUniqueOrThrow({ where: { id: p.referentId } })
  const relance = p.statut === 'Avis demandé'
  await prisma.preparationChantier.update({ where: { id: p.id }, data: { statut: 'Avis demandé', demandeLueLe: null } })
  const quand = jourFr(isoDate(p.reponseAttendueLe))
  await noter(p.id, u, 'Avis demandé', `${relance ? 'Relance' : 'Avis technique demandé'} à ${nomDe(referent)}, réponse attendue le ${quand}`)
  await prevenir(
    referent,
    `${relance ? 'Relance — ' : ''}Avis technique : chantier ${p.chantier.numero}`,
    [
      `Merci de confirmer l’équipe, la durée et les moyens nécessaires avant le ${quand}.`,
      `Chantier ${p.chantier.numero}${p.chantier.designation ? ` – ${p.chantier.designation}` : ''}, ${[p.chantier.adresse, p.chantier.codePostal, p.chantier.ville].filter(Boolean).join(' ')}.`,
      ...(p.propositionBureau ? [`Proposition du bureau : ${p.propositionBureau}`] : []),
      p.pieces.length ? `${p.pieces.length} photo${p.pieces.length > 1 ? 's ou documents joints' : ' ou document joint'} à consulter sur la fiche.` : 'Consultez la fiche dans votre espace GKF.',
    ].join('\n'),
    lienFiche(p.id),
    u,
  )
  ok(res, await dto(await trouver(p.id, u), u))
})

/** Le référent (ou le bureau) transmet l'avis au superviseur */
preparationsRouter.post('/:id/transmettre', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  if (!['Brouillon', 'Avis demandé', 'À corriger'].includes(p.statut) || !(preparateur(u) || p.referentId === u.id)) throw new ForbiddenError()
  if (!p.avisReferent?.trim()) throw new ValidationError({ body: { fieldErrors: { avisReferent: ['Renseignez l’avis technique'] } } })
  await prisma.preparationChantier.update({ where: { id: p.id }, data: { statut: 'À valider' } })
  const reste = bloquantsPreparation(saisie(p))
  await noter(p.id, u, 'À valider', `Avis transmis au superviseur${reste.length ? ` · à compléter : ${reste.join(', ')}` : ''}`)
  const superviseurs = await prisma.utilisateur.findMany({ where: { actif: true, role: { in: [Role.DIRECTION, Role.ADMIN] }, id: { not: u.id } } })
  for (const s of superviseurs)
    await notifier({ utilisateurId: s.id, type: 'preparation', titre: `Préparation à valider : chantier ${p.chantier.numero}`, texte: `${nomDe(u)} a transmis l’avis technique.`, lien: lienFiche(p.id), par: nomDe(u) })
  ok(res, await dto(await trouver(p.id, u), u))
})

/** Le superviseur valide (rien ne doit bloquer) */
preparationsRouter.post('/:id/valider', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  if (!superviseur(u)) throw new ForbiddenError('Seuls la Direction, l’Admin et les conducteurs de travaux valident une préparation')
  if (p.statut !== 'À valider') throw new ConflictError('La préparation n’est pas à valider')
  const bloquants = bloquantsPreparation(saisie(p))
  if (bloquants.length) throw new ValidationError({ bloquants }, `Validation impossible : ${bloquants.join(' · ')}`)
  await prisma.preparationChantier.update({ where: { id: p.id }, data: { statut: 'Validée', superviseurId: u.id, valideLe: new Date(), motifRetour: null } })
  await noter(p.id, u, 'Validée', 'Préparation validée · prête à planifier')
  const prevenus = new Set([p.referentId, p.creeParId].filter((x): x is string => !!x && x !== u.id))
  for (const id of prevenus)
    await notifier({ utilisateurId: id, type: 'preparation', titre: `Préparation validée : chantier ${p.chantier.numero}`, texte: 'Prête à planifier.', lien: lienFiche(p.id), par: nomDe(u) })
  ok(res, await dto(await trouver(p.id, u), u))
})

/** Le superviseur renvoie à corriger (avant ou après validation), avec un motif */
preparationsRouter.post('/:id/corriger', validate({ params: idParams, body: z.object({ motif: z.string().trim().min(1, 'Précisez le motif de retour').max(2000) }) }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  if (!superviseur(u)) throw new ForbiddenError()
  if (p.statut !== 'À valider' && !validee(p.statut)) throw new ConflictError('La préparation n’est ni à valider ni validée')
  const { motif } = res.locals.body as { motif: string }
  await prisma.preparationChantier.update({
    where: { id: p.id },
    data: { statut: 'À corriger', motifRetour: motif, superviseurId: u.id, valideLe: null, reponseLe: null, motifRefus: null },
  })
  await noter(p.id, u, 'À corriger', `Renvoyée à corriger : ${motif}`)
  if (p.referentId) {
    const referent = await prisma.utilisateur.findUnique({ where: { id: p.referentId } })
    if (referent?.actif && referent.id !== u.id) await prevenir(referent, `Préparation à corriger : chantier ${p.chantier.numero}`, `Motif : ${motif}`, lienFiche(p.id), u)
  }
  ok(res, await dto(await trouver(p.id, u), u))
})

/** Fil de suivi : commentaire à l'étape en cours (jamais de code d'accès) */
preparationsRouter.post('/:id/suivi', validate({ params: idParams, body: z.object({ texte: z.string().trim().min(1).max(2000) }) }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  await noter(p.id, u, p.statut, (res.locals.body as { texte: string }).texte)
  await prisma.preparationChantier.update({ where: { id: p.id }, data: { updatedAt: new Date() } })
  ok(res, await dto(await trouver(p.id, u), u))
})


/** Relance du référent par mail (et notification), avec un message facultatif du bureau */
preparationsRouter.post('/:id/relancer', validate({ params: idParams, body: z.object({ message: z.string().trim().max(2000).optional() }) }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  if (!peutRelancer(p.statut, u, p)) throw new ForbiddenError('La relance est possible tant que l’avis du référent est attendu')
  const referent = await prisma.utilisateur.findUnique({ where: { id: p.referentId! } })
  if (!referent?.actif) throw new ConflictError('Le référent n’a plus accès à GKF : choisissez-en un autre puis sollicitez-le')
  const { message } = res.locals.body as { message?: string }
  const quand = jourFr(isoDate(p.reponseAttendueLe))
  await noter(p.id, u, 'Avis demandé', `Relance envoyée par mail à ${nomDe(referent)}${message ? ` : ${message}` : ''}`)
  await prisma.preparationChantier.update({ where: { id: p.id }, data: { updatedAt: new Date() } })
  await prevenir(
    referent,
    `Relance — Avis technique : chantier ${p.chantier.numero}`,
    [
      ...(message ? [message, ''] : []),
      `Votre avis technique est attendu${quand ? ` pour le ${quand}` : ''} : équipe, durée et moyens nécessaires.`,
      `Chantier ${p.chantier.numero}${p.chantier.designation ? ` – ${p.chantier.designation}` : ''}, ${[p.chantier.adresse, p.chantier.codePostal, p.chantier.ville].filter(Boolean).join(' ')}.`,
      ...(p.pieces.length ? [`${p.pieces.length} photo${p.pieces.length > 1 ? 's ou documents joints' : ' ou document joint'} à consulter sur la fiche.`] : []),
    ].join('\n'),
    lienFiche(p.id),
    u,
  )
  ok(res, await dto(await trouver(p.id, u), u))
})

// ─── Photos et documents ─────────────────────────────────────

const pieceParams = z.object({ pieceId: z.string().min(1) })

/** Ajout d'un fichier (corps brut, nom d'origine dans l'en-tête X-Nom-Fichier) */
preparationsRouter.post('/:id/pieces', validate({ params: idParams }), corpsPiece, async (req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  if (!peutJoindre(p.statut, u, p)) throw new ForbiddenError(validee(p.statut) ? 'La préparation est validée : rouvrez-la pour ajouter des pièces' : undefined)
  if (p.pieces.length >= PIECES_MAX_PREPARATION) throw new ConflictError(`${PIECES_MAX_PREPARATION} pièces jointes au plus par préparation`)
  const contenu = req.body as Buffer
  if (!Buffer.isBuffer(contenu) || !contenu.length) throw new ValidationError(null, 'Fichier vide')
  const { nom, type, ext } = lireNom(req.header('x-nom-fichier'))
  const fichier = await ecrirePiece(contenu, ext)
  const ordre = p.pieces.reduce((m, x) => Math.max(m, x.ordre + 1), 0)
  await prisma.piecePreparation.create({ data: { preparationId: p.id, nom, type, taille: contenu.length, fichier, ajouteParNom: nomDe(u), ordre } }).catch(async (err) => {
    await effacerPieces([fichier])
    throw err
  })
  ok(res, await dto(await trouver(p.id, u), u))
})

/** Ouverture (PDF, images) ou téléchargement : réservé aux personnes qui lisent la fiche */
preparationsRouter.get('/pieces/:pieceId', validate({ params: pieceParams }), async (_req, res) => {
  const u = res.locals.user!
  const x = await prisma.piecePreparation.findUnique({ where: { id: res.locals.params.pieceId } })
  if (!x) throw new NotFoundError('Pièce introuvable')
  await trouver(x.preparationId, u)
  const affichable = TYPES_AFFICHABLES.has(x.type)
  // Comme les pièces d'intervention : la visionneuse PDF a besoin de lever la CSP stricte ; le reste est isolé
  if (x.type === 'application/pdf') res.removeHeader('Content-Security-Policy')
  else res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
  res.setHeader('Content-Type', affichable ? x.type : 'application/octet-stream')
  res.setHeader('Content-Disposition', `${affichable ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(x.nom)}`)
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
  res.sendFile(path.join(dossierPieces(), path.basename(x.fichier)))
})

/** Commentaire sous la photo et cases de diffusion */
preparationsRouter.patch(
  '/pieces/:pieceId',
  validate({
    params: pieceParams,
    body: z.object({
      commentaire: z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.string().trim().max(2000).nullable()).optional(),
      diffuserEquipe: z.boolean().optional(),
      diffuserSousTraitant: z.boolean().optional(),
    }),
  }),
  async (_req, res) => {
    const u = res.locals.user!
    const x = await prisma.piecePreparation.findUnique({ where: { id: res.locals.params.pieceId } })
    if (!x) throw new NotFoundError('Pièce introuvable')
    const p = await trouver(x.preparationId, u)
    // Commentaire et diffusion se règlent encore au moment de l'envoi de la fiche validée
    if (!peutJoindre(p.statut, u, p) && !peutDiffuser(p.statut, u)) throw new ForbiddenError()
    await prisma.piecePreparation.update({ where: { id: x.id }, data: res.locals.body as Prisma.PiecePreparationUpdateInput })
    ok(res, await dto(await trouver(p.id, u), u))
  },
)

/** Nouvel ordre des pièces (toutes les pièces de la fiche, dans l'ordre voulu) */
preparationsRouter.put('/:id/pieces/ordre', validate({ params: idParams, body: z.object({ ids: z.array(z.string().min(1)).max(100) }) }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  if (!peutJoindre(p.statut, u, p)) throw new ForbiddenError()
  const { ids: ordre } = res.locals.body as { ids: string[] }
  const actuelles = new Set(p.pieces.map((x) => x.id))
  if (ordre.length !== actuelles.size || !ordre.every((i) => actuelles.has(i))) throw new ConflictError('La liste des pièces a changé : rechargez la fiche')
  await prisma.$transaction(ordre.map((id, i) => prisma.piecePreparation.update({ where: { id }, data: { ordre: i } })))
  ok(res, await dto(await trouver(p.id, u), u))
})

preparationsRouter.delete('/pieces/:pieceId', validate({ params: pieceParams }), async (_req, res) => {
  const u = res.locals.user!
  const x = await prisma.piecePreparation.findUnique({ where: { id: res.locals.params.pieceId } })
  if (!x) throw new NotFoundError('Pièce introuvable')
  const p = await trouver(x.preparationId, u)
  if (!peutJoindre(p.statut, u, p)) throw new ForbiddenError()
  await prisma.piecePreparation.delete({ where: { id: x.id } })
  await effacerPieces([x.fichier])
  ok(res, await dto(await trouver(p.id, u), u))
})

// ─── Diffusion de la fiche validée ───────────────────────────

const ENVOYABLE: readonly string[] = ['Validée', 'Transmise']

/** Mail de mission tel qu'il partira : destinataires, contenu, photos jointes, et ce qui empêche l'envoi */
async function preparerMission(p: Fiche, u: Utilisateur) {
  const s = saisie(p)
  const st = s.organisation === 'Sous-traitance'
  const a: { nom: string; email: string }[] = []
  const sansMail: string[] = []
  const ids = [...new Set([s.chefEquipeId, ...s.membresIds].filter((x): x is string => !!x))]
  const equipe = !st && ids.length ? await prisma.intervenant.findMany({ where: { id: { in: ids } }, select: { id: true, nom: true, email: true } }) : []
  const enOrdre = ids.map((id) => equipe.find((m) => m.id === id)).filter((m) => !!m)
  if (st) {
    if (p.sousTraitant) {
      const nom = p.sousTraitant.societe || p.sousTraitant.nom
      if (p.sousTraitant.email?.trim()) a.push({ nom, email: p.sousTraitant.email.trim() })
      else sansMail.push(nom)
    }
  } else
    for (const m of enOrdre.filter((m) => !s.destinatairesIds || s.destinatairesIds.includes(m.id))) {
      if (m.email?.trim()) a.push({ nom: m.nom, email: m.email.trim() })
      else sansMail.push(m.nom)
    }
  const bloquants: string[] = []
  if (!validee(p.statut)) bloquants.push('Préparation à valider d’abord (onglet 3)')
  else if (!ENVOYABLE.includes(p.statut)) bloquants.push(p.statut === 'Acceptée' ? 'Commande déjà acceptée par le sous-traitant' : 'Commande refusée : rouvrir la préparation pour changer de sous-traitant')
  if (!a.length)
    bloquants.push(
      st
        ? p.sousTraitant
          ? 'Adresse mail du sous-traitant à renseigner (fiche intervenant)'
          : 'Choisir le sous-traitant'
        : 'Au moins un destinataire avec une adresse mail (fiche technicien)',
    )
  const sansCommentaire = piecesSansCommentaire(s.organisation, p.pieces)
  if (sansCommentaire.length) bloquants.push(`Commenter chaque photo cochée pour ${st ? 'le sous-traitant' : 'l’équipe'} (${sansCommentaire.length} sans commentaire)`)
  const jointes = piecesDiffusees(s.organisation, p.pieces).map((x, i) => ({
    ...x,
    nomJoint: x.type.startsWith('image/') ? `Photo ${i + 1}${path.extname(x.nom).toLowerCase() || '.jpg'}` : x.nom,
  }))
  const chef = !st && s.chefEquipeId ? (enOrdre.find((m) => m.id === s.chefEquipeId)?.nom ?? null) : null
  const contenu = contenuMission(
    {
      sousTraitance: st,
      numero: p.chantier.numero,
      adresse: [p.chantier.adresse, p.chantier.codePostal, p.chantier.ville].filter(Boolean).join(' '),
      client: p.chantier.client.nom,
      activite: [categorie.label(p.chantier.categorie), s.typeActivite].filter(Boolean).join(' / '),
      dateDebut: p.dateDebut,
      dateFin: p.dateFin,
      heureRdv: s.heureRdv,
      descriptif: s.descriptif,
      specificites: s.specificites,
      moyens: [...s.materiel, ...(s.autreMateriel ? [s.autreMateriel] : []), ...(s.besoinCordiste ? ['Cordiste requis'] : [])],
      chef,
      membres: enOrdre.filter((m) => m.id !== s.chefEquipeId).map((m) => m.nom),
      dureeJours: s.dureeJours,
      heuresParJour: s.heuresParJour,
      materiaux: s.materiaux,
      contactSite: s.contactSite,
      telephoneSite: s.telephoneSite,
      accesTexte: s.accesTexte,
      parcours: s.parcoursAcces,
      bonAdci: s.bonAdci,
      forfaitHT: s.forfaitHT,
      repartitionFournitures: s.repartitionFournitures,
      version: p.envois + 1,
      photos: jointes.map((x) => ({ nom: x.nomJoint, commentaire: x.commentaire })),
    },
    await signaturesDe(u),
  )
  return { a, sansMail, contenu, jointes, bloquants }
}

/** Envoi par le serveur ; une erreur d'envoi devient un message lisible */
async function envoyer(a: string[], c: Contenu, pieces: { nom: string; type: string; chemin: string; taille: number }[] = []) {
  try {
    await envoyerMail({ a, objet: c.objet, corps: enTexte(c), html: enHtml(c), pieces })
  } catch (err) {
    logger.warn({ err }, 'Mail de préparation non envoyé')
    throw new ConflictError(`Envoi impossible : ${err instanceof Error ? err.message : 'erreur inconnue'}`)
  }
}

/** Aperçu du mail de mission (aucun envoi) */
preparationsRouter.get('/:id/diffusion', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  const m = await preparerMission(p, u)
  ok(res, { a: m.a, sansMail: m.sansMail, objet: m.contenu.objet, html: enHtml(m.contenu), pieces: m.jointes.map((x) => x.nomJoint), bloquants: m.bloquants })
})

/** Envoi de la fiche validée à l'équipe ou au sous-traitant (renvoi possible : nouvelle version) */
preparationsRouter.post('/:id/diffuser', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  if (!peutDiffuser(p.statut, u)) throw new ForbiddenError(validee(p.statut) ? undefined : 'La préparation doit être validée avant l’envoi')
  const m = await preparerMission(p, u)
  if (m.bloquants.length) throw new ValidationError({ bloquants: m.bloquants }, `Envoi impossible : ${m.bloquants.join(' · ')}`)
  await envoyer(
    m.a.map((x) => x.email),
    m.contenu,
    m.jointes.map((x) => ({ nom: x.nomJoint, type: x.type, chemin: path.join(dossierPieces(), path.basename(x.fichier)), taille: x.taille })),
  )
  await prisma.preparationChantier.update({ where: { id: p.id }, data: { statut: 'Transmise', envois: { increment: 1 }, transmiseLe: new Date(), transmiseParNom: nomDe(u) } })
  await noter(
    p.id,
    u,
    'Transmise',
    `${p.envois ? `Fiche renvoyée (version ${p.envois + 1})` : 'Fiche envoyée'} par mail à ${m.a.map((x) => x.nom).join(', ')}${m.jointes.length ? ` · ${m.jointes.length} pièce${m.jointes.length > 1 ? 's' : ''} jointe${m.jointes.length > 1 ? 's' : ''}` : ''}${m.sansMail.length ? ` · sans adresse mail, à prévenir autrement : ${m.sansMail.join(', ')}` : ''}`,
  )
  if (p.referentId && p.referentId !== u.id)
    await notifier({ utilisateurId: p.referentId, type: 'preparation', titre: `Fiche transmise : chantier ${p.chantier.numero}`, texte: `Envoyée à ${m.a.map((x) => x.nom).join(', ')}.`, lien: lienFiche(p.id), par: nomDe(u) })
  ok(res, await dto(await trouver(p.id, u), u))
})

/** Réponse du sous-traitant (reçue par mail ou téléphone), saisie par le bureau */
preparationsRouter.post(
  '/:id/reponse',
  validate({ params: idParams, body: z.object({ reponse: z.enum(['Acceptée', 'Refusée']), motif: z.string().trim().max(2000).optional() }) }),
  async (_req, res) => {
    const u = res.locals.user!
    const p = await trouver(res.locals.params.id, u)
    if (!peutDiffuser(p.statut, u)) throw new ForbiddenError()
    if (p.organisation !== 'Sous-traitance') throw new ConflictError('La réponse ne concerne que la sous-traitance')
    if (p.statut !== 'Transmise') throw new ConflictError('Envoyez d’abord la commande au sous-traitant')
    const { reponse, motif } = res.locals.body as { reponse: 'Acceptée' | 'Refusée'; motif?: string }
    if (reponse === 'Refusée' && !motif) throw new ValidationError({ body: { fieldErrors: { motif: ['Précisez le motif du refus'] } } })
    await prisma.preparationChantier.update({ where: { id: p.id }, data: { statut: reponse, reponseLe: new Date(), motifRefus: reponse === 'Refusée' ? motif : null } })
    const qui = p.sousTraitant ? p.sousTraitant.societe || p.sousTraitant.nom : 'Le sous-traitant'
    await noter(
      p.id,
      u,
      reponse,
      reponse === 'Acceptée' ? `${qui} a accepté la commande${motif ? ` : ${motif}` : ''}. Vérifier les accès et moyens avant planification.` : `${qui} a refusé la commande : ${motif}`,
    )
    const prevenus = new Set([p.referentId, p.superviseurId].filter((x): x is string => !!x && x !== u.id))
    for (const id of prevenus)
      await notifier({ utilisateurId: id, type: 'preparation', titre: `Commande ${reponse === 'Acceptée' ? 'acceptée' : 'refusée'} : chantier ${p.chantier.numero}`, texte: `${qui}${motif ? ` · ${motif}` : ''}`, lien: lienFiche(p.id), par: nomDe(u) })
    ok(res, await dto(await trouver(p.id, u), u))
  },
)

// ─── Bons de commande de matériaux ───────────────────────────

const BONS_MAX = 20
const bonParams = z.object({ bonId: z.string().min(1) })

async function trouverBon(bonId: string, u: Utilisateur) {
  const b = await prisma.bonFournisseurPreparation.findUnique({ where: { id: bonId }, select: { preparationId: true } })
  if (!b) throw new NotFoundError('Bon introuvable')
  const p = await trouver(b.preparationId, u)
  if (!peutCommander(u)) throw new ForbiddenError()
  return { p, bon: p.bonsFournisseur.find((x) => x.id === bonId)! }
}

/** Nouveau bon, prérempli depuis la fiche (adresse du chantier, chef d'équipe, date de début, contact) */
preparationsRouter.post('/:id/bons', validate({ params: idParams }), async (_req, res) => {
  const u = res.locals.user!
  const p = await trouver(res.locals.params.id, u)
  if (!peutCommander(u)) throw new ForbiddenError()
  if (p.bonsFournisseur.length >= BONS_MAX) throw new ConflictError(`${BONS_MAX} bons au plus par préparation`)
  await prisma.bonFournisseurPreparation.create({
    data: {
      preparationId: p.id,
      lieu: [p.chantier.adresse, p.chantier.codePostal, p.chantier.ville].filter(Boolean).join(' ') || null,
      equipe: p.organisation === 'Équipe interne' && p.chefEquipe ? `Équipe ${p.chefEquipe.nom}` : null,
      dateSouhaitee: p.dateDebut,
      contactLogistique: [nomDe(u), u.telephone].filter(Boolean).join(' · '),
      lignes: [],
    },
  })
  await noter(p.id, u, p.statut, 'Bon de commande de matériaux créé')
  ok(res, await dto(await trouver(p.id, u), u))
})

const bonSchema = z
  .object({
    fournisseurId: z.string().min(1).nullable(),
    modeRemise: z.enum(MODES_REMISE),
    lieu: texte(300),
    equipe: texte(200),
    creneau: texte(100),
    bonAdci: texte(50),
    dateSouhaitee: date,
    contactLogistique: texte(200),
    lignes: z
      .array(z.object({ article: z.string().trim().max(200), quantite: z.number().min(0).max(1_000_000).nullable(), unite: z.string().trim().max(30) }))
      .max(50),
    verifie: z.boolean(),
  })
  .partial()

preparationsRouter.patch('/bons/:bonId', validate({ params: bonParams, body: bonSchema }), async (_req, res) => {
  const u = res.locals.user!
  const { p, bon } = await trouverBon(res.locals.params.bonId, u)
  const { dateSouhaitee, lignes, ...reste } = res.locals.body as z.infer<typeof bonSchema>
  const data: Prisma.BonFournisseurPreparationUncheckedUpdateInput = {
    ...reste,
    ...(dateSouhaitee !== undefined ? { dateSouhaitee: toDate(dateSouhaitee) } : {}),
    ...(lignes !== undefined ? { lignes: lignes.filter((l) => l.article || l.quantite != null || l.unite) } : {}),
  }
  // Un bon déjà transmis et modifié repart en brouillon : il faudra le retransmettre
  const avant = bonDto(bon)
  const change = Object.entries(res.locals.body as Record<string, unknown>).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(avant[k as keyof BonFournisseur]))
  if (bon.statut === 'Transmis' && change) data.statut = 'Brouillon'
  try {
    await prisma.bonFournisseurPreparation.update({ where: { id: bon.id }, data })
  } catch (err) {
    if ((err as { code?: string }).code === 'P2003') throw new ValidationError({ body: { formErrors: ['Fournisseur introuvable'] } })
    throw err
  }
  if (data.statut === 'Brouillon') await noter(p.id, u, p.statut, `Bon ${bon.bonAdci ?? ''} modifié après transmission : à retransmettre`)
  ok(res, await dto(await trouver(p.id, u), u))
})

preparationsRouter.delete('/bons/:bonId', validate({ params: bonParams }), async (_req, res) => {
  const u = res.locals.user!
  const { p, bon } = await trouverBon(res.locals.params.bonId, u)
  if (bon.statut === 'Transmis') throw new ConflictError('Bon déjà transmis au fournisseur : il ne peut plus être supprimé')
  await prisma.bonFournisseurPreparation.delete({ where: { id: bon.id } })
  ok(res, await dto(await trouver(p.id, u), u))
})

async function preparerBon(p: Fiche, bon: Bon, u: Utilisateur) {
  const b = bonDto(bon)
  const contenu = contenuBon(
    {
      numeroChantier: p.chantier.numero,
      adresseChantier: [p.chantier.adresse, p.chantier.codePostal, p.chantier.ville].filter(Boolean).join(' '),
      bonAdci: b.bonAdci,
      modeRemise: b.modeRemise,
      lieu: b.lieu,
      equipe: b.equipe,
      creneau: b.creneau,
      dateSouhaitee: bon.dateSouhaitee,
      contactLogistique: b.contactLogistique,
      lignes: b.lignes,
    },
    await signaturesDe(u),
  )
  return { b, contenu, bloquants: bloquantsBon(b, p.bonAdci, bon.fournisseur?.email) }
}

/** Aperçu du bon tel qu'il partira au fournisseur (aucun envoi) */
preparationsRouter.get('/bons/:bonId/apercu', validate({ params: bonParams }), async (_req, res) => {
  const u = res.locals.user!
  const { p, bon } = await trouverBon(res.locals.params.bonId, u)
  const m = await preparerBon(p, bon, u)
  ok(res, { a: bon.fournisseur?.email ? [{ nom: bon.fournisseur.nom, email: bon.fournisseur.email }] : [], objet: m.contenu.objet, html: enHtml(m.contenu), bloquants: m.bloquants })
})

preparationsRouter.post('/bons/:bonId/transmettre', validate({ params: bonParams }), async (_req, res) => {
  const u = res.locals.user!
  const { p, bon } = await trouverBon(res.locals.params.bonId, u)
  if (bon.statut === 'Transmis') throw new ConflictError('Bon déjà transmis')
  const m = await preparerBon(p, bon, u)
  if (m.bloquants.length) throw new ValidationError({ bloquants: m.bloquants }, `Envoi impossible : ${m.bloquants.join(' · ')}`)
  await envoyer([bon.fournisseur!.email!.trim()], m.contenu)
  await prisma.bonFournisseurPreparation.update({ where: { id: bon.id }, data: { statut: 'Transmis', transmisLe: new Date(), transmisParNom: nomDe(u) } })
  await noter(p.id, u, p.statut, `Bon fournisseur ${bon.bonAdci} transmis par mail à ${bon.fournisseur!.nom} · ${bon.modeRemise.toLowerCase()}`)
  ok(res, await dto(await trouver(p.id, u), u))
})
