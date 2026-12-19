// Gestion › Acomptes (API /gestion/acomptes) : registre des acomptes de démarrage, échéancier de ventilation,
// corrections tracées, et validation de leur prise en compte dans le CA (contre le double comptage).
import { avecCorrespondance, contexteImport } from '../../../lib/correspondance.ts'
import { echeancier, moisDe, situationAcompte, type Mois, type StatutAcompte as StatutLabel } from '@gd/shared/acomptes'
import { createHash } from 'node:crypto'
import express, { Router } from 'express'
import { z } from 'zod'
import { OrigineEcheance, Prisma, StatutAcompte, TypeImportGestion, type Utilisateur } from '../../../generated/prisma/client.ts'
import { ConflictError, NotFoundError, ValidationError } from '../../../lib/app-error.ts'
import { prisma } from '../../../lib/prisma.ts'
import { ok } from '../../../lib/response.ts'
import { validate } from '../../../middleware/validate.ts'
import { ecrireClasseur } from '../../../lib/xlsx-ecriture.ts'
import { lireAcomptes, type LectureAcomptes } from './lecture.ts'

export const acomptesRouter = Router()

const STATUTS: Record<StatutAcompte, StatutLabel> = {
  REPRIS: 'Repris',
  A_VALIDER: 'À valider',
  INTEGRE: 'Intégré au CA',
  CA_DE_BASE: 'Dans le CA de base',
}
const ORIGINES: Record<OrigineEcheance, 'Historique' | 'Prévue'> = { HISTORIQUE: 'Historique', PREVUE: 'Prévue' }

const nomDe = (u: Utilisateur) => `${u.prenom} ${u.nom}`.trim().slice(0, 120)
const dateMois = (m: Mois) => new Date(`${m}-01T00:00:00Z`)
const moisCourant = (maintenant = new Date()) => moisDe(new Date(Date.UTC(maintenant.getFullYear(), maintenant.getMonth(), 1)))
const num = (d: Prisma.Decimal | number) => Number(d)

interface Source {
  fichier: string
  feuille: string
  ligne: number
  mode: 'reprise' | 'nouveaux'
}

/* ─── Plan d'import ─────────────────────────────────────── */

interface EcheancePlan {
  mois: Mois
  montant: number
  origine: OrigineEcheance
}
interface AcomptePlan {
  facture: string
  chantier: string | null
  dateFacture: Date | null
  montantHT: number
  debut: Mois | null
  duree: number | null
  statut: StatutAcompte
  echeances: EcheancePlan[]
  anomalies: string[]
  source: { feuille: string; ligne: number }
  existe: boolean
  /** Durée prise dans le réglage de l'import, faute de durée dans le fichier */
  dureeParDefaut?: boolean
}

/**
 * Reprise : montants mensuels saisis = historique (déjà dans le CA de base) avant le mois courant, à venir ensuite.
 * Nouveaux : échéancier calculé à partir du mois de début et de la durée.
 */
