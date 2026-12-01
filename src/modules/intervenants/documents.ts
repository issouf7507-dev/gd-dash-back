// Documents des fiches techniciens : fichiers sur disque (TECHNICIENS_DOCUMENTS_STOCKAGE) sous un nom aléatoire,
// nom d'origine et type gardés en base. Mêmes formats et même taille maximale que les pièces des interventions.
import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { env } from '../../config/env.ts'
import { logger } from '../../lib/logger.ts'

export const DOCUMENTS_MAX_PAR_TECHNICIEN = 50

export const dossierDocuments = () => path.resolve(env.TECHNICIENS_DOCUMENTS_STOCKAGE)

export async function ecrireDocument(contenu: Buffer, ext: string) {
  await mkdir(dossierDocuments(), { recursive: true })
  const fichier = `${randomUUID()}.${ext}`
  await writeFile(path.join(dossierDocuments(), fichier), contenu)
  return fichier
}

/** Supprime des fichiers ; un fichier déjà absent n'est pas une erreur. */
export async function effacerDocuments(fichiers: string[]) {
  await Promise.all(
    fichiers.map((f) =>
      unlink(path.join(dossierDocuments(), path.basename(f))).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') logger.warn({ err, fichier: f }, 'document technicien : suppression du fichier impossible')
      }),
    ),
  )
}
