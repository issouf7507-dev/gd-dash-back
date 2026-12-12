// Rattachement des dossiers à leur immeuble (cahier des charges, sections 3 et 31).
// L'adresse recopiée dans chaque devis, intervention, chantier et contrat est ramenée à une clé
// (voie normalisée + code postal) ; une clé = un immeuble. Les factures suivent leur chantier ou leur intervention.
// Rejouable : un dossier déjà rattaché n'est pas retouché (sauf demande), aucun immeuble n'est créé en double.
import { cleImmeuble, codePostalDe, decouperAdresse, secteurDuCodePostal } from '@gd/shared/immeubles'
import type { Prisma, PrismaClient } from '../../generated/prisma/client.ts'
import { logger } from '../../lib/logger.ts'
import { prisma } from '../../lib/prisma.ts'

type Db = PrismaClient | Prisma.TransactionClient

export const TYPES_DOSSIER = ['devis', 'interventions', 'chantiers', 'contrats'] as const
export type TypeDossier = (typeof TYPES_DOSSIER)[number] | 'factures'

interface Adresse {
  adresse: string | null
  codePostal?: string | null
  ville?: string | null
  latitude?: number | null
  longitude?: number | null
  clientId?: string | null
}

interface Contexte {
  secteurs: { id: string; codesPostaux: string[] }[]
  /** clé → id d'immeuble, pour ne lire qu'une fois */
  cache: Map<string, string>
  crees: number
}

export async function contexte(db: Db): Promise<Contexte> {
  const s = await db.secteur.findMany({ select: { id: true, codesPostaux: true } })
  return { secteurs: s.map((x) => ({ id: x.id, codesPostaux: x.codesPostaux as string[] })), cache: new Map(), crees: 0 }
}

export const secteurIdDe = (codePostal: string | null, ctx: Pick<Contexte, 'secteurs'>) => secteurDuCodePostal(codePostal, ctx.secteurs)?.id ?? null

/** Id de l'immeuble de cette adresse, créé s'il n'existe pas ; null si l'adresse n'a pas de n° de voie */
export async function immeubleDe(db: Db, a: Adresse, ctx: Contexte): Promise<string | null> {
  const cle = cleImmeuble(a.adresse, a.codePostal)
  if (!cle) return null
  const connu = ctx.cache.get(cle)
  if (connu) return connu
  const existant = await db.immeuble.findUnique({ where: { cle }, select: { id: true, latitude: true, ville: true, clientId: true } })
  if (existant) {
    // Compléter ce qui manque (position, commune, syndic) sans rien écraser
    const complement = {
      ...(existant.latitude == null && a.latitude != null && a.longitude != null && { latitude: a.latitude, longitude: a.longitude }),
      ...(!existant.ville && a.ville && { ville: a.ville }),
      ...(!existant.clientId && a.clientId && { clientId: a.clientId }),
    }
    if (Object.keys(complement).length) await db.immeuble.update({ where: { id: existant.id }, data: complement })
    ctx.cache.set(cle, existant.id)
    return existant.id
  }
  const decoupe = a.adresse ? decouperAdresse(a.adresse) : null
  const codePostal = codePostalDe(a.adresse, a.codePostal)
  const cree = await db.immeuble.upsert({
    where: { cle },
    update: {},
    create: {
      cle,
      adresse: (decoupe?.rue ?? a.adresse ?? '').slice(0, 500),
      codePostal,
      ville: a.ville ?? decoupe?.ville ?? null,
      latitude: a.latitude ?? null,
      longitude: a.longitude ?? null,
      clientId: a.clientId ?? null,
      secteurId: secteurIdDe(codePostal, ctx),
    },
    select: { id: true },
  })
  ctx.crees++
  ctx.cache.set(cle, cree.id)
  return cree.id
}

/* ─── Rattachement en masse ─────────────────────────────── */

const LIGNES_DOSSIER = { id: true, numero: true, adresse: true, clientId: true, immeubleId: true } as const
const AVEC_POSITION = { ...LIGNES_DOSSIER, codePostal: true, ville: true, latitude: true, longitude: true } as const

interface LigneDossier extends Adresse {
  id: string
  numero: string
  immeubleId: string | null
  chantierId?: string | null
}

