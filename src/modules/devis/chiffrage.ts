// Chiffrage d'un devis dans GKF (onglet Chiffrage et document client) : lignes, coefficients et textes.
// L'enregistrement met à jour le montant HT du devis. Déboursés, coefficients et marge valent null sans l'habilitation
// « Marges » ou « Coûts » ; sans elle, le chiffrage se lit mais ne se modifie pas.
import {
  calculerDevis,
  DOSSIER_DEVIS_VIDE,
  MODELE_DEVIS_DEFAUT,
  NIVEAU_MAX,
  REGLAGE_MODELE_DEVIS,
  type ChiffrageSaisie,
  type DossierDevis,
  type FicheChiffrage,
  type LigneDevis,
  type LigneDevisSaisie,
  type ModeleDevis,
  type PieceDevis,
  type PieceLigneDevis,
  type TypeLigneDevis as TypeLigne,
} from '@gd/shared/devis-chiffrage'
import { TAUX_TVA } from '@gd/shared/lignes-facture'
import { TEXTE_LIGNE_MAX } from '@gd/shared/textes'
import type { OuvrageLigneDetail } from '@gd/shared/ouvrages'
import path from 'node:path'
import express, { Router } from 'express'
import { z } from 'zod'
import { Prisma, StatutADCI, TypeLigneDevis, type Utilisateur } from '../../generated/prisma/client.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { voitCouts, voitMarges } from '../../lib/confidentiel.ts'
import { Role } from '../../lib/labels.ts'
import { dansPerimetre } from '../../lib/perimetre.ts'
import { isUniqueViolation } from '../../lib/prisma-errors.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requirePage, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { lireDetail } from '../ouvrages/routes.ts'
import { AVEC_SUIVI, toDevisDto } from './dto.ts'
import { LIGNES_MAX, lireLignes } from './import-lignes.ts'
import { corpsPiece, lireNom, TYPES_AFFICHABLES } from '../interventions/pieces.ts'
import { dossierPiecesLignes, ecrirePieceLigne, PIECES_MAX_PAR_LIGNE, verifierPieces } from './pieces-lignes.ts'

export const chiffrageRouter = Router()
chiffrageRouter.use(requireAuth, requirePage('devis'))

/** Rôles qui écrivent les devis */
export const ECRIVAINS: Role[] = [Role.DIRECTION, Role.ADMIN, Role.CONDUCTEUR, Role.ADCI]
const voitPrix = (u: Utilisateur | undefined) => voitMarges(u) || voitCouts(u)
/** Étapes qui supposent la validation de la Direction déjà donnée */
const AVANT_VALIDATION: StatutADCI[] = [StatutADCI.NON_TRAITE, StatutADCI.EN_COURS, StatutADCI.EN_ATTENTE_VALIDATION, StatutADCI.A_VENIR, StatutADCI.ANNULE]

/**
 * Pourquoi cette personne ne peut pas modifier le chiffrage (null : elle peut). Un devis reste modifiable à toutes
 * ses étapes, même validé ou déjà envoyé : il ne revient jamais en arrière, on le renvoie au besoin.
 */
export function verrouDe(u: Utilisateur): string | null {
  if (!ECRIVAINS.includes(u.role)) return 'Votre rôle permet de lire le chiffrage, pas de le modifier'
  if (!voitPrix(u)) return 'Le chiffrage se modifie avec l’habilitation « Marges et déboursés » ou « Coûts et coefficients »'
  return null
}

// ─── Modèle ──────────────────────────────────────────────────

const coef = z
  .number({ error: 'Coefficient attendu' })
  .min(0.1, 'Coefficient trop petit')
  .max(100, 'Coefficient trop grand')
  .transform((n) => Math.round(n * 1e4) / 1e4)
