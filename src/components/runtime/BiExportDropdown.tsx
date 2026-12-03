'use client'

import React, { useEffect, useRef, useState } from 'react'
import { Download, FileSpreadsheet, FileText, FileJson, File, Loader2, ChevronDown } from 'lucide-react'
import { useI18n } from '@/i18n/I18nContext'
import type { ExportFormat } from '@/lib/bi/dashboardExport'

/**
 * Combo "Exportar" do painel de BI: o mesmo visual do combo das telas de dados (Excel, CSV, JSON e PDF; OFX não se aplica ao BI).
 * Quem usa decide o que fazer ao escolher (montar o arquivo e mandar para a Central de Downloads).
 */
const OPTIONS: { format: ExportFormat; icon: React.ReactNode; tone: string; label: string; hint: string }[] = [
  { format: 'xlsx', icon: <FileSpreadsheet className="w-4 h-4" />, tone: 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400', label: 'runtime.export_xlsx', hint: 'runtime.export_xlsx_hint' },
  { format: 'csv', icon: <FileText className="w-4 h-4" />, tone: 'bg-blue-100 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400', label: 'runtime.export_csv', hint: 'runtime.export_csv_hint' },
  { format: 'json', icon: <FileJson className="w-4 h-4" />, tone: 'bg-amber-100 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400', label: 'runtime.export_json', hint: 'runtime.export_json_hint' },
  { format: 'pdf', icon: <File className="w-4 h-4" />, tone: 'bg-red-100 dark:bg-red-950/40 text-red-600 dark:text-red-400', label: 'runtime.export_pdf', hint: 'runtime.bi_export_pdf_hint' },
]

export function BiExportDropdown({ busy, onExport }: { busy: ExportFormat | null; onExport: (format: ExportFormat) => void }) {
  const { t } = useI18n()
  const [isOpen, setIsOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setIsOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  return (
    <div className="relative" ref={ref} onMouseEnter={() => setIsOpen(true)} onMouseLeave={() => setIsOpen(false)} data-testid="bi-export-dropdown">
      <button
        type="button"
        onClick={() => setIsOpen(o => !o)}
        disabled={busy !== null}
        className="flex items-center gap-2 px-4 py-2 bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-800 dark:text-neutral-200 rounded-full transition-all font-bold text-xs active:scale-95 disabled:opacity-50"
      >
        {busy !== null ? <Loader2 className="w-4 h-4 animate-spin text-indigo-600" /> : <Download className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />}
        {t('runtime.export_btn')}
        <ChevronDown className="w-3.5 h-3.5 text-neutral-400" />
      </button>
      {isOpen && (
        <div className="absolute right-0 top-full pt-2 w-64 z-[150] animate-in fade-in slide-in-from-top-2 duration-200">
          <div className="bg-white/80 dark:bg-neutral-900/90 backdrop-blur-xl border border-neutral-200/50 dark:border-neutral-800/50 rounded-2xl shadow-2xl overflow-hidden p-2">
            <div className="px-3 py-2 border-b border-neutral-100 dark:border-neutral-800/80 mb-1">
              <span className="text-[9px] font-black uppercase tracking-wider text-neutral-400">{t('runtime.export_select_format')}</span>
            </div>
            {OPTIONS.map(o => (
              <button
                key={o.format}
                type="button"
                onClick={() => { setIsOpen(false); onExport(o.format) }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-left text-xs font-bold text-neutral-700 dark:text-neutral-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:text-indigo-600 dark:hover:text-indigo-400 rounded-xl transition-all"
              >
                <div className={`p-1.5 rounded-lg ${o.tone}`}>{o.icon}</div>
                <div className="flex flex-col">
                  <span>{t(o.label)}</span>
                  <span className="text-[9px] font-medium text-neutral-400">{t(o.hint)}</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
