// Tests : petit classeur .xlsx construit à la main (archive zip minimale), pour les imports Excel.
import { crc32, deflateRawSync } from 'node:zlib'

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Petit classeur .xlsx d'une feuille : textes en chaînes partagées, sauf les nombres */
export const classeur = (lignes: (string | number)[][]): Buffer => classeurFeuilles([{ nom: 'Export', lignes }])

/** Classeur de plusieurs feuilles (26 colonnes au plus) */
export function classeurFeuilles(feuilles: { nom: string; lignes: (string | number)[][] }[]): Buffer {
  const partages: string[] = []
  const contenus = feuilles.map(({ lignes }) =>
    lignes
      .map((l, i) => {
        const cs = l
          .map((v, j) => {
            const ref = `${String.fromCharCode(65 + j)}${i + 1}`
            if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`
            partages.push(v)
            return `<c r="${ref}" t="s"><v>${partages.length - 1}</v></c>`
          })
          .join('')
        return `<row r="${i + 1}">${cs}</row>`
      })
      .join(''),
  )
  const fichiers: Record<string, string> = {
    'xl/workbook.xml': `<workbook xmlns:r="r"><sheets>${feuilles.map((f, i) => `<sheet name="${xml(f.nom)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${feuilles.map((_, i) => `<Relationship Id="rId${i + 1}" Type="worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
    'xl/sharedStrings.xml': `<sst>${partages.map((s) => `<si><t xml:space="preserve">${xml(s)}</t></si>`).join('')}</sst>`,
    ...Object.fromEntries(contenus.map((c, i) => [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet><sheetData>${c}</sheetData></worksheet>`])),
  }
  // Archive zip minimale (méthode deflate)
  const locaux: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [nom, contenu] of Object.entries(fichiers)) {
    const brut = Buffer.from(contenu)
    const comp = deflateRawSync(brut)
    const n = Buffer.from(nom)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc32(brut), 14)
    local.writeUInt32LE(comp.length, 18)
    local.writeUInt32LE(brut.length, 22)
    local.writeUInt16LE(n.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(8, 10)
    c.writeUInt32LE(crc32(brut), 16)
    c.writeUInt32LE(comp.length, 20)
    c.writeUInt32LE(brut.length, 24)
    c.writeUInt16LE(n.length, 28)
    c.writeUInt32LE(offset, 42)
    locaux.push(local, n, comp)
    central.push(c, n)
    offset += 30 + n.length + comp.length
  }
  const rep = Buffer.concat(central)
  const fin = Buffer.alloc(22)
  fin.writeUInt32LE(0x06054b50, 0)
  fin.writeUInt16LE(Object.keys(fichiers).length, 8)
  fin.writeUInt16LE(Object.keys(fichiers).length, 10)
  fin.writeUInt32LE(rep.length, 12)
  fin.writeUInt32LE(offset, 16)
  return Buffer.concat([...locaux, rep, fin])
}
