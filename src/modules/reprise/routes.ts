// Reprise des données (Paramètres › Reprise des données) : reconnaître les exports de l'ancien logiciel,
// et importer ceux qui n'ont pas d'import ailleurs (contacts, règlements en cours). Les autres fichiers passent
// par l'import de leur module, avec ?nouveaux=1 : seul ce qui n'existe pas encore est créé.
// ?simulation=1 : renvoie ce qui serait fait, sans rien écrire.
import express, { Router } from 'express'
import { cle as cleImport } from '../chantiers/import.ts'
import { parPaquets } from '../../lib/import-referentiel.ts'
import { Role } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import type { Prisma } from '../../generated/prisma/client.ts'
import { situationReprise } from '../factures/routes.ts'
import type { InfosImport } from '../factures/import.ts'
import { detecterType, lireArticles, lireContacts, lireReglements, lireRelances } from './lecture.ts'
import { rapportEcart, TYPES_ECART } from './ecart.ts'
import { importerOuvrages } from '../ouvrages/import.ts'
import { importerPhases } from '../phases/routes.ts'
import { importerTextes } from '../textes/routes.ts'
import { trouverPersonne } from '../chantiers/import.ts'
import { NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { validate } from '../../middleware/validate.ts'
import { z } from 'zod'

export const repriseRouter = Router()
repriseRouter.use(requireAuth, requireRole(Role.DIRECTION, Role.ADMIN))

const fichierBrut = express.raw({ type: () => true, limit: '25mb' })
const corps = (req: express.Request) => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0))
const liste = (noms: Iterable<string>, max = 15) => {
  const t = [...noms]
  return `${t.slice(0, max).join(', ')}${t.length > max ? '…' : ''}`
}

/** Ce que contient déjà la base, pour suivre l'avancement de la reprise */
repriseRouter.get('/etat', async (_req, res) => {
  const [clients, contacts, chantiers, devis, interventions, factures, reglements, articles, ouvrages, phases, textes] = await Promise.all([
    prisma.client.count(),
    prisma.contact.count(),
    prisma.chantier.count(),
    prisma.devis.count(),
    prisma.intervention.count(),
    prisma.facture.count(),
    prisma.reglement.count(),
    prisma.article.count(),
    prisma.ouvrage.count(),
    prisma.phaseModele.count(),
    prisma.texteModele.count(),
  ])
  ok(res, { clients, contacts, chantiers, devis, interventions, factures, reglements, articles, ouvrages, phases, textes })
})

/** Type de l'export d'après son en-tête (null : non reconnu) */
repriseRouter.post('/detecter', fichierBrut, async (req, res) => {
  ok(res, detecterType(corps(req)))
})

/**
 * Contacts : chaque contact est rattaché au client dont la raison sociale est sa « Société ».
 * Un contact déjà présent chez ce client (même nom) n'est pas recréé ; une société absente des clients
 * (fournisseur, sous-traitant…) est signalée et ignorée.
 */
repriseRouter.post('/contacts', fichierBrut, async (req, res) => {
  const simulation = req.query.simulation === '1'
  const { lignes, erreurs } = lireContacts(corps(req))
  const [clients, existants] = await Promise.all([
    prisma.client.findMany({ select: { id: true, nom: true } }),
    prisma.contact.findMany({ select: { clientId: true, nom: true } }),
  ])
  const clientParCle = new Map(clients.map((c) => [cleImport(c.nom), c]))
  const deja = new Set(existants.map((c) => `${c.clientId}|${cleImport(c.nom)}`))

  const creations: { ligne: number; clientId: string; client: string; nom: string; email: string | null; telPortable: string | null }[] = []
  const absentes = new Map<string, number>()
  let inchanges = 0
  for (const l of lignes) {
    const client = clientParCle.get(cleImport(l.societe))
    if (!client) {
      absentes.set(l.societe, (absentes.get(l.societe) ?? 0) + 1)
      continue
    }
    const k = `${client.id}|${cleImport(l.nom)}`
    if (deja.has(k)) {
      inchanges++
      continue
    }
    deja.add(k)
    creations.push({ ligne: l.ligne, clientId: client.id, client: client.nom, nom: l.nom, email: l.email, telPortable: l.telephone })
  }

  if (!simulation)
    await parPaquets(creations, 200, (paquet) => prisma.contact.createMany({ data: paquet.map(({ ligne: _l, client: _c, ...c }) => c) }))

  const sansClient = [...absentes.values()].reduce((s, n) => s + n, 0)
  const notes = [
    sansClient &&
      `${sansClient} contact(s) de ${absentes.size} société(s) absente(s) des clients (fournisseurs, sous-traitants…) ne sont pas repris : ${liste(absentes.keys())}`,
    'Un contact déjà présent chez son client (même nom) n’est pas recréé.',
  ].filter((n): n is string => !!n)

  ok(res, {
    simulation,
    total: lignes.length + erreurs.length,
    crees: creations.length,
    misAJour: 0,
    inchanges,
    ignores: erreurs.length + sansClient,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes,
    apercu: creations.slice(0, 8).map((c) => ({ ligne: c.ligne, code: null, nom: c.nom, famille: c.client, ville: c.email })),
  })
})