/** dureeDefaut : durée (mois) appliquée aux nouveaux acomptes sans durée dans le fichier (export ADCI…) */
export function planifierAcomptes(lecture: LectureAcomptes, existantes: Set<string>, courant: Mois, dureeDefaut: number | null = null) {
  const erreurs = lecture.erreurs.map((e) => ({ ...e }))
  const plan: AcomptePlan[] = []
  for (const a of lecture.acomptes) {
    if (a.montantHT == null) {
      // Ligne de détail sans ligne d'en-tête : le montant d'origine vient de la somme des quotes-parts
      if (lecture.mode === 'reprise' && a.mensuels.length) a.montantHT = Math.round(a.mensuels.reduce((s, m) => s + m.montant, 0) * 100) / 100
      else {
        erreurs.push({ ...a.source, message: `${a.facture} : montant HT manquant ou illisible` })
        continue
      }
    }
    if (a.montantHT === 0) {
      erreurs.push({ ...a.source, message: `${a.facture} : montant HT nul` })
      continue
    }
    const anomalies = [...a.anomalies]
    let echeances: EcheancePlan[] = []
    let debut = a.debut ?? (a.dateFacture ? moisDe(a.dateFacture) : null)
    let duree = a.duree
    let dureeParDefaut = false
    if (lecture.mode === 'reprise') {
      if (a.mensuels.length) {
        echeances = a.mensuels.map((m) => ({ ...m, origine: m.mois < courant ? OrigineEcheance.HISTORIQUE : OrigineEcheance.PREVUE }))
        debut ??= a.mensuels[0].mois
      } else if (debut && duree) {
        echeances = echeancier(a.montantHT, debut, duree).map((e) => ({ ...e, origine: e.mois < courant ? OrigineEcheance.HISTORIQUE : OrigineEcheance.PREVUE }))
        anomalies.push('Échéancier recalculé : aucun montant mensuel dans le fichier')
      } else anomalies.push('Ni quote-part ni durée dans le fichier : échéancier à compléter')
    } else {
      if (!debut) {
        erreurs.push({ ...a.source, message: `${a.facture} : mois de début de ventilation manquant (ni début ni date de facture)` })
        continue
      }
      if (!duree && dureeDefaut) {
        duree = dureeDefaut
        dureeParDefaut = true
      }
      if (!duree) {
        erreurs.push({ ...a.source, message: `${a.facture} : durée de ventilation (en mois) manquante` })
        continue
      }
      echeances = echeancier(a.montantHT, debut, duree).map((e) => ({ ...e, origine: OrigineEcheance.PREVUE }))
    }
    plan.push({
      facture: a.facture,
      chantier: a.chantier,
      dateFacture: a.dateFacture,
      montantHT: a.montantHT,
      debut,
      duree,
      statut: lecture.mode === 'reprise' ? StatutAcompte.REPRIS : StatutAcompte.A_VALIDER,
      echeances,
      anomalies,
      source: a.source,
      existe: existantes.has(a.facture),
      dureeParDefaut,
    })
  }
  return { plan, erreurs }
}

/* ─── Format de réponse ─────────────────────────────────── */

const avecEcheances = {
  echeances: { orderBy: { mois: 'asc' }, include: { corrections: { orderBy: { le: 'desc' } } } },
} satisfies Prisma.AcompteDemarrageInclude
type AcompteComplet = Prisma.AcompteDemarrageGetPayload<{ include: typeof avecEcheances }>

/* ─── Site du chantier ──────────────────────────────────── */

const ligneAdresse = (c: { adresse: string; codePostal: string | null; ville: string | null }) =>
  [c.adresse, [c.codePostal, c.ville].filter(Boolean).join(' ')].filter((x) => x?.trim()).join(', ') || null
const siteImport = (infos: Prisma.JsonValue) => {
  const s = (infos as { site?: unknown } | null)?.site
  return typeof s === 'string' && s.trim() ? s.trim() : null
}

/**
 * Site du chantier de chaque acompte (clé : n° de facture) : adresse du chantier portant ce numéro,
 * sinon celle de la facture d'acompte (son chantier, ou le site lu dans ADCI), sinon celle d'une autre facture du même chantier.
 */
