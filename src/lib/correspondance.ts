// Correspondance des colonnes des imports Excel : chaque import reconnaît ses colonnes par leur en-tête (liste de noms
// acceptés) ; l'utilisateur peut associer à la main un champ à une colonne du fichier, ou l'ignorer. La correspondance
// corrigée est retenue pour tout le monde, par type d'import, et proposée au prochain import du même type.
import type { NextFunction, Request, Response } from 'express'
import { prisma } from './prisma.ts'
import { ValidationError } from './app-error.ts'
import type { LigneTableur } from './xlsx.ts'
import { cle } from '../modules/chantiers/import.ts'

/** Champ → texte de l'en-tête choisi dans le fichier ; null : colonne ignorée */
export type Correspondance = Record<string, string | null>

export const TYPES_CORRESPONDANCE = ['devis', 'chantiers', 'interventions', 'factures', 'contrats', 'clients', 'fournisseurs', 'acomptes', 'sav'] as const
export type TypeCorrespondance = (typeof TYPES_CORRESPONDANCE)[number]

/** Colonnes d'un import, renvoyées à l'écran pour la correspondance */
export interface ColonnesImport {
  /** En-têtes non vides de la ligne d'en-tête du fichier (ou de la ligne qui y ressemble le plus) */
  entetes: string[]
  champs: { champ: string; libelle: string; obligatoire: boolean; colonne: string | null }[]
}

export interface DefColonnes<C extends string> {
  synonymes: Record<C, readonly string[]>
  libelles: Record<C, string>
  /** Champs marqués obligatoires à l'écran */
  obligatoires: readonly C[]
  /** La ligne est-elle l'en-tête ? (colonnes indispensables trouvées) */
  requis: (trouve: Partial<Record<C, number>>) => boolean
  /** Message quand l'en-tête est introuvable */
  introuvable: string
}

/**
 * Synonymes après correspondance : la colonne associée à un champ passe en tête de ses noms et n'est plus reconnue pour un
 * autre champ ; ses noms habituels restent en secours (fichier sans cette colonne) ; un champ ignoré ne reconnaît plus rien.
 */
export function synonymesAvec<C extends string>(synonymes: Record<C, readonly string[]>, correspondance: Correspondance = {}): Record<C, readonly string[]> {
  const forcees = new Set(Object.values(correspondance).filter((v): v is string => !!v).map(cle))
  const r = {} as Record<C, readonly string[]>
  for (const c of Object.keys(synonymes) as C[]) {
    const choix = correspondance[c]
    if (choix === null) r[c] = []
    else if (choix && cle(choix)) r[c] = [cle(choix), ...synonymes[c].filter((s) => !forcees.has(s))]
    else r[c] = synonymes[c].filter((s) => !forcees.has(s))
  }
  return r
}

/** Champs et colonnes reconnus, pour l'écran */
export function colonnesImport<C extends string>(def: DefColonnes<C>, entete: string[], col: Partial<Record<C, number>>): ColonnesImport {
  return {
    entetes: [...new Set(entete.map((e) => e.trim()).filter(Boolean))],
    champs: (Object.keys(def.libelles) as C[]).map((c) => ({
      champ: c,
      libelle: def.libelles[c],
      obligatoire: def.obligatoires.includes(c),
      colonne: col[c] === undefined ? null : (entete[col[c]!]?.trim() ?? null),
    })),
  }
}

/**
 * Ligne d'en-tête (dans les 10 premières lignes) et colonnes de chaque champ, correspondance appliquée.
 * En-tête introuvable : erreur 400 dont le détail porte les en-têtes du fichier, pour les associer à la main.
 */