/**
 * Règlements en cours : pour chaque facture déjà importée, la part des « Règlements perçus » qui manque
 * encore dans l'application est ajoutée (une seule fois). Le chargé d'affaires ADCI (sinon vide, jamais un nom
 * par défaut), le type (Facture, Acompte, Situation N°x) et l'établissement sont repris. Une facture absente est
 * signalée (importez d'abord les factures).
 */
repriseRouter.post('/reglements', fichierBrut, async (req, res) => {
  const simulation = req.query.simulation === '1'
  const { lignes, erreurs } = lireReglements(corps(req))
  const factures = await prisma.facture.findMany({
    where: { numero: { in: lignes.map((l) => l.numero) } },
    select: { id: true, numero: true, situation: true, etablissement: true, infosImport: true, reglements: { select: { montant: true } } },
  })
  const parNumero = new Map(factures.map((f) => [f.numero.toUpperCase(), f]))
  const aujourdhui = new Date(new Date().toISOString().slice(0, 10))

  const creations: { ligne: number; factureId: string; numero: string; date: Date; montant: number }[] = []
  const misesAJour: { id: string; data: Prisma.FactureUpdateInput }[] = []
  const absentes: string[] = []
  let inchanges = 0
  for (const l of lignes) {
    const f = parNumero.get(l.numero)
    if (!f) {
      absentes.push(l.numero)
      continue
    }
    const data: Prisma.FactureUpdateInput = {}
    const infos = (f.infosImport as InfosImport | null) ?? null
    if ((infos?.chargeAffaires ?? null) !== l.chargeAffaires) data.infosImport = { ...(infos ?? {}), chargeAffaires: l.chargeAffaires }
    if (l.etablissement && f.etablissement !== l.etablissement) data.etablissement = l.etablissement
    const situation = l.situation ? situationReprise(f.situation, l.situation) : f.situation
    if (situation !== f.situation) data.situation = situation
    if (Object.keys(data).length) misesAJour.push({ id: f.id, data })
    const deja = f.reglements.reduce((s, r) => s + Number(r.montant), 0)
    const manque = Math.round((l.percus - deja) * 100) / 100
    if (manque === 0 || Math.abs(l.percus) <= Math.abs(deja)) {
      if (!Object.keys(data).length) inchanges++
      continue
    }
    // Date du règlement inconnue : l'échéance si elle est passée, sinon aujourd'hui
    const date = l.echeance && l.echeance < aujourdhui ? l.echeance : aujourdhui
    creations.push({ ligne: l.ligne, factureId: f.id, numero: f.numero, date, montant: manque })
  }

  if (!simulation) {
    await parPaquets(creations, 200, (paquet) => prisma.reglement.createMany({ data: paquet.map(({ factureId, date, montant }) => ({ factureId, date, montant, mode: 'Import' })) }))
    await parPaquets(misesAJour, 100, (paquet) => prisma.$transaction(paquet.map((m) => prisma.facture.update({ where: { id: m.id }, data: m.data }))))
  }

  const reste = lignes.reduce((s, l) => s + (l.reste ?? 0), 0)
  const notes = [
    absentes.length && `${absentes.length} facture(s) absente(s) de l’application, importez d’abord les factures : ${liste(absentes)}`,
    `Reste à encaisser selon le fichier : ${reste.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} sur ${lignes.length} facture(s).`,
    misesAJour.length && `${misesAJour.length} facture(s) : chargé d’affaires, type ou établissement repris d’ADCI.`,
    'Seule la part des règlements perçus qui manque encore dans l’application est ajoutée.',
  ].filter((n): n is string => !!n)

  ok(res, {
    simulation,
    total: lignes.length + erreurs.length,
    crees: creations.length,
    misAJour: misesAJour.length,
    inchanges,
    ignores: erreurs.length + absentes.length,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes,
    apercu: creations.slice(0, 8).map((c) => ({
      ligne: c.ligne,
      code: c.numero,
      nom: c.montant.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      famille: 'Import',
      ville: c.date.toISOString().slice(0, 10),
    })),
  })
})

