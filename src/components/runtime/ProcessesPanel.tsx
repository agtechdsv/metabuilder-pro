'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Clock, Loader2, Workflow, XCircle, CalendarClock } from 'lucide-react'
import { useI18n } from '@/i18n/I18nContext'
import { localeOf } from '@/lib/billing/localeFormat'
import { approvalsCall, type ApprovalMetrics, type ProcessOverview } from '@/lib/approvalsClient'
import { isOverdue, prettyKey, relativeTime } from '@/lib/approvalsView'

/**
 * Painel de processos em andamento (SOMENTE LEITURA): as aprovações pendentes, em que etapa do fluxo estão e há quanto tempo.
 * Quem pode ver é decidido no servidor (dono do projeto, ou o perfil ligado na matriz de permissões, padrão negado).
 */
export function ProcessesPanel({ projectId, refreshKey, onCount }: { projectId: string; refreshKey: number; onCount?: (n: number) => void }) {
  const { t, language } = useI18n()
  const [data, setData] = useState<ProcessOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [metrics, setMetrics] = useState<ApprovalMetrics | null>(null)
  // a aba pede a leitura ao abrir e de novo ao atualizar: uma consulta em andamento basta
  const inflight = useRef(false)

  const load = useCallback(async () => {
    if (inflight.current) return
    inflight.current = true
    setLoading(true)
    setError(null)
    try {
      const d = await approvalsCall<ProcessOverview>(projectId, { op: 'overview' })
      setData(d)
      if (d) onCount?.(d.count)
      // os indicadores são um extra: se falharem, o painel segue sem eles
      try { setMetrics((await approvalsCall<{ metrics: ApprovalMetrics }>(projectId, { op: 'overview', metrics: true }))?.metrics || null) } catch { setMetrics(null) }
    } catch (e: any) {
      setData(null)
      setError(e?.message || t('approvals.load_error', 'Não foi possível carregar as tarefas.'))
    } finally {
      inflight.current = false
      setLoading(false)
    }
  }, [projectId, t, onCount])

  useEffect(() => { void load() }, [load, refreshKey])

  const minutes = (m: number) => (m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} ${t('approvals.metrics_days', 'dias')}`)
  const metricsView = metrics && metrics.total > 0 ? (
    <section data-testid="approval-metrics">
      <h4 className="text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-3">{t('approvals.metrics_title', 'Indicadores')}</h4>
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        {[
          [t('approvals.metrics_approved', 'Aprovadas'), String(metrics.approved)],
          [t('approvals.metrics_rejected', 'Rejeitadas'), String(metrics.rejected)],
          [t('approvals.metrics_avg', 'Tempo médio de decisão'), minutes(metrics.avgMinutes)],
          [t('approvals.metrics_late', 'Precisaram de lembrete'), String(metrics.late)],
        ].map(([label, value]) => (
          <div key={label} className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4">
            <p className="text-[10px] font-black uppercase tracking-widest text-neutral-400">{label}</p>
            <p className="mt-1 text-xl font-black text-neutral-900 dark:text-white">{value}</p>
          </div>
        ))}
      </div>
      {metrics.deadlineMet + metrics.deadlineMissed + metrics.overdueNow > 0 && (
        <div className="mt-3 grid gap-3 grid-cols-2 lg:grid-cols-4" data-testid="approval-deadline-metrics">
          {[
            [t('approvals.metrics_deadline_met', 'No prazo'), String(metrics.deadlineMet)],
            [t('approvals.metrics_deadline_missed', 'Fora do prazo'), String(metrics.deadlineMissed)],
            [t('approvals.metrics_deadline_none', 'Sem prazo'), String(metrics.noDeadline)],
            [t('approvals.metrics_overdue_now', 'Atrasadas agora'), String(metrics.overdueNow)],
          ].map(([label, value]) => (
            <div key={label} className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4">
              <p className="text-[10px] font-black uppercase tracking-widest text-neutral-400">{label}</p>
              <p className="mt-1 text-xl font-black text-neutral-900 dark:text-white">{value}</p>
            </div>
          ))}
        </div>
      )}
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-2">{t('approvals.metrics_by_stage', 'Gargalos: etapas mais lentas')}</p>
          {metrics.byStage.slice(0, 5).map(s => (
            <p key={`${s.workflow}\u0001${s.stage}`} className="text-xs flex justify-between gap-3 py-0.5"><span className="truncate text-neutral-700 dark:text-neutral-200">{s.stage}{s.workflow ? ` · ${s.workflow}` : ''}</span><span className="font-bold text-neutral-900 dark:text-white shrink-0">{minutes(s.avgMinutes)}</span></p>
          ))}
        </div>
        <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-2">{t('approvals.metrics_by_approver', 'Por aprovador')}</p>
          {metrics.byApprover.slice(0, 5).map(a => (
            <p key={a.name} className="text-xs flex justify-between gap-3 py-0.5"><span className="truncate text-neutral-700 dark:text-neutral-200">{a.name || '—'}</span><span className="font-bold text-neutral-900 dark:text-white shrink-0">{a.decided} · {minutes(a.avgMinutes)}</span></p>
          ))}
        </div>
      </div>
    </section>
  ) : null

  const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(localeOf(language)) : '')

  if (loading) {
    return <div className="flex items-center justify-center gap-2 py-16 text-xs text-neutral-500"><Loader2 className="w-4 h-4 animate-spin" />{t('approvals.loading', 'Carregando...')}</div>
  }
  if (error) {
    return (
      <div className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 rounded-2xl p-4 flex items-start gap-3">
        <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
        <div className="space-y-2">
          <p>{error}</p>
          <button onClick={() => void load()} className="font-bold underline underline-offset-2">{t('approvals.try_again', 'Tentar de novo')}</button>
        </div>
      </div>
    )
  }
  if (!data || data.count === 0) {
    return (
      <div className="space-y-6">
      {metricsView}
      <div className="bg-white dark:bg-neutral-900 border border-dashed border-neutral-300 dark:border-neutral-700 rounded-2xl px-6 py-12 text-center">
        <div className="mx-auto w-14 h-14 rounded-2xl flex items-center justify-center mb-4 bg-violet-50 text-violet-500 dark:bg-violet-500/10"><Workflow className="w-7 h-7" /></div>
        <h3 className="text-sm font-black text-neutral-900 dark:text-white">{t('approvals.processes_empty_title', 'Nenhum processo em andamento')}</h3>
        <p className="text-xs text-neutral-500 mt-1.5 max-w-xs mx-auto leading-relaxed">{t('approvals.processes_empty_hint', 'Quando um fluxo pedir uma aprovação, ele aparece aqui até ser decidido.')}</p>
      </div>
      </div>
    )
  }

  return (
    <div className="space-y-6" data-testid="processes-panel">
      {metricsView}
      <p className="text-xs text-neutral-500">{t('approvals.processes_hint', 'Aprovações pendentes: em que etapa estão e há quanto tempo. Somente leitura.')}</p>

      <section>
        <h4 className="text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-3">{t('approvals.processes_by_stage', 'Por etapa')}</h4>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.stages.map(s => (
            <div key={`${s.workflow}\u0001${s.stage}`} className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-neutral-900 dark:text-white truncate" title={s.stage}>{s.stage}</p>
                  <p className="text-[11px] text-neutral-500 truncate" title={s.workflow}>{s.workflow || '—'}</p>
                </div>
                <span className="min-w-7 h-7 px-2 rounded-full bg-violet-600 text-white text-xs font-black flex items-center justify-center shrink-0">{s.count}</span>
              </div>
              <p className="mt-3 text-[11px] text-neutral-500 inline-flex items-center gap-1" title={when(s.oldestAt)}>
                <Clock className="w-3 h-3" />{t('approvals.processes_oldest', 'Mais antigo')}: {relativeTime(s.oldestAt, language)}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h4 className="text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-3">{t('approvals.processes_all', 'Todos os processos')}</h4>
        <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-neutral-100 dark:border-neutral-800 text-[10px] font-black uppercase tracking-widest text-neutral-400">
                <th className="px-4 py-3">{t('approvals.processes_col_process', 'Processo')}</th>
                <th className="px-4 py-3">{t('approvals.processes_col_stage', 'Etapa')}</th>
                <th className="px-4 py-3">{t('approvals.processes_col_waiting', 'Aguardando')}</th>
                <th className="px-4 py-3">{t('approvals.processes_col_requested', 'Pedido por')}</th>
                <th className="px-4 py-3">{t('approvals.processes_col_since', 'Parado há')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {data.tasks.map(task => {
                const overdue = isOverdue(task.dueAt)
                const waiting = [...task.waitingGroups, ...(task.waitingUsers > 0 ? [t('approvals.processes_waiting_users', '{n} usuário(s)').replace('{n}', String(task.waitingUsers))] : [])]
                return (
                  <tr key={task.id}>
                    <td className="px-4 py-3">
                      <p className="font-bold text-neutral-900 dark:text-white">{task.title}</p>
                      <p className="text-[11px] text-neutral-500">{task.workflow || '—'}{task.table ? ` · ${prettyKey(task.table)}` : ''}</p>
                    </td>
                    <td className="px-4 py-3 text-neutral-700 dark:text-neutral-200">{task.stage}</td>
                    <td className="px-4 py-3 text-neutral-600 dark:text-neutral-300">{waiting.join(', ') || '—'}</td>
                    <td className="px-4 py-3 text-neutral-600 dark:text-neutral-300">{task.requestedBy || '—'}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span title={when(task.createdAt)} className="inline-flex items-center gap-1 text-neutral-700 dark:text-neutral-200"><Clock className="w-3 h-3" />{relativeTime(task.createdAt, language)}</span>
                      {task.dueAt && (
                        <span className={`mt-1 flex items-center gap-1 font-semibold ${overdue ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`} title={when(task.dueAt)}>
                          <CalendarClock className="w-3 h-3" />{t('approvals.due', 'Prazo')}: {relativeTime(task.dueAt, language)}
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {data.truncated && <p className="mt-2 text-[11px] text-neutral-400">{t('approvals.processes_truncated', 'Mostrando os 500 processos mais antigos.')}</p>}
      </section>
    </div>
  )
}
