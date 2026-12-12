// Rattachement automatique après chaque écriture réussie sur un dossier (création, modification, import) :
// les dossiers modifiés sont recalculés (leur adresse a pu changer), puis ceux encore sans immeuble sont rattachés.
// Groupé sur 2 s pour qu'un import de 500 lignes ne lance qu'un seul passage.
import type { NextFunction, Request, Response } from 'express'
import { env } from '../../config/env.ts'
import { logger } from '../../lib/logger.ts'
import { rattacherImmeubles, relierDossier, type TypeDossier } from './rattachement.ts'

/** Désactivé dans les tests, sauf ceux des immeubles qui l'activent */
export const rattachementAuto = { actif: env.NODE_ENV !== 'test', delaiMs: 2000 }

const enAttente = new Set<string>()
let minuterie: NodeJS.Timeout | null = null
let enCours: Promise<void> = Promise.resolve()

async function passer() {
  const dossiers = [...enAttente]
  enAttente.clear()
  try {
    for (const d of dossiers) {
      const [type, id] = d.split(':') as [TypeDossier, string]
      await relierDossier(type, id)
    }
    await rattacherImmeubles()
  } catch (err) {
    logger.warn({ err }, 'Rattachement des immeubles interrompu')
  }
}

function declencher() {
  if (minuterie) clearTimeout(minuterie)
  minuterie = setTimeout(() => {
    minuterie = null
    enCours = enCours.then(passer)
  }, rattachementAuto.delaiMs)
  minuterie.unref()
}

/** Attend la fin du rattachement programmé (tests) */
export async function attendreRattachement() {
  if (minuterie) {
    clearTimeout(minuterie)
    minuterie = null
    enCours = enCours.then(passer)
  }
  await enCours
}

const TYPES: Record<string, TypeDossier> = { devis: 'devis', interventions: 'interventions', chantiers: 'chantiers', contrats: 'contrats', factures: 'factures' }

/** À monter sur /devis, /interventions, /chantiers, /contrats, /factures et les imports */
export function immeublesApresEcriture(req: Request, res: Response, next: NextFunction) {
  if (req.method !== 'GET' && rattachementAuto.actif) {
    res.on('finish', () => {
      if (res.statusCode >= 400) return
      // PATCH /<type>/<id> : ce dossier est recalculé
      const [type, id, suite] = req.originalUrl.replace(/^\/api\//, '').split('?')[0].split('/')
      if (req.method === 'PATCH' && TYPES[type] && id && !suite) enAttente.add(`${TYPES[type]}:${id}`)
      declencher()
    })
  }
  next()
}