/**
 * Historique des relances ADCI : la dernière relance de chaque facture (date, niveau si connu) est gardée sur la facture.
 * GKF la compte comme une relance partie : il ne propose ni de relancer trop tôt, ni de sauter au niveau suivant.
 * Une relance plus ancienne que celle déjà connue ne remplace rien.
 */
repriseRouter.post('/relances', fichierBrut, async (req, res) => {
  const simulation = req.query.simulation === '1'
  const { lignes, erreurs } = lireRelances(corps(req))
  const factures = await prisma.facture.findMany({ where: { numero: { in: lignes.map((l) => l.numero) } }, select: { id: true, numero: true, relanceOrigineLe: true } })
  const parNumero = new Map(factures.map((f) => [f.numero.toUpperCase(), f]))
  const misesAJour: { ligne: number; id: string; numero: string; date: Date; niveau: (typeof lignes)[number]['niveau'] }[] = []
  const absentes: string[] = []
  let inchanges = 0
  for (const l of lignes) {
    const f = parNumero.get(l.numero)
    if (!f) absentes.push(l.numero)
    else if (f.relanceOrigineLe && f.relanceOrigineLe >= l.date) inchanges++
    else misesAJour.push({ ligne: l.ligne, id: f.id, numero: f.numero, date: l.date, niveau: l.niveau })
  }
  if (!simulation)
    await parPaquets(misesAJour, 100, (paquet) =>
      prisma.$transaction(paquet.map((m) => prisma.facture.update({ where: { id: m.id }, data: { relanceOrigineLe: m.date, relanceOrigineNiveau: m.niveau } }))),
    )
  const sansNiveau = misesAJour.filter((m) => !m.niveau).length
  ok(res, {
    simulation,
    total: lignes.length + erreurs.length,
    crees: 0,
    misAJour: misesAJour.length,
    inchanges,
    ignores: erreurs.length + absentes.length,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes: [
      absentes.length && `${absentes.length} facture(s) absente(s) de l’application, importez d’abord les factures : ${liste(absentes)}`,
      sansNiveau && `${sansNiveau} relance(s) sans niveau lisible : comptées comme une R1 à leur date.`,
      'La dernière relance ADCI de chaque facture est gardée et comptée comme une relance partie.',
    ].filter((n): n is string => !!n),
    apercu: misesAJour.slice(0, 8).map((m) => ({ ligne: m.ligne, code: m.numero, nom: m.niveau ?? 'niveau inconnu', famille: 'Relance ADCI', ville: m.date.toISOString().slice(0, 10) })),
  })
})

/**
 * Bibliothèque des articles : un article absent (code inconnu) est ajouté ; un article déjà présent reprend la désignation,
 * l'unité, les prix, le stock et le regroupement de l'ADCI s'ils ont changé. Aucun article n'est supprimé.
 */
repriseRouter.post('/articles', fichierBrut, async (req, res) => {
  const simulation = req.query.simulation === '1'
  const { lignes, erreurs, techniques } = lireArticles(corps(req))
  const existants = await prisma.article.findMany()
  const parCode = new Map(existants.map((a) => [a.code.toUpperCase(), a]))
  const creations: typeof lignes = []
  const misesAJour: { id: string; data: Prisma.ArticleUpdateInput }[] = []
  let inchanges = 0
  for (const l of lignes) {
    const a = parCode.get(l.code.toUpperCase())
    if (!a) {
      creations.push(l)
      continue
    }
    const data: Prisma.ArticleUpdateInput = {}
    if (a.designation !== l.designation) data.designation = l.designation
    if (a.unite !== l.unite) data.unite = l.unite
    if (Number(a.prixAchat) !== l.prixAchat) data.prixAchat = l.prixAchat
    if (Number(a.pamp) !== l.pamp) data.pamp = l.pamp
    if (Number(a.stock) !== l.stock) data.stock = l.stock
    if (a.regroupement !== l.regroupement) data.regroupement = l.regroupement
    if (Object.keys(data).length) misesAJour.push({ id: a.id, data })
    else inchanges++
  }
  if (!simulation) {
    await parPaquets(creations, 500, (paquet) => prisma.article.createMany({ data: paquet.map(({ ligne: _l, ...a }) => a), skipDuplicates: true }))
    await parPaquets(misesAJour, 200, (paquet) => prisma.$transaction(paquet.map((m) => prisma.article.update({ where: { id: m.id }, data: m.data }))))
  }
  const sansUnite = lignes.filter((l) => !l.unite).length
  const sansPrix = lignes.filter((l) => !l.prixAchat && !l.pamp).length
  const regroupements = new Map<string, number>()
  for (const l of lignes) regroupements.set(l.regroupement ?? 'sans', (regroupements.get(l.regroupement ?? 'sans') ?? 0) + 1)
  ok(res, {
    simulation,
    total: lignes.length + erreurs.length + techniques,
    crees: creations.length,
    misAJour: misesAJour.length,
    inchanges,
    ignores: erreurs.length + techniques,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes: [
      techniques && `${techniques} ligne(s) technique(s) de l’ADCI écartée(s) (« A NE PAS SUPPRIMER », codes vides ou faits de zéros).`,
      `Regroupements : ${[...regroupements].sort((a, b) => b[1] - a[1]).map(([r, n]) => `${r} ${n.toLocaleString('fr-FR')}`).join(', ')}.`,
      sansUnite && `${sansUnite.toLocaleString('fr-FR')} article(s) sans unité dans l’ADCI.`,
      sansPrix && `${sansPrix.toLocaleString('fr-FR')} article(s) sans prix d’achat ni PAMP.`,
      'Un article déjà présent (même code) reprend la désignation, l’unité, les prix, le stock et le regroupement de l’ADCI. Aucun article n’est supprimé.',
    ].filter((n): n is string => !!n),
    apercu: [...creations, ...lignes.filter((l) => !creations.includes(l))].slice(0, 8).map((l) => ({
      ligne: l.ligne,
      code: l.code,
      nom: l.designation,
      famille: l.regroupement,
      ville: `${l.prixAchat.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} € / ${l.unite ?? '—'}`,
    })),
  })
})