async function lireDossiers(db: Db, type: (typeof TYPES_DOSSIER)[number], tous: boolean): Promise<LigneDossier[]> {
  const where = tous ? {} : { immeubleId: null }
  switch (type) {
    case 'devis':
      return db.devis.findMany({ where, select: AVEC_POSITION })
    case 'interventions':
      return db.intervention.findMany({ where, select: AVEC_POSITION })
    case 'chantiers':
      return db.chantier.findMany({ where, select: AVEC_POSITION })
    case 'contrats':
      return db.contrat.findMany({ where, select: { ...LIGNES_DOSSIER, chantierId: true } })
  }
}

async function ecrire(db: Db, type: TypeDossier, immeubleId: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 500) {
    const where = { id: { in: ids.slice(i, i + 500) } }
    const data = { immeubleId }
    if (type === 'devis') await db.devis.updateMany({ where, data })
    else if (type === 'interventions') await db.intervention.updateMany({ where, data })
    else if (type === 'chantiers') await db.chantier.updateMany({ where, data })
    else if (type === 'contrats') await db.contrat.updateMany({ where, data })
    else await db.facture.updateMany({ where, data })
  }
}

export interface RapportRattachement {
  simulation: boolean
  immeublesExistants: number
  immeublesACreer: number
  parType: Record<TypeDossier, { lus: number; rattaches: number; imprecis: number }>
  /** Dossiers sans n° de voie : à rattacher à la main (200 premiers) */
  imprecis: { type: TypeDossier; id: string; numero: string; adresse: string | null }[]
}

/**
 * Rattache les dossiers sans immeuble (ou tous, s'ils ont pu changer d'adresse).
 * En simulation, rien n'est écrit : le rapport compte ce qui serait fait.
 */
export async function rattacherImmeubles(options: { simulation?: boolean; tous?: boolean } = {}, db: Db = prisma): Promise<RapportRattachement> {
  const simulation = options.simulation ?? false
  const ctx = await contexte(db)
  const parType = Object.fromEntries([...TYPES_DOSSIER, 'factures'].map((t) => [t, { lus: 0, rattaches: 0, imprecis: 0 }])) as RapportRattachement['parType']
  const imprecis: RapportRattachement['imprecis'] = []
  const clesVues = new Set<string>()
  const contratsParChantier: LigneDossier[] = []

  for (const type of TYPES_DOSSIER) {
    const lignes = await lireDossiers(db, type, options.tous ?? false)
    parType[type].lus = lignes.length
    // Regroupés par clé : un seul immeuble par adresse, une écriture par groupe
    const groupes = new Map<string, LigneDossier[]>()
    for (const l of lignes) {
      const cle = cleImmeuble(l.adresse, l.codePostal)
      if (!cle) {
        if (type === 'contrats' && l.chantierId) contratsParChantier.push(l)
        else {
          parType[type].imprecis++
          if (imprecis.length < 200) imprecis.push({ type, id: l.id, numero: l.numero, adresse: l.adresse })
        }
        continue
      }
      clesVues.add(cle)
      groupes.set(cle, [...(groupes.get(cle) ?? []), l])
    }
    for (const groupe of groupes.values()) {
      parType[type].rattaches += groupe.length
      if (simulation) continue
      const id = await immeubleDe(db, groupe.find((g) => g.latitude != null) ?? groupe[0], ctx)
      if (id) await ecrire(db, type, id, groupe.filter((g) => g.immeubleId !== id).map((g) => g.id))
    }
  }

  // Contrat sans adresse précise : l'immeuble de son chantier
  for (const c of contratsParChantier) {
    const ch = await db.chantier.findUnique({ where: { id: c.chantierId! }, select: { immeubleId: true, adresse: true, codePostal: true } })
    const cle = ch ? cleImmeuble(ch.adresse, ch.codePostal) : null
    if (!ch || (!ch.immeubleId && !(simulation && cle))) {
      parType.contrats.imprecis++
      if (imprecis.length < 200) imprecis.push({ type: 'contrats', id: c.id, numero: c.numero, adresse: c.adresse })
      continue
    }
    parType.contrats.rattaches++
    if (!simulation && ch.immeubleId) await ecrire(db, 'contrats', ch.immeubleId, [c.id])
  }

  // Factures : l'immeuble de leur chantier, sinon de leur intervention
  const factures = await db.facture.findMany({
    where: options.tous ? {} : { immeubleId: null },
    select: { id: true, numero: true, immeubleId: true, chantier: { select: { immeubleId: true, adresse: true, codePostal: true } }, intervention: { select: { immeubleId: true, adresse: true, codePostal: true } } },
  })
  parType.factures.lus = factures.length
  const parImmeuble = new Map<string, string[]>()
  for (const f of factures) {
    const source = f.chantier ?? f.intervention
    const id = source?.immeubleId ?? null
    const rattachable = id ?? (simulation && source && cleImmeuble(source.adresse, source.codePostal) ? 'simulation' : null)
    if (!rattachable) {
      parType.factures.imprecis++
      if (imprecis.length < 200) imprecis.push({ type: 'factures', id: f.id, numero: f.numero, adresse: source?.adresse ?? null })
      continue
    }
    parType.factures.rattaches++
    if (id && id !== f.immeubleId) parImmeuble.set(id, [...(parImmeuble.get(id) ?? []), f.id])
  }
  if (!simulation) for (const [id, ids] of parImmeuble) await ecrire(db, 'factures', id, ids)

  const existants = clesVues.size ? await db.immeuble.count({ where: { cle: { in: [...clesVues] } } }) : 0
  return {
    simulation,
    immeublesExistants: simulation ? existants : existants - ctx.crees,
    immeublesACreer: simulation ? clesVues.size - existants : ctx.crees,
    parType,
    imprecis,
  }
}

