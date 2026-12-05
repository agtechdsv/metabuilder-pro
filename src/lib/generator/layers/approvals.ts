import type { AppAST, BpmExport, NavigationItem } from '../ast'
import { PROCESSES_EXPORT_SLUG } from '../accessAdmin'
import { getAccessDictionary } from '../accessI18n'

/**
 * "Aguardar aprovação" no app Node exportado (docs/bpm-plano-evolucao.md, item 3.2).
 *
 * O núcleo (lib/bpm/core.js) é o MESMO do Agente CLI: grava as tarefas em mb_approval_tasks e mb_approval_history no banco do app, avisa
 * os aprovadores por e-mail (SMTP do cliente) e retoma o fluxo na decisão. Aqui entram só as pontas que o app precisa:
 *  - as tabelas (DDL, db:setup e db/automacoes.sql);
 *  - quem age: vem SEMPRE da sessão assinada do app (mb_session), nunca do navegador;
 *  - as ações de servidor (app/actions/approvals.ts) e a tela Minhas tarefas (app/(protected)/minhas-tarefas);
 *  - o item de menu com a bolinha de tarefas pendentes.
 *
 * Só existe quando algum fluxo ativo tem o bloco "Aguardar aprovação" e o app tem login (sem sessão não há quem decida).
 */

export const APPROVALS_SLUG = 'minhas-tarefas'
export const PROCESSES_SLUG = PROCESSES_EXPORT_SLUG
export const APPROVAL_TABLES = ['mb_approval_tasks', 'mb_approval_history']

/** Algum fluxo do app tem o bloco "Aguardar aprovação"? */
export function bpmHasApproval(bpm: BpmExport | undefined): boolean {
  return !!bpm && bpm.flows.some(f => (f.flow_data?.nodes || []).some((n: any) => n?.type === 'approval'))
}

/** O app exportado liga as aprovações: há bloco de aprovação e login (a decisão precisa de quem decide). */
export function approvalsEnabledFor(ast: AppAST): boolean {
  if (!bpmHasApproval(ast.bpm)) return false
  // no app Java quem decide vem do JWT que o frontend assina com a sessão: sem JWT não há quem decida
  if (ast.backendStack === 'java-spring' && !ast.jwtEnabled) return false
  const t = ast.authConfig?.authType
  return !!ast.authConfig && !!t && t !== 'none'
}

/**
 * DDL das tabelas de aprovação. É o MESMO texto de approvalDdl() do núcleo (cli/bpmCore.js); o teste approvalsExport.test.ts confere a igualdade.
 * Datas em texto ISO e ids em texto: o mesmo SQL de leitura e gravação serve a PostgreSQL e a Oracle.
 */
export function approvalTableDdl(dialect: string): string[] {
  const o = dialect === 'oracle'
  const id = o ? 'VARCHAR2(64)' : 'TEXT'
  const s = (n: number) => (o ? `VARCHAR2(${n})` : 'TEXT')
  const big = o ? 'CLOB' : 'TEXT'
  const ts = o ? 'VARCHAR2(30)' : 'TEXT'
  const flag = o ? 'NUMBER(1) DEFAULT 0 NOT NULL' : 'SMALLINT NOT NULL DEFAULT 0'
  const count = o ? 'NUMBER(10) DEFAULT 0 NOT NULL' : 'INTEGER NOT NULL DEFAULT 0'
  const ifNot = o ? '' : 'IF NOT EXISTS '
  return [
    `CREATE TABLE ${ifNot}mb_approval_tasks (
  id ${id} PRIMARY KEY,
  workflow_id ${s(64)},
  workflow_name ${s(300)},
  node_id ${s(100)},
  table_name ${s(200)},
  record_pk ${s(200)},
  record_snapshot ${big},
  ctx ${big},
  assignees ${big},
  status ${s(20)} NOT NULL,
  title ${s(500)},
  allow_self ${flag},
  requested_by ${s(200)},
  requested_by_name ${s(200)},
  created_at ${ts} NOT NULL,
  decided_by ${s(200)},
  decided_by_name ${s(200)},
  decided_at ${ts},
  decision_comment ${s(2000)},
  due_at ${ts},
  reminded_at ${o ? 'VARCHAR2(60)' : 'TEXT'},
  reminder_count ${count}
)`,
    `CREATE INDEX ${ifNot}idx_mb_apr_tasks_st ON mb_approval_tasks (status, created_at)`,
    `CREATE TABLE ${ifNot}mb_approval_history (
  id ${id} PRIMARY KEY,
  task_id ${id} NOT NULL,
  table_name ${s(200)},
  record_pk ${s(200)},
  event ${s(30)} NOT NULL,
  actor_id ${s(200)},
  actor_name ${s(200)},
  comment_text ${s(2000)},
  created_at ${ts} NOT NULL
)`,
    `CREATE INDEX ${ifNot}idx_mb_apr_hist_rec ON mb_approval_history (table_name, record_pk, created_at)`,
  ]
}

const bare = (t: string) => String(t || '').split('.').pop() as string

/**
 * Configuração de "quem são os usuários e os grupos" para o núcleo (cli/recipients.js): a gestão de acesso do app diz qual é a tabela de
 * usuários, a de grupos e como se ligam. Sem gestão de acesso só há a tabela de login: dá para achar pessoas, não perfis.
 */
export function approvalAuthConfig(ast: AppAST): Record<string, any> | null {
  const a = ast.accessAdmin
  if (a) {
    const base: Record<string, any> = {
      db_table_name: bare(a.usersTable), db_email_column: a.emailCol, users_pk_column: a.usersPk,
      groups_table: bare(a.groups.table), groups_name_column: a.groups.nameCol, groups_pk_column: a.groups.pk,
      sync_legacy_groups: true,
    }
    return a.link.kind === 'table'
      ? { ...base, user_groups_type: 'n_to_n', user_roles_table: bare(a.link.table), user_roles_user_col: a.link.userCol, user_roles_role_col: a.link.roleCol }
      : { ...base, user_groups_type: 'n_to_1', user_role_column: a.link.col }
  }
  const t = ast.authConfig?.tableName
  if (t) return { db_table_name: bare(t), db_email_column: ast.authConfig?.emailColumn || 'email' }
  return null
}

// ─────────────────────────────────────────────────────────────────────────────
// Menu: item "Minhas tarefas"
// ─────────────────────────────────────────────────────────────────────────────

/** Acrescenta o item Minhas tarefas ao menu (antes de gerar o menu). Sem menu definido, parte das telas do projeto. */
/**
 * O painel "Processos em andamento" existe quando as aprovações estão ligadas E o app tem gestão de acesso: quem vê é decidido por perfil na tela
 * de Permissões (padrão NEGADO). Sem gestão de acesso não há perfis para decidir, então o painel não é gerado.
 */
export function processesPanelEnabledFor(ast: AppAST): boolean {
  return approvalsEnabledFor(ast) && !!ast.accessAdmin
}