export async function sitesAcomptes(acomptes: { facture: string; chantier: string | null }[]): Promise<Map<string, string | null>> {
  const codes = [...new Set(acomptes.map((a) => a.chantier).filter((c): c is string => !!c))]
  const numeros = acomptes.map((a) => a.facture)
  const adresseChantier = { select: { adresse: true, codePostal: true, ville: true } } as const
  const [chantiers, factures] = await Promise.all([
    codes.length ? prisma.chantier.findMany({ where: { numero: { in: codes } }, select: { numero: true, adresse: true, codePostal: true, ville: true } }) : [],
    prisma.facture.findMany({
      where: { OR: [{ numero: { in: numeros } }, ...(codes.length ? [{ chantierCode: { in: codes } }] : [])] },
      select: { numero: true, chantierCode: true, infosImport: true, chantier: adresseChantier },
      orderBy: { dateFacture: 'desc' },
    }),
  ])
  const siteFacture = (f: (typeof factures)[number]) => (f.chantier ? ligneAdresse(f.chantier) : null) ?? siteImport(f.infosImport)
  const parChantier = new Map(chantiers.map((c) => [c.numero, ligneAdresse(c)]))
  const parFacture = new Map(factures.map((f) => [f.numero, siteFacture(f)]))
  const parCode = new Map<string, string>()
  for (const f of factures) {
    const s = siteFacture(f)
    if (f.chantierCode && s && !parCode.has(f.chantierCode)) parCode.set(f.chantierCode, s)
  }
  return new Map(acomptes.map((a) => [a.facture, (a.chantier && parChantier.get(a.chantier)) || parFacture.get(a.facture) || (a.chantier && parCode.get(a.chantier)) || null]))
}

/** Acompte complet avec le site de son chantier */
async function dto(a: AcompteComplet) {
  return toDto(a, moisCourant(), (await sitesAcomptes([a])).get(a.facture) ?? null)
}

function toDto(a: AcompteComplet, courant: Mois, site: string | null = null) {
  const echeances = a.echeances.map((e) => ({
    id: e.id,
    mois: moisDe(e.mois),
    montant: num(e.montant),
    origine: ORIGINES[e.origine],
    corrections: e.corrections.map((c) => ({ ancien: num(c.ancien), nouveau: num(c.nouveau), motif: c.motif, par: c.parNom, le: c.le.toISOString() })),
  }))
  const source = a.source as unknown as Source
  return {
    id: a.id,
    facture: a.facture,
    chantier: a.chantier,
    /** Adresse (site) du chantier */
    site,
    dateFacture: a.dateFacture?.toISOString().slice(0, 10) ?? null,
    montantHT: num(a.montantHT),
    debut: a.debut ? moisDe(a.debut) : null,
    duree: a.dureeMois,
    statut: STATUTS[a.statut],
    repris: source.mode === 'reprise',
    anomalies: a.anomalies as string[],
    source,
    valideLe: a.valideLe?.toISOString() ?? null,
    ...situationAcompte(num(a.montantHT), echeances, courant),
    echeances,
  }
}

/* ─── Routes ────────────────────────────────────────────── */

acomptesRouter.get('/', async (_req, res) => {
  const courant = moisCourant()
  const liste = await prisma.acompteDemarrage.findMany({ include: avecEcheances, orderBy: [{ dateFacture: 'desc' }, { facture: 'asc' }] })
  const sites = await sitesAcomptes(liste)
  const acomptes = liste.map((a) => toDto(a, courant, sites.get(a.facture) ?? null))
  const repris = acomptes.filter((a) => a.repris)
  ok(res, {
    moisCourant: courant,
    acomptes,
    indicateurs: {
      repris: repris.length,
      aVentiler: acomptes.filter((a) => a.solde !== 0).length,
      aValider: acomptes.filter((a) => a.statut === 'À valider').length,
      // Quotes-parts des dossiers repris pour le mois courant
      quotesPartsReprisesMois: Math.round(repris.reduce((s, a) => s + a.echeances.filter((e) => e.mois === courant).reduce((t, e) => t + e.montant, 0), 0) * 100) / 100,
    },
  })
})

