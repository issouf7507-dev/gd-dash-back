// Fichiers des factures importées (vente et achat) : sur disque (FACTURES_STOCKAGE) sous un nom aléatoire.
// La lecture dépose le fichier ; la facture enregistrée le référence. Un fichier n'est effacé que s'il n'est plus référencé
// (un relevé Excel peut porter plusieurs factures).
import { randomUUID } from 'node:crypto'
import { access, mkdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { env } from '../../config/env.ts'
import { ValidationError } from '../../lib/app-error.ts'
import { logger } from '../../lib/logger.ts'
import { prisma } from '../../lib/prisma.ts'

export const dossierFactures = () => path.resolve(env.FACTURES_STOCKAGE)

export const TYPES_FICHIER: Record<string, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
}

const NOM_DISQUE = /^[0-9a-f-]{36}\.(pdf|xlsx|csv)$/

export async function deposerFichier(contenu: Buffer, ext: 'pdf' | 'xlsx' | 'csv') {
  await mkdir(dossierFactures(), { recursive: true })
  const fichier = `${randomUUID()}.${ext}`
  await writeFile(path.join(dossierFactures(), fichier), contenu)
  return fichier
}

/** Fichier déposé par une lecture : nom valide et présent sur le disque ; type déduit de l'extension */
export async function fichierDepose(fichier: string | null | undefined, nom: string | null | undefined) {
  if (!fichier) return { fichier: null, fichierNom: null, fichierType: null }
  if (!NOM_DISQUE.test(fichier)) throw new ValidationError(null, 'Fichier de facture invalide')
  try {
    await access(path.join(dossierFactures(), fichier))
  } catch {
    throw new ValidationError(null, 'Fichier de facture introuvable : importez-le de nouveau')
  }
  return { fichier, fichierNom: (nom ?? fichier).slice(0, 255), fichierType: TYPES_FICHIER[fichier.split('.').pop()!] }
}

/** Efface les fichiers qu'aucune facture (vente ou achat) ne référence plus */
export async function effacerSiInutilises(fichiers: (string | null)[]) {
  for (const f of new Set(fichiers.filter((x): x is string => !!x))) {
    const [ventes, achats] = await Promise.all([prisma.facture.count({ where: { fichier: f } }), prisma.factureAchat.count({ where: { fichier: f } })])
    if (ventes + achats) continue
    await unlink(path.join(dossierFactures(), path.basename(f))).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') logger.warn({ err, fichier: f }, 'facture : suppression du fichier impossible')
    })
  }
}
