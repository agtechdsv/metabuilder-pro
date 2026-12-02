'use client'

import React, { useState } from 'react'
import { Building2, GitMerge, Layers, Loader2, X } from 'lucide-react'
import { useI18n } from '@/i18n/I18nContext'
import { keysToClose, moveStep, type CloseKind } from '@/lib/ideTabSets'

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
  /** operação que continua em andamento neste projeto (sincronização, push ou pull); '' = nenhuma */
  busy: 'sync' | 'push' | 'pull' | ''
  active: boolean
}

/**
 * Faixa de abas de projeto no topo da IDE Local: os projetos abertos nesta janela. Só um fica visível (o ativo); os outros ficam guardados com as
 * abas e o texto não salvo, prontos para voltar. Só aparece com dois ou mais projetos abertos.
 * Como nas abas de arquivo: botão do meio fecha a aba e o botão direito abre o menu (Fechar, Todos, Salvos, à Direita, à Esquerda, Outros).
 */
export function IDEProjectTabs({ items, onSelect, onClose, onCloseMany, onReorder }: {
  items: ProjectTabItem[]
  onSelect: (key: string) => void
  onClose: (key: string) => void
  onCloseMany: (keys: string[]) => void
  /** arrastou `from` para antes/depois de `to` (ou usou "Mover para a Esquerda/Direita" do menu) */
  onReorder: (from: string, to: string, side: 'before' | 'after') => void
}) {
  const { t } = useI18n()
  const [menu, setMenu] = useState<{ x: number; y: number; key: string } | null>(null)
  // arrastar e soltar: a aba que está sendo arrastada e onde ela cairia (o traço azul mostra o lado)
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [drop, setDrop] = useState<{ key: string; side: 'before' | 'after' } | null>(null)
  if (items.length < 2) return null

  const busyLabel = (b: 'sync' | 'push' | 'pull') =>
    b === 'sync' ? t('ide_session.busy_sync', 'Sincronizando em segundo plano...')
      : b === 'push' ? t('ide_session.busy_push', 'Enviando (push) em segundo plano...')
        : t('ide_session.busy_pull', 'Atualizando (pull) em segundo plano...')
  const order = items.map(i => i.key)
  const isDirty = (k: string) => (items.find(i => i.key === k)?.dirty || 0) > 0
  const entries: Array<{ kind: CloseKind; label: string; divider?: boolean }> = [
    { kind: 'this', label: t('ide_session.menu_close', 'Fechar') },
    { kind: 'all', label: t('ide_session.menu_close_all', 'Fechar Todos') },
    { kind: 'saved', label: t('ide_session.menu_close_saved', 'Fechar Salvos') },
    { kind: 'right', label: t('ide_session.menu_close_right', 'Fechar Todos à Direita'), divider: true },
    { kind: 'left', label: t('ide_session.menu_close_left', 'Fechar Todos à Esquerda') },
    { kind: 'others', label: t('ide_session.menu_close_others', 'Fechar Outros') },
  ]

  return (
    <>
      <div className="flex items-end gap-1 px-3 pt-1.5 bg-[#141518] border-b border-neutral-800 overflow-x-auto shrink-0" role="tablist" aria-label={t('ide_session.tabs_label', 'Projetos abertos')} data-testid="ide-project-tabs">
        {items.map(it => {
          const Icon = it.type === 'workspace' ? Building2 : Layers
          return (
            <div
              key={it.key}
              role="tab"
              aria-selected={it.active}
              draggable
              onDragStart={e => { setDragKey(it.key); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', it.key) }}
              onDragEnd={() => { setDragKey(null); setDrop(null) }}
              onDragOver={e => {
                if (!dragKey || dragKey === it.key) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                const r = e.currentTarget.getBoundingClientRect()
                const side = e.clientX < r.left + r.width / 2 ? 'before' : 'after'
                if (drop?.key !== it.key || drop.side !== side) setDrop({ key: it.key, side })
              }}
              onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(d => (d?.key === it.key ? null : d)) }}
              onDrop={e => {
                e.preventDefault()
                if (dragKey && drop && drop.key === it.key) onReorder(dragKey, it.key, drop.side)
                setDragKey(null); setDrop(null)
              }}
              // botão do meio fecha a aba (como nas abas de arquivo); no mouse down evita o "rolar com o botão do meio" do navegador
              onMouseDown={e => { if (e.button === 1) e.preventDefault() }}
              onAuxClick={e => { if (e.button === 1) { e.preventDefault(); onClose(it.key) } }}
              onContextMenu={e => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, key: it.key }) }}
              className={`group flex items-center gap-1.5 pl-3 pr-1.5 py-1.5 rounded-t-lg border border-b-0 text-xs max-w-[240px] shrink-0 ${it.active ? 'bg-[#1a1b1e] border-neutral-700 text-white' : 'bg-transparent border-transparent text-neutral-400 hover:text-white hover:bg-neutral-800/60'} ${dragKey === it.key ? 'opacity-40' : ''} ${drop?.key === it.key ? (drop.side === 'before' ? 'shadow-[inset_3px_0_0_0_#6366f1]' : 'shadow-[inset_-3px_0_0_0_#6366f1]') : ''}`}
            >
              <button type="button" onClick={() => onSelect(it.key)} className="flex items-center gap-1.5 min-w-0" title={it.folder ? `${it.name} · ${it.folder}` : it.name}>
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate font-semibold">{it.name}</span>
                {it.folder && <span className="truncate font-mono text-[10px] text-neutral-500">{it.folder}</span>}
                {it.busy && (
                  <span className="shrink-0 flex items-center" title={busyLabel(it.busy)} data-testid="project-tab-busy">
                    <Loader2 className="w-3 h-3 animate-spin text-indigo-400" aria-label={busyLabel(it.busy)} />
                  </span>
                )}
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

      {menu && (
        <div className="fixed inset-0 z-[100000]" onClick={() => setMenu(null)} onContextMenu={e => { e.preventDefault(); setMenu(null) }} data-testid="ide-project-tab-menu">
          <div className="absolute bg-[#1e1e1e] border border-neutral-700 rounded-lg shadow-2xl py-1 min-w-[190px] overflow-hidden" style={{ top: menu.y, left: menu.x }} onClick={e => e.stopPropagation()}>
            {(['left', 'right'] as const).map(dir => {
              const canMove = moveStep(order, menu.key, dir === 'left' ? -1 : 1) !== order
              return (
                <button
                  key={`move-${dir}`}
                  type="button"
                  disabled={!canMove}
                  onClick={() => {
                    const to = order[order.indexOf(menu.key) + (dir === 'left' ? -1 : 1)]
                    setMenu(null)
                    if (to) onReorder(menu.key, to, dir === 'left' ? 'before' : 'after')
                  }}
                  className="flex items-center w-full px-4 py-2 hover:bg-neutral-700/60 text-neutral-200 transition-colors text-sm text-left disabled:opacity-40 disabled:hover:bg-transparent disabled:cursor-not-allowed"
                >
                  {dir === 'left' ? t('ide_session.menu_move_left', 'Mover para a Esquerda') : t('ide_session.menu_move_right', 'Mover para a Direita')}
                </button>
              )
            })}
            <div className="border-t border-neutral-700 my-1" />
            {entries.map(en => {
              const keys = keysToClose(en.kind, order, menu.key, isDirty)
              return (
                <React.Fragment key={en.kind}>
                  {en.divider && <div className="border-t border-neutral-700 my-1" />}
                  <button
                    type="button"
                    disabled={keys.length === 0}
                    onClick={() => { setMenu(null); onCloseMany(keys) }}
                    className="flex items-center w-full px-4 py-2 hover:bg-neutral-700/60 text-neutral-200 transition-colors text-sm text-left disabled:opacity-40 disabled:hover:bg-transparent disabled:cursor-not-allowed"
                  >
                    {en.label}
                  </button>
                </React.Fragment>
              )
            })}
          </div>
        </div>
      )}
    </>
  )
}
