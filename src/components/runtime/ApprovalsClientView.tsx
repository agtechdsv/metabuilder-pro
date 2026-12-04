'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, XCircle, Clock, Ban, Loader2, UserCheck, ArrowLeft, RefreshCw, Inbox, Send, History, ListChecks, MousePointerClick, X, CalendarClock, Bell, Workflow } from 'lucide-react'
import { useI18n } from '@/i18n/I18nContext'
import { useToast } from '@/components/ui/Toast'
import { askDialog } from '@/utils/askDialog'
import { localeOf } from '@/lib/billing/localeFormat'
import { ApprovalHoldChanges } from '@/components/runtime/ApprovalHoldChanges'
import { ProcessesPanel } from '@/components/runtime/ProcessesPanel'
import { announceApprovalsCount, approvalsCall, requestApprovalsRecheck, type ApprovalEvent, type ApprovalTask } from '@/lib/approvalsClient'
import { formatRecordValue, initials, isOverdue, prettyKey, relativeTime } from '@/lib/approvalsView'

type Tab = 'pending' | 'requested' | 'decided' | 'all' | 'processes'

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400',
  approved: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400',
  rejected: 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-400',
  cancelled: 'bg-neutral-200 text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300',
}

/** Faixa colorida à esquerda do cartão: o estado se enxerga antes de ler. */
const STATUS_ACCENT: Record<string, string> = {
  pending: 'border-l-amber-400',
  approved: 'border-l-emerald-500',
  rejected: 'border-l-red-500',
  cancelled: 'border-l-neutral-300 dark:border-l-neutral-600',
}

const EMPTY: Record<Tab, { icon: typeof Inbox; titleKey: string; title: string; hintKey: string; hint: string }> = {
  pending: { icon: CheckCircle2, titleKey: 'approvals.empty_pending_title', title: 'Tudo em dia', hintKey: 'approvals.empty_pending', hint: 'Nenhuma aprovação aguardando você.' },
  requested: { icon: Send, titleKey: 'approvals.empty_requested_title', title: 'Nenhum pedido seu', hintKey: 'approvals.empty_requested_hint', hint: 'Quando um fluxo pedir aprovação de algo que você criou, ele aparece aqui, com o andamento.' },
  decided: { icon: History, titleKey: 'approvals.empty_decided_title', title: 'Nada decidido ainda', hintKey: 'approvals.empty_decided_hint', hint: 'As aprovações que você aprovar ou rejeitar ficam registradas aqui.' },
  all: { icon: ListChecks, titleKey: 'approvals.empty_all_title', title: 'Nenhuma tarefa', hintKey: 'approvals.empty_all_hint', hint: 'Ainda não há tarefas de aprovação neste projeto.' },
  processes: { icon: Workflow, titleKey: 'approvals.processes_empty_title', title: 'Nenhum processo em andamento', hintKey: 'approvals.processes_empty_hint', hint: 'Quando um fluxo pedir uma aprovação, ele aparece aqui até ser decidido.' },
}

const TAB_ICON: Record<Tab, typeof Inbox> = { pending: Inbox, requested: Send, decided: History, all: ListChecks, processes: Workflow }

/**
 * "Minhas tarefas": as aprovações que dependem do usuário (e o andamento dos pedidos dele). Quem decide vem da sessão no servidor;
 * o dono do projeto vê ainda a aba "Todas", onde pode cancelar uma tarefa travada.
 */
