/** Chamadas do navegador à rota /api/v1/approvals (as tarefas de "Aguardar aprovação"). Quem age vem da sessão no servidor. */

export interface ApprovalTask {
  id: string
  title: string
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  table: string
  recordPk: string | null
  workflow: string | null
  requestedBy: string
  requestedById: string
  createdAt: string
  decidedBy: string
  decidedAt: string | null
  comment: string
  dueAt: string | null
  /** prazo-limite opcional do bloco (só mede; não decide nada) */
  deadlineAt?: string | null
  /** motivo opcional do bloco (texto com variáveis já resolvido) */
  reason?: string
  /** só quando o mesmo pedido tem mais de uma aprovação (vários fluxos): esta é a parte `part` de `parts` */
  part?: number
  parts?: number
  allowSelf: boolean
  /** só nas tarefas com quórum ou etapas: quantos já aprovaram, quantos faltam e em que etapa está */
  progress?: { votes: number; needed: number; stage: number; stages: number }
  summary: [string, string][]
  /** só no detalhe */
  record?: Record<string, any>
  /** só no detalhe de uma tarefa "só gravar após aprovar" (nível 2) */
  hold?: ApprovalHoldDetail
}

/** O que a aprovação vai gravar (nível 2): valor de hoje contra o proposto, o que mudou desde o pedido e os itens da proposta. */
export interface ApprovalHoldDetail {
  kind: 'hold'
  action: 'create' | 'update' | 'delete'
  changes: { field: string; before: unknown; after: unknown; conflict: boolean }[]
  details: { table: string; count: number }[]
  conflict: { fields: string[]; missing: boolean } | null
  conflictPolicy: 'cancel' | 'notify'
  awaitingOps: boolean
}

export interface ApprovalEvent { event: 'requested' | 'approved' | 'rejected' | 'cancelled' | string; by: string; comment: string; at: string }

/** Um registro que aguarda aprovação com a trava de edição ligada (op 'locks'). */
export interface ApprovalLock {
  pk: string
  taskId: string
  title: string
  requestedBy: string
  requestedById: string
  createdAt: string
  /** o usuário da sessão é quem pediu: pode cancelar o pedido */
  canCancel: boolean
}

/** Uma tarefa do painel de processos em andamento (op 'overview'): em que etapa está e desde quando. */
export interface ProcessTask {
  id: string
  title: string
  workflow: string
  stage: string
  table: string
  recordPk: string | null
  requestedBy: string
  createdAt: string
  dueAt: string | null
  waitingGroups: string[]
  waitingUsers: number
}

export interface ProcessStage { workflow: string; stage: string; count: number; oldestAt: string }

/** Indicadores das aprovações concluídas (op 'overview' com metrics). Tempos em minutos. */
export interface ApprovalMetrics {
  total: number; approved: number; rejected: number; cancelled: number; avgMinutes: number; late: number
  /** prazo-limite opcional: cumpridas, fora do prazo, sem prazo (entre as concluídas) e pendentes já vencidas */
  deadlineMet: number; deadlineMissed: number; noDeadline: number; overdueNow: number
  truncated: boolean
  byApprover: { name: string; decided: number; avgMinutes: number }[]
  byStage: { workflow: string; stage: string; decided: number; avgMinutes: number }[]
}

export interface ProcessOverview { count: number; truncated: boolean; stages: ProcessStage[]; tasks: ProcessTask[] }

export type ApprovalsBody =
  | { op: 'list'; view?: 'pending' | 'requested' | 'decided'; countOnly?: boolean }
  | { op: 'list'; taskId: string }
  | { op: 'decide'; taskId: string; decision: 'approved' | 'rejected'; comment?: string; confirmConflict?: boolean }
  | { op: 'history'; table: string; pk: string }
  | { op: 'locks'; table: string; pk?: string }
  | { op: 'admin_list'; status?: string }
  | { op: 'overview'; countOnly?: boolean; metrics?: boolean }
  | { op: 'delegate'; taskId: string; to: string; comment?: string; asAdmin?: boolean }
  | { op: 'users'; asAdmin?: boolean }
  | { op: 'cancel'; taskId: string; asRequester?: boolean }

/** Devolve `data` da resposta; lança Error com a mensagem do servidor quando falha. No modo demonstração a chamada é simulada e vem vazia. */
export async function approvalsCall<T = any>(projectId: string, body: ApprovalsBody): Promise<T | null> {
  const res = await fetch('/api/v1/approvals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, ...body }),
  })
  let json: any = null
  try { json = await res.json() } catch { /* sem corpo */ }
  if (!res.ok || json?.success === false) throw new Error(json?.error || `Erro ${res.status}`)
  return (json?.data ?? null) as T | null
}

/**
 * Avisos entre a tela "Minhas tarefas" e a bolinha do cabeçalho (mesma janela, sem consulta extra):
 *  - APPROVALS_COUNT_EVENT: a tela acabou de carregar a lista "A decidir" e informa quantas pendências há (detail: { count });
 *  - APPROVALS_RECHECK_EVENT: algo mudou e a bolinha precisa conferir de novo (ex.: tarefa cancelada em outra aba da tela).
 */
export const APPROVALS_COUNT_EVENT = 'mb:approvals-count'
export const APPROVALS_RECHECK_EVENT = 'mb:approvals-recheck'

export function announceApprovalsCount(count: number): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(APPROVALS_COUNT_EVENT, { detail: { count } }))
}

export function requestApprovalsRecheck(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(APPROVALS_RECHECK_EVENT))
}
