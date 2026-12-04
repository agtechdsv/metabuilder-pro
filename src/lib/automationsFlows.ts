/**
 * Gravação dos fluxos de automação PELO SERVIDOR (rota /api/automations/flows). Puro, para testar sem rede.
 * Quem pode: o membro do projeto (dono/desenvolvedor) faz tudo; o usuário final de um grupo com a permissão "Automações" cria,
 * edita e publica, e só exclui RASCUNHO (publicado, só o membro). Quem agiu vem sempre da sessão, nunca do corpo do pedido.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type FlowOp = 'create' | 'save_draft' | 'publish' | 'rename' | 'delete' | 'link_action' | 'deactivate' | 'activate' | 'duplicate'

/** Fluxo publicado = ativo e com versão publicada (mesmo critério do painel de escolha). */
export const isFlowPublished = (w: { is_active?: unknown; flow_data?: unknown } | null | undefined): boolean => !!w && !!w.is_active && !!w.flow_data

/**
 * Estado de um fluxo: publicado (ativo), publicado com alterações no rascunho, desativado (já foi publicado, mas está desligado: não roda nem vai no app
 * exportado, e a versão publicada fica guardada) ou rascunho (nunca publicado).
 */
export type FlowState = 'published' | 'pending' | 'inactive' | 'draft'
export const flowStateOf = (w: { is_active?: unknown; flow_data?: unknown; draft_flow_data?: unknown } | null | undefined): FlowState => {
  if (!w || !w.flow_data) return 'draft'
  if (!w.is_active) return 'inactive'
  return w.draft_flow_data ? 'pending' : 'published'
}

/** Nome já usado por outro fluxo do projeto (sem diferenciar maiúsculas nem espaços nas pontas). */
export const flowNameTaken = (name: string, others: Array<{ name?: unknown }>): boolean => {
  const n = name.trim().toLowerCase()
  return others.some((w) => typeof w?.name === 'string' && w.name.trim().toLowerCase() === n)
}

/**
 * Duplicar: a cópia nasce SEMPRE como rascunho (não publicada, inativa), com a estrutura e as configurações do original (o rascunho, se houver,
 * senão a versão publicada). Não herda o botão ligado ao original (a ligação fica em ui_views, por id do fluxo) nem tarefas de aprovação.
 * Devolve null quando o original não tem nada para copiar.
 */
export const duplicateSource = (w: { flow_data?: unknown; draft_flow_data?: unknown } | null | undefined): { nodes: unknown[]; edges: unknown[] } | null => {
  const f: any = w && (w.draft_flow_data || w.flow_data)
  if (!f || typeof f !== 'object' || !Array.isArray(f.nodes) || !Array.isArray(f.edges)) return null
  return JSON.parse(JSON.stringify(f))
}

/** Excluir: o membro (dono/dev) exclui qualquer fluxo; o usuário final só exclui RASCUNHO (nunca o que já foi publicado). */
export const endUserMayDeleteFlow = (w: { is_active?: unknown; flow_data?: unknown } | null | undefined): boolean => !!w && !isFlowPublished(w)
export const FLOW_MAX_BYTES = 2 * 1024 * 1024
export const FLOW_MAX_NAME = 120

export interface FlowRequest {
  projectId: string
  op: FlowOp
  workflowId?: string
  name?: string
  flow?: { nodes: unknown[]; edges: unknown[]; [k: string]: unknown }
  useCaseId?: string | null
  /** link_action: o caso de uso, o botão (ação personalizada) e se liga (true) ou desliga (false) o fluxo workflowId */
  viewId?: string
  actionId?: string
  link?: boolean
}

export function parseFlowRequest(body: unknown): { ok: true; req: FlowRequest } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Pedido inválido.' }
  const b = body as Record<string, unknown>
  if (typeof b.projectId !== 'string' || !UUID.test(b.projectId)) return { ok: false, error: 'Projeto inválido.' }
  const ops: FlowOp[] = ['create', 'save_draft', 'publish', 'rename', 'delete', 'link_action', 'deactivate', 'activate', 'duplicate']
  if (typeof b.op !== 'string' || !ops.includes(b.op as FlowOp)) return { ok: false, error: 'Operação inválida.' }
  const op = b.op as FlowOp
  const req: FlowRequest = { projectId: b.projectId, op }

  if (op !== 'create') {
    if (typeof b.workflowId !== 'string' || !UUID.test(b.workflowId)) return { ok: false, error: 'Fluxo inválido.' }
    req.workflowId = b.workflowId
  }
  if (op === 'create' || op === 'rename' || op === 'duplicate') {
    const name = typeof b.name === 'string' ? b.name.trim().slice(0, FLOW_MAX_NAME) : ''
    if (!name) return { ok: false, error: 'Informe o nome do fluxo.' }
    req.name = name
  }
  if (op === 'create' || op === 'save_draft' || op === 'publish') {
    const f = b.flow as any
    if (!f || typeof f !== 'object' || Array.isArray(f) || !Array.isArray(f.nodes) || !Array.isArray(f.edges)) return { ok: false, error: 'Fluxo inválido.' }
    let size = 0
    try { size = JSON.stringify(f).length } catch { return { ok: false, error: 'Fluxo inválido.' } }
    if (size > FLOW_MAX_BYTES) return { ok: false, error: 'O fluxo é grande demais.' }
    req.flow = f
  }
  if (op === 'link_action') {
    if (typeof b.viewId !== 'string' || !UUID.test(b.viewId)) return { ok: false, error: 'Caso de uso inválido.' }
    if (typeof b.actionId !== 'string' || !/^[\w\-. ]{1,120}$/.test(b.actionId)) return { ok: false, error: 'Botão inválido.' }
    if (typeof b.link !== 'boolean') return { ok: false, error: 'Informe se liga ou desliga o botão.' }
    req.viewId = b.viewId
    req.actionId = b.actionId
    req.link = b.link
  }
  if (op === 'create' && typeof b.useCaseId === 'string' && UUID.test(b.useCaseId)) req.useCaseId = b.useCaseId
  return { ok: true, req }
}

/** Texto curto do que foi feito, para o histórico. */
export const FLOW_HISTORY_ACTION: Record<FlowOp, string> = {
  create: 'created',
  save_draft: 'draft_saved',
  publish: 'published',
  rename: 'renamed',
  delete: 'deleted',
  link_action: 'action_linked',
  deactivate: 'deactivated',
  activate: 'activated',
  duplicate: 'duplicated',
}
