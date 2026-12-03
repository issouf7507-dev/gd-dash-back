// Texte d'un PDF reconstitué ligne par ligne d'après la position des mots dans la page, comme on le lit :
// un libellé (« TOTAL H.T. ») reste sur la même ligne que son montant. Les colonnes sont séparées par deux espaces
// ou plus, les mots d'une même colonne par un seul. Les pages sont séparées par un saut de page (\f).
import { getDocumentProxy } from 'unpdf'

interface Morceau {
  x: number
  y: number
  largeur: number
  hauteur: number
  texte: string
}

// Certaines polices donnent les accents en encodage Mac (« rÈfÈrence », « 0.150Ä ») : on les remet en Windows-1252.
const MAC = new TextDecoder('macintosh')
const WIN = new TextDecoder('windows-1252')
const DEPUIS_MAC = new Map<string, string>()
for (let b = 0x80; b <= 0xff; b++) DEPUIS_MAC.set(MAC.decode(new Uint8Array([b])), WIN.decode(new Uint8Array([b])))
const SIGNE_MAC = /[ÈËÍ‡∞˚≤…]/

export function corrigerEncodage(s: string): string {
  if (!SIGNE_MAC.test(s) || /[éèêà]/.test(s)) return s
  return [...s].map((c) => DEPUIS_MAC.get(c) ?? c).join('')
}

/** Lignes d'une page : morceaux de même hauteur regroupés, triés de haut en bas puis de gauche à droite */
export function assembler(morceaux: Morceau[]): string {
  const tries = [...morceaux].sort((a, b) => b.y - a.y || a.x - b.x)
  const lignes: { y: number; hauteur: number; morceaux: Morceau[] }[] = []
  for (const m of tries) {
    const l = lignes.find((x) => Math.abs(x.y - m.y) <= Math.min(x.hauteur, m.hauteur) * 0.45)
    if (l) l.morceaux.push(m)
    else lignes.push({ y: m.y, hauteur: m.hauteur, morceaux: [m] })
  }
  return lignes
    .sort((a, b) => b.y - a.y)
    .map((l) => {
      const ms = l.morceaux.sort((a, b) => a.x - b.x)
      let s = ''
      ms.forEach((m, i) => {
        if (i > 0) {
          const p = ms[i - 1]
          const ecart = m.x - (p.x + p.largeur)
          // Grand écart : autre colonne ; petit : autre mot ; aucun : suite du même mot
          s += ecart > Math.max(m.hauteur, p.hauteur) * 0.9 ? '  ' : ecart > Math.min(m.hauteur, p.hauteur) * 0.12 ? ' ' : ''
        }
        s += m.texte
      })
      return s.replace(/ {3,}/g, '  ').trim()
    })
    .filter(Boolean)
    .join('\n')
}

/** Page de conditions générales de vente : longue, sans totaux, ignorée */
const estPageCgv = (t: string) => t.length > 2500 && /conditions\s+g[ée]n[ée]rales\s+de\s+vente/i.test(t) && !/total\s*(?:h\.?\s*t|t\.?\s*t\.?\s*c)\b/i.test(t)

export async function lignesDuPdf(contenu: Buffer, maxPages = 10): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(contenu))
  const pages: string[] = []
  for (let n = 1; n <= Math.min(pdf.numPages, maxPages); n++) {
    const { items } = await (await pdf.getPage(n)).getTextContent()
    const morceaux: Morceau[] = []
    for (const it of items) {
      if (!('str' in it) || !it.str.trim()) continue
      const [, , , d, x, y] = it.transform as number[]
      morceaux.push({ x, y, largeur: it.width, hauteur: Math.abs(d) || it.height || 8, texte: corrigerEncodage(it.str.replace(/[  ]/g, ' ').trim()) })
    }
    const texte = assembler(morceaux)
    if (texte && !estPageCgv(texte)) pages.push(texte)
  }
  return pages.join('\n\f\n')
}