const taux = z.number().refine((t) => (TAUX_TVA as readonly number[]).includes(t), 'Taux de TVA inconnu')
const validiteMois = z.number().int().min(1, 'Au moins 1 mois').max(24, '24 mois au plus')
const long = z.string().trim().max(10_000, '10 000 caractères au plus')
const ligneTexte = (max: number) => z.string().trim().max(max, `${max} caractères au plus`)
// Modèle enregistré avant l'ajout de la banque et du règlement : valeurs d'origine
const modeleSchema = z.object({ banque: ligneTexte(100).default(MODELE_DEVIS_DEFAUT.banque), reglement: ligneTexte(150).default(MODELE_DEVIS_DEFAUT.reglement), coefFraisGeneraux: coef, coefMarge: coef, tauxTVA: taux, validiteMois, introduction: long, conditions: long })

export async function lireModele(): Promise<ModeleDevis> {
  const r = await prisma.reglage.findUnique({ where: { cle: REGLAGE_MODELE_DEVIS } })
  const lu = modeleSchema.safeParse(r?.valeur)
  return lu.success ? lu.data : MODELE_DEVIS_DEFAUT
}

/** Modèle d'un nouveau devis (null : la personne ne chiffre pas) */
chiffrageRouter.get('/modele', async (_req, res) => {
  const u = res.locals.user!
  ok(res, verrouDe(u) ? null : await lireModele())
})

chiffrageRouter.put('/modele', requireRole(Role.DIRECTION, Role.ADMIN), validate({ body: modeleSchema }), async (_req, res) => {
  const valeur = res.locals.body as ModeleDevis
  await prisma.reglage.upsert({ where: { cle: REGLAGE_MODELE_DEVIS }, create: { cle: REGLAGE_MODELE_DEVIS, valeur: { ...valeur } }, update: { valeur: { ...valeur } } })
  await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: REGLAGE_MODELE_DEVIS, changements: { valeur: { ...valeur } } } })
  ok(res, valeur)
})

/** Lignes dont la référence est dans la bibliothèque : heures, déboursé et sous-détail du jour ; texte et unité s'ils manquent */
export async function completerOuvrages(lignes: LigneDevisSaisie[], u: Utilisateur, prixDuJour = false): Promise<{ lignes: LigneDevisSaisie[]; connus: number }> {
  const codes = [...new Set(lignes.flatMap((l) => l.reference ?? []))]
  const trouves = await prisma.ouvrage.findMany({ where: { code: { in: codes } }, select: { id: true } })
  const ouvrages = new Map((await Promise.all(trouves.map((o) => lireDetail(o.id, u)))).map((o) => [o.code.toUpperCase(), o]))
  return {
    connus: ouvrages.size,
    lignes: lignes.map((l) => {
      const o = l.reference && ouvrages.get(l.reference.toUpperCase())
      return o ? { ...l, descriptif: l.descriptif || o.descriptif || o.designation, unite: l.unite ?? o.unite, heures: o.heures, debourse: o.debourseSec ?? 0, detail: o.lignes, ...(prixDuJour && { prixForce: null }) } : l
    }),
  }
}

/**
 * Lignes d'un classeur Excel, proposées sans rien enregistrer. Une référence connue de la bibliothèque apporte le déboursé et
 * le sous-détail de l'ouvrage ; la désignation, la quantité et le prix du fichier l'emportent.
 */
chiffrageRouter.post('/lire-excel', express.raw({ type: () => true, limit: '15mb' }), async (req, res) => {
  const u = res.locals.user!
  const verrou = verrouDe(u)
  if (verrou) throw new ForbiddenError(verrou)
  const r = lireLignes(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), (await lireModele()).tauxTVA)
  const { lignes, connus } = await completerOuvrages(r.lignes, u)
  r.lignes = lignes
  if (connus) r.avertissements.unshift(`${connus} ouvrage${connus > 1 ? 's' : ''} de la bibliothèque reconnu${connus > 1 ? 's' : ''} par ${connus > 1 ? 'leur' : 'sa'} référence.`)
  ok(res, r)
})

