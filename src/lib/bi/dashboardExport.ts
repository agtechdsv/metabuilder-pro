/**
 * Exportação do painel de BI: Excel (uma aba por indicador), CSV, JSON e PDF (relatório com os mesmos quadros e, quando dá, a imagem dos gráficos).
 *
 * O que sai é o que a tela mostra naquele momento (mesmos filtros, período e regra de acesso: os dados já vieram do servidor de consultas).
 * `buildExportSheets`, `sheetsToCsv` e `sheetsToJson` são puras (testadas); `buildDashboardFile` monta o arquivo (bibliotecas carregadas sob demanda)
 * e `captureWidgetCharts` fotografa os gráficos que estão na tela (só no navegador).
 */

export interface ExportWidget { id: string; title?: string; type?: string }
export interface ExportSheet {
  name: string
  rows: (string | number)[][]
  /** indicador de origem (para ligar a aba à imagem do gráfico no PDF); o quadro de indicadores simples não tem */
  widgetId?: string
}
export interface ExportLabels {
  /** aba (e quadro do PDF) com os indicadores de um valor só */
  summary: string
  indicator: string
  value: string
  name: string
  /** título de um indicador sem título */
  untitled: string
}
export type ExportFormat = 'xlsx' | 'csv' | 'json' | 'pdf'
export interface ExportChartImage { dataUrl: string; width: number; height: number }
export interface BuiltFile { blob: Blob; fileName: string; mime: string }

/** Limite do arquivo para a Central de Downloads (o corpo de uma função do servidor aceita ~4,5 MB); acima disso o painel baixa direto. Igual ao do servidor. */
export const BI_CENTRAL_MAX_BYTES = 4 * 1024 * 1024

export const EXPORT_FORMATS: ExportFormat[] = ['xlsx', 'csv', 'json', 'pdf']
export const EXPORT_MIME: Record<ExportFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv;charset=utf-8',
  json: 'application/json;charset=utf-8',
  pdf: 'application/pdf',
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
      sheets.push({ name: sheetName(title, used), widgetId: w.id, rows: [[labels.name, ...keys], ...series.rows.map(r => [cell(r.name), ...keys.map(k => cell(r[k]))])] })
      continue
    }
    if (!Array.isArray(d) || d.length === 0) continue
    const objects = d.filter(x => x && typeof x === 'object' && !Array.isArray(x)) as Record<string, any>[]
    if (objects.length === 0) continue
    const onlyNameValue = objects.every(o => Object.keys(o).every(k => k === 'name' || k === 'value'))
    if (onlyNameValue) {
      sheets.push({ name: sheetName(title, used), widgetId: w.id, rows: [[labels.name, labels.value], ...objects.map(o => [cell(o.name), cell(o.value)])] })
    } else {
      const cols: string[] = []
      for (const o of objects) for (const k of Object.keys(o)) if (!cols.includes(k)) cols.push(k)
      sheets.push({ name: sheetName(title, used), widgetId: w.id, rows: [cols, ...objects.map(o => cols.map(k => cell(o[k])))] })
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

const csvField = (v: string | number): string => {
  let s = String(v)
  // quem abre o CSV no Excel não deve ter uma fórmula executada a partir de dado de tabela (=, +, -, @ no início de um texto)
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * CSV de todos os quadros, um depois do outro (nome do indicador, cabeçalho, linhas e uma linha em branco). Separador `;` e BOM no início:
 * é o que o Excel em português abre direito.
 */
export function sheetsToCsv(sheets: ExportSheet[]): string {
  const out: string[] = []
  for (const s of sheets) {
    out.push(csvField(s.name))
    for (const r of s.rows) out.push(r.map(csvField).join(';'))
    out.push('')
  }
  return '\uFEFF' + out.join('\r\n')
}

/** JSON: { title, generatedAt, indicators: [{ name, columns, rows: [{ coluna: valor }] }] }. */
export function sheetsToJson(title: string, generatedAt: string, sheets: ExportSheet[]): string {
  const indicators = sheets.map(s => {
    const columns = s.rows[0].map(String)
    return { name: s.name, columns, rows: s.rows.slice(1).map(r => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? '']))) }
  })
  return JSON.stringify({ title, generatedAt, indicators }, null, 2)
}

/** PDF em A4 retrato: título, data e um quadro por indicador, com a imagem do gráfico acima quando ela foi capturada. Texto longo é cortado nas células. */
async function buildPdf(title: string, subtitle: string, sheets: ExportSheet[], charts: Record<string, ExportChartImage>): Promise<Blob> {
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
    const chart = s.widgetId ? charts[s.widgetId] : undefined
    // o título do quadro nunca fica sozinho no fim da página: reserva espaço para ele e para a imagem (ou algumas linhas)
    const imgW = W - M * 2
    const imgH = chart ? Math.min(210, Math.max(60, (chart.height / chart.width) * imgW)) : 0
    ensure(chart ? 20 + imgH : 48)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
    doc.text(s.name, M, y); y += 14
    if (chart) {
      // mantém a proporção do gráfico dentro da largura útil e da altura reservada
      const ratio = chart.width / chart.height
      const drawH = Math.min(imgH, imgW / ratio)
      const drawW = drawH * ratio
      doc.addImage(chart.dataUrl, 'JPEG', M, y, drawW, drawH)
      y += drawH + 10
    }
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
  return doc.output('blob')
}

