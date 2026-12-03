import { EXPORT_MIME, type ExportSheet } from './dashboardExport'

/** Excel do painel da plataforma: uma aba por quadro (SheetJS, carregado sob demanda). O app exportado não usa isto: monta o Excel no servidor dele. */
export async function buildXlsxWithSheetJs(sheets: ExportSheet[]): Promise<Blob> {
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(s.rows)
    ws['!cols'] = s.rows[0].map((_, c) => ({ wch: Math.min(48, Math.max(10, ...s.rows.map(r => String(r[c] ?? '').length + 2))) }))
    XLSX.utils.book_append_sheet(wb, ws, s.name)
  }
  const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return new Blob([bytes], { type: EXPORT_MIME.xlsx })
}