/** Prix d'achat du jour des articles de la bibliothèque (prix d'achat, sinon PAMP) ; un article inconnu ou sans prix est absent */
chiffrageRouter.post('/prix-articles', validate({ body: z.object({ references: z.array(z.string().max(50)).max(2000) }) }), async (_req, res) => {
  const verrou = verrouDe(res.locals.user!)
  if (verrou) throw new ForbiddenError(verrou)
  const articles = await prisma.article.findMany({ where: { code: { in: (res.locals.body as { references: string[] }).references } }, select: { code: true, prixAchat: true, pamp: true } })
  ok(res, Object.fromEntries(articles.flatMap((a) => {
    const prix = Number(a.prixAchat) > 0 ? Number(a.prixAchat) : Number(a.pamp)
    return prix > 0 ? [[a.code.toUpperCase(), prix]] : []
  })))
})

// ─── Lecture ─────────────────────────────────────────────────

const TYPES = { titre: TypeLigneDevis.TITRE, sousTitre: TypeLigneDevis.SOUS_TITRE, ligne: TypeLigneDevis.LIGNE, note: TypeLigneDevis.NOTE } as const
const typeDe = (t: TypeLigneDevis) => (Object.keys(TYPES) as TypeLigne[]).find((k) => TYPES[k] === t)!

const lignesAdresse = (...l: (string | null | undefined)[]) => l.map((x) => x?.trim()).filter(Boolean).join('\n')

const jour = z.iso.date().nullable()
const heure = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure attendue (HH:MM)')
  .nullable()
const dossierSchema = z.object({
  numeroMarche: ligneTexte(100),
  numeroEngagement: ligneTexte(100),
  banque: ligneTexte(100),
  reglement: ligneTexte(150),
  prixRevisables: z.boolean(),
  contacts: z.array(z.string().min(1).max(50)).max(20, '20 contacts au plus'),
  retraitDossier: jour,
  limiteQuestions: jour,
  limiteQuestionsHeure: heure,
  remiseOffre: jour,
  remiseOffreHeure: heure,
  ouverturePlis: jour,
  ouverturePlisHeure: heure,
  debutTravaux: jour,
  finTravaux: jour,
})
export function dossierDe(valeur: unknown): DossierDevis {
  const lu = dossierSchema.safeParse(valeur)
  return lu.success ? lu.data : DOSSIER_DEVIS_VIDE
}

/** Contacts du devis, dans l'ordre choisi : ceux d'un autre client (client changé) ou supprimés sont ignorés */
export async function contactsDuDevis(dossier: DossierDevis, clientId: string) {
  if (!dossier.contacts.length) return []
  const trouves = await prisma.contact.findMany({ where: { id: { in: dossier.contacts }, clientId }, select: { id: true, nom: true, email: true } })
  return dossier.contacts.flatMap((id) => trouves.filter((c) => c.id === id))
}

async function lireFiche(id: string, u: Utilisateur): Promise<FicheChiffrage> {
  const d = await prisma.devis.findFirst({
    where: { id, ...dansPerimetre(u, 'devis') },
    include: { client: true, chargeAffaires: true, conducteur: true, chiffrage: { include: { lignes: { orderBy: { ordre: 'asc' } } } } },
  })
  if (!d) throw new NotFoundError('Devis introuvable')
  const prix = voitPrix(u)
  const suivi = d.chargeAffaires ?? d.conducteur
  const c = d.chiffrage
  const k = c && { coefFraisGeneraux: Number(c.coefFraisGeneraux), coefMarge: Number(c.coefMarge) }
  const lignes = (c?.lignes ?? []).map((l): LigneDevis & { detail: OuvrageLigneDetail[] | null } => ({
    type: typeDe(l.type),
    niveau: l.niveau,
    sautPage: l.sautPage,
    reference: l.reference,
    descriptif: l.descriptif,
    unite: l.unite,
    quantite: Number(l.quantite),
    heures: Number(l.heures),
    debourse: Number(l.debourse),
    prixForce: l.prixForce === null ? null : Number(l.prixForce),
    tauxTVA: Number(l.tauxTVA),
    detail: l.detail as unknown as OuvrageLigneDetail[] | null,
    pieces: (l.pieces as unknown as PieceLigneDevis[] | null) ?? [],
  }))
  const calcul = k && calculerDevis(lignes, k)
  const dossier = dossierDe(c?.dossier)
  const contacts = await contactsDuDevis(dossier, d.clientId)
  return {
    devis: {
      numero: d.numero,
      valide: !AVANT_VALIDATION.includes(d.statutADCI),
      descriptif: d.descriptif,
      clientNom: d.client.nom,
      clientAdresse: lignesAdresse(d.client.adresse, [d.client.codePostal, d.client.ville].filter(Boolean).join(' ')),
      site: lignesAdresse(d.adresse, [d.codePostal, d.ville].filter(Boolean).join(' ')),
      suiviPar: suivi && { nom: `${suivi.prenom} ${suivi.nom}`.trim(), email: suivi.email },
      contact: contacts[0] ? { nom: contacts[0].nom, email: contacts[0].email } : null,
    },
    chiffrage:
      c && k && calcul
        ? {
            objet: c.objet,
            references: c.references,
            dossier: { ...dossier, contacts: contacts.map((x) => x.id) },
            validiteMois: c.validiteMois,
            date: c.date.toISOString().slice(0, 10),
            introduction: c.introduction,
            conditions: c.conditions,
            coefficients: prix ? k : null,
            lignes: lignes.map((l, i) => ({ ...l, ...calcul.lignes[i], ...(!prix && { debourse: null, prixForce: null, detail: null }) })),
            totaux: calcul.totaux,
            rentabilite: prix ? calcul.rentabilite : null,
            majLe: c.updatedAt.toISOString(),
          }
        : null,
    modele: prix ? await lireModele() : null,
    verrou: verrouDe(u),
  }
}