/** Quotes-parts par mois d'une année : intégrées au CA (validées), en attente de validation, reprises (sans impact) */
acomptesRouter.get('/impact', validate({ query: z.object({ annee: z.coerce.number().int().min(2000).max(2100) }) }), async (_req, res) => {
  const annee = res.locals.query.annee as number
  const echeances = await prisma.echeanceAcompte.findMany({
    where: { mois: { gte: new Date(Date.UTC(annee, 0, 1)), lt: new Date(Date.UTC(annee + 1, 0, 1)) } },
    select: { mois: true, montant: true, origine: true, acompte: { select: { statut: true } } },
  })
  const douze = () => Array.from({ length: 12 }, () => 0)
  const integre = douze()
  const aValider = douze()
  const repris = douze()
  for (const e of echeances) {
    const i = e.mois.getUTCMonth()
    const m = Math.round(num(e.montant) * 100)
    // Une quote-part historique est déjà dans le CA de base : jamais ajoutée
    if (e.acompte.statut === StatutAcompte.INTEGRE && e.origine === OrigineEcheance.PREVUE) integre[i] += m
    else if (e.acompte.statut === StatutAcompte.A_VALIDER) aValider[i] += m
    else if (e.acompte.statut === StatutAcompte.REPRIS) repris[i] += m
  }
  const euros = (l: number[]) => l.map((c) => c / 100)
  ok(res, { annee, integre: euros(integre), aValider: euros(aValider), repris: euros(repris) })
})

/** Modèle Excel des nouveaux acomptes */
acomptesRouter.get('/modele', (_req, res) => {
  const debut = new Date()
  const fichier = ecrireClasseur([
    {
      nom: 'Nouveaux acomptes',
      largeurs: [16, 16, 14, 14, 20, 14],
      lignes: [
        ['Facture', 'Chantier', 'Date facture', 'Montant HT', 'Début ventilation', 'Durée (mois)'],
        ['FGD26-XXXXX', 'CHT26-XXXX', new Date(Date.UTC(debut.getFullYear(), debut.getMonth(), 1)), 3000, new Date(Date.UTC(debut.getFullYear(), debut.getMonth(), 1)), 3],
      ],
    },
    {
      nom: 'Aide',
      largeurs: [22, 90],
      lignes: [
        ['Colonne', 'Contenu'],
        ['Facture', 'Référence de la facture d’acompte (obligatoire, une ligne par facture). Une facture déjà importée est ignorée.'],
        ['Chantier', 'N° du chantier (facultatif).'],
        ['Date facture', 'Date de la facture (JJ/MM/AAAA).'],
        ['Montant HT', 'Montant HT à ventiler, en euros.'],
        ['Début ventilation', 'Premier mois de travaux (une date du mois, ex. 01/12/2026). Vide : mois de la date de facture.'],
        ['Durée (mois)', 'Nombre de mois de ventilation. Ex. 3 000 € HT sur 3 mois = 1 000 € HT par mois ; le reliquat de centimes va sur le dernier mois.'],
        ['Validation', 'Les acomptes importés sont « À valider » : leur impact sur le CA est appliqué seulement après validation dans Gestion › Acomptes.'],
      ],
    },
  ])
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', 'attachment; filename="modele-acomptes-gkf.xlsx"')
  res.send(fichier)
})

/**
 * Import (fichier brut, ?fichier=nom). ?simulation=1 : aperçu sans rien écrire.
 * Une facture déjà présente n'est jamais recréée : réimporter le même fichier n'ajoute rien.
 */
acomptesRouter.post('/import', express.raw({ type: () => true, limit: '25mb' }), avecCorrespondance('acomptes'), async (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  if (!buf.length) throw new ValidationError(undefined, 'Fichier vide')
  const lecture = lireAcomptes(buf, contexteImport(res).correspondance)
  contexteImport(res).colonnes = lecture.colonnes
  const dureeDefaut = Number(req.query.duree)
  const r = await importerAcomptes({
    buf,
    lecture,
    simulation: req.query.simulation === '1',
    nomFichier: (decodeURIComponent(req.get('x-nom-fichier') ?? '') || String(req.query.fichier ?? 'acomptes.xlsx')).slice(0, 255),
    dureeDefaut: Number.isInteger(dureeDefaut) && dureeDefaut >= 1 && dureeDefaut <= 120 ? dureeDefaut : null,
    user: res.locals.user!,
  })
  ok(res, r)
})

