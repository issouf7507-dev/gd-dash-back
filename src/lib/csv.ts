// Lecture d'un fichier CSV (export de logiciel comptable, tableur) : séparateur deviné (; , tabulation),
// guillemets, encodage UTF-8 ou Windows-1252. Mêmes lignes que lireXlsx, pour réutiliser les mêmes lectures.
import type { LigneTableur } from './xlsx.ts'

/** UTF-8 si le contenu est valide, sinon Windows-1252 (exports Excel français) */
export function decoderTexte(buf: Buffer): string {
  const sansBom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.subarray(3) : buf
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(sansBom)
  } catch {
    return new TextDecoder('windows-1252').decode(sansBom)
  }
}

/** Séparateur le plus fréquent hors guillemets sur les premières lignes */
function separateur(texte: string): string {
  const debut = texte.split(/\r?\n/).slice(0, 10).join('\n').replace(/"[^"]*"/g, '')
  const compte = (c: string) => debut.split(c).length - 1
  return [';', '\t', ','].reduce((meilleur, c) => (compte(c) > compte(meilleur) ? c : meilleur), ';')
}

export function lireCsv(buf: Buffer): LigneTableur[] {
  const texte = decoderTexte(buf)
  const sep = separateur(texte)
  const lignes: LigneTableur[] = []
  let cellules: string[] = []
  let cellule = ''
  let guillemets = false
  let numero = 1
  const finLigne = () => {
    cellules.push(cellule)
    if (cellules.some((c) => c.trim())) lignes.push({ numero, cellules: cellules.map((c) => c.trim()) })
    cellules = []
    cellule = ''
  }
  for (let i = 0; i < texte.length; i++) {
    const c = texte[i]
    if (guillemets) {
      if (c === '"' && texte[i + 1] === '"') (cellule += '"', i++)
      else if (c === '"') guillemets = false
      else {
        if (c === '\n') numero++
        cellule += c
      }
    } else if (c === '"') guillemets = true
    else if (c === sep) (cellules.push(cellule), (cellule = ''))
    else if (c === '\n') (finLigne(), numero++)
    else if (c !== '\r') cellule += c
  }
  if (cellule || cellules.length) finLigne()
  return lignes
}
