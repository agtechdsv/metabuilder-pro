/**
 * Exportação do painel de BI (Fase 6): Excel (uma aba por indicador) e PDF (um relatório com os mesmos quadros).
 *
 * O que sai é o que a tela mostra naquele momento (mesmos filtros, período e regra de acesso: os dados já vieram do servidor de consultas).
 * `buildExportSheets` é pura (testada); `exportDashboardXlsx` e `exportDashboardPdf` só desenham, carregando as bibliotecas sob demanda.
 */

export interface ExportWidget { id: string; title?: string; type?: string }
export interface ExportSheet { name: string; rows: (string | number)[][] }
export interface ExportLabels {
  /** aba (e quadro do PDF) com os indicadores de um valor só */
  summary: string
  indicator: string
  value: string
  name: string
  /** título de um indicador sem título */
  untitled: string
}

/** Nome de aba do Excel: até 31 caracteres, sem []:*?/\ e sem repetir (compara sem maiúsculas). */
export function sheetName(raw: string, used: Set<string>): string {
  const base = (String(raw || '').replace(/[\[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim() || 'Planilha').slice(0, 31)
  let name = base
  let n = 2
  while (used.has(name.toLowerCase())) {
    const suffix = ` (${n++})`
    name = base.slice(0, 31 - suffix.length) + suffix
  }
  used.add(name.toLowerCase())
  return name
}

const cell = (v: unknown): string | number => (typeof v === 'number' && Number.isFinite(v) ? v : v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))

/**
 * Monta as abas a partir do que está na tela: `data[id]` é um número (indicador simples) ou uma lista { name, value };
 * `seriesData[id]` (2ª dimensão) tem as colunas por série. Indicadores ainda sem dado ficam de fora.
 */
export function buildExportSheets(
  widgets: ExportWidget[],
  data: Record<string, any>,
  seriesData: Record<string, { rows: any[]; keys: string[] }>,
  labels: ExportLabels,
): ExportSheet[] {
  const used = new Set<string>()
  const summaryRows: (string | number)[][] = []
  const sheets: ExportSheet[] = []
  for (const w of widgets) {
    const d = data[w.id]
    const title = (w.title || '').trim() || labels.untitled
    if (typeof d === 'number' && Number.isFinite(d)) { summaryRows.push([title, d]); continue }
    const series = seriesData[w.id]
    if (series && Array.isArray(series.rows) && series.rows.length > 0) {
      const keys = series.keys || []
      sheets.push({ name: sheetName(title, used), rows: [[labels.name, ...keys], ...series.rows.map(r => [cell(r.name), ...keys.map(k => cell(r[k]))])] })
      continue
    }
    if (!Array.isArray(d) || d.length === 0) continue
    const objects = d.filter(x => x && typeof x === 'object' && !Array.isArray(x)) as Record<string, any>[]
    if (objects.length === 0) continue
    const onlyNameValue = objects.every(o => Object.keys(o).every(k => k === 'name' || k === 'value'))
    if (onlyNameValue) {
      sheets.push({ name: sheetName(title, used), rows: [[labels.name, labels.value], ...objects.map(o => [cell(o.name), cell(o.value)])] })
    } else {
      const cols: string[] = []
      for (const o of objects) for (const k of Object.keys(o)) if (!cols.includes(k)) cols.push(k)
      sheets.push({ name: sheetName(title, used), rows: [cols, ...objects.map(o => cols.map(k => cell(o[k])))] })
    }
  }
  if (summaryRows.length > 0) sheets.unshift({ name: sheetName(labels.summary, used), rows: [[labels.indicator, labels.value], ...summaryRows] })
  return sheets
}

/** Nome do arquivo: título sem acentos nem símbolos + data (AAAAMMDD). */
export function exportFileName(title: string, ext: string, now: Date = new Date()): string {
  const slug = String(title || 'painel').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'painel'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${slug}-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}.${ext}`
}

export async function exportDashboardXlsx(sheets: ExportSheet[], fileName: string): Promise<void> {
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(s.rows)
    ws['!cols'] = s.rows[0].map((_, c) => ({ wch: Math.min(48, Math.max(10, ...s.rows.map(r => String(r[c] ?? '').length + 2))) }))
    XLSX.utils.book_append_sheet(wb, ws, s.name)
  }
  XLSX.writeFile(wb, fileName)
}

/** PDF em A4 retrato: título, data e um quadro por indicador (colunas de largura igual; texto longo é cortado). */
export async function exportDashboardPdf(title: string, subtitle: string, sheets: ExportSheet[], fileName: string): Promise<void> {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'pt', format: 'a4' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 40
  let y = M
  const ensure = (h: number) => { if (y + h > H - M) { doc.addPage(); y = M } }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16)
  doc.text(String(title).slice(0, 90), M, y); y += 18
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(120)
  doc.text(subtitle, M, y); y += 22
  doc.setTextColor(0)
  for (const s of sheets) {
    ensure(48)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
    doc.text(s.name, M, y); y += 14
    const cols = s.rows[0].length
    const colW = (W - M * 2) / cols
    const maxChars = Math.max(6, Math.floor(colW / 5))
    const line = (r: (string | number)[], bold: boolean) => {
      ensure(14)
      doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(9)
      r.forEach((v, c) => {
        const text = typeof v === 'number' ? v.toLocaleString('pt-BR', { maximumFractionDigits: 2 }) : String(v)
        const clipped = text.length > maxChars ? text.slice(0, maxChars - 1) + '…' : text
        if (typeof v === 'number') doc.text(clipped, M + colW * (c + 1) - 4, y, { align: 'right' })
        else doc.text(clipped, M + colW * c + 2, y)
      })
      y += 13
    }
    line(s.rows[0], true)
    doc.setDrawColor(200); doc.line(M, y - 10, W - M, y - 10)
    // até 60 linhas por quadro no PDF (o Excel leva tudo)
    for (const r of s.rows.slice(1, 61)) line(r, false)
    if (s.rows.length > 61) { doc.setTextColor(120); line([`… +${s.rows.length - 61}`], false); doc.setTextColor(0) }
    y += 12
  }
  doc.save(fileName)
}