/**
 * Import d'acomptes déjà lus : aperçu (simulation) ou création des nouveaux, avec leur échéancier.
 * Une facture déjà présente n'est jamais recréée : réimporter le même fichier n'ajoute rien.
 * Sert aussi à l'import du classeur « Tableau de bord », qui contient les feuilles d'acomptes.
 */
export async function importerAcomptes(o: {
  buf: Buffer
  lecture: LectureAcomptes
  simulation: boolean
  nomFichier: string
  dureeDefaut: number | null
  user: Utilisateur
}) {
  const { lecture, simulation, nomFichier } = o
  const empreinte = createHash('sha256').update(o.buf).digest('hex')
  const courant = moisCourant()
  const existantes = new Set(
    (await prisma.acompteDemarrage.findMany({ where: { facture: { in: lecture.acomptes.map((a) => a.facture) } }, select: { facture: true } })).map((a) => a.facture),
  )
  const { plan, erreurs } = planifierAcomptes(lecture, existantes, courant, o.dureeDefaut)
  const dejaImporte = await prisma.importGestion.findFirst({ where: { type: TypeImportGestion.ACOMPTES, empreinte }, orderBy: { le: 'desc' }, select: { le: true, parNom: true } })
  const nouveaux = plan.filter((p) => !p.existe)
  const somme = (l: number[]) => Math.round(l.reduce((s, v) => s + v, 0) * 100) / 100
  const situation = (p: AcomptePlan) => situationAcompte(p.montantHT, p.echeances, courant)
  const resume = {
    mode: lecture.mode,
    /** Nouveaux acomptes ventilés sur la durée par défaut */
    dureeParDefaut: nouveaux.filter((p) => p.dureeParDefaut).length,
    feuilles: lecture.feuilles,
    lignes: lecture.acomptes.length,
    aCreer: nouveaux.length,
    dejaPresents: plan.length - nouveaux.length,
    ignores: erreurs.length,
    doublons: lecture.doublons,
    aVerifier: nouveaux.filter((p) => p.anomalies.length || situation(p).solde !== 0).length,
    totaux: {
      montantHT: somme(nouveaux.map((p) => p.montantHT)),
      historique: somme(nouveaux.flatMap((p) => p.echeances.filter((e) => e.origine === OrigineEcheance.HISTORIQUE).map((e) => e.montant))),
      prevu: somme(nouveaux.flatMap((p) => p.echeances.filter((e) => e.origine === OrigineEcheance.PREVUE).map((e) => e.montant))),
    },
  }

  let importId: string | null = null
  if (!simulation && nouveaux.length) {
    const user = o.user
    importId = await prisma.$transaction(
      async (tx) => {
        const imp = await tx.importGestion.create({
          data: { type: TypeImportGestion.ACOMPTES, fichier: nomFichier, empreinte, lignes: lecture.acomptes.length, resume: resume as unknown as Prisma.InputJsonValue, parNom: nomDe(user) },
        })
        for (const p of nouveaux) {
          await tx.acompteDemarrage.create({
            data: {
              facture: p.facture,
              chantier: p.chantier,
              dateFacture: p.dateFacture,
              montantHT: p.montantHT,
              debut: p.debut ? dateMois(p.debut) : null,
              dureeMois: p.duree,
              statut: p.statut,
              anomalies: p.anomalies,
              source: { fichier: nomFichier, ...p.source, mode: lecture.mode } satisfies Source,
              importId: imp.id,
              echeances: { create: p.echeances.map((e) => ({ mois: dateMois(e.mois), montant: e.montant, origine: e.origine })) },
            },
          })
        }
        return imp.id
      },
      { timeout: 120_000 },
    )
  }

  const sitesApercu = await sitesAcomptes(plan.slice(0, 200))
  return {
    simulation,
    fichier: nomFichier,
    importId,
    dejaImporte: dejaImporte ? { le: dejaImporte.le.toISOString(), par: dejaImporte.parNom } : null,
    ...resume,
    erreurs,
    apercu: plan.slice(0, 200).map((p) => ({
      facture: p.facture,
      chantier: p.chantier,
      site: sitesApercu.get(p.facture) ?? null,
      montantHT: p.montantHT,
      debut: p.debut,
      duree: p.duree,
      statut: STATUTS[p.statut],
      existe: p.existe,
      anomalies: p.anomalies,
      ligne: p.source.ligne,
      feuille: p.source.feuille,
      echeances: p.echeances.map((e) => ({ mois: e.mois, montant: e.montant, origine: ORIGINES[e.origine] })),
      ...situation(p),
    })),
  }
}