export function ApprovalsClientView({ projectId, backHref, isAdmin }: { projectId: string; backHref: string; isAdmin: boolean }) {
  const { t, language } = useI18n()
  const { toast } = useToast()
  const [tab, setTab] = useState<Tab>('pending')
  const [tasks, setTasks] = useState<ApprovalTask[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ApprovalTask | null>(null)
  const [history, setHistory] = useState<ApprovalEvent[]>([])
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)
  // quantas pendências o usuário tem (vem da lista "A decidir"): aparece na aba mesmo com outra aba aberta e alimenta a bolinha do cabeçalho
  const [pendingCount, setPendingCount] = useState<number | null>(null)
  const [needComment, setNeedComment] = useState(false)
  // painel de processos em andamento: null = ainda não sabe ou o perfil não tem permissão (a aba some); número = quantos processos há
  const [processesCount, setProcessesCount] = useState<number | null>(null)
  const [processesKey, setProcessesKey] = useState(0)
  // delegação: a lista de pessoas só vem para quem pode delegar (aprovador da tarefa ou dono)
  const [delegating, setDelegating] = useState(false)
  const [people, setPeople] = useState<{ id: string; name: string; email?: string }[]>([])
  const [delegateTo, setDelegateTo] = useState('')
  const detailRef = useRef<HTMLDivElement>(null)

  const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(localeOf(language)) : '')
  const statusLabel = (s: string) => t(`approvals.status_${s}`, s)

  const load = useCallback(async () => {
    // o painel de processos carrega os próprios dados
    if (tab === 'processes') { setProcessesKey(k => k + 1); setTasks([]); setLoadedAt(new Date()); setLoading(false); return }
    setLoading(true)
    setError(null)
    try {
      const data = tab === 'all'
        ? await approvalsCall<{ tasks: ApprovalTask[] }>(projectId, { op: 'admin_list' })
        : await approvalsCall<{ tasks: ApprovalTask[] }>(projectId, { op: 'list', view: tab })
      setTasks(data?.tasks ?? [])
      setLoadedAt(new Date())
      // a lista "A decidir" já traz o número de pendências: a aba e a bolinha do cabeçalho o usam, sem consulta extra
      if (tab === 'pending') {
        const n = data?.tasks?.length ?? 0
        setPendingCount(n)
        announceApprovalsCount(n)
      }
    } catch (e: any) {
      setTasks([])
      setError(e?.message || t('approvals.load_error', 'Não foi possível carregar as tarefas.'))
    } finally {
      setLoading(false)
    }
  }, [projectId, tab, t])

  useEffect(() => { void load() }, [load])

  // o contador do painel: o servidor diz 403 a quem não tem permissão, e então a aba nem aparece
  useEffect(() => {
    let alive = true
    approvalsCall<{ count: number }>(projectId, { op: 'overview', countOnly: true })
      .then(d => { if (alive && d && Number.isFinite(d.count)) setProcessesCount(d.count) })
      .catch(() => { if (alive) setProcessesCount(null) })
    return () => { alive = false }
  }, [projectId])

  const close = () => { setOpenId(null); setDetail(null); setNeedComment(false); setDelegating(false) }

  // Esc fecha o detalhe
  useEffect(() => {
    if (!detail) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [detail])

  const open = async (task: ApprovalTask) => {
    setOpenId(task.id)
    setDetail(task)
    setHistory([])
    setComment('')
    setNeedComment(false)
    // em tela estreita o detalhe aparece abaixo da lista: leva a pessoa até ele
    if (typeof window !== 'undefined' && window.innerWidth < 1024) setTimeout(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
    try {
      const d = await approvalsCall<{ tasks: ApprovalTask[] }>(projectId, { op: 'list', taskId: task.id })
      if (d?.tasks?.[0]) setDetail(d.tasks[0])
      if (task.recordPk) {
        const h = await approvalsCall<{ events: ApprovalEvent[] }>(projectId, { op: 'history', table: task.table, pk: task.recordPk })
        setHistory(h?.events ?? [])
      }
    } catch {
      // o resumo da lista já está na tela; o detalhe é um extra
    }
  }

  const decide = async (decision: 'approved' | 'rejected', confirmConflict = false) => {
    if (!detail) return
    if (decision === 'rejected' && !comment.trim()) {
      setNeedComment(true)
      toast(t('approvals.reject_needs_comment', 'Explique o motivo da rejeição.'), 'error')
      return
    }
    setBusy(true)
    try {
      const r = await approvalsCall<{ warning?: string; needsConfirm?: boolean; cancelled?: boolean; resumed?: boolean; progress?: { votes: number }; error?: string }>(projectId, { op: 'decide', taskId: detail.id, decision, comment: comment.trim() || undefined, ...(confirmConflict ? { confirmConflict: true } : {}) })
      // retida (nível 2) com política "avisar o gerente": o registro mudou desde o pedido; a tela já mostra o que mudou e pede a confirmação
      if (r?.needsConfirm) {
        setBusy(false)
        const ok = await askDialog(t('approvals.hold_confirm_body', 'O registro mudou desde o pedido. Aprovar grava a proposta por cima do que está no banco. Confirmar?'), {
          title: t('approvals.hold_confirm_title', 'Gravar por cima?'),
          kind: 'warning',
          okLabel: t('approvals.hold_confirm_ok', 'Aprovar mesmo assim'),
          cancelLabel: t('approvals.cancel_no', 'Voltar'),
        })
        if (ok) await decide(decision, true)
        return
      }
      if (r?.cancelled) {
        toast(r.warning || t('approvals.hold_cancelled', 'Tarefa cancelada: o registro mudou durante a espera.'), 'info')
        close()
        await load()
        return
      }
      toast(decision === 'approved' && r?.progress && r.resumed === false ? t('approvals.event_voted', 'Voto registrado') : decision === 'approved' ? t('approvals.decided_ok_approved', 'Aprovado.') : t('approvals.decided_ok_rejected', 'Rejeitado.'), 'success')
      if (r?.warning) toast(r.warning, 'info')
      close()
      await load()
    } catch (e: any) {
      toast(e?.message || t('approvals.load_error', 'Não foi possível concluir.'), 'error')
      await load()
    } finally {
      setBusy(false)
    }
  }

  const openDelegate = async () => {
    setDelegating(true)
    setDelegateTo('')
    try {
      const r = await approvalsCall<{ users: { id: string; name: string; email?: string }[] }>(projectId, { op: 'users', ...(tab === 'all' ? { asAdmin: true } : {}) })
      setPeople(Array.isArray(r?.users) ? r.users : [])
    } catch (e: any) {
      setPeople([])
      toast(e?.message || t('approvals.load_error', 'Não foi possível concluir.'), 'error')
    }
  }

  const delegate = async () => {
    if (!detail || !delegateTo) return
    setBusy(true)
    try {
      await approvalsCall(projectId, { op: 'delegate', taskId: detail.id, to: delegateTo, comment: comment.trim() || undefined, ...(tab === 'all' ? { asAdmin: true } : {}) })
      toast(t('approvals.delegated_ok', 'Tarefa delegada.'), 'success')
      setDelegating(false)
      close()
      requestApprovalsRecheck()
      await load()
    } catch (e: any) {
      toast(e?.message || t('approvals.load_error', 'Não foi possível concluir.'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    if (!detail) return
    const ok = await askDialog(t('approvals.cancel_confirm', 'Cancelar esta tarefa? O fluxo não continuará.'), {
      title: t('approvals.cancel_task', 'Cancelar tarefa'),
      kind: 'warning',
      okLabel: t('approvals.cancel_yes', 'Cancelar tarefa'),
      cancelLabel: t('approvals.cancel_no', 'Voltar'),
    })
    if (!ok) return
    setBusy(true)
    try {
      await approvalsCall(projectId, { op: 'cancel', taskId: detail.id, ...(tab === 'requested' ? { asRequester: true } : {}) })
      toast(t('approvals.cancelled_ok', 'Tarefa cancelada.'), 'success')
      close()
      // cancelar fora da aba "A decidir" pode mudar as pendências de alguém (inclusive as suas, se você for aprovador): a bolinha confere de novo
      requestApprovalsRecheck()
      await load()
    } catch (e: any) {
      toast(e?.message || t('approvals.load_error', 'Não foi possível concluir.'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: 'pending', label: t('approvals.tab_pending', 'A decidir') },
    { id: 'requested', label: t('approvals.tab_requested', 'Meus pedidos') },
    { id: 'decided', label: t('approvals.tab_decided', 'Que decidi') },
    ...(isAdmin ? [{ id: 'all' as Tab, label: t('approvals.tab_all', 'Todas (administrador)') }] : []),
    ...(processesCount !== null ? [{ id: 'processes' as Tab, label: t('approvals.tab_processes', 'Processos em andamento') }] : []),
  ]
  const canDecide = detail?.status === 'pending' && tab === 'pending'
  // o dono cancela qualquer tarefa pendente (aba Todas); quem pediu cancela o próprio pedido (aba Meus pedidos)
  const canDelegate = detail?.status === 'pending' && (tab === 'pending' || tab === 'all')
  const canCancel = detail?.status === 'pending' && (tab === 'all' || tab === 'requested')
  const empty = EMPTY[tab]
  const EmptyIcon = empty.icon
  const yes = t('approvals.yes', 'Sim')
  const no = t('approvals.no', 'Não')
  const record = detail ? Object.entries(detail.record ?? Object.fromEntries(detail.summary)) : []

  const Badge = ({ status }: { status: string }) => (
    <span className={`text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-full shrink-0 ${STATUS_STYLE[status] || ''}`}>{statusLabel(status)}</span>
  )

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-950 p-4 md:p-8">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* cabeçalho */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-600 text-white flex items-center justify-center shadow-lg shadow-violet-500/25 shrink-0">
              <UserCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-black tracking-tight text-neutral-900 dark:text-white">{t('approvals.title', 'Minhas tarefas')}</h1>
              <p className="text-xs text-neutral-500 mt-0.5">{t('approvals.subtitle', 'Aprovações que dependem de você e o andamento dos seus pedidos.')}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {loadedAt && !loading && (
              <span className="hidden sm:inline text-[10px] text-neutral-400">{t('approvals.updated_at', 'Atualizado às {time}').replace('{time}', loadedAt.toLocaleTimeString(localeOf(language), { hour: '2-digit', minute: '2-digit' }))}</span>
            )}
            <button
              onClick={() => void load()}
              disabled={loading}
              className="h-9 px-3 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-xs font-bold text-neutral-600 dark:text-neutral-300 hover:border-violet-400 hover:text-violet-600 disabled:opacity-60 flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('approvals.refresh', 'Atualizar')}
            </button>
            <a href={backHref} className="h-9 px-3 rounded-xl text-xs font-bold text-neutral-500 hover:text-neutral-900 dark:hover:text-white flex items-center gap-1.5 transition-colors">
              <ArrowLeft className="w-4 h-4" />
              {t('approvals.back', 'Voltar ao início')}
            </a>
          </div>
        </div>

        {/* abas */}
        <div role="tablist" className="flex gap-1 bg-neutral-100 dark:bg-neutral-900 p-1 rounded-2xl w-fit max-w-full overflow-x-auto">
          {tabs.map(x => {
            const Icon = TAB_ICON[x.id]
            const active = tab === x.id
            // "A decidir" mostra sempre as pendências; as outras abas só o total da lista aberta
            const badge = x.id === 'pending' ? pendingCount : x.id === 'processes' ? processesCount : (active && !loading && !error ? tasks.length : null)
            return (
              <button
                key={x.id}
                role="tab"
                aria-selected={active}
                onClick={() => { setTab(x.id); close() }}
                className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-2 ${active ? 'bg-white dark:bg-neutral-800 text-violet-600 shadow-sm' : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'}`}
              >
                <Icon className="w-3.5 h-3.5" />
                {x.label}
                {badge !== null && badge > 0 && (
                  <span className={`min-w-5 h-5 px-1.5 rounded-full text-white text-[10px] font-black flex items-center justify-center ${x.id === 'pending' ? 'bg-red-500' : 'bg-violet-600'}`}>{badge > 99 ? '99+' : badge}</span>
                )}
              </button>
            )
          })}
        </div>

        {tab === 'processes' && <ProcessesPanel projectId={projectId} refreshKey={processesKey} onCount={setProcessesCount} />}

        <div className={`grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] items-start ${tab === 'processes' ? 'hidden' : ''}`}>
          {/* lista */}
          <div className="space-y-3">
            {loading && [0, 1, 2].map(i => (
              <div key={i} className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 border-l-4 border-l-neutral-200 dark:border-l-neutral-700 rounded-2xl p-4 animate-pulse space-y-3">
                <div className="flex justify-between gap-4"><div className="h-4 w-3/5 rounded bg-neutral-200 dark:bg-neutral-800" /><div className="h-4 w-16 rounded-full bg-neutral-200 dark:bg-neutral-800" /></div>
                <div className="h-3 w-2/5 rounded bg-neutral-100 dark:bg-neutral-800/70" />
                <div className="h-3 w-4/5 rounded bg-neutral-100 dark:bg-neutral-800/70" />
              </div>
            ))}
            {!loading && error && (
              <div className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 rounded-2xl p-4 flex items-start gap-3">
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="space-y-2">
                  <p>{error}</p>
                  <button onClick={() => void load()} className="font-bold underline underline-offset-2">{t('approvals.try_again', 'Tentar de novo')}</button>
                </div>
              </div>
            )}
            {!loading && !error && tasks.length === 0 && (
              <div className="bg-white dark:bg-neutral-900 border border-dashed border-neutral-300 dark:border-neutral-700 rounded-2xl px-6 py-12 text-center">
                <div className={`mx-auto w-14 h-14 rounded-2xl flex items-center justify-center mb-4 ${tab === 'pending' ? 'bg-emerald-50 text-emerald-500 dark:bg-emerald-500/10' : 'bg-violet-50 text-violet-500 dark:bg-violet-500/10'}`}>
                  <EmptyIcon className="w-7 h-7" />
                </div>
                <h3 className="text-sm font-black text-neutral-900 dark:text-white">{t(empty.titleKey, empty.title)}</h3>
                <p className="text-xs text-neutral-500 mt-1.5 max-w-xs mx-auto leading-relaxed">{t(empty.hintKey, empty.hint)}</p>
              </div>
            )}
            {!loading && tasks.map(task => {
              const overdue = task.status === 'pending' && isOverdue(task.dueAt)
              return (
                <button
                  key={task.id}
                  onClick={() => open(task)}
                  aria-pressed={openId === task.id}
                  className={`w-full text-left bg-white dark:bg-neutral-900 border border-l-4 ${STATUS_ACCENT[task.status] || 'border-l-neutral-300'} rounded-2xl p-4 transition-all hover:-translate-y-px hover:shadow-md hover:border-violet-300 dark:hover:border-violet-700 ${openId === task.id ? 'border-violet-500 ring-2 ring-violet-500/20 shadow-md' : 'border-neutral-200 dark:border-neutral-800'}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="text-sm font-bold text-neutral-900 dark:text-white leading-snug">{task.title}</h3>
                    <Badge status={task.status} />
                  </div>
                  {task.reason && <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-300 leading-snug">{task.reason}</p>}
                  {task.parts && task.parts > 1 && (
                    <p className="mt-1 text-[11px] font-semibold text-violet-600 dark:text-violet-400">{t('approvals.part_of', 'Aprovação {part} de {parts} deste pedido').replace('{part}', String(task.part)).replace('{parts}', String(task.parts))}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mt-2.5 text-[11px] text-neutral-500">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300 text-[9px] font-black flex items-center justify-center">{initials(task.requestedBy)}</span>
                      {task.requestedBy || '—'}
                    </span>
                    <span title={when(task.createdAt)} className="inline-flex items-center gap-1"><Clock className="w-3 h-3" />{relativeTime(task.createdAt, language)}</span>
                    {task.table && <span className="px-2 py-0.5 rounded-md bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 font-semibold">{prettyKey(task.table)}</span>}
                    {task.dueAt && task.status === 'pending' && (
                      <span className={`inline-flex items-center gap-1 font-semibold ${overdue ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`} title={when(task.dueAt)}>
                        <CalendarClock className="w-3 h-3" />{t('approvals.due', 'Prazo')}: {relativeTime(task.dueAt, language)}
                      </span>
                    )}
                  </div>
                  {task.summary.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-3">
                      {task.summary.slice(0, 3).map(([k, v]) => {
                        const f = formatRecordValue(v, language, yes, no)
                        return (
                          <span key={k} className="max-w-full truncate text-[10px] rounded-md border border-neutral-200 dark:border-neutral-700 px-2 py-0.5 text-neutral-500">
                            <span className="text-neutral-400">{prettyKey(k)}:</span> <span className="font-semibold text-neutral-700 dark:text-neutral-200">{f.text || '—'}</span>
                          </span>
                        )
                      })}
                    </div>
                  )}
                </button>
              )
            })}
          </div>

          {/* detalhe */}
          {detail ? (
            <div ref={detailRef} className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl shadow-sm lg:sticky lg:top-4 overflow-hidden">
              <div className="px-5 pt-5 pb-4 border-b border-neutral-100 dark:border-neutral-800 flex items-start justify-between gap-3">
                <div className="space-y-2 min-w-0">
                  <Badge status={detail.status} />
                  <h2 className="text-base font-black text-neutral-900 dark:text-white leading-snug">{detail.title}</h2>
                  {detail.reason && <p className="text-xs text-neutral-600 dark:text-neutral-300 leading-snug">{detail.reason}</p>}
                  {detail.parts && detail.parts > 1 && (
                    <p className="text-[11px] font-semibold text-violet-600 dark:text-violet-400">{t('approvals.part_of', 'Aprovação {part} de {parts} deste pedido').replace('{part}', String(detail.part)).replace('{parts}', String(detail.parts))}</p>
                  )}
                  <p className="text-[11px] text-neutral-500 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300 text-[9px] font-black flex items-center justify-center">{initials(detail.requestedBy)}</span>
                      {t('approvals.requested_by', 'Pedido por')} {detail.requestedBy || '—'}
                    </span>
                    <span>·</span><span>{when(detail.createdAt)}</span>
                  </p>
                  {detail.status === 'pending' && detail.deadlineAt && (
                    <p className={`text-[11px] font-bold ${Date.parse(detail.deadlineAt) < Date.now() ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>
                      {t('approvals.deadline_until', 'Prazo-limite: {when}').replace('{when}', when(detail.deadlineAt))}
                      {Date.parse(detail.deadlineAt) < Date.now() && ` · ${t('approvals.deadline_overdue', 'atrasada')}`}
                    </p>
                  )}
                  {detail.status === 'pending' && detail.progress && (
                    <p className="text-[11px] font-bold text-violet-600 dark:text-violet-400">
                      {detail.progress.needed > 1 && t('approvals.progress_votes', '{votes} de {needed} aprovações').replace('{votes}', String(detail.progress.votes)).replace('{needed}', String(detail.progress.needed))}
                      {detail.progress.needed > 1 && detail.progress.stages > 1 && ' · '}
                      {detail.progress.stages > 1 && t('approvals.progress_stage', 'Etapa {stage} de {stages}').replace('{stage}', String(detail.progress.stage)).replace('{stages}', String(detail.progress.stages))}
                    </p>
                  )}
                </div>
                <button onClick={close} aria-label={t('approvals.close', 'Fechar')} title={`${t('approvals.close', 'Fechar')} (Esc)`} className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 shrink-0 transition-colors">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-5 max-h-[calc(100vh-9rem)] overflow-y-auto">
                {detail.status !== 'pending' && (detail.decidedBy || detail.comment) && (
                  <div className={`rounded-2xl px-4 py-3 text-xs ${detail.status === 'approved' ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-900 dark:text-emerald-100' : detail.status === 'rejected' ? 'bg-red-50 dark:bg-red-500/10 text-red-900 dark:text-red-100' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200'}`}>
                    {detail.decidedBy && <p className="font-bold">{t('approvals.decided_by', 'Decidido por')} {detail.decidedBy} <span className="font-normal opacity-70">· {when(detail.decidedAt)}</span></p>}
                    {detail.comment && <p className="mt-1 italic">“{detail.comment}”</p>}
                  </div>
                )}

                {detail.status === 'pending' && detail.dueAt && (
                  <p className={`text-xs flex items-center gap-2 ${isOverdue(detail.dueAt) ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>
                    <Bell className="w-3.5 h-3.5" />{t('approvals.due', 'Prazo')}: {when(detail.dueAt)} ({relativeTime(detail.dueAt, language)})
                  </p>
                )}

                {detail.hold && <ApprovalHoldChanges hold={detail.hold} status={detail.status} />}

                {/* registro */}
                <section>
                  <h4 className="text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-2">{t('approvals.record', 'Registro')} · {prettyKey(detail.table)}</h4>
                  <dl className="rounded-2xl border border-neutral-100 dark:border-neutral-800 divide-y divide-neutral-100 dark:divide-neutral-800 text-xs max-h-64 overflow-y-auto">
                    {record.map(([k, v]) => {
                      const f = formatRecordValue(v, language, yes, no)
                      return (
                        <div key={k} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 px-3 py-2">
                          <dt className="text-neutral-400 truncate" title={k}>{prettyKey(k)}</dt>
                          <dd className={`break-words ${f.kind === 'id' ? 'font-mono text-[10px] text-neutral-400' : 'text-neutral-800 dark:text-neutral-100 font-medium'} ${f.kind === 'number' ? 'tabular-nums' : ''}`}>{f.text || <span className="text-neutral-300 dark:text-neutral-600">—</span>}</dd>
                        </div>
                      )
                    })}
                  </dl>
                </section>

                {/* histórico em linha do tempo */}
                <section>
                  <h4 className="text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-3">{t('approvals.history', 'Histórico')}</h4>
                  {history.length === 0 ? (
                    <p className="text-[11px] text-neutral-400">{t('approvals.no_history', 'Sem histórico.')}</p>
                  ) : (
                    <ol className="relative space-y-4 pl-1">
                      <span aria-hidden className="absolute left-[13px] top-2 bottom-2 w-px bg-neutral-200 dark:bg-neutral-700" />
                      {history.map((h, i) => (
                        <li key={i} className="relative flex items-start gap-3 text-xs">
                          <span className="relative z-10 w-6 h-6 rounded-full bg-white dark:bg-neutral-900 flex items-center justify-center shrink-0">
                            {h.event === 'approved' ? <CheckCircle2 className="w-5 h-5 text-emerald-500" /> : h.event === 'rejected' ? <XCircle className="w-5 h-5 text-red-500" /> : h.event === 'cancelled' ? <Ban className="w-5 h-5 text-neutral-400" /> : h.event === 'reminded' ? <Bell className="w-5 h-5 text-sky-500" /> : <Clock className="w-5 h-5 text-amber-500" />}
                          </span>
                          <span className="text-neutral-700 dark:text-neutral-300 pt-0.5 min-w-0">
                            <b>{t(`approvals.event_${h.event}`, h.event)}</b>{h.by ? <span className="text-neutral-500"> · {h.by}</span> : null}
                            <span className="block text-[10px] text-neutral-400" title={when(h.at)}>{relativeTime(h.at, language)} · {when(h.at)}</span>
                            {h.comment ? <span className="block mt-1 text-neutral-600 dark:text-neutral-300 italic bg-neutral-50 dark:bg-neutral-800/60 rounded-lg px-2.5 py-1.5">“{h.comment}”</span> : null}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>

                {canDecide && (
                  <section className="space-y-3 pt-4 border-t border-neutral-100 dark:border-neutral-800">
                    <div className="flex items-center justify-between">
                      <label htmlFor="approval-comment" className="text-[10px] font-black uppercase tracking-widest text-neutral-400">{t('approvals.comment_label', 'Comentário')}</label>
                      <span className="text-[10px] text-neutral-400 tabular-nums">{comment.length}/1000</span>
                    </div>
                    <textarea
                      id="approval-comment"
                      value={comment}
                      onChange={e => { setComment(e.target.value); if (e.target.value.trim()) setNeedComment(false) }}
                      rows={3}
                      maxLength={1000}
                      placeholder={t('approvals.comment_placeholder', 'Escreva um comentário (obrigatório ao rejeitar)')}
                      aria-invalid={needComment}
                      className={`w-full bg-neutral-50 dark:bg-neutral-950 border rounded-xl px-3 py-2.5 text-xs focus:ring-2 focus:outline-none resize-none transition-colors ${needComment ? 'border-red-400 focus:ring-red-500/30' : 'border-neutral-200 dark:border-neutral-800 focus:ring-violet-500/30 focus:border-violet-400'}`}
                    />
                    {needComment && <p className="text-[11px] text-red-600 dark:text-red-400 font-semibold">{t('approvals.reject_needs_comment', 'Explique o motivo da rejeição.')}</p>}
                    <div className="flex gap-2">
                      <button disabled={busy} onClick={() => decide('approved')} className="flex-1 h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase tracking-widest shadow-sm shadow-emerald-600/20 disabled:opacity-50 flex items-center justify-center gap-2 transition-colors">
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}{t('approvals.approve', 'Aprovar')}
                      </button>
                      <button disabled={busy} onClick={() => decide('rejected')} className="flex-1 h-11 rounded-xl bg-white dark:bg-neutral-900 border-2 border-red-500 text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 text-xs font-black uppercase tracking-widest disabled:opacity-50 flex items-center justify-center gap-2 transition-colors">
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />}{t('approvals.reject', 'Rejeitar')}
                      </button>
                    </div>
                  </section>
                )}

                {canDelegate && (
                  <section className="space-y-2 pt-2">
                    {!delegating ? (
                      <button disabled={busy} onClick={() => void openDelegate()} className="w-full h-10 rounded-xl border border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 text-xs font-black uppercase tracking-widest hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-50 transition-colors">
                        {t('approvals.delegate', 'Delegar')}
                      </button>
                    ) : (
                      <div className="space-y-2">
                        <label htmlFor="approval-delegate" className="text-[10px] font-black uppercase tracking-widest text-neutral-400">{t('approvals.delegate_to', 'Delegar a')}</label>
                        <select id="approval-delegate" value={delegateTo} onChange={e => setDelegateTo(e.target.value)} className="w-full bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-3 py-2.5 text-xs">
                          <option value="">{t('approvals.delegate_pick', 'Escolha uma pessoa')}</option>
                          {people.map(u => <option key={u.id} value={u.id}>{u.name || u.email || u.id}</option>)}
                        </select>
                        <div className="flex gap-2">
                          <button disabled={busy || !delegateTo} onClick={() => void delegate()} className="flex-1 h-10 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-black uppercase tracking-widest disabled:opacity-50 transition-colors">{t('approvals.delegate_confirm', 'Delegar tarefa')}</button>
                          <button disabled={busy} onClick={() => setDelegating(false)} className="h-10 px-4 rounded-xl border border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 text-xs font-black uppercase tracking-widest">{t('approvals.cancel_no', 'Voltar')}</button>
                        </div>
                      </div>
                    )}
                  </section>
                )}

                {canCancel && (
                  <button disabled={busy} onClick={cancel} className="w-full h-10 rounded-xl border border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 text-xs font-black uppercase tracking-widest hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-50 transition-colors">
                    {t('approvals.cancel_task', 'Cancelar tarefa')}
                  </button>
                )}
              </div>
            </div>
          ) : (
            !loading && tasks.length > 0 && (
              <div className="hidden lg:flex flex-col items-center justify-center text-center rounded-3xl border border-dashed border-neutral-300 dark:border-neutral-700 px-8 py-16 text-neutral-400">
                <MousePointerClick className="w-8 h-8 mb-3 opacity-60" />
                <p className="text-xs font-semibold">{t('approvals.select_hint', 'Escolha uma tarefa da lista para ver os detalhes.')}</p>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  )
}
