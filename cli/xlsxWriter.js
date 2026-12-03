'use strict'

/**
 * Planilha (xlsx) do resultado de uma consulta, escrita direto no formato OOXML (um ZIP com poucos XMLs): sem a biblioteca "xlsx" (SheetJS),
 * que tem alertas de segurança sem correção. Porte de BpmXlsx.java (o app Java faz igual): aba "Dados", número como número (#,##0.00 nas colunas
 * numéricas, #,##0 nas inteiras), data como número de série do Excel (dd/mm/yyyy, com hora quando houver) e texto como texto.
 * Só usa módulos do Node (zlib): roda no Node 18 do pkg e no app exportado.
 */

const zlib = require('zlib')

const S_DEFAULT = 0, S_DATE = 1, S_DATETIME = 2, S_DECIMAL = 3, S_INTEGER = 4
const MAX_TEXT = 32767
const NUMERIC_TYPE = /numeric|decimal|double|real|float|money/i

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** ZIP com compressão deflate: [{ name, data(Buffer) }] -> Buffer. Data e hora fixas (1980-01-01), para o resultado ser repetível. */
function zip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8')
    const raw = e.data
    const packed = zlib.deflateRawSync(raw)
    const crc = crc32(raw)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8)
    lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(packed.length, 18)
    lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28)
    locals.push(lh, name, packed)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10)
    ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(packed.length, 20)
    ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42)
    centrals.push(ch, name)
    offset += lh.length + name.length + packed.length
  }
  const central = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, central, end])
}

/** Texto seguro para XML 1.0: escapa &, <, >, e troca os caracteres de controle proibidos por espaço. */
function xml(value) {
  let s = String(value)
  if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT)
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    const code = s.charCodeAt(i)
    if (ch === '&') out += '&amp;'
    else if (ch === '<') out += '&lt;'
    else if (ch === '>') out += '&gt;'
    else if (code < 0x20 && code !== 9 && code !== 10 && code !== 13) out += ' '
    else if (code === 0xfffe || code === 0xffff) out += ' '
    else out += ch
  }
  return out
}

/** A, B, ... Z, AA, AB... */
function colName(index) {
  let s = ''
  let n = index + 1
  while (n > 0) { const rem = (n - 1) % 26; s = String.fromCharCode(65 + rem) + s; n = Math.floor((n - 1) / 26) }
  return s
}

const isDate = (v) => v instanceof Date && !isNaN(v.getTime())
const isEmpty = (v) => v === null || v === undefined || v === '' || (v instanceof Date && isNaN(v.getTime()))
/** Largura (em caracteres) que a célula pede: a data conta como "dd/mm/aaaa hh:mm". */
const widthOf = (v) => (isDate(v) ? 16 : String(v).length)

function sheet(cols, aoa) {
  let sb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  if (cols.length) {
    sb += '<cols>'
    for (let i = 0; i < cols.length; i++) {
      let w = 10
      for (const row of aoa) if (i < row.length && !isEmpty(row[i])) w = Math.max(w, widthOf(row[i]))
      sb += `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, w) + 1}" customWidth="1"/>`
    }
    sb += '</cols>'
  }
  sb += '<sheetData>'
  for (let r = 0; r < aoa.length; r++) {
    const row = aoa[r]
    sb += `<row r="${r + 1}">`
    for (let c = 0; c < row.length; c++) {
      const v = row[c]
      if (isEmpty(v)) continue
      const ref = colName(c) + (r + 1)
      if (typeof v === 'number' && Number.isFinite(v)) {
        const t = c < cols.length && cols[c] && cols[c].type ? String(cols[c].type) : ''
        const style = r === 0 ? S_DEFAULT : NUMERIC_TYPE.test(t) ? S_DECIMAL : S_INTEGER
        sb += `<c r="${ref}" s="${style}"><v>${String(v)}</v></c>`
      } else if (isDate(v)) {
        // número de série do Excel (hora local): o Google Planilhas não mostra célula de data do tipo "d"
        const serial = (Date.UTC(v.getFullYear(), v.getMonth(), v.getDate(), v.getHours(), v.getMinutes(), v.getSeconds()) - Date.UTC(1899, 11, 30)) / 86400000
        const hasTime = v.getHours() || v.getMinutes() || v.getSeconds()
        sb += `<c r="${ref}" s="${hasTime ? S_DATETIME : S_DATE}"><v>${String(serial)}</v></c>`
      } else {
        sb += `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`
      }
    }
    sb += '</row>'
  }
  return sb + '</sheetData></worksheet>'
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

/** [cabeçalho, ...linhas] (valores já tipados: número, Date ou texto) + colunas { type } -> Buffer do .xlsx. */
function buildXlsx(cols, aoa) {
  const files = [
    ['[Content_Types].xml', HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + '</Types>'],
    ['_rels/.rels', HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>'],
    ['xl/workbook.xml', HEAD + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + '<sheets><sheet name="Dados" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '</Relationships>'],
    ['xl/styles.xml', HEAD + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy hh:mm"/></numFmts>'
      + '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="5">'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
      + '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
      + '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
      + '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
      + '</cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', sheet(Array.isArray(cols) ? cols : [], aoa)],
  ]
  return zip(files.map(([name, text]) => ({ name, data: Buffer.from(text, 'utf8') })))
}

module.exports = { buildXlsx, crc32, colName }