export function addApprovalsNavigation(ast: AppAST): void {
  if (!approvalsEnabledFor(ast)) return
  addProcessesPanel(ast)
  const has = (items: NavigationItem[]): boolean => items.some(i => i.id === APPROVALS_SLUG || (i.children ? has(i.children) : false))
  if (has(ast.navigation)) return
  const item: NavigationItem = { id: APPROVALS_SLUG, label: 'Minhas tarefas', icon: 'ClipboardCheck', type: 'view', target: APPROVALS_SLUG }
  if (ast.navigation.length === 0) {
    // o menu padrão do app vem das rotas: vira explícito para a nova entrada poder entrar sem apagar as demais
    ast.navigation = ast.routes.map(r => ({ id: r.viewSlug, label: r.title, icon: r.icon || 'Layout', type: 'view' as const, target: r.viewSlug }))
  }
  ast.navigation = [...ast.navigation, item]
}

/** Põe o painel de processos na matriz de permissões (padrão negado) e no menu. Chamado antes de gerar a gestão de acesso e o menu. */
function addProcessesPanel(ast: AppAST): void {
  if (!processesPanelEnabledFor(ast)) return
  const title = getAccessDictionary(ast.targetLanguage).processes_title
  const a = ast.accessAdmin!
  if (!a.views.some(v => v.slug === PROCESSES_SLUG)) a.views = [...a.views, { slug: PROCESSES_SLUG, title, path: '/' + PROCESSES_SLUG, table: null, denyByDefault: true }]
  const has = (items: NavigationItem[]): boolean => items.some(i => i.id === PROCESSES_SLUG || (i.children ? has(i.children) : false))
  if (has(ast.navigation)) return
  if (ast.navigation.length === 0) ast.navigation = ast.routes.map(r => ({ id: r.viewSlug, label: r.title, icon: r.icon || 'Layout', type: 'view' as const, target: r.viewSlug }))
  ast.navigation = [...ast.navigation, { id: PROCESSES_SLUG, label: title, icon: 'Workflow', type: 'view', target: PROCESSES_SLUG }]
}

/** Bolinha com a quantidade de tarefas pendentes no item do menu. Só mexe no menu quando as âncoras existem (senão, sem bolinha, nunca quebrado). */
export function patchApprovalsSidebar(ast: AppAST, files: Map<string, string>): void {
  if (!approvalsEnabledFor(ast)) return
  const path = 'app/components/AppSidebar.tsx'
  let src = files.get(path)
  if (!src) return
  const importAnchor = "import { DynamicIcon } from '@/app/components/DynamicIcon'\n"
  const stateAnchor = '  const visibleItems = filterNav(navItems)\n'
  const labelAnchor = '        {!isCollapsed && <span className="text-sm font-bold truncate">{item.label}</span>}\n'
  if (![importAnchor, stateAnchor, labelAnchor].every(a => src!.split(a).length === 2)) return
  // o painel de processos (só com gestão de acesso) ganha o próprio contador; quem não tem permissão recebe 0 (a ação confere no servidor)
  const withProcesses = processesPanelEnabledFor(ast)
  src = src.replace(importAnchor, () => importAnchor + "import { countApprovals" + (withProcesses ? ', countProcesses' : '') + " } from '@/app/actions/approvals'\n")
  src = src.replace(stateAnchor, () => stateAnchor + `
  // Minhas tarefas: quantas aprovações aguardam a decisão de quem está logado (atualiza a cada minuto e ao trocar de tela)
  const [pendingApprovals, setPendingApprovals] = useState(0)
${withProcesses ? '  const [processCount, setProcessCount] = useState(0)\n' : ''}  useEffect(() => {
    let alive = true
    const load = () => {
      countApprovals().then(n => { if (alive) setPendingApprovals(n) }).catch(() => {})
${withProcesses ? '      countProcesses().then(n => { if (alive) setProcessCount(n) }).catch(() => {})\n' : ''}    }
    load()
    const timer = setInterval(load, 60000)
    return () => { alive = false; clearInterval(timer) }
  }, [pathname])
`)
  src = src.replace(labelAnchor, () => labelAnchor + `        {item.id === '${APPROVALS_SLUG}' && pendingApprovals > 0 && (
          isCollapsed
            ? <span className="absolute top-2 right-4 w-2.5 h-2.5 rounded-full bg-red-500" />
            : <span className="ml-auto min-w-5 h-5 px-1.5 rounded-full bg-red-500 text-white text-[10px] font-black flex items-center justify-center">{pendingApprovals > 99 ? '99+' : pendingApprovals}</span>
        )}
` + (withProcesses ? `        {item.id === '${PROCESSES_SLUG}' && processCount > 0 && (
          isCollapsed
            ? <span className="absolute top-2 right-4 w-2.5 h-2.5 rounded-full bg-violet-500" />
            : <span className="ml-auto min-w-5 h-5 px-1.5 rounded-full bg-violet-600 text-white text-[10px] font-black flex items-center justify-center">{processCount > 99 ? '99+' : processCount}</span>
        )}
` : ''))
  files.set(path, src)
}

/** Tabelas (minúsculas) cujos fluxos têm bloco de aprovação: só nelas o registro mostra o botão "Histórico de aprovações". */
export function approvalTables(bpm: BpmExport | undefined): Set<string> {
  const out = new Set<string>()
  for (const f of bpm?.flows || []) {
    const nodes: any[] = f.flow_data?.nodes || []
    if (!nodes.some(n => n?.type === 'approval')) continue
    for (const n of nodes) {
      if (n?.type !== 'trigger') continue
      const table = bpm!.models[n.data?.triggerModelId]
      if (table) out.add(String(table).toLowerCase())
    }
  }
  return out
}

const HISTORY_IMPORT = "import { ApprovalHistoryButton } from '@/components/ApprovalHistoryButton'\n"
const HEADER_BACK_LINK = '          <Link\n            href={backPath}\n            onClick={(e) => {\n              if (isEmbedded) {\n'

/**
 * Botão "Histórico de aprovações" no registro (cabeçalho da tela de edição), nas tabelas que têm fluxo de aprovação. Só mexe na tela quando
 * a âncora existe exatamente uma vez (senão fica sem o botão, nunca quebrada).
 */
