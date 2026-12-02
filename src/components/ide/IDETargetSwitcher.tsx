'use client'

import React, { useEffect, useRef, useState } from 'react'
import { Building2, Check, ChevronDown, Cloud, Layers, Loader2, Search } from 'lucide-react'
import { useI18n } from '@/i18n/I18nContext'
import { createClient } from '@/utils/supabase/client'
import { scanSyncedFolders } from '@/utils/projectFolders'
import { filterTargetGroups, groupTargets, isTargetSynced, type TargetGroup } from '@/lib/ideTargets'

export interface SwitchTarget { type: 'project' | 'workspace'; id: string; name: string; slug: string }

type Synced = { ids: Set<string>; slugs: Set<string> } | null

/**
 * "Projeto: Vendas ORA ▾": todos os workspaces e projetos do usuário, agrupados por workspace. Quem já está sincronizado neste computador (✓) abre o
 * que já está na pasta; quem ainda não está (nuvem) abre a IDE vazia, pronta para o botão Sincronizar (o mesmo que o ícone "IDE Local" faz).
 * A decisão do que fazer com arquivos não salvos, servidor e merge pendente é de quem recebe `onSwitch` (IDESyncProvider).
 */
export function IDETargetSwitcher({ target, onSwitch, dirtyById }: { target: SwitchTarget; onSwitch: (next: SwitchTarget) => void; dirtyById?: Record<string, number> }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [groups, setGroups] = useState<TargetGroup[]>([])
  const [synced, setSynced] = useState<Synced>(null)
  const [query, setQuery] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  // a lista é lida a cada abertura (um projeto pode ter sido criado, movido para a lixeira ou sincronizado desde a última vez)
  useEffect(() => {
    if (!open) return
    let alive = true
    setLoading(true); setFailed(false); setQuery('')
    ;(async () => {
      try {
        const supabase = createClient()
        const [ws, pj, local] = await Promise.all([
          supabase.from('workspaces').select('id, name, slug'),
          supabase.from('projects').select('id, name, slug, workspace_id'),
          scanSyncedFolders(),
        ])
        if (ws.error || pj.error) throw ws.error || pj.error
        if (!alive) return
        setGroups(groupTargets((ws.data as any[]) || [], (pj.data as any[]) || []))
        setSynced(local)
      } catch {
        if (alive) setFailed(true)
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [open])

  const pick = (next: SwitchTarget) => {
    setOpen(false)
    if (next.type === target.type && next.id === target.id) return
    onSwitch(next)
  }

  const visible = filterTargetGroups(groups, query)
  const isCurrent = (type: SwitchTarget['type'], id: string) => target.type === type && target.id === id
  const status = (id: string, slug: string) => {
    const ok = isTargetSynced({ id, slug }, synced)
    return ok
      ? <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-label={t('ide_switch.synced', 'Sincronizado neste computador')} />
      : <Cloud className="w-3.5 h-3.5 text-neutral-500 shrink-0" aria-label={t('ide_switch.not_synced', 'Ainda não sincronizado: abre vazio, pronto para Sincronizar')} />
  }

  // ● n: este projeto tem arquivos com alterações não salvas guardados na sessão
  const dirtyMark = (id: string) => {
    const n = dirtyById?.[id] || 0
    return n > 0
      ? <span className="shrink-0 flex items-center gap-1 text-amber-400 text-[10px] font-bold" title={t('ide_session.dirty_hint', 'Arquivos com alterações não salvas')}><span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-amber-400" />{n}</span>
      : null
  }

  const typeLabel = target.type === 'workspace' ? t('workspace_components.ide_local.workspace_label', 'Workspace') : t('workspace_components.ide_local.project_label', 'Projeto')

  return (
    <div className="relative" ref={ref} data-testid="ide-target-switcher">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        title={t('ide_switch.title', 'Trocar de projeto ou workspace sem fechar a IDE Local')}
        className="flex items-center gap-1 text-xs text-neutral-400 hover:text-white transition-colors max-w-[320px]"
      >
        <span className="truncate">{typeLabel}: {target.name}</span>
        <ChevronDown className="w-3 h-3 shrink-0" />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-1.5 w-80 z-[100000] rounded-lg border border-neutral-700 bg-neutral-900 shadow-xl overflow-hidden">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-neutral-800">
            <Search className="w-3.5 h-3.5 text-neutral-500" />
            <input
              autoFocus
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={t('ide_switch.search', 'Buscar projeto ou workspace...')}
              className="flex-1 bg-transparent text-xs text-white placeholder:text-neutral-500 outline-none"
            />
          </div>
          <div className="max-h-80 overflow-y-auto py-1">
            {loading && <p className="flex items-center gap-2 px-3 py-3 text-xs text-neutral-400"><Loader2 className="w-3.5 h-3.5 animate-spin" />{t('ide_switch.loading', 'Carregando...')}</p>}
            {!loading && failed && <p className="px-3 py-3 text-xs text-red-400">{t('ide_switch.failed', 'Não foi possível carregar a lista. Tente de novo.')}</p>}
            {!loading && !failed && visible.length === 0 && <p className="px-3 py-3 text-xs text-neutral-500">{t('ide_switch.empty', 'Nada encontrado.')}</p>}
            {!loading && !failed && visible.map(g => (
              <div key={g.workspace.id}>
                <button
                  type="button"
                  onClick={() => pick({ type: 'workspace', id: g.workspace.id, name: g.workspace.name, slug: g.workspace.slug })}
                  className={`w-full flex items-center gap-2 px-3 py-2 text-left text-xs font-bold hover:bg-neutral-800 ${isCurrent('workspace', g.workspace.id) ? 'text-indigo-300 bg-indigo-500/10' : 'text-neutral-200'}`}
                >
                  <Building2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="flex-1 truncate">{g.workspace.name}</span>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500">{t('workspace_components.ide_local.workspace_label', 'Workspace')}</span>
                  {dirtyMark(g.workspace.id)}
                  {status(g.workspace.id, g.workspace.slug)}
                </button>
                {g.projects.map(p => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => pick({ type: 'project', id: p.id, name: p.name, slug: p.slug })}
                    className={`w-full flex items-center gap-2 pl-8 pr-3 py-1.5 text-left text-xs hover:bg-neutral-800 ${isCurrent('project', p.id) ? 'text-indigo-300 bg-indigo-500/10' : 'text-neutral-300'}`}
                  >
                    <Layers className="w-3.5 h-3.5 shrink-0 text-neutral-500" />
                    <span className="flex-1 truncate">{p.name}</span>
                    {dirtyMark(p.id)}
                    {status(p.id, p.slug)}
                  </button>
                ))}
              </div>
            ))}
          </div>
          <p className="px-3 py-2 text-[10px] text-neutral-500 border-t border-neutral-800">
            <Check className="inline w-3 h-3 text-emerald-400 mr-1" />{t('ide_switch.legend_synced', 'sincronizado neste computador')}
            <Cloud className="inline w-3 h-3 text-neutral-500 ml-3 mr-1" />{t('ide_switch.legend_cloud', 'ainda não sincronizado')}
          </p>
        </div>
      )}
    </div>
  )
}
