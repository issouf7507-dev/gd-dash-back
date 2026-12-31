// Fichiers joints aux lignes d'un devis (photos, plans, fiches techniques) : sur disque (DEVIS_PIECES_STOCKAGE) sous un
// nom aléatoire. Déposés avant l'enregistrement du devis ; la ligne garde la liste de ses fichiers. Les images
// s'impriment sous leur ligne sur le devis client, les autres documents restent internes.
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { PieceLigneDevis } from '@gd/shared/devis-chiffrage'
import { env } from '../../config/env.ts'
import { prisma } from '../../lib/prisma.ts'

export const PIECES_MAX_PAR_LIGNE = 10

export const dossierPiecesLignes = () => path.resolve(env.DEVIS_PIECES_STOCKAGE)

export async function ecrirePieceLigne(contenu: Buffer, ext: string) {
  await mkdir(dossierPiecesLignes(), { recursive: true })
  const fichier = `${randomUUID()}.${ext}`
  await writeFile(path.join(dossierPiecesLignes(), fichier), contenu)
  return fichier
}

/**
 * Fichiers des lignes tels qu'en base : un identifiant inconnu est retiré, le nom et le type viennent de la base (pas
 * de ce que le navigateur envoie).
 */
export async function verifierPieces<L extends { pieces?: { id: string }[] }>(lignes: L[]): Promise<(L & { pieces: PieceLigneDevis[] })[]> {
  const ids = [...new Set(lignes.flatMap((l) => (l.pieces ?? []).map((p) => p.id)))]
  const connues = ids.length ? await prisma.pieceLigneDevis.findMany({ where: { id: { in: ids } }, select: { id: true, nom: true, type: true, taille: true } }) : []
  const parId = new Map(connues.map((p) => [p.id, p]))
  return lignes.map((l) => ({ ...l, pieces: (l.pieces ?? []).flatMap((p) => parId.get(p.id) ?? []) }))
}