export function patchApprovalsRecordHistory(ast: AppAST, files: Map<string, string>): void {
  if (!approvalsEnabledFor(ast)) return
  const tables = approvalTables(ast.bpm)
  if (tables.size === 0) return
  let any = false
  for (const [path, src] of [...files]) {
    if (!path.endsWith('.tsx') || !src.includes('<DetailMasterForm id={id}') || src.split(HEADER_BACK_LINK).length !== 2) continue
    // a tela do registro é a da rota cujo slug está no caminho (a mais específica)
    const route = ast.routes
      .filter(r => r.viewSlug && path.includes('/' + r.viewSlug + '/'))
      .sort((a, b) => b.viewSlug.length - a.viewSlug.length)[0]
    const table = String((route?.modelTable || route?.modelName || '')).split('.').pop()!.toLowerCase()
    if (!table || !tables.has(table)) continue
    let next = src.replace(HEADER_BACK_LINK, () => '          {!isNew && <ApprovalHistoryButton table={' + JSON.stringify(table) + '} pk={id} />}\n' + HEADER_BACK_LINK)
    const m = next.match(/^(['"]use client['"]\n)/)
    next = m ? m[1] + HISTORY_IMPORT + next.slice(m[1].length) : HISTORY_IMPORT + next
    files.set(path, next)
    any = true
  }
  if (any) files.set('components/ApprovalHistoryButton.tsx', HISTORY_BUTTON)
}

const LOCK_IMPORT = "import { ApprovalLockBanner } from '@/components/ApprovalLockBanner'\n"
const IS_VIEW_LINE = "  const isView = (searchParams?.get('mode') === 'view') || initialMode === 'view'\n"
const FORM_LINE = '            <DetailMasterForm id={id} '
const ACTIONS_ROW = '                  <div className="flex items-center justify-end gap-1.5">\n                    <Link href={'
const PAGINATED_LINE = '  const paginatedData = serverSide ? filteredData : filteredData.slice((page - 1) * limit, page * limit)\n'

/** Tabela (minúscula) da tela cujo caminho gerado traz o slug (a rota mais específica). */
function tableOfScreen(ast: AppAST, path: string): string {
  const route = ast.routes
    .filter(r => r.viewSlug && path.includes('/' + r.viewSlug + '/'))
    .sort((a, b) => b.viewSlug.length - a.viewSlug.length)[0]
  return String((route?.modelTable || route?.modelName || '')).split('.').pop()!.toLowerCase()
}

/**
 * Travas de edição ("Bloquear edição e exclusão enquanto aguarda aprovação"), nas tabelas com fluxo de aprovação:
 *  - tela do registro: avisa, abre somente leitura e deixa quem pediu cancelar o pedido;
 *  - lista: cadeado nos registros que aguardam aprovação.
 * Cada tela só é alterada quando TODAS as âncoras existem exatamente uma vez (senão fica como estava, nunca quebrada).
 */
export function patchApprovalsRecordLock(ast: AppAST, files: Map<string, string>): void {
  if (!approvalsEnabledFor(ast)) return
  const tables = approvalTables(ast.bpm)
  if (tables.size === 0) return
  let any = false
  for (const [path, src] of [...files]) {
    if (!path.endsWith('.tsx')) continue
    const detail = src.includes('<DetailMasterForm id={id}')
    const list = src.includes('TableContent({') && src.includes('const paginatedData = ')
    if (!detail && !list) continue
    const table = tableOfScreen(ast, path)
    if (!table || !tables.has(table)) continue
    let next = src
    if (detail) {
      if (src.split(IS_VIEW_LINE).length !== 2 || src.split(FORM_LINE).length !== 2) continue
      next = next.replace(IS_VIEW_LINE, () => "  const [approvalLock, setApprovalLock] = useState<any>(null)\n  const isView = (searchParams?.get('mode') === 'view') || initialMode === 'view' || !!approvalLock\n")
      next = next.replace(FORM_LINE, () => '            {!isNew && <ApprovalLockBanner table={' + JSON.stringify(table) + '} pk={id} onLock={setApprovalLock} />}\n' + FORM_LINE)
      const m = next.match(/^(['"]use client['"]\n)/)
      next = m ? m[1] + LOCK_IMPORT + next.slice(m[1].length) : LOCK_IMPORT + next
    } else {
      if (src.split(ACTIONS_ROW).length !== 2 || src.split(PAGINATED_LINE).length !== 2) continue
      next = next.replace(PAGINATED_LINE, () => PAGINATED_LINE
        + '  // registros que aguardam aprovação (com a trava ligada): cadeado na linha\n'
        + '  let lockedPks = new Set<string>()\n'
        + '  try {\n'
        + '    const lk = await approvalLocks(' + JSON.stringify(table) + ')\n'
        + '    if (lk.ok) lockedPks = new Set(lk.data.locks.map((l: any) => String(l.pk)))\n'
        + '  } catch {}\n')
      next = next.replace(ACTIONS_ROW, () => '                  <div className="flex items-center justify-end gap-1.5">\n'
        + '                    {lockedPks.has(String(itemId)) && (\n'
        + '                      <span title="Aguardando aprovação: o registro não pode ser alterado até a decisão" className="p-1.5 text-amber-600 dark:text-amber-400 flex items-center justify-center">\n'
        + '                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>\n'
        + '                      </span>\n'
        + '                    )}\n'
        + '                    <Link href={')
      next = LOCK_ACTIONS_IMPORT + next
    }
    files.set(path, next)
    any = true
  }
  if (any) files.set('components/ApprovalLockBanner.tsx', LOCK_BANNER)
}

const LOCK_ACTIONS_IMPORT = "import { approvalLocks } from '@/app/actions/approvals'\n"

// ─────────────────────────────────────────────────────────────────────────────
// Arquivos gerados
// ─────────────────────────────────────────────────────────────────────────────

/** As telas Minhas tarefas (as mesmas no app Node e no frontend do app Java: falam com as ações de servidor de app/actions/approvals.ts). */
export function generateApprovalsScreens(files: Map<string, string>): void {
  files.set(`app/(protected)/${APPROVALS_SLUG}/page.tsx`, TASKS_PAGE)
  files.set(`app/(protected)/${APPROVALS_SLUG}/TasksClient.tsx`, TASKS_CLIENT)
}

export function generateApprovalsLayer(ast: AppAST, files: Map<string, string>): void {
  if (!approvalsEnabledFor(ast)) return
  files.set('app/actions/approvals.ts', withProcessesActions(ast, APPROVALS_ACTIONS, "import { approvalActor, getBpm } from '@/lib/bpm/runtime'\n", {
    list: "    return { ok: true, data: await getBpm().approvalOp('approval_overview', {}, await needActor()) }",
    count: "    const r: any = await getBpm().approvalOp('approval_overview', { countOnly: true }, await needActor())\n    return Number(r && r.count) || 0",
    metrics: "    return { ok: true, data: await getBpm().approvalOp('approval_overview', { metrics: true }, await needActor()) }",
  }))
  generateProcessesPanel(ast, files)
  files.set(`app/(protected)/${APPROVALS_SLUG}/page.tsx`, TASKS_PAGE)
  files.set(`app/(protected)/${APPROVALS_SLUG}/TasksClient.tsx`, TASKS_CLIENT)
}

// Obs.: o código gerado abaixo não usa crase nem ${} (sem escapes dentro destes textos).

const APPROVALS_ACTIONS = `'use server'
// ARQUIVO GERADO pelo MetaBuilder — ações de servidor das aprovações (Aguardar aprovação).
// Quem age vem SEMPRE da sessão assinada do app (mb_session): nada que o navegador mande decide quem aprova.
// O resultado volta como { ok, data } ou { ok: false, error }: em produção o Next esconde a mensagem de um erro lançado numa action.
import { approvalActor, getBpm } from '@/lib/bpm/runtime'

type Result<T> = { ok: true; data: T } | { ok: false; error: string }

const TASK_ID = /^[\\w-]{8,64}$/
const TABLE = /^[A-Za-z0-9_]{1,128}$/
const PK = /^[\\w\\-.:@ ]{1,200}$/

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() }
  } catch (e: any) {
    return { ok: false, error: e && e.message ? String(e.message) : 'Não foi possível concluir.' }
  }
}

async function needActor() {
  const actor = await approvalActor()
  if (!actor) throw new Error('Sessão expirada. Entre novamente.')
  return actor
}

function taskId(v: unknown): string {
  if (typeof v !== 'string' || !TASK_ID.test(v)) throw new Error('Tarefa inválida.')
  return v
}

/** Lista: pendentes (as que o usuário pode decidir), as que ele pediu ou as que ele decidiu. */
export async function listApprovals(view: 'pending' | 'requested' | 'decided' = 'pending'): Promise<Result<{ tasks: any[] }>> {
  return run(async () => {
    const v = view === 'requested' || view === 'decided' ? view : 'pending'
    return getBpm().approvalOp('approval_list', { view: v }, await needActor())
  })
}

/** Detalhe de uma tarefa (com o registro). Só quem é aprovador, solicitante ou decisor a enxerga. */
export async function getApprovalTask(id: string): Promise<Result<{ tasks: any[] }>> {
  return run(async () => getBpm().approvalOp('approval_list', { taskId: taskId(id) }, await needActor()))
}

/** Só a quantidade de pendentes (a bolinha do menu). Nunca lança: sem sessão ou sem tabelas, zero. */
export async function countApprovals(): Promise<number> {
  try {
    const actor = await approvalActor()
    if (!actor) return 0
    const r: any = await getBpm().approvalOp('approval_list', { view: 'pending', countOnly: true }, actor)
    return Number(r && r.count) || 0
  } catch {
    return 0
  }
}

export async function decideApproval(id: string, decision: 'approved' | 'rejected', comment?: string, confirmConflict?: boolean): Promise<Result<any>> {
  return run(async () => {
    if (decision !== 'approved' && decision !== 'rejected') throw new Error('Decisão inválida.')
    const text = typeof comment === 'string' ? comment.trim().slice(0, 1000) : ''
    return getBpm().approvalOp('approval_decide', { taskId: taskId(id), decision, comment: text || undefined, ...(confirmConflict === true ? { confirmConflict: true } : {}) }, await needActor())
  })
}

/** Cancelar um pedido que o próprio usuário fez (e ainda está pendente). */
export async function cancelApproval(id: string): Promise<Result<any>> {
  return run(async () => getBpm().approvalOp('approval_cancel', { taskId: taskId(id) }, await needActor()))
}

/** Pessoas do sistema a quem delegar (vazio para quem não é aprovador de nenhuma tarefa). */
export async function approvalUsers(): Promise<Result<{ users: { id: string; name: string }[] }>> {
  return run(async () => getBpm().approvalOp('approval_users', {}, await needActor()))
}

/** Passar a tarefa a outra pessoa: só um aprovador dela pode. */
export async function delegateApproval(id: string, to: string, comment?: string): Promise<Result<any>> {
  return run(async () => {
    if (typeof to !== 'string' || !to.trim() || to.length > 200) throw new Error('Escolha a pessoa que vai assumir a tarefa.')
    const text = typeof comment === 'string' ? comment.trim().slice(0, 1000) : ''
    return getBpm().approvalOp('approval_delegate', { taskId: taskId(id), to: to.trim(), comment: text || undefined }, await needActor())
  })
}

/** Histórico de aprovações de um registro (quem pediu, decidiu, comentou). */
export async function approvalHistory(table: string, pk: string | number): Promise<Result<{ events: any[] }>> {
  return run(async () => {
    await needActor()
    const key = typeof pk === 'number' ? String(pk) : pk
    if (typeof table !== 'string' || !TABLE.test(table) || typeof key !== 'string' || !PK.test(key)) throw new Error('Registro inválido.')
    return getBpm().approvalOp('approval_history', { table, pk: key }, await needActor())
  })
}

/** Travas (registros que aguardam aprovação) da tabela, ou só do registro quando vem a chave. */
export async function approvalLocks(table: string, pk?: string | number): Promise<Result<{ locks: any[] }>> {
  return run(async () => {
    const actor = await needActor()
    if (typeof table !== 'string' || !TABLE.test(table)) throw new Error('Tabela inválida.')
    if (pk === undefined || pk === null || pk === '') return getBpm().approvalOp('approval_locks', { table }, actor)
    const key = typeof pk === 'number' ? String(pk) : pk
    if (typeof key !== 'string' || !PK.test(key)) throw new Error('Registro inválido.')
    return getBpm().approvalOp('approval_locks', { table, pk: key }, actor)
  })
}
`

const LOCK_BANNER = `'use client'
// ARQUIVO GERADO pelo MetaBuilder — aviso do registro que aguarda aprovação: a tela abre somente leitura e quem pediu pode cancelar o pedido.
import { useEffect, useState } from 'react'
import { approvalLocks, cancelApproval } from '@/app/actions/approvals'

export function ApprovalLockBanner({ table, pk, onLock }: { table: string; pk: string | number; onLock: (lock: any) => void }) {
  const [lock, setLock] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    approvalLocks(table, pk)
      .then((r) => {
        if (!alive || !r.ok) return
        const found = (r.data.locks || [])[0] || null
        setLock(found)
        onLock(found)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [table, pk])

  async function cancel() {
    if (!lock) return
    setBusy(true)
    setError('')
    const r = await cancelApproval(lock.taskId)
    setBusy(false)
    if (!r.ok) { setError(r.error); return }
    setLock(null)
    onLock(null)
    window.location.reload()
  }

  if (!lock) return null
  return (
    <div className="mb-4 rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-500/10 dark:border-amber-500/40 px-4 py-3 text-sm text-amber-900 dark:text-amber-200 flex flex-wrap items-center gap-3">
      <span className="font-bold flex-1 min-w-[200px]">
        Este registro aguarda aprovação{lock.requestedBy ? ' (pedido por ' + lock.requestedBy + ')' : ''} e não pode ser alterado até a decisão.
      </span>
      {lock.canCancel && (
        <button type="button" disabled={busy} onClick={cancel} className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-black uppercase tracking-widest disabled:opacity-50">
          {busy ? 'Cancelando...' : 'Cancelar pedido'}
        </button>
      )}
      {error && <span className="w-full text-xs text-red-700">{error}</span>}
    </div>
  )
}
`

const HISTORY_BUTTON = `'use client'
// ARQUIVO GERADO pelo MetaBuilder — botão "Histórico de aprovações" do registro: quem pediu, decidiu e comentou.
import { useState } from 'react'
import { approvalHistory } from '@/app/actions/approvals'

const EVENT: Record<string, string> = {
  requested: 'Solicitada', approved: 'Aprovada', rejected: 'Rejeitada', cancelled: 'Cancelada', reminded: 'Lembrete enviado', delegated: 'Delegada', voted: 'Voto registrado', stage_approved: 'Etapa aprovada',
}

function when(v: any): string {
  if (!v) return ''
  const d = new Date(v)
  return isNaN(d.getTime()) ? String(v) : d.toLocaleString('pt-BR')
}

export function ApprovalHistoryButton({ table, pk }: { table: string; pk: string | number }) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [events, setEvents] = useState<any[]>([])
  const [error, setError] = useState('')

  async function show() {
    setOpen(true)
    setLoading(true)
    setError('')
    const r = await approvalHistory(table, pk)
    if (r.ok) setEvents(r.data.events || [])
    else setError(r.error)
    setLoading(false)
  }

  return (
    <>
      <button
        type="button"
        onClick={show}
        className="flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 text-[10px] font-black tracking-widest uppercase hover:bg-indigo-500/20 transition-colors"
      >
        Histórico de aprovações
      </button>
      {open && (
        <div className="fixed inset-0 z-[300] bg-black/50 flex items-center justify-center p-4" onClick={() => setOpen(false)}>
          <div className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-3xl bg-white dark:bg-neutral-900 shadow-2xl p-6 space-y-4" onClick={e => e.stopPropagation()}>
            <h2 className="text-lg font-black text-neutral-900 dark:text-white">Histórico de aprovações</h2>
            {loading && <div className="text-sm text-neutral-500">Carregando...</div>}
            {error && <div className="rounded-xl bg-red-50 text-red-700 text-sm px-4 py-3">{error}</div>}
            {!loading && !error && events.length === 0 && <div className="text-sm text-neutral-500">Nenhuma aprovação registrada para este registro.</div>}
            <ul className="space-y-2">
              {events.map((ev, i) => (
                <li key={i} className="text-sm border-l-2 border-indigo-300 pl-3">
                  <div className="font-bold text-neutral-800 dark:text-neutral-100">{EVENT[ev.event] || ev.event}{ev.by ? ' · ' + ev.by : ''}</div>
                  <div className="text-xs text-neutral-500">{when(ev.at)}</div>
                  {ev.comment && <div className="text-neutral-600 dark:text-neutral-300">{ev.comment}</div>}
                </li>
              ))}
            </ul>
            <div className="flex justify-end">
              <button type="button" onClick={() => setOpen(false)} className="px-4 py-2 rounded-xl text-sm font-bold text-neutral-600 hover:bg-neutral-100 dark:hover:bg-neutral-800">Fechar</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
`

const TASKS_PAGE = `// ARQUIVO GERADO pelo MetaBuilder — Minhas tarefas (aprovações).
import TasksClient from './TasksClient'

export const dynamic = 'force-dynamic'

export default function MinhasTarefasPage() {
  return <TasksClient />
}
`

const TASKS_CLIENT = `'use client'
// ARQUIVO GERADO pelo MetaBuilder — Minhas tarefas: aprovações que aguardam a sua decisão, as que você pediu e as que você decidiu.
import { useCallback, useEffect, useState } from 'react'
import { listApprovals, getApprovalTask, decideApproval, cancelApproval, approvalHistory, approvalUsers, delegateApproval } from '@/app/actions/approvals'

type View = 'pending' | 'requested' | 'decided'

const VIEWS: { id: View; label: string }[] = [
  { id: 'pending', label: 'Para decidir' },
  { id: 'requested', label: 'Meus pedidos' },
  { id: 'decided', label: 'Decididas por mim' },
]

const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Pendente', cls: 'bg-amber-100 text-amber-700' },
  approved: { label: 'Aprovada', cls: 'bg-emerald-100 text-emerald-700' },
  rejected: { label: 'Rejeitada', cls: 'bg-red-100 text-red-700' },
  cancelled: { label: 'Cancelada', cls: 'bg-neutral-200 text-neutral-600' },
}

const EVENT: Record<string, string> = {
  requested: 'Solicitada', approved: 'Aprovada', rejected: 'Rejeitada', cancelled: 'Cancelada', reminded: 'Lembrete enviado',
}

function when(v: any): string {
  if (!v) return ''
  const d = new Date(v)
  return isNaN(d.getTime()) ? String(v) : d.toLocaleString('pt-BR')
}

function text(v: any): string {
  if (v === null || v === undefined) return ''
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}

export default function TasksClient() {
  const [view, setView] = useState<View>('pending')
  const [tasks, setTasks] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [open, setOpen] = useState<any | null>(null)
  const [events, setEvents] = useState<any[]>([])
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [modalError, setModalError] = useState('')
  const [people, setPeople] = useState<{ id: string; name: string; email?: string }[]>([])
  const [delegateTo, setDelegateTo] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    const r = await listApprovals(view)
    if (r.ok) setTasks(r.data.tasks || [])
    else { setTasks([]); setError(r.error) }
    setLoading(false)
  }, [view])

  useEffect(() => { load() }, [load])

  async function openTask(t: any) {
    setModalError('')
    setComment('')
    setEvents([])
    setDelegateTo('')
    setOpen(t)
    if (view === 'pending') approvalUsers().then(u => setPeople(u.ok ? u.data.users || [] : []))
    const r = await getApprovalTask(t.id)
    const full = r.ok && r.data.tasks && r.data.tasks[0] ? r.data.tasks[0] : t
    setOpen(full)
    if (full.table && full.recordPk) {
      const h = await approvalHistory(full.table, full.recordPk)
      if (h.ok) setEvents(h.data.events || [])
    }
  }

  async function decide(decision: 'approved' | 'rejected', confirmConflict = false) {
    if (!open) return
    setBusy(true)
    setModalError('')
    const r = await decideApproval(open.id, decision, comment, confirmConflict)
    setBusy(false)
    if (!r.ok) { setModalError(r.error); return }
    // "só gravar após aprovar" com a política "avisar o gerente": o registro mudou desde o pedido; o painel já mostra o que mudou
    if (r.data && r.data.needsConfirm) {
      if (window.confirm('O registro mudou desde o pedido. Aprovar grava a proposta por cima do que está no banco. Confirmar?')) await decide(decision, true)
      return
    }
    if (r.data && r.data.cancelled) {
      setNotice(r.data.warning || 'Tarefa cancelada: o registro mudou durante a espera.')
      setOpen(null)
      load()
      return
    }
    const warning = r.data && r.data.warning ? ' ' + r.data.warning : ''
    setNotice((decision === 'approved' ? 'Aprovação registrada.' : 'Rejeição registrada.') + warning)
    setOpen(null)
    load()
  }

  async function delegate() {
    if (!open || !delegateTo) return
    setBusy(true)
    setModalError('')
    const r = await delegateApproval(open.id, delegateTo, comment)
    setBusy(false)
    if (!r.ok) { setModalError(r.error); return }
    setNotice('Tarefa delegada.')
    setOpen(null)
    load()
  }

  async function cancel() {
    if (!open) return
    setBusy(true)
    setModalError('')
    const r = await cancelApproval(open.id)
    setBusy(false)
    if (!r.ok) { setModalError(r.error); return }
    setNotice('Pedido cancelado.')
    setOpen(null)
    load()
  }

  const canDecide = !!open && open.status === 'pending' && view === 'pending'
  const canCancel = !!open && open.status === 'pending' && view === 'requested'

  return (
    <div className="p-6 md:p-10 max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-black text-neutral-900 dark:text-white">Minhas tarefas</h1>
        <p className="text-sm text-neutral-500 mt-1">Aprovações que aguardam a sua decisão e o andamento dos seus pedidos.</p>
      </div>

      <div className="flex gap-2 flex-wrap">
        {VIEWS.map(v => (
          <button
            key={v.id}
            onClick={() => { setNotice(''); setView(v.id) }}
            className={'px-4 py-2 rounded-xl text-sm font-bold transition-colors ' + (view === v.id ? 'bg-indigo-600 text-white' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700')}
          >
            {v.label}
          </button>
        ))}
      </div>

      {notice && <div className="rounded-xl bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 text-sm px-4 py-3">{notice}</div>}
      {error && <div className="rounded-xl bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 text-sm px-4 py-3">{error}</div>}

      {loading ? (
        <div className="text-sm text-neutral-500 py-10 text-center">Carregando...</div>
      ) : tasks.length === 0 ? (
        <div className="text-sm text-neutral-500 py-10 text-center rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-700">Nenhuma tarefa por aqui.</div>
      ) : (
        <div className="space-y-3">
          {tasks.map(t => {
            const st = STATUS[t.status] || { label: t.status, cls: 'bg-neutral-200 text-neutral-600' }
            return (
              <button
                key={t.id}
                onClick={() => openTask(t)}
                className="w-full text-left rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 hover:border-indigo-400 transition-colors"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-bold text-neutral-900 dark:text-white truncate">{t.title}</div>
                    <div className="text-xs text-neutral-500 mt-1">
                      {t.workflow ? t.workflow + ' · ' : ''}{t.requestedBy ? 'Pedido por ' + t.requestedBy + ' · ' : ''}{when(t.createdAt)}
                    </div>
                  </div>
                  <span className={'shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold ' + st.cls}>{st.label}</span>
                </div>
                {t.reason && <div className="text-xs text-neutral-600 dark:text-neutral-300 mt-2">{t.reason}</div>}
                {t.parts > 1 && <div className="text-xs font-semibold text-violet-600 mt-1">{'Aprovação ' + t.part + ' de ' + t.parts + ' deste pedido'}</div>}
                {t.dueAt && t.status === 'pending' && <div className="text-xs text-amber-600 mt-2">Prazo: {when(t.dueAt)}</div>}
                {t.deadlineAt && t.status === 'pending' && <div className={'text-xs mt-1 ' + (Date.parse(t.deadlineAt) < Date.now() ? 'text-red-600' : 'text-amber-600')}>Prazo-limite: {when(t.deadlineAt)}{Date.parse(t.deadlineAt) < Date.now() ? ' · atrasada' : ''}</div>}
                {t.progress && t.status === 'pending' && <div className="text-xs text-violet-600 mt-1">{t.progress.needed > 1 ? t.progress.votes + ' de ' + t.progress.needed + ' aprovações' : ''}{t.progress.needed > 1 && t.progress.stages > 1 ? ' · ' : ''}{t.progress.stages > 1 ? 'Etapa ' + t.progress.stage + ' de ' + t.progress.stages : ''}</div>}
              </button>
            )
          })}
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-[300] bg-black/50 flex items-center justify-center p-4" onClick={() => !busy && setOpen(null)}>
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-3xl bg-white dark:bg-neutral-900 shadow-2xl p-6 space-y-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-black text-neutral-900 dark:text-white">{open.title}</h2>
                {open.reason && <div className="text-sm text-neutral-600 dark:text-neutral-300 mt-1">{open.reason}</div>}
                {open.parts > 1 && <div className="text-xs font-semibold text-violet-600 mt-1">{'Aprovação ' + open.part + ' de ' + open.parts + ' deste pedido'}</div>}
                <div className="text-xs text-neutral-500 mt-1">
                  {open.workflow ? open.workflow + ' · ' : ''}{open.requestedBy ? 'Pedido por ' + open.requestedBy + ' · ' : ''}{when(open.createdAt)}
                </div>
              </div>
              <span className={'shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold ' + ((STATUS[open.status] || STATUS.cancelled).cls)}>{(STATUS[open.status] || { label: open.status }).label}</span>
            </div>

            {open.hold && (
              <div>
                <div className="text-[11px] font-black uppercase tracking-widest text-neutral-400 mb-2">{open.hold.action === 'create' ? 'Será criado' : open.hold.action === 'delete' ? 'Será excluído' : 'Será alterado'}</div>
                {open.status === 'pending' && open.hold.conflict && (
                  <div className="mb-2 rounded-xl bg-red-50 text-red-800 text-xs px-3 py-2">
                    {open.hold.conflict.missing ? 'O registro não existe mais: aprovar cancela a tarefa.' : 'O registro mudou desde o pedido (' + open.hold.conflict.fields.join(', ') + ').' + (open.hold.conflictPolicy === 'notify' ? ' Aprovar grava por cima, com a sua confirmação.' : ' Aprovar cancela a tarefa e avisa quem pediu.')}
                  </div>
                )}
                <div className="rounded-xl border border-neutral-100 dark:border-neutral-800 divide-y divide-neutral-100 dark:divide-neutral-800 text-xs">
                  {(open.hold.changes || []).map((c: any) => (
                    <div key={c.field} className={'grid grid-cols-3 gap-3 px-3 py-2' + (c.conflict ? ' bg-red-50/60' : '')}>
                      <span className="text-neutral-400 truncate">{c.field}</span>
                      <span className="text-neutral-500 line-through break-words">{text(c.before)}</span>
                      <span className="font-medium text-neutral-900 dark:text-neutral-100 break-words">{open.hold.action === 'delete' ? '' : text(c.after)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="text-[11px] font-black uppercase tracking-widest text-neutral-400 mb-2">Registro</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {Object.entries(open.record || Object.fromEntries(open.summary || [])).map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-neutral-50 dark:bg-neutral-800/60 px-3 py-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">{k}</div>
                    <div className="text-sm text-neutral-800 dark:text-neutral-100 break-words">{text(v)}</div>
                  </div>
                ))}
              </div>
            </div>

            {open.status !== 'pending' && (open.decidedBy || open.comment) && (
              <div className="rounded-xl bg-neutral-50 dark:bg-neutral-800/60 px-4 py-3 text-sm">
                {open.decidedBy && <div><b>{open.decidedBy}</b>{open.decidedAt ? ' em ' + when(open.decidedAt) : ''}</div>}
                {open.comment && <div className="text-neutral-600 dark:text-neutral-300 mt-1">{open.comment}</div>}
              </div>
            )}

            {events.length > 0 && (
              <div>
                <div className="text-[11px] font-black uppercase tracking-widest text-neutral-400 mb-2">Histórico de aprovações</div>
                <ul className="space-y-2">
                  {events.map((ev, i) => (
                    <li key={i} className="text-sm border-l-2 border-indigo-300 pl-3">
                      <div className="font-bold text-neutral-800 dark:text-neutral-100">{EVENT[ev.event] || ev.event}{ev.by ? ' · ' + ev.by : ''}</div>
                      <div className="text-xs text-neutral-500">{when(ev.at)}</div>
                      {ev.comment && <div className="text-neutral-600 dark:text-neutral-300">{ev.comment}</div>}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {canDecide && (
              <div>
                <label className="text-[11px] font-black uppercase tracking-widest text-neutral-400 block mb-2">Comentário (opcional)</label>
                <textarea
                  value={comment}
                  onChange={e => setComment(e.target.value)}
                  maxLength={1000}
                  rows={3}
                  className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 px-3 py-2 text-sm"
                />
              </div>
            )}

            {canDecide && people.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap">
                <select value={delegateTo} onChange={e => setDelegateTo(e.target.value)} className="rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 px-3 py-2 text-sm">
                  <option value="">Delegar a...</option>
                  {people.map(u => <option key={u.id} value={u.id}>{u.name || u.email || u.id}</option>)}
                </select>
                <button onClick={delegate} disabled={busy || !delegateTo} className="px-4 py-2 rounded-xl text-sm font-bold bg-neutral-200 text-neutral-700 hover:bg-neutral-300 disabled:opacity-50">Delegar</button>
              </div>
            )}

            {modalError && <div className="rounded-xl bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 text-sm px-4 py-3">{modalError}</div>}

            <div className="flex justify-end gap-2 flex-wrap">
              <button onClick={() => setOpen(null)} disabled={busy} className="px-4 py-2 rounded-xl text-sm font-bold text-neutral-600 hover:bg-neutral-100 dark:hover:bg-neutral-800">Fechar</button>
              {canCancel && <button onClick={cancel} disabled={busy} className="px-4 py-2 rounded-xl text-sm font-bold bg-neutral-200 text-neutral-700 hover:bg-neutral-300 disabled:opacity-50">Cancelar pedido</button>}
              {canDecide && <button onClick={() => decide('rejected')} disabled={busy} className="px-4 py-2 rounded-xl text-sm font-bold bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">Rejeitar</button>}
              {canDecide && <button onClick={() => decide('approved')} disabled={busy} className="px-4 py-2 rounded-xl text-sm font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50">Aprovar</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
`

// ─────────────────────────────────────────────────────────────────────────────
// Painel "Processos em andamento" (somente leitura)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Painel de processos em andamento: as aprovações pendentes, em que etapa (bloco "Aguardar aprovação") estão e há quanto tempo, com o contador.
 * SOMENTE LEITURA. Quem vê é decidido por perfil na tela de Permissões do app (padrão NEGADO): a ação confere a sessão no servidor antes de ler.
 * No app Java o frontend confere o perfil; o backend só confia no JWT que o frontend assina (como nas demais telas do app).
 */
export function generateProcessesPanel(ast: AppAST, files: Map<string, string>): void {
  if (!processesPanelEnabledFor(ast)) return
  files.set('lib/processes-access.ts', PROCESSES_ACCESS)
  files.set(`app/(protected)/${PROCESSES_SLUG}/page.tsx`, PROCESSES_PAGE)
  files.set(`app/(protected)/${PROCESSES_SLUG}/ProcessesClient.tsx`, PROCESSES_CLIENT)
}

/** Acrescenta ao arquivo de ações os trechos do painel (import no topo e funções no fim). `impl` é a chamada que lê os dados. */
export function withProcessesActions(ast: AppAST, actionsSrc: string, importAfter: string, impl: { list: string; count: string; metrics: string }): string {
  if (!processesPanelEnabledFor(ast)) return actionsSrc
  const idx = actionsSrc.indexOf(importAfter)
  if (idx < 0) return actionsSrc
  const at = idx + importAfter.length
  const withImport = actionsSrc.slice(0, at) + "import { mayViewProcesses } from '@/lib/processes-access'\n" + actionsSrc.slice(at)
  return withImport + `
/** Painel de processos em andamento (somente leitura): só quem tem a tela liberada na tela de Permissões. */
export async function listProcesses(): Promise<Result<any>> {
  try {
    if (!(await mayViewProcesses())) return { ok: false, error: 'Você não tem permissão para ver os processos em andamento.' }
${impl.list}
  } catch (e: any) {
    return { ok: false, error: e && e.message ? String(e.message) : 'Não foi possível concluir.' }
  }
}

/** Indicadores das aprovações concluídas (tempo médio, por aprovador, por etapa): a mesma permissão do painel. */
export async function processMetrics(): Promise<Result<any>> {
  try {
    if (!(await mayViewProcesses())) return { ok: false, error: 'Você não tem permissão para ver os processos em andamento.' }
${impl.metrics}
  } catch (e: any) {
    return { ok: false, error: e && e.message ? String(e.message) : 'Não foi possível concluir.' }
  }
}

/** Só a quantidade de processos em andamento (o contador). Nunca lança: sem permissão, sem sessão ou sem tabelas, zero. */
export async function countProcesses(): Promise<number> {
  try {
    if (!(await mayViewProcesses())) return 0
${impl.count}
  } catch {
    return 0
  }
}
`
}

const PROCESSES_ACCESS = `// ARQUIVO GERADO pelo MetaBuilder — quem pode ver o painel Processos em andamento (somente leitura).
// A permissão é da tela na gestão de acesso do app: nenhum perfil vê enquanto não for liberado em Permissões de Telas.
import { getSessionUser } from '@/lib/session-server'

export const PROCESSES_SLUG = '${PROCESSES_SLUG}'

/** O perfil do usuário logado tem a tela liberada (leitura ou escrita)? Sem sessão ou sem permissões carregadas na sessão: não. */
export async function mayViewProcesses(): Promise<boolean> {
  const user: any = await getSessionUser()
  if (!user || !user.acc) return false
  return !(user.acc.no || []).includes(PROCESSES_SLUG)
}
`

const PROCESSES_PAGE = `// ARQUIVO GERADO pelo MetaBuilder — Processos em andamento (aprovações pendentes, somente leitura).
import { redirect } from 'next/navigation'
import { mayViewProcesses } from '@/lib/processes-access'
import ProcessesClient from './ProcessesClient'

export const dynamic = 'force-dynamic'

export default async function ProcessosEmAndamentoPage() {
  if (!(await mayViewProcesses())) redirect('/')
  return <ProcessesClient />
}
`

const PROCESSES_CLIENT = `'use client'
// ARQUIVO GERADO pelo MetaBuilder — Processos em andamento: as aprovações pendentes, em que etapa estão e há quanto tempo. Somente leitura.
import { useCallback, useEffect, useState } from 'react'
import { listProcesses, processMetrics } from '@/app/actions/approvals'

function when(v: any): string {
  if (!v) return ''
  const d = new Date(v)
  return isNaN(d.getTime()) ? String(v) : d.toLocaleString('pt-BR')
}

/** Há quanto tempo (texto curto): minutos, horas ou dias. */
function since(v: any): string {
  const d = new Date(v)
  if (!v || isNaN(d.getTime())) return ''
  const min = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000))
  if (min < 60) return min + ' min'
  const h = Math.round(min / 60)
  if (h < 48) return h + ' h'
  return Math.round(h / 24) + ' dias'
}

/** Minutos em texto curto. */
function span(m: number): string {
  if (m < 60) return m + ' min'
  if (m < 2880) return Math.round(m / 60) + ' h'
  return Math.round(m / 1440) + ' dias'
}

export default function ProcessesClient() {
  const [metrics, setMetrics] = useState<any | null>(null)
  const [data, setData] = useState<any | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    const r = await listProcesses()
    if (r.ok) setData(r.data)
    else { setData(null); setError(r.error) }
    const m = await processMetrics()
    setMetrics(m.ok ? m.data.metrics : null)
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  const tasks: any[] = (data && data.tasks) || []
  const stages: any[] = (data && data.stages) || []

  return (
    <div className="p-6 md:p-10 max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-neutral-900 dark:text-white flex items-center gap-3">
            Processos em andamento
            {data && data.count > 0 && <span className="min-w-7 h-7 px-2 rounded-full bg-violet-600 text-white text-sm font-black flex items-center justify-center">{data.count}</span>}
          </h1>
          <p className="text-sm text-neutral-500 mt-1">Aprovações pendentes: em que etapa estão e há quanto tempo. Somente leitura.</p>
        </div>
        <button onClick={load} disabled={loading} className="px-4 py-2 rounded-xl text-sm font-bold bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700 disabled:opacity-50">Atualizar</button>
      </div>

      {error && <div className="rounded-xl bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 text-sm px-4 py-3">{error}</div>}

      {!loading && !error && metrics && metrics.total > 0 && (
        <div>
          <div className="text-[11px] font-black uppercase tracking-widest text-neutral-400 mb-3">Indicadores</div>
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            {[['Aprovadas', String(metrics.approved)], ['Rejeitadas', String(metrics.rejected)], ['Tempo médio de decisão', span(metrics.avgMinutes)], ['Precisaram de lembrete', String(metrics.late)]].map(([label, value]) => (
              <div key={label} className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
                <div className="text-[10px] font-black uppercase tracking-widest text-neutral-400">{label}</div>
                <div className="mt-1 text-xl font-black text-neutral-900 dark:text-white">{value}</div>
              </div>
            ))}
          </div>
          {(metrics.deadlineMet || 0) + (metrics.deadlineMissed || 0) + (metrics.overdueNow || 0) > 0 && (
            <div className="mt-3 grid gap-3 grid-cols-2 lg:grid-cols-4">
              {[['No prazo', String(metrics.deadlineMet || 0)], ['Fora do prazo', String(metrics.deadlineMissed || 0)], ['Sem prazo', String(metrics.noDeadline || 0)], ['Atrasadas agora', String(metrics.overdueNow || 0)]].map(([label, value]) => (
                <div key={label} className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
                  <div className="text-[10px] font-black uppercase tracking-widest text-neutral-400">{label}</div>
                  <div className="mt-1 text-xl font-black text-neutral-900 dark:text-white">{value}</div>
                </div>
              ))}
            </div>
          )}
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
              <div className="text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-2">Gargalos: etapas mais lentas</div>
              {(metrics.byStage || []).slice(0, 5).map((s: any, i: number) => <div key={i} className="text-xs flex justify-between gap-3 py-0.5"><span className="truncate">{s.stage}{s.workflow ? ' · ' + s.workflow : ''}</span><b className="shrink-0">{span(s.avgMinutes)}</b></div>)}
            </div>
            <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
              <div className="text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-2">Por aprovador</div>
              {(metrics.byApprover || []).slice(0, 5).map((a: any, i: number) => <div key={i} className="text-xs flex justify-between gap-3 py-0.5"><span className="truncate">{a.name || '—'}</span><b className="shrink-0">{a.decided} · {span(a.avgMinutes)}</b></div>)}
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="text-sm text-neutral-500 py-10 text-center">Carregando...</div>
      ) : !error && tasks.length === 0 ? (
        <div className="text-sm text-neutral-500 py-10 text-center rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-700">Nenhum processo em andamento.</div>
      ) : !error && (
        <>
          <div>
            <div className="text-[11px] font-black uppercase tracking-widest text-neutral-400 mb-3">Por etapa</div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {stages.map((s, i) => (
                <div key={i} className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-bold text-neutral-900 dark:text-white truncate">{s.stage}</div>
                      <div className="text-xs text-neutral-500 truncate">{s.workflow || '—'}</div>
                    </div>
                    <span className="min-w-7 h-7 px-2 rounded-full bg-violet-600 text-white text-xs font-black flex items-center justify-center shrink-0">{s.count}</span>
                  </div>
                  <div className="text-xs text-neutral-500 mt-3" title={when(s.oldestAt)}>Mais antigo: há {since(s.oldestAt)}</div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="text-[11px] font-black uppercase tracking-widest text-neutral-400 mb-3">Todos os processos</div>
            <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-neutral-100 dark:border-neutral-800 text-[10px] font-black uppercase tracking-widest text-neutral-400">
                    <th className="px-4 py-3">Processo</th>
                    <th className="px-4 py-3">Etapa</th>
                    <th className="px-4 py-3">Aguardando</th>
                    <th className="px-4 py-3">Pedido por</th>
                    <th className="px-4 py-3">Parado há</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {tasks.map(t => {
                    const waiting = (t.waitingGroups || []).concat(t.waitingUsers > 0 ? [t.waitingUsers + ' usuário(s)'] : [])
                    const late = t.dueAt && new Date(t.dueAt).getTime() < Date.now()
                    return (
                      <tr key={t.id}>
                        <td className="px-4 py-3">
                          <div className="font-bold text-neutral-900 dark:text-white">{t.title}</div>
                          <div className="text-[11px] text-neutral-500">{t.workflow || '—'}{t.table ? ' · ' + t.table : ''}</div>
                        </td>
                        <td className="px-4 py-3 text-neutral-700 dark:text-neutral-200">{t.stage}</td>
                        <td className="px-4 py-3 text-neutral-600 dark:text-neutral-300">{waiting.join(', ') || '—'}</td>
                        <td className="px-4 py-3 text-neutral-600 dark:text-neutral-300">{t.requestedBy || '—'}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span title={when(t.createdAt)} className="text-neutral-700 dark:text-neutral-200">{since(t.createdAt)}</span>
                          {t.dueAt && <div className={'font-semibold ' + (late ? 'text-red-600' : 'text-amber-600')} title={when(t.dueAt)}>Prazo: {when(t.dueAt)}</div>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {data && data.truncated && <div className="mt-2 text-[11px] text-neutral-400">Mostrando os 500 processos mais antigos.</div>}
          </div>
        </>
      )}
    </div>
  )
}
`
