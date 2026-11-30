'use client'

import { AlertTriangle } from 'lucide-react'
import { useI18n } from '@/i18n/I18nContext'
import type { ApprovalHoldDetail } from '@/lib/approvalsClient'

const show = (v: unknown): string => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v))

/**
 * Tarefa "só gravar após aprovar" (nível 2): o que a aprovação vai gravar. Edição: valor de HOJE no banco contra o proposto, com o aviso do que mudou desde o
 * pedido; criação: os valores do registro novo; exclusão: o registro que será excluído. Mostra também quantos itens (detalhes) a proposta leva.
 */
export function ApprovalHoldChanges({ hold, status }: { hold: ApprovalHoldDetail; status: string }) {
  const { t } = useI18n()
  const title = hold.action === 'create'
    ? t('approvals.hold_title_create', 'Será criado')
    : hold.action === 'delete'
      ? t('approvals.hold_title_delete', 'Será excluído')
      : t('approvals.hold_title_update', 'Será alterado')
  const conflictFields = hold.conflict?.fields ?? []

  return (
    <section data-testid="approval-hold">
      <h4 className="text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-2">{title}</h4>
      {status === 'pending' && hold.awaitingOps && (
        <p className="mb-2 rounded-xl bg-amber-50 dark:bg-amber-500/10 text-amber-900 dark:text-amber-200 text-[11px] px-3 py-2">
          {t('approvals.hold_awaiting_save', 'A gravação deste pedido ainda não chegou (a tela pode ter sido fechada antes de salvar). Se não chegar, rejeite a tarefa.')}
        </p>
      )}
      {status === 'pending' && hold.conflict && (
        <p className="mb-2 flex items-start gap-2 rounded-xl bg-red-50 dark:bg-red-500/10 text-red-800 dark:text-red-200 text-[11px] px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>
            {hold.conflict.missing
              ? t('approvals.hold_conflict_missing', 'O registro não existe mais: aprovar cancela a tarefa.')
              : hold.conflictPolicy === 'notify'
                ? t('approvals.hold_conflict_notify', 'O registro mudou desde o pedido ({fields}). Confira abaixo; aprovar grava por cima, com a sua confirmação.').replace('{fields}', conflictFields.join(', '))
                : t('approvals.hold_conflict_cancel', 'O registro mudou desde o pedido ({fields}): aprovar cancela a tarefa e avisa quem pediu.').replace('{fields}', conflictFields.join(', '))}
          </span>
        </p>
      )}
      <div className="rounded-2xl border border-neutral-100 dark:border-neutral-800 text-xs max-h-64 overflow-y-auto">
        <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,3fr)] gap-3 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-neutral-400 border-b border-neutral-100 dark:border-neutral-800">
          <span>{t('approvals.hold_col_field', 'Campo')}</span>
          <span>{hold.action === 'delete' ? t('approvals.hold_col_record', 'Registro') : t('approvals.hold_col_current', 'Hoje')}</span>
          <span>{hold.action === 'delete' ? '' : t('approvals.hold_col_proposed', 'Proposto')}</span>
        </div>
        <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
          {hold.changes.length === 0 && <p className="px-3 py-2 text-neutral-400">{t('approvals.hold_no_changes', 'Nenhum campo do registro muda.')}</p>}
          {hold.changes.map((c) => (
            <div key={c.field} className={`grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,3fr)] gap-3 px-3 py-2 ${c.conflict ? 'bg-red-50/60 dark:bg-red-500/5' : ''}`}>
              <span className="text-neutral-400 truncate" title={c.field}>{c.field}</span>
              <span className="break-words text-neutral-500 line-through decoration-neutral-300">{hold.action === 'delete' ? <span className="no-underline">{show(c.before)}</span> : show(c.before)}</span>
              <span className="break-words text-neutral-900 dark:text-neutral-100 font-medium">{hold.action === 'delete' ? '' : show(c.after)}</span>
            </div>
          ))}
        </div>
      </div>
      {hold.details.length > 0 && (
        <p className="mt-2 text-[11px] text-neutral-500">
          {t('approvals.hold_items', 'Itens da proposta')}: {hold.details.map((d) => `${d.count} ${d.table}`).join(', ')}
        </p>
      )}
    </section>
  )
}