/** Devis dont les lignes peuvent être reprises : recherche par numéro, client, lieu, objet ou texte d'une ligne */
chiffrageRouter.get('/pieces', validate({ query: z.object({ q: z.string().trim().max(100).default(''), sauf: z.string().max(50).default('') }) }), async (_req, res) => {
  const u = res.locals.user!
  const verrou = verrouDe(u)
  if (verrou) throw new ForbiddenError(verrou)
  const { q, sauf } = res.locals.query as { q: string; sauf: string }
  const devis = await prisma.devis.findMany({
    where: {
      AND: [
        dansPerimetre(u, 'devis'),
        { id: { not: sauf }, chiffrage: { lignes: { some: { type: 'LIGNE' } } } },
        ...q.split(/\s+/).filter(Boolean).map((m) => ({
          OR: [
            { numero: { contains: m } },
            { client: { nom: { contains: m } } },
            { adresse: { contains: m } },
            { ville: { contains: m } },
            { chiffrage: { OR: [{ objet: { contains: m } }, { lignes: { some: { descriptif: { contains: m } } } }] } },
          ],
        })),
      ],
    },
    orderBy: { chiffrage: { updatedAt: 'desc' } },
    take: 50,
    select: { id: true, numero: true, adresse: true, ville: true, montantHT: true, client: { select: { nom: true } }, chiffrage: { select: { objet: true, date: true, _count: { select: { lignes: { where: { type: 'LIGNE' } } } } } } },
  })
  ok(
    res,
    devis.map((d): PieceDevis => ({
      id: d.id,
      numero: d.numero,
      objet: d.chiffrage!.objet,
      client: d.client.nom,
      lieu: [d.adresse, d.ville].filter(Boolean).join(' '),
      date: d.chiffrage!.date.toISOString().slice(0, 10),
      montantHT: d.montantHT === null ? null : Number(d.montantHT),
      nbLignes: d.chiffrage!._count.lignes,
    })),
  )
})

const idParams = z.object({ id: z.string().min(1) })
// ─── Fichiers joints aux lignes ──────────────────────────────

/** Dépôt d'un fichier (corps brut, nom dans X-Nom-Fichier) ; il est rattaché à la ligne à l'enregistrement du devis */
chiffrageRouter.post('/fichiers-ligne', corpsPiece, async (req, res) => {
  const verrou = verrouDe(res.locals.user!)
  if (verrou) throw new ForbiddenError(verrou)
  const { nom, type, ext } = lireNom(req.header('x-nom-fichier'))
  const contenu = req.body as Buffer
  if (!Buffer.isBuffer(contenu) || !contenu.length) throw new ValidationError(undefined, 'Fichier vide')
  const fichier = await ecrirePieceLigne(contenu, ext)
  const p = await prisma.pieceLigneDevis.create({ data: { nom, type, taille: contenu.length, fichier, ajouteParId: res.locals.user!.id }, select: { id: true, nom: true, type: true, taille: true } })
  ok(res, p, { status: 201 })
})

