// Écriture d'un classeur Excel (.xlsx) simple sans dépendance : une archive zip de fichiers XML.
// Sert aux modèles d'import : une ou plusieurs feuilles, en-tête en gras, textes, nombres et dates.
import { crc32, deflateRawSync } from 'node:zlib'

export type Cellule = string | number | Date | null
export interface FeuilleAEcrire {
  nom: string
  lignes: Cellule[][]
  /** Largeur des colonnes, en caractères */
  largeurs?: number[]
}

const echapper = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Lettre de colonne : 0 → A, 26 → AA */
function colonne(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

/** Date → numéro de série Excel (jours depuis le 30/12/1899) */
const serie = (d: Date) => (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(1899, 11, 30)) / 86_400_000

// Styles : 0 normal, 1 en-tête gras, 2 date JJ/MM/AAAA
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
</styleSheet>`

function feuilleXml(f: FeuilleAEcrire): string {
  const cols = f.largeurs?.length ? `<cols>${f.largeurs.map((l, i) => `<col min="${i + 1}" max="${i + 1}" width="${l}" customWidth="1"/>`).join('')}</cols>` : ''
  const lignes = f.lignes
    .map((l, r) => {
      const cellules = l
        .map((v, c) => {
          const ref = `${colonne(c)}${r + 1}`
          const entete = r === 0 ? ' s="1"' : ''
          if (v == null || v === '') return ''
          if (v instanceof Date) return `<c r="${ref}" s="2"><v>${serie(v)}</v></c>`
          if (typeof v === 'number') return `<c r="${ref}"${entete}><v>${v}</v></c>`
          return `<c r="${ref}" t="inlineStr"${entete}><is><t xml:space="preserve">${echapper(v)}</t></is></c>`
        })
        .join('')
      return `<row r="${r + 1}">${cellules}</row>`
    })
    .join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols}<sheetData>${lignes}</sheetData></worksheet>`
}

/** Archive zip (méthode deflate) ; exportée pour fabriquer des fichiers de test au format d’autres logiciels */
export function zip(fichiers: { nom: string; contenu: Buffer }[]): Buffer {
  const locaux: Buffer[] = []
  const central: Buffer[] = []
  let decalage = 0
  for (const f of fichiers) {
    const nom = Buffer.from(f.nom, 'utf8')
    const compresse = deflateRawSync(f.contenu)
    const crc = crc32(f.contenu)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // noms en UTF-8
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compresse.length, 18)
    local.writeUInt32LE(f.contenu.length, 22)
    local.writeUInt16LE(nom.length, 26)
    locaux.push(local, nom, compresse)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(20, 4)
    c.writeUInt16LE(20, 6)
    c.writeUInt16LE(0x0800, 8)
    c.writeUInt16LE(8, 10)
    c.writeUInt32LE(crc, 16)
    c.writeUInt32LE(compresse.length, 20)
    c.writeUInt32LE(f.contenu.length, 24)
    c.writeUInt16LE(nom.length, 28)
    c.writeUInt32LE(decalage, 42)
    central.push(c, nom)
    decalage += 30 + nom.length + compresse.length
  }
  const tailleCentral = central.reduce((s, b) => s + b.length, 0)
  const fin = Buffer.alloc(22)
  fin.writeUInt32LE(0x06054b50, 0)
  fin.writeUInt16LE(fichiers.length, 8)
  fin.writeUInt16LE(fichiers.length, 10)
  fin.writeUInt32LE(tailleCentral, 12)
  fin.writeUInt32LE(decalage, 16)
  return Buffer.concat([...locaux, ...central, fin])
}

export function ecrireClasseur(feuilles: FeuilleAEcrire[]): Buffer {
  const b = (s: string) => Buffer.from(s, 'utf8')
  const sheets = feuilles.map((f, i) => `<sheet name="${echapper(f.nom.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
  const rels = feuilles.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
  const n = feuilles.length
  return zip([
    {
      nom: '[Content_Types].xml',
      contenu: b(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${feuilles.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
      ),
    },
    {
      nom: '_rels/.rels',
      contenu: b(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      ),
    },
    {
      nom: 'xl/workbook.xml',
      contenu: b(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets}</sheets></workbook>`,
      ),
    },
    {
      nom: 'xl/_rels/workbook.xml.rels',
      contenu: b(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
      ),
    },
    { nom: 'xl/styles.xml', contenu: b(STYLES) },
    ...feuilles.map((f, i) => ({ nom: `xl/worksheets/sheet${i + 1}.xml`, contenu: b(feuilleXml(f)) })),
  ])
}