/* ─── Un dossier créé ou modifié ────────────────────────── */

/** Recalcule l'immeuble d'un dossier d'après son adresse (après création ou changement d'adresse) */
export async function relierDossier(type: TypeDossier, id: string, db: Db = prisma): Promise<void> {
  const ctx = await contexte(db)
  if (type === 'factures') {
    const f = await db.facture.findUnique({ where: { id }, select: { immeubleId: true, chantier: { select: { immeubleId: true } }, intervention: { select: { immeubleId: true } } } })
    const imm = f?.chantier?.immeubleId ?? f?.intervention?.immeubleId ?? null
    if (f && imm !== f.immeubleId) await db.facture.update({ where: { id }, data: { immeubleId: imm } })
    return
  }
  if (type === 'contrats') {
    const c = await db.contrat.findUnique({ where: { id }, select: { adresse: true, clientId: true, immeubleId: true, chantier: { select: { immeubleId: true } } } })
    if (!c) return
    const imm = (await immeubleDe(db, c, ctx)) ?? c.chantier?.immeubleId ?? null
    if (imm !== c.immeubleId) await db.contrat.update({ where: { id }, data: { immeubleId: imm } })
    return
  }
  const lire = { devis: db.devis, interventions: db.intervention, chantiers: db.chantier }[type] as unknown as {
    findUnique(a: object): Promise<(Adresse & { immeubleId: string | null }) | null>
    update(a: object): Promise<unknown>
  }
  const d = await lire.findUnique({ where: { id }, select: { adresse: true, codePostal: true, ville: true, latitude: true, longitude: true, clientId: true, immeubleId: true } })
  if (!d) return
  const imm = await immeubleDe(db, d, ctx)
  if (imm !== d.immeubleId) await lire.update({ where: { id }, data: { immeubleId: imm } })
  // Les factures suivent leur chantier ou leur intervention
  if (type === 'chantiers' || type === 'interventions') {
    await db.facture.updateMany({ where: type === 'chantiers' ? { chantierId: id } : { interventionId: id, chantierId: null }, data: { immeubleId: imm } })
  }
}

/** Relie sans bloquer : une erreur de rattachement ne fait jamais échouer l'enregistrement du dossier */
export async function relierSansBloquer(type: TypeDossier, id: string | undefined | null): Promise<void> {
  if (!id) return
  await relierDossier(type, id).catch((err: unknown) => logger.warn({ err, type, id }, 'Immeuble non rattaché'))
}

/** Secteurs recalculés depuis le code postal (sauf secteur choisi à la main) */
export async function recalculerSecteurs(db: Db = prisma): Promise<number> {
  const ctx = await contexte(db)
  const immeubles = await db.immeuble.findMany({ where: { secteurManuel: false }, select: { id: true, codePostal: true, secteurId: true } })
  let n = 0
  for (const i of immeubles) {
    const s = secteurIdDe(i.codePostal, ctx)
    if (s !== i.secteurId) {
      await db.immeuble.update({ where: { id: i.id }, data: { secteurId: s } })
      n++
    }
  }
  return n
}