/** PDF et images s'ouvrent dans le navigateur (et s'impriment sur le devis) ; les autres fichiers sont téléchargés */
chiffrageRouter.get('/fichiers-ligne/:pieceId', validate({ params: z.object({ pieceId: z.string().min(1).max(50) }) }), async (_req, res) => {
  const p = await prisma.pieceLigneDevis.findUnique({ where: { id: res.locals.params.pieceId } })
  if (!p) throw new NotFoundError('Fichier introuvable')
  const affichable = TYPES_AFFICHABLES.has(p.type)
  if (p.type === 'application/pdf') res.removeHeader('Content-Security-Policy')
  else res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
  res.setHeader('Content-Type', affichable ? p.type : 'application/octet-stream')
  res.setHeader('Content-Disposition', `${affichable ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(p.nom)}`)
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
  // Nom de fichier généré par le serveur (uuid) : pas de risque de sortie du dossier de stockage
  res.sendFile(path.join(dossierPiecesLignes(), path.basename(p.fichier)))
})

chiffrageRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  ok(res, await lireFiche(res.locals.params.id as string, res.locals.user!))
})

// ─── Écriture ────────────────────────────────────────────────

const nombre = (max: number, decimales = 1e4) =>
  z
    .number({ error: 'Nombre attendu' })
    .min(0, 'Ne peut pas être négatif')
    .max(max, 'Trop grand')
    .transform((n) => Math.round((n + Number.EPSILON) * decimales) / decimales)
const texteOuNull = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `${max} caractères au plus`)
    .nullable()
    .transform((v) => v || null)

/** Sous-détail figé : repris tel que l'API des ouvrages l'a donné, sans autre champ */
const detailSchema: z.ZodType<OuvrageLigneDetail> = z.lazy(() =>
  z.object({
    id: z.string().max(50),
    nature: z.enum(['composant', 'ouvrage', 'texte']),
    poste: z.enum(['MO', 'FRE', 'ENG', 'LOC', 'INT', 'ST', 'AF']).nullable(),
    reference: z.string().max(50).nullable(),
    designation: z.string().max(300),
    unite: z.string().max(20).nullable(),
    quantite: z.number(),
    prix: z.number().nullable(),
    montant: z.number().nullable(),
    lignes: z.array(detailSchema).max(200),
  }),
)
const ligneSchema = z
  .object({
    type: z.enum(['titre', 'sousTitre', 'ligne', 'note']),
    niveau: z.number().int().min(1).max(NIVEAU_MAX).nullable().default(null),
    sautPage: z.boolean().default(false),
    reference: texteOuNull(50),
    descriptif: z.string().trim().min(1, 'Texte à renseigner sur chaque ligne').max(TEXTE_LIGNE_MAX, '10 000 caractères au plus'),
    unite: texteOuNull(20),
    quantite: nombre(1e6),
    heures: nombre(1e5),
    debourse: nombre(1e7),
    prixForce: nombre(1e7, 100).nullable(),
    tauxTVA: taux,
    detail: z.array(detailSchema).max(200).nullable(),
    pieces: z
      .array(z.object({ id: z.string().min(1).max(50) }).loose())
      .max(PIECES_MAX_PAR_LIGNE, `${PIECES_MAX_PAR_LIGNE} fichiers au plus par ligne`)
      .default([]),
  })
  .transform((l) => (l.type !== 'ligne' ? { ...l, reference: null, unite: null, quantite: 0, heures: 0, debourse: 0, prixForce: null, detail: null } : l))
