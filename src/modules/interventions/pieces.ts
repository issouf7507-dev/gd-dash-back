// Pièces jointes des interventions : fichiers sur disque (PIECES_INTERVENTIONS_STOCKAGE) sous un nom aléatoire,
// nom d'origine et type gardés en base.
import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import { env } from '../../config/env.ts'
import { AppError, ValidationError } from '../../lib/app-error.ts'
import { logger } from '../../lib/logger.ts'

export const TAILLE_MAX_PIECE = 20 * 1024 * 1024
export const PIECES_MAX_PAR_INTERVENTION = 30

export const dossierPieces = () => path.resolve(env.PIECES_INTERVENTIONS_STOCKAGE)

/** Extensions acceptées et type servi au téléchargement (le type envoyé par le navigateur n'est pas fiable) */
const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  txt: 'text/plain',
  csv: 'text/csv',
  rtf: 'application/rtf',
  dwg: 'application/acad',
  dxf: 'application/dxf',
  zip: 'application/zip',
  eml: 'message/rfc822',
  msg: 'application/vnd.ms-outlook',
}
export const EXTENSIONS_ACCEPTEES = Object.keys(TYPES)

/** Seuls les PDF et les images s'ouvrent dans le navigateur ; le reste est téléchargé */
export const TYPES_AFFICHABLES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** Nom d'origine envoyé dans l'en-tête X-Nom-Fichier (encodé), nettoyé ; et son type d'après l'extension. */
export function lireNom(entete: string | undefined) {
  let nom = ''
  try {
    nom = decodeURIComponent(entete ?? '')
  } catch {
    nom = ''
  }
  // Ni chemin, ni caractères de contrôle, longueur limitée (l'extension est gardée)
  nom = path.basename(nom.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f"]/g, '').trim()
  if (!nom) throw new ValidationError(null, 'Nom de fichier manquant')
  const ext = nom.includes('.') ? nom.split('.').pop()!.toLowerCase() : ''
  const type = TYPES[ext]
  if (!type) throw new ValidationError(null, `Format non accepté (« ${nom} ») : PDF, photos, documents Office, plans DWG/DXF, ZIP…`)
  if (nom.length > 255) nom = `${nom.slice(0, 250 - ext.length)}….${ext}`
  return { nom, type, ext }
}

/** Corps brut (tout type), avec une erreur lisible si le fichier est trop gros */
const corpsBrut = express.raw({ type: () => true, limit: TAILLE_MAX_PIECE })
export function corpsPiece(req: Request, res: Response, next: NextFunction) {
  corpsBrut(req, res, (err?: unknown) => {
    if (err && typeof err === 'object' && 'type' in err && err.type === 'entity.too.large') {
      return next(new AppError('Fichier trop volumineux (20 Mo maximum)', 413, 'VALIDATION_ERROR'))
    }
    next(err)
  })
}

export async function ecrirePiece(contenu: Buffer, ext: string) {
  await mkdir(dossierPieces(), { recursive: true })
  const fichier = `${randomUUID()}.${ext}`
  await writeFile(path.join(dossierPieces(), fichier), contenu)
  return fichier
}

/** Supprime des fichiers ; un fichier déjà absent n'est pas une erreur. */
export async function effacerPieces(fichiers: string[]) {
  await Promise.all(
    fichiers.map((f) =>
      unlink(path.join(dossierPieces(), path.basename(f))).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') logger.warn({ err, fichier: f }, 'pièce d’intervention : suppression du fichier impossible')
      }),
    ),
  )
}
