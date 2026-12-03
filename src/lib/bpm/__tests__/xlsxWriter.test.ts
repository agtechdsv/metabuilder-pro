import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import zlib from 'node:zlib'

const requireJs = createRequire(import.meta.url)
const XLSX = requireJs('xlsx') as typeof import('xlsx') // só para LER o arquivo de volta: quem escreve é cli/xlsxWriter.js
const { buildXlsx, crc32, colName } = requireJs('../../../../cli/xlsxWriter.js') as {
  buildXlsx: (cols: any[], aoa: any[][]) => Buffer
  crc32: (b: Buffer) => number
  colName: (i: number) => string
}
const { buildAttachment } = requireJs('../../../../cli/attachments.js') as { buildAttachment: (a: any) => { content: string; contentType: string } }

const read = (buf: Buffer) => {
  const wb = XLSX.read(buf, { type: 'buffer', cellNF: true })
  const ws = wb.Sheets[wb.SheetNames[0]]
  return { wb, ws, grid: XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' }) as any[][] }
}

describe('xlsxWriter: planilha escrita direto em OOXML (sem a biblioteca xlsx)', () => {
  const cols = [{ key: 'a', label: 'Nome', type: 'text' }, { key: 'b', label: 'Total', type: 'numeric' }, { key: 'c', label: 'Qtd', type: 'integer' }, { key: 'd', label: 'Data', type: 'date' }]

  it('o arquivo é um ZIP válido: assinatura, CRC de cada entrada e as 6 partes do pacote', () => {
    const buf = buildXlsx(cols, [['Nome', 'Total', 'Qtd', 'Data'], ['Ana', 1500.5, 3, new Date(2026, 11, 3)]])
    expect(buf.readUInt32LE(0)).toBe(0x04034b50)
    const end = buf.length - 22
    expect(buf.readUInt32LE(end)).toBe(0x06054b50)
    const count = buf.readUInt16LE(end + 10)
    expect(count).toBe(6)
    let p = buf.readUInt32LE(end + 16)
    const names: string[] = []
    for (let i = 0; i < count; i++) {
      expect(buf.readUInt32LE(p)).toBe(0x02014b50)
      const crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24)
      const nlen = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42)
      names.push(buf.toString('utf8', p + 46, p + 46 + nlen))
      const lnlen = buf.readUInt16LE(off + 26)
      const raw = zlib.inflateRawSync(buf.subarray(off + 30 + lnlen, off + 30 + lnlen + csize))
      expect(raw.length).toBe(usize)
      expect(crc32(raw)).toBe(crc)
      p += 46 + nlen
    }
    expect(names).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml'])
  })

  it('o crc32 bate com o valor conhecido', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926)
  })

  it('número vira número com formato (#,##0.00 em coluna numérica, #,##0 nas demais); data vira data; texto fica texto', () => {
    const { ws, grid } = read(buildXlsx(cols, [['Nome', 'Total', 'Qtd', 'Data'], ['Ana', 1500.5, 3, new Date(2026, 11, 3)], ['Bia', 20, 7, new Date(2026, 0, 15, 14, 30)]]))
    expect(grid[0]).toEqual(['Nome', 'Total', 'Qtd', 'Data'])
    expect(grid[1][0]).toBe('Ana')
    expect(grid[1][1]).toBe(1500.5)
    expect(ws['B2'].z).toBe('#,##0.00')
    expect(ws['C2'].z).toBe('#,##0')
    expect(ws['D2'].z).toBe('dd/mm/yyyy')
    expect(ws['D3'].z).toBe('dd/mm/yyyy hh:mm')
    // data como número de série do Excel (3/12/2026 = 46359)
    expect(ws['D2'].v).toBe(46359)
    expect(ws['D3'].v).toBeCloseTo(46037 + (14 * 60 + 30) / 1440, 6)
  })

  it('texto com acento, & < > e caracteres de controle sai inteiro e válido; texto longo é cortado em 32767', () => {
    const { grid } = read(buildXlsx([{ type: 'text' }], [['Cabeçalho'], ['Ação & <b>nome</b> \u0001 fim'], ['x'.repeat(40000)], ['日本語 😀']]))
    expect(grid[1][0]).toBe('Ação & <b>nome</b>   fim')
    expect(String(grid[2][0]).length).toBe(32767)
    expect(grid[3][0]).toBe('日本語 😀')
  })

  it('célula vazia, nula e data inválida não são gravadas; nome da coluna passa de Z para AA', () => {
    const { ws } = read(buildXlsx([{}, {}, {}], [['A', 'B', 'C'], ['', null, new Date('x')], ['ok', 1, 2]]))
    expect(ws['A2']).toBeUndefined()
    expect(ws['B2']).toBeUndefined()
    expect(ws['C2']).toBeUndefined()
    expect(ws['A3'].v).toBe('ok')
    expect([colName(0), colName(25), colName(26), colName(27), colName(701), colName(702)]).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA'])
  })

  it('milhares de linhas: lê de volta com todas as linhas', () => {
    const aoa: any[][] = [['n', 'v']]
    for (let i = 0; i < 5000; i++) aoa.push(['linha ' + i, i * 1.5])
    const { grid } = read(buildXlsx([{ type: 'text' }, { type: 'numeric' }], aoa))
    expect(grid.length).toBe(5001)
    expect(grid[5000]).toEqual(['linha 4999', 7498.5])
  })

  it('buildAttachment (xlsx) usa o gerador próprio e devolve o tipo certo', () => {
    const r = buildAttachment({ format: 'xlsx', filename: 'x.xlsx', dataset: { name: 'p', columns: [{ key: 'n', label: 'N', type: 'integer' }], rows: [{ n: 5 }] } })
    expect(r.contentType).toContain('spreadsheetml.sheet')
    const { grid } = read(Buffer.from(r.content, 'base64'))
    expect(grid).toEqual([['N'], [5]])
  })

  it('o código do app não depende mais da biblioteca xlsx', () => {
    const fs = requireJs('node:fs') as typeof import('node:fs')
    const att = fs.readFileSync(requireJs.resolve('../../../../cli/attachments.js'), 'utf8')
    const wr = fs.readFileSync(requireJs.resolve('../../../../cli/xlsxWriter.js'), 'utf8')
    expect(att).not.toMatch(/require\(['"]xlsx['"]\)/)
    expect(wr).not.toMatch(/require\(['"]xlsx['"]\)/)
  })
})
