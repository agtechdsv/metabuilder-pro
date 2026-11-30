'use client'

import { useCallback, useEffect, useState } from 'react'
import { Lock, Loader2 } from 'lucide-react'
import { useI18n } from '@/i18n/I18nContext'
import { approvalsCall, type ApprovalLock } from '@/lib/approvalsClient'

/**
 * Travas de edição ("Bloquear edição e exclusão enquanto aguarda aprovação"): consulta se o registro está aguardando aprovação.
 * Só consulta quando o app tem aprovações, o registro já existe e a tela é de edição (na visualização nada muda). Nunca derruba a tela:
 * qualquer falha da consulta vale como "sem trava" (a trava de verdade é a do servidor, na gravação).
 */
export function useApprovalLock(opts: { enabled: boolean; projectId?: string; table?: string; pk?: string | number | null }): { lock: ApprovalLock | null; clear: () => void } {
  const { enabled, projectId, table, pk } = opts
  const [lock, setLock] = useState<ApprovalLock | null>(null)
  const active = enabled && !!projectId && !!table && pk !== undefined && pk !== null && pk !== ''

  useEffect(() => {
    if (!active) { setLock(null); return }
    let alive = true
    approvalsCall<{ locks: ApprovalLock[] }>(projectId!, { op: 'locks', table: String(table), pk: String(pk) })
      .then((d) => { if (alive) setLock(d?.locks?.[0] ?? null) })
      .catch(() => { if (alive) setLock(null) })
    return () => { alive = false }
  }, [active, projectId, table, pk])

  const clear = useCallback(() => setLock(null), [])
  return { lock, clear }
}

/**
 * Cadeado na lista: chaves dos registros da tabela que aguardam aprovação (com a trava ligada). Refaz a consulta quando a lista recarrega
 * (`refreshKey`). Nunca derruba a lista: falha vale como "nenhum travado".
 */
export function useApprovalLockedPks(opts: { enabled: boolean; projectId?: string; table?: string; refreshKey?: unknown }): Set<string> | undefined {
  const { enabled, projectId, table, refreshKey } = opts
  const [pks, setPks] = useState<Set<string> | undefined>(undefined)
  const active = enabled && !!projectId && !!table

  useEffect(() => {
    if (!active) { setPks(undefined); return }
    let alive = true
    approvalsCall<{ locks: ApprovalLock[] }>(projectId!, { op: 'locks', table: String(table) })
      .then((d) => { if (alive) setPks(new Set((d?.locks || []).map((l) => String(l.pk)))) })
      .catch(() => { if (alive) setPks(undefined) })
    return () => { alive = false }
  }, [active, projectId, table, refreshKey])

  return pks
}

/** Aviso do registro travado: a tela abre somente leitura; quem pediu pode cancelar o pedido (o servidor confere de novo). */
export function ApprovalLockNotice({ projectId, lock, onCancelled }: { projectId: string; lock: ApprovalLock; onCancelled: () => void }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const cancel = async () => {
    setBusy(true)
    setError(null)
    try {
      await approvalsCall(projectId, { op: 'cancel', taskId: lock.taskId, asRequester: true })
      onCancelled()
    } catch (e: any) {
      setError(e?.message || t('approvals.lock_cancel_error', 'Não foi possível cancelar o pedido.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mb-4 rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-500/10 dark:border-amber-500/40 px-4 py-3 text-sm text-amber-900 dark:text-amber-200 flex flex-wrap items-center gap-3">
      <Lock className="w-4 h-4 shrink-0" />
      <span className="font-bold flex-1 min-w-[200px]">
        {lock.requestedBy
          ? t('approvals.lock_notice_by', 'Este registro aguarda aprovação (pedido por {name}) e não pode ser alterado até a decisão.').replace('{name}', lock.requestedBy)
          : t('approvals.lock_notice', 'Este registro aguarda aprovação e não pode ser alterado até a decisão.')}
      </span>
      {lock.canCancel && (
        <button
          type="button"
          disabled={busy}
          onClick={cancel}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-[10px] font-black uppercase tracking-widest disabled:opacity-50"
        >
          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {t('approvals.lock_cancel', 'Cancelar pedido')}
        </button>
      )}
      {error && <span className="w-full text-xs text-red-700 dark:text-red-400">{error}</span>}
    </div>
  )
}
