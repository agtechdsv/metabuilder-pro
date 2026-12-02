'use client'

import React from 'react'
import { Building2, GitMerge, Layers, X } from 'lucide-react'
import { useI18n } from '@/i18n/I18nContext'

export interface ProjectTabItem {
  key: string
  name: string
  type: 'project' | 'workspace'
  /** pasta quando não é a padrão do slug (ex.: vendas-ora-java): distingue duas abas do mesmo projeto */
  folder: string
  /** arquivos alterados e não salvos neste projeto */
  dirty: number
  /** merge pendente (sincronização esperando confirmação): o lembrete que substitui o bloqueio de trocar de projeto */
  merge: boolean
  active: boolean
}

/**
 * Faixa de abas de projeto no topo da IDE Local: os projetos abertos nesta janela. Só um fica visível (o ativo); os outros ficam guardados com as
 * abas e o texto não salvo, prontos para voltar. Só aparece com dois ou mais projetos abertos.
 */
export function IDEProjectTabs({ items, onSelect, onClose }: { items: ProjectTabItem[]; onSelect: (key: string) => void; onClose: (key: string) => void }) {
  const { t } = useI18n()
  if (items.length < 2) return null
  return (
    <div className="flex items-end gap-1 px-3 pt-1.5 bg-[#141518] border-b border-neutral-800 overflow-x-auto shrink-0" role="tablist" aria-label={t('ide_session.tabs_label', 'Projetos abertos')} data-testid="ide-project-tabs">
      {items.map(it => {
        const Icon = it.type === 'workspace' ? Building2 : Layers
        return (
          <div
            key={it.key}
            role="tab"
            aria-selected={it.active}
            className={`group flex items-center gap-1.5 pl-3 pr-1.5 py-1.5 rounded-t-lg border border-b-0 text-xs max-w-[240px] shrink-0 ${it.active ? 'bg-[#1a1b1e] border-neutral-700 text-white' : 'bg-transparent border-transparent text-neutral-400 hover:text-white hover:bg-neutral-800/60'}`}
          >
            <button type="button" onClick={() => onSelect(it.key)} className="flex items-center gap-1.5 min-w-0" title={it.folder ? `${it.name} · ${it.folder}` : it.name}>
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate font-semibold">{it.name}</span>
              {it.folder && <span className="truncate font-mono text-[10px] text-neutral-500">{it.folder}</span>}
              {it.merge && (
                <span className="shrink-0 flex items-center gap-1 rounded bg-emerald-500/15 px-1 text-emerald-400 text-[10px] font-bold" title={t('ide_session.merge_hint', 'Há uma sincronização esperando a confirmação do merge neste projeto. Ela continua guardada na pasta dele.')}>
                  <GitMerge className="w-3 h-3" />{t('ide_session.merge_badge', 'merge pendente')}
                </span>
              )}
              {it.dirty > 0 && (
                <span className="shrink-0 flex items-center gap-1 text-amber-400 text-[10px] font-bold" title={t('ide_session.dirty_hint', 'Arquivos com alterações não salvas')}>
                  <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-amber-400" />{it.dirty}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => onClose(it.key)}
              aria-label={`${t('ide_session.close_title', 'Fechar projeto')} ${it.name}`}
              title={t('ide_session.close_title', 'Fechar projeto')}
              className="p-0.5 rounded text-neutral-500 hover:text-white hover:bg-neutral-700"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