export function detecterColonnes<C extends string>(brut: LigneTableur[], def: DefColonnes<C>, correspondance: Correspondance = {}) {
  const synonymes = synonymesAvec(def.synonymes, correspondance)
  const champs = Object.keys(synonymes) as C[]
  const trouver = (cellules: string[]) => {
    const trouve: Partial<Record<C, number>> = {}
    cellules.forEach((c, j) => {
      const k = cle(c)
      if (!k) return
      const champ = champs.find((ch) => synonymes[ch].includes(k))
      if (champ && trouve[champ] === undefined) trouve[champ] = j
    })
    // Colonne associée à la main présente dans la ligne : elle l'emporte sur un nom habituel trouvé avant elle
    for (const ch of champs) {
      const choix = correspondance[ch]
      if (!choix) continue
      const j = cellules.findIndex((c) => cle(c) === cle(choix))
      if (j >= 0) trouve[ch] = j
    }
    return trouve
  }
  for (const [i, l] of brut.slice(0, 10).entries()) {
    const trouve = trouver(l.cellules)
    if (def.requis(trouve)) return { indexEntete: i, col: trouve, colonnes: colonnesImport(def, l.cellules, trouve) }
  }
  // Ligne qui ressemble le plus à un en-tête : la plus remplie des 10 premières ; ses colonnes déjà reconnues sont montrées
  const remplies = (l: LigneTableur) => l.cellules.filter((c) => c.trim()).length
  const probable = brut.slice(0, 10).reduce<LigneTableur | null>((m, l) => (!m || remplies(l) > remplies(m) ? l : m), null)
  const cellules = probable?.cellules ?? []
  throw new ValidationError({ colonnes: colonnesImport(def, cellules, trouver(cellules)) }, def.introuvable)
}

/* ─── Mémoire et requête ─────────────────────────────────── */

/** Correspondance envoyée par l'écran (en-tête X-Correspondance, JSON encodé) ; undefined si absente ou illisible */
export function correspondanceDeRequete(req: Request): Correspondance | undefined {
  const brut = req.get('x-correspondance')
  if (!brut) return undefined
  try {
    const v: unknown = JSON.parse(decodeURIComponent(brut))
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
    const r: Correspondance = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 60)) {
      if (x === null) r[k.slice(0, 40)] = null
      else if (typeof x === 'string' && x.trim()) r[k.slice(0, 40)] = x.trim().slice(0, 191)
    }
    return r
  } catch {
    return undefined
  }
}

export interface ContexteCorrespondance {
  correspondance: Correspondance
  /** Colonnes reconnues par le lecteur, ajoutées à la réponse */
  colonnes?: ColonnesImport
}

/**
 * À placer devant une route d'import : correspondance de l'écran, sinon celle retenue pour ce type ; retenue pour tout le monde
 * lors d'un vrai import (pas une simulation). La route range les colonnes reconnues dans `res.locals.import.colonnes` :
 * elles sont ajoutées à la réponse.
 */
export function avecCorrespondance(type: TypeCorrespondance) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      // L'écran n'envoie que les colonnes changées à la main : elles complètent la correspondance déjà retenue
      const envoyee = correspondanceDeRequete(req)
      const retenue = ((await prisma.correspondanceImport.findUnique({ where: { type } }))?.colonnes as Correspondance | undefined) ?? {}
      const correspondance: Correspondance = { ...retenue, ...envoyee }
      if (envoyee && Object.keys(envoyee).length && req.query.simulation !== '1') {
        // Correspondance vue dans l'aperçu et confirmée par l'import : retenue pour le prochain import de ce type
        const par = res.locals.user
        const parNom = par ? `${par.prenom} ${par.nom}`.trim().slice(0, 191) || null : null
        await prisma.correspondanceImport.upsert({ where: { type }, create: { type, colonnes: correspondance, parNom }, update: { colonnes: correspondance, parNom } })
      }
      const contexte: ContexteCorrespondance = { correspondance }
      res.locals.import = contexte
      const json = res.json.bind(res)
      res.json = (corps: unknown) => {
        const data = (corps as { data?: unknown } | null)?.data
        if (contexte.colonnes && data && typeof data === 'object' && !Array.isArray(data)) (data as Record<string, unknown>).colonnes = contexte.colonnes
        return json(corps)
      }
      next()
    } catch (err) {
      next(err)
    }
  }
}

/** Contexte posé par avecCorrespondance (correspondance vide hors de ce middleware : lecteurs appelés ailleurs) */
export const contexteImport = (res: Response): ContexteCorrespondance => (res.locals.import as ContexteCorrespondance | undefined) ?? { correspondance: {} }