/** Bibliothèque des ouvrages, avec leur sous-détail (feuilles « Ouvrages » et « Décomposition ») */
repriseRouter.post('/ouvrages', fichierBrut, async (req, res) => {
  ok(res, await importerOuvrages(corps(req), req.query.simulation === '1'))
})

/** Phases enregistrées dans l'ADCI, avec leurs ouvrages */
repriseRouter.post('/phases', fichierBrut, async (req, res) => {
  ok(res, await importerPhases(corps(req), req.query.simulation === '1'))
})

/** Bibliothèque des textes types des devis (nota, conditions) */
repriseRouter.post('/textes', fichierBrut, async (req, res) => {
  ok(res, await importerTextes(corps(req), req.query.simulation === '1'))
})

// ─── Rapport d'écart ADCI / GKF ──────────────────────────────

/** Compare un export ADCI avec GKF (rien n'est modifié) ; le dernier rapport de chaque module est gardé */
repriseRouter.post('/ecart', fichierBrut, async (req, res) => {
  const rapport = await rapportEcart(corps(req))
  if (!rapport) throw new ValidationError(undefined, 'Fichier non reconnu : déposez l’export ADCI des factures, des règlements en cours, des devis ou des interventions')
  const cle = `reprise.ecart.${rapport.type}`
  await prisma.reglage.upsert({ where: { cle }, create: { cle, valeur: rapport as object }, update: { valeur: rapport as object } })
  ok(res, rapport)
})

/** Derniers rapports d'écart, par module */
repriseRouter.get('/ecart', async (_req, res) => {
  const r = await prisma.reglage.findMany({ where: { cle: { in: TYPES_ECART.map((t) => `reprise.ecart.${t}`) } } })
  ok(res, r.map((x) => x.valeur))
})

// ─── Correspondance des noms ADCI → utilisateurs ─────────────

/** Noms de personnes rencontrés dans les imports ADCI, avec l'utilisateur associé ou proposé */
repriseRouter.get('/correspondances', async (_req, res) => {
  const [table, personnes] = await Promise.all([
    prisma.correspondanceUtilisateur.findMany({ orderBy: { nomOrigine: 'asc' } }),
    prisma.utilisateur.findMany({ select: { id: true, prenom: true, nom: true } }),
  ])
  ok(
    res,
    table.map((c) => ({
      nomOrigine: c.nomOrigine,
      utilisateurId: c.confirme ? c.utilisateurId : trouverPersonne(c.nomOrigine, personnes),
      confirme: c.confirme,
    })),
  )
})

const correspondance = z.object({ nomOrigine: z.string().trim().min(1).max(191), utilisateurId: z.string().min(1).nullable() })

/** Confirme l'utilisateur d'un nom ADCI (null : personne hors GKF). Vaut pour les prochains imports. */
repriseRouter.put('/correspondances', validate({ body: correspondance }), async (_req, res) => {
  const { nomOrigine, utilisateurId } = res.locals.body as z.infer<typeof correspondance>
  if (utilisateurId && !(await prisma.utilisateur.findUnique({ where: { id: utilisateurId } }))) throw new NotFoundError('Utilisateur introuvable')
  await prisma.correspondanceUtilisateur.upsert({
    where: { nomOrigine },
    create: { nomOrigine, utilisateurId, confirme: true },
    update: { utilisateurId, confirme: true },
  })
  ok(res, { nomOrigine, utilisateurId, confirme: true })
})