/** Monta a planilha Excel a partir dos quadros (cada ambiente traz a sua: o painel usa o SheetJS; o app exportado, um serviço no servidor). */
export type XlsxBuilder = (sheets: ExportSheet[]) => Promise<Blob>

/** Monta o arquivo do formato pedido (sem baixar nem enviar nada). Para Excel é preciso passar o `xlsx` (quem monta a planilha). */
export async function buildDashboardFile(
  format: ExportFormat,
  input: { title: string; subtitle: string; generatedAt: string; sheets: ExportSheet[]; charts?: Record<string, ExportChartImage>; xlsx?: XlsxBuilder },
): Promise<BuiltFile> {
  const fileName = exportFileName(input.title, format)
  const mime = EXPORT_MIME[format]
  if (format === 'xlsx') {
    if (!input.xlsx) throw new Error('Excel indisponível neste ambiente.')
    return { blob: await input.xlsx(input.sheets), fileName, mime }
  }
  if (format === 'pdf') return { blob: await buildPdf(input.title, input.subtitle, input.sheets, input.charts || {}), fileName, mime }
  if (format === 'csv') return { blob: new Blob([sheetsToCsv(input.sheets)], { type: mime }), fileName, mime }
  return { blob: new Blob([sheetsToJson(input.title, input.generatedAt, input.sheets)], { type: mime }), fileName, mime }
}

/** Baixa o arquivo direto no navegador. */
export function saveBlob(file: BuiltFile): void {
  const url = URL.createObjectURL(file.blob)
  const a = document.createElement('a')
  a.href = url
  a.download = file.fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

// ── Imagem dos gráficos (só no navegador) ───────────────────────────────────────

/** Luminosidade (0 a 1) de uma cor `rgb()/rgba()`; 0 se não der para ler. */
export function luminanceOf(color: string): number {
  const m = String(color).match(/rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/)
  if (!m) return 0
  return (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255
}

const COPIED_STYLES = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-opacity', 'fill-opacity', 'opacity', 'font-size', 'font-family', 'font-weight', 'text-anchor']

/** Uma cópia do <svg> com os estilos que vêm de CSS gravados em cada elemento (para a imagem sair igual à tela) e o texto claro escurecido (fundo branco). */
function inlineSvg(svg: SVGSVGElement, width: number, height: number): SVGSVGElement {
  const clone = svg.cloneNode(true) as SVGSVGElement
  const from = [svg, ...Array.from(svg.querySelectorAll('*'))] as Element[]
  const to = [clone, ...Array.from(clone.querySelectorAll('*'))] as Element[]
  from.forEach((el, i) => {
    const target = to[i] as SVGElement | undefined
    if (!target || !target.style) return
    const cs = getComputedStyle(el)
    for (const prop of COPIED_STYLES) {
      const v = cs.getPropertyValue(prop)
      if (v) target.style.setProperty(prop, v)
    }
    if (el.tagName.toLowerCase() === 'text' && luminanceOf(cs.getPropertyValue('fill')) > 0.75) target.style.setProperty('fill', '#374151')
  })
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('width', String(width))
  clone.setAttribute('height', String(height))
  if (!clone.getAttribute('viewBox')) clone.setAttribute('viewBox', `0 0 ${width} ${height}`)
  return clone
}

async function svgToJpeg(svg: SVGSVGElement): Promise<ExportChartImage | null> {
  const rect = svg.getBoundingClientRect()
  const width = Math.round(rect.width)
  const height = Math.round(rect.height)
  if (width < 40 || height < 40) return null
  const xml = new XMLSerializer().serializeToString(inlineSvg(svg, width, height))
  const image = new Image()
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = () => reject(new Error('svg'))
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)
  })
  const scale = 2
  const canvas = document.createElement('canvas')
  canvas.width = width * scale
  canvas.height = height * scale
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.85), width, height }
}

/**
 * Fotografa os gráficos dos indicadores que estão na tela (cartões marcados com `data-widget-id`). O que não der (recolhido, sem gráfico, erro ao
 * desenhar) fica de fora e o quadro sai só com a tabela.
 */
export async function captureWidgetCharts(root: ParentNode, widgetIds: string[]): Promise<Record<string, ExportChartImage>> {
  const out: Record<string, ExportChartImage> = {}
  for (const id of widgetIds) {
    const card = root.querySelector(`[data-widget-id="${id.replace(/["\\]/g, '')}"]`)
    const svg = card ? (card.querySelector('svg.recharts-surface') as SVGSVGElement | null) : null
    if (!svg) continue
    try {
      const img = await svgToJpeg(svg)
      if (img) out[id] = img
    } catch { /* este gráfico fica sem imagem */ }
  }
  return out
}