const idParams = z.object({ id: z.string().min(1) })

acomptesRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const a = await prisma.acompteDemarrage.findUnique({ where: { id: res.locals.params.id }, include: avecEcheances })
  if (!a) throw new NotFoundError('Acompte introuvable')
  ok(res, await dto(a))
})

const motif = z.string().trim().min(3, 'Indiquez le motif de la correction').max(500)

/** Correction d'une échéance : ancienne et nouvelle valeur gardées avec le motif et l'auteur */
acomptesRouter.patch(
  '/echeances/:id',
  validate({ params: idParams, body: z.object({ montant: z.number().finite().min(-1e9).max(1e9), motif }) }),
  async (_req, res) => {
    const { montant, motif } = res.locals.body as { montant: number; motif: string }
    const e = await prisma.echeanceAcompte.findUnique({ where: { id: res.locals.params.id } })
    if (!e) throw new NotFoundError('Échéance introuvable')
    const arrondi = Math.round(montant * 100) / 100
    if (Math.round(num(e.montant) * 100) === Math.round(arrondi * 100)) throw new ConflictError('Le montant est inchangé')
    await prisma.$transaction([
      prisma.correctionEcheance.create({ data: { echeanceId: e.id, ancien: e.montant, nouveau: arrondi, motif, parNom: nomDe(res.locals.user!) } }),
      prisma.echeanceAcompte.update({ where: { id: e.id }, data: { montant: arrondi } }),
    ])
    const a = await prisma.acompteDemarrage.findUniqueOrThrow({ where: { id: e.acompteId }, include: avecEcheances })
    ok(res, await dto(a))
  },
)

/** Ajout d'une échéance manquante (solde à ventiler) : tracé comme une correction depuis 0 */
acomptesRouter.post(
  '/:id/echeances',
  validate({ params: idParams, body: z.object({ mois: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), montant: z.number().finite().min(-1e9).max(1e9), motif }) }),
  async (_req, res) => {
    const { mois, montant, motif } = res.locals.body as { mois: Mois; montant: number; motif: string }
    const a = await prisma.acompteDemarrage.findUnique({ where: { id: res.locals.params.id }, select: { id: true } })
    if (!a) throw new NotFoundError('Acompte introuvable')
    try {
      await prisma.echeanceAcompte.create({
        data: {
          acompteId: a.id,
          mois: dateMois(mois),
          montant: Math.round(montant * 100) / 100,
          origine: OrigineEcheance.PREVUE,
          corrections: { create: { ancien: 0, nouveau: Math.round(montant * 100) / 100, motif, parNom: nomDe(res.locals.user!) } },
        },
      })
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictError('Ce mois a déjà une échéance : corrigez-la')
      throw err
    }
    ok(res, await dto(await prisma.acompteDemarrage.findUniqueOrThrow({ where: { id: a.id }, include: avecEcheances })))
  },
)

/**
 * Validation de l'impact sur le CA : « Intégré au CA » (les quotes-parts prévues s'ajoutent au CA de leur mois)
 * ou « Dans le CA de base » (déjà compté : aucun impact). « À revoir » remet l'acompte en attente.
 */