const saisieSchema = z.object({
  objet: z.string().trim().min(1, 'À renseigner').max(300, '300 caractères au plus'),
  references: z.string().trim().max(300, '300 caractères au plus'),
  dossier: dossierSchema.optional(),
  date: z.iso.date(),
  validiteMois,
  introduction: long,
  conditions: long,
  coefFraisGeneraux: coef,
  coefMarge: coef,
  lignes: z.array(ligneSchema).max(LIGNES_MAX, `${LIGNES_MAX} lignes au plus`),
  majLe: z.iso.datetime().nullable(),
})

/** Lignes d'un ancien devis aux prix du jour : déboursé et sous-détail de la bibliothèque ; un article libre garde son prix */
chiffrageRouter.post('/actualiser-lignes', validate({ body: z.object({ lignes: z.array(ligneSchema).max(LIGNES_MAX) }) }), async (_req, res) => {
  const u = res.locals.user!
  const verrou = verrouDe(u)
  if (verrou) throw new ForbiddenError(verrou)
  ok(res, await completerOuvrages((res.locals.body as { lignes: LigneDevisSaisie[] }).lignes, u, true))
})

const DEPASSE = 'Ce chiffrage a été modifié entre-temps : rouvrez-le avant de le modifier'

chiffrageRouter.put('/:id', validate({ params: idParams, body: saisieSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const v = res.locals.body as ChiffrageSaisie
  const u = res.locals.user!
  // Dernière ligne chiffrée retirée : le devis n'a plus de montant (et non 0 €), il ne peut pas partir en validation.
  // Jamais chiffré (désignation et textes seuls) : un montant saisi sur sa fiche n'est pas touché
  const montantHT = v.lignes.some((l) => l.type === 'ligne') ? calculerDevis(v.lignes, v).totaux.montantHT : null
  if (montantHT !== null && montantHT >= 1e10) throw new ValidationError(undefined, 'Montant trop grand : vérifiez les quantités et les prix')
  const entete = {
    objet: v.objet,
    references: v.references,
    ...(v.dossier && { dossier: { ...v.dossier } }),
    validiteMois: v.validiteMois,
    date: new Date(`${v.date}T00:00:00Z`),
    introduction: v.introduction,
    conditions: v.conditions,
    coefFraisGeneraux: v.coefFraisGeneraux,
    coefMarge: v.coefMarge,
  }
  // Fichiers des lignes : seulement ceux déposés dans l'application, avec leur nom et type en base
  const lignesAvecPieces = await verifierPieces(v.lignes)
  const devis = await prisma
    .$transaction(async (tx) => {
      const d = await tx.devis.findFirst({ where: { id, ...dansPerimetre(u, 'devis') }, select: { statutADCI: true, chiffrage: { select: { id: true, _count: { select: { lignes: { where: { type: 'LIGNE' } } } } } } } })
      if (!d) throw new NotFoundError('Devis introuvable')
      const verrou = verrouDe(u)
      if (verrou) throw new ConflictError(verrou)
      let chiffrageId = d.chiffrage?.id
      if (chiffrageId) {
        const { count } = await tx.devisChiffrage.updateMany({ where: { id: chiffrageId, updatedAt: v.majLe ? new Date(v.majLe) : new Date(0) }, data: entete })
        if (!count) throw new ConflictError(DEPASSE)
        await tx.devisLigne.deleteMany({ where: { chiffrageId } })
      } else {
        if (v.majLe) throw new ConflictError(DEPASSE)
        chiffrageId = (await tx.devisChiffrage.create({ data: { ...entete, devisId: id } })).id
      }
      await tx.devisLigne.createMany({
        data: lignesAvecPieces.map((l, ordre) => ({
          ...l,
          chiffrageId,
          ordre,
          type: TYPES[l.type],
          detail: l.detail ? (l.detail as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          pieces: l.pieces.length ? (l.pieces as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        })),
      })
      return tx.devis.update({ where: { id }, data: montantHT !== null || d.chiffrage?._count.lignes ? { montantHT } : {}, include: AVEC_SUIVI })
    })
    .catch((err: unknown) => {
      throw isUniqueViolation(err) ? new ConflictError(DEPASSE) : err
    })
  ok(res, { fiche: await lireFiche(id, u), devis: toDevisDto(devis) })
})