acomptesRouter.post(
  '/:id/valider',
  validate({ params: idParams, body: z.object({ decision: z.enum(['Intégré au CA', 'Dans le CA de base', 'À revoir']) }) }),
  async (_req, res) => {
    const a = await prisma.acompteDemarrage.findUnique({ where: { id: res.locals.params.id } })
    if (!a) throw new NotFoundError('Acompte introuvable')
    const { decision } = res.locals.body as { decision: 'Intégré au CA' | 'Dans le CA de base' | 'À revoir' }
    const repris = (a.source as unknown as Source).mode === 'reprise'
    const statut =
      decision === 'Intégré au CA' ? StatutAcompte.INTEGRE : decision === 'Dans le CA de base' ? StatutAcompte.CA_DE_BASE : repris ? StatutAcompte.REPRIS : StatutAcompte.A_VALIDER
    const enAttente = statut === StatutAcompte.REPRIS || statut === StatutAcompte.A_VALIDER
    const maj = await prisma.acompteDemarrage.update({
      where: { id: a.id },
      data: { statut, valideParId: enAttente ? null : res.locals.user!.id, valideLe: enAttente ? null : new Date() },
      include: avecEcheances,
    })
    ok(res, await dto(maj))
  },
)

/**
 * Période de ventilation d'un acompte « À valider » (date de démarrage des travaux et durée) : l'échéancier est recalculé,
 * montant HT réparti sur les mois de la période. À la validation « Intégré au CA », chaque quote-part compte dans le CA de son mois.
 */
acomptesRouter.put(
  '/:id/periode',
  validate({ params: idParams, body: z.object({ debut: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), duree: z.number().int().min(1).max(120) }) }),
  async (_req, res) => {
    const { debut, duree } = res.locals.body as { debut: Mois; duree: number }
    const a = await prisma.acompteDemarrage.findUnique({ where: { id: res.locals.params.id } })
    if (!a) throw new NotFoundError('Acompte introuvable')
    if (a.statut !== StatutAcompte.A_VALIDER && a.statut !== StatutAcompte.REPRIS)
      throw new ConflictError('Période modifiable seulement avant la prise en compte dans le CA : remettez l’acompte en attente d’abord')
    // Les corrections tracées seraient perdues avec l'échéancier : on les garde
    if (await prisma.correctionEcheance.count({ where: { echeance: { acompteId: a.id } } }))
      throw new ConflictError('L’échéancier a des corrections tracées : modifiez-le échéance par échéance')
    const repris = a.statut === StatutAcompte.REPRIS
    const courant = moisCourant()
    const lignes = echeancier(Number(a.montantHT), debut, duree)
    await prisma.$transaction([
      prisma.echeanceAcompte.deleteMany({ where: { acompteId: a.id } }),
      prisma.echeanceAcompte.createMany({
        // Repris : les mois passés sont de l'historique (déjà dans le CA de base), comme à l'import
        data: lignes.map((l) => ({
          acompteId: a.id,
          mois: dateMois(l.mois),
          montant: l.montant,
          origine: repris && l.mois < courant ? OrigineEcheance.HISTORIQUE : OrigineEcheance.PREVUE,
        })),
      }),
      prisma.acompteDemarrage.update({ where: { id: a.id }, data: { debut: dateMois(debut), dureeMois: duree } }),
    ])
    ok(res, await dto(await prisma.acompteDemarrage.findUniqueOrThrow({ where: { id: a.id }, include: avecEcheances })))
  },
)

/** Suppression d'un acompte encore à valider (import erroné) */
acomptesRouter.delete('/:id', validate({ params: idParams }), async (_req, res) => {
  const a = await prisma.acompteDemarrage.findUnique({ where: { id: res.locals.params.id }, select: { statut: true } })
  if (!a) throw new NotFoundError('Acompte introuvable')
  if (a.statut !== StatutAcompte.A_VALIDER) throw new ConflictError('Seul un acompte « À valider » peut être supprimé')
  await prisma.acompteDemarrage.delete({ where: { id: res.locals.params.id } })
  ok(res, { id: res.locals.params.id })
})

