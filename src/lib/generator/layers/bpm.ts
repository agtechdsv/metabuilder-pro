import type { AppAST, BpmExport, ModelNode } from '../ast'
import { BPM_RUNTIME_FILES } from '../bpmRuntimeFiles.generated'
import { bpmTableName } from '../bpmExport'
import { approvalsEnabledFor, approvalAuthConfig, approvalTableDdl, generateApprovalsLayer, APPROVAL_TABLES } from './approvals'
import { bpmNeedsFiles, downloadsEnabledFor } from './downloads'

/**
 * Automações (BPM) no app Node exportado (docs/bpm-exportacao-desenho.md):
 *  - lib/bpm/core.js (+ .d.ts e modelos de e-mail): o MESMO núcleo que o Agente CLI usa (scripts/gen-bpm-runtime.mjs);
 *  - lib/bpm/workflows.json: retrato dos fluxos ativos no momento da geração;
 *  - lib/bpm/runtime.ts: liga as portas do núcleo ao banco do app, ao SMTP do cliente (.env), ao agendador e à tabela mb_bpm_runs;
 *  - instrumentation.ts: liga o agendador quando o servidor sobe; rota de webhook de entrada; ganchos nas ações de criar/editar/excluir.
 * Sem fluxos (ou em outra stack), NADA disto é gerado e o app fica idêntico ao de antes.
 */

export function generateBpmLayer(ast: AppAST, files: Map<string, string>) {
  const bpm = ast.bpm
  if (!bpm) return

  // o gerador de arquivos (xlsx, pdf...) só vai no app quando algum fluxo anexa arquivo ao e-mail ou tem a ação Download
  const needsFiles = bpmNeedsFiles(bpm)
  for (const [path, content] of Object.entries(BPM_RUNTIME_FILES)) {
    if (!needsFiles && (path.startsWith('lib/bpm/attachments.') || path.startsWith('lib/bpm/xlsxWriter.'))) continue
    // o rodapé dos e-mails leva o nome do app (o modelo é o mesmo do Agente CLI, que assina como a plataforma)
    files.set(path, path === 'lib/bpm/emailTemplates.js' ? debrandEmails(content, String(ast.projectName || '').replace(/[`$\\]/g, '')) : content)
  }

  files.set('lib/bpm/workflows.json', JSON.stringify({ models: bpm.models, workflows: bpm.flows }, null, 2))
  // "Aguardar aprovação": tarefas no banco do app, tela Minhas tarefas e ações de servidor (só com fluxo de aprovação e login)
  const approvals = approvalsEnabledFor(ast)
  files.set('lib/bpm/runtime.ts', bpmRuntimeSource(bpm, approvals ? (approvalAuthConfig(ast) || {}) : null, approvals ? heldActionTargets(ast) : [], approvals ? null : approvalAuthConfig(ast), { files: needsFiles, downloads: downloadsEnabledFor(ast) }))
  if (approvals) generateApprovalsLayer(ast, files)
  files.set('instrumentation.ts', INSTRUMENTATION)
  // para o cliente: as tabelas de apoio (script para o DBA e plano que o  npm run db:setup  executa)
  files.set('db/automacoes.sql', bpmSetupSql(bpm.dialect, approvals))
  files.set('db/automacoes.json', JSON.stringify({ statements: bpmTableDdl(bpm.dialect, approvals), tables: approvals ? [...BPM_TABLES, ...APPROVAL_TABLES] : BPM_TABLES }, null, 2) + '\n')
  if (bpm.hasWebhook) files.set('app/api/bpm/webhook/[workflowId]/route.ts', WEBHOOK_ROUTE)

  // dependências: e-mail (SMTP do cliente) e agendador
  const pkg = JSON.parse(files.get('package.json') ?? '{}')
  pkg.dependencies = { ...(pkg.dependencies || {}), nodemailer: '^6.9.15', 'node-cron': '^3.0.3', ...(needsFiles ? { jspdf: '^4.2.1' } : {}) }
  pkg.devDependencies = { ...(pkg.devDependencies || {}), '@types/nodemailer': '^6.4.17', '@types/node-cron': '^3.0.11' }
  files.set('package.json', JSON.stringify(pkg, null, 2))
}

/** Ids dos fluxos ligados a botões (ações customizadas) em qualquer tela: só esses podem ser disparados pelo navegador. */
export function bpmLinkedFlowIds(ast: AppAST): string[] {
  const known = new Set((ast.bpm?.flows || []).map(f => f.id))
  const found = new Set<string>()
  const seen = new Set<any>()
  const walk = (v: any) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return
    seen.add(v)
    if (Array.isArray(v)) { v.forEach(walk); return }
    for (const [k, val] of Object.entries(v)) {
      if (k === 'linkedBpmWorkflows' && Array.isArray(val)) val.forEach(id => { if (known.has(String(id))) found.add(String(id)) })
      else walk(val)
    }
  }
  walk(ast.routes)
  return [...found].sort()
}

export const BUTTON_IMPORT = "import { runBpmAction } from '@/app/actions/bpm'\n"
export const BUTTON_BRANCH = `    // botão ligado a fluxos de automação (BPM): roda no servidor do app e recarrega a tela
    if (action.linkedBpmWorkflows && action.linkedBpmWorkflows.length > 0) {
      runBpmAction(action.linkedBpmWorkflows, item?.id)
        .then(() => router.refresh())
        .catch((err: any) => alert(err?.message || 'Não foi possível executar a automação.'))
      return
    }

`

/**
 * Formulário: um "Antes de criar/editar" que bloqueia devolve { __bpmError: mensagem } (em produção o Next esconde a mensagem de um erro lançado
 * numa action); o formulário passa a mostrar essa mensagem no aviso de erro. Só mexe quando alguma tabela tem gatilho.
 */
export function patchBpmForm(ast: AppAST, files: Map<string, string>) {
  if (!ast.bpm || ast.bpm.hookedTables.length === 0) return
  for (const [path, src] of files) {
    if (!path.endsWith('.tsx') || !src.includes('const created: any = await createAction(payload)')) continue
    const createLine = 'const created: any = await createAction(payload)\n'
    const updateLine = '      await updateAction(id, payload)\n'
    const next = src
      .replace(createLine, createLine
        + '        if (created && created.__bpmError) throw new Error(created.__bpmError)\n'
        + "        if (created && created.__bpmHeld) { setToastType('success'); setToastMessage(created.__bpmHeld); router.push(backPath); return }\n")
      .replace(updateLine, '      const updated: any = await updateAction(id, payload)\n      if (updated && updated.__bpmError) throw new Error(updated.__bpmError)\n'
        + "      if (updated && updated.__bpmHeld) { setToastType('success'); setToastMessage(updated.__bpmHeld); return }\n")
    if (next !== src) files.set(path, next)
  }
}

/**
 * Botões (ações customizadas) ligados a fluxos BPM: o componente chama a action do servidor. Só mexe no botão quando algum botão está ligado
 * a um fluxo; sem isso, os componentes ficam idênticos aos de antes.
 */
export function patchBpmCustomActions(ast: AppAST, files: Map<string, string>) {
  patchBpmForm(ast, files)
  const ids = bpmLinkedFlowIds(ast)
  if (ids.length === 0) return
  files.set('app/actions/bpm.ts', `'use server'
// ARQUIVO GERADO pelo MetaBuilder — dispara os fluxos de automação (BPM) ligados a botões. Só os fluxos ligados a algum botão podem ser chamados.
import { runBpmCustomAction } from '@/lib/bpm/runtime'

const ALLOWED = new Set<string>(${JSON.stringify(ids)})

export async function runBpmAction(workflowIds: string[], recordId: unknown) {
  const ids = (Array.isArray(workflowIds) ? workflowIds : []).map(String).filter(id => ALLOWED.has(id))
  if (ids.length === 0) throw new Error('Automação indisponível.')
  // só o id do registro vem do navegador; o fluxo lê o registro do banco
  await runBpmCustomAction(ids, recordId === undefined || recordId === null ? {} : { id: recordId })
  return { success: true }
}
`)
  const path = 'components/ui/custom-action-button.tsx'
  let src = files.get(path)
  if (!src) return
  src = src.replace('  linkTarget?: string\n}', '  linkTarget?: string\n  linkedBpmWorkflows?: string[]\n}')
  const at = src.indexOf('    if (onClick) {\n      onClick(action, item)')
  if (at < 0 || !src.includes('linkedBpmWorkflows?: string[]')) return // forma inesperada: melhor sem o gancho do que quebrar o componente
  src = src.slice(0, at) + BUTTON_BRANCH + src.slice(at)
  const m = src.match(/^(['"]use client['"]\n)/)
  files.set(path, m ? m[1] + BUTTON_IMPORT + src.slice(m[1].length) : BUTTON_IMPORT + src)
}

/** Rotas públicas do proxy (o webhook de entrada tem o próprio segredo por fluxo, sem sessão). */
export function bpmPublicPaths(ast: AppAST): string[] {
  return ast.bpm?.hasWebhook ? ['/api/bpm/webhook'] : []
}

// ─────────────────────────────────────────────────────────────────────────────
// Ganchos nas ações de criar/editar/excluir
// ─────────────────────────────────────────────────────────────────────────────

const IMPORT_LINE = "import { bpmBefore, bpmAfter } from '@/lib/bpm/runtime'\n"

/**
 * Embrulha create/update/delete da tabela com os gatilhos do BPM: "Antes de..." roda ANTES de gravar (pode bloquear com mensagem ou mudar os
 * dados) e "Ao criar/editar/excluir" roda DEPOIS, sem atrasar nem derrubar a gravação. Só as tabelas que algum fluxo escuta ganham isto.
 */
export function applyBpmHooks(content: string, model: ModelNode, bpm: BpmExport | undefined): string {
  if (!bpm) return content
  const table = bpmTableName(model.dbTable)
  if (!bpm.hookedTables.includes(table)) return content
  const oracle = bpm.dialect === 'oracle'
  const M = model.name
  const pk = model.fields.find(f => f.isPrimary)?.dbColumn || 'id'
  const tableRef = oracle
    ? `"${model.dbTable}"`
    : model.dbTable.includes('.') ? model.dbTable.split('.').map(p => `"${p}"`).join('.') : `"${model.dbTable}"`

  let out = content
  for (const kind of ['create', 'update', 'delete']) {
    const sig = `export async function ${kind}${M}(`
    const at = out.indexOf(sig)
    if (at < 0) return content // forma inesperada da ação: não mexe (melhor sem gancho do que quebrar o app)
    out = out.slice(0, at) + `async function __bpm_${kind}${M}(` + out.slice(at + sig.length)
  }

  const fetchRow = oracle
    ? `const rows: any[] = await query('SELECT * FROM ${tableRef} WHERE "${pk}" = :1', [id]); return rows[0] || null`
    : `const res = await query('SELECT * FROM ${tableRef} WHERE "${pk}" = $1', [id]); return res.rows[0] || null`

  out += `
// ── Automações (BPM): gatilhos da tabela ${table} ──
const __bpmTable = ${JSON.stringify(table)}

async function __bpmRow(id: any): Promise<Record<string, any> | null> {
  try { ${fetchRow} } catch { return null }
}

export async function create${M}(formData: FormData | Record<string, any>) {
  // "Antes de criar": o fluxo pode bloquear ou mudar os dados. O bloqueio volta como resultado (o navegador não vê a mensagem de um erro lançado em produção)
  let b: { data: Record<string, any>; message: string | null; held: { taskId: string } | null }
  try { b = await bpmBefore(__bpmTable, 'INSERT', parsePayload(formData)) } catch (err: any) { return { __bpmError: err?.message || 'Ação bloqueada pelo fluxo.' } as any }
  if (b.held) return { __bpmHeld: b.message || 'Enviado para aprovação.', __bpmTaskId: b.held.taskId } as any // retido: nada é gravado até a aprovação (a chave da tarefa deixa o documento anexar os itens)
  const res: any = await __bpm_create${M}(b.data)
  const newId = res ? res[${JSON.stringify(pk)}] : undefined
  const full = newId != null ? await __bpmRow(newId) : null
  bpmAfter(__bpmTable, 'INSERT', full || { ...b.data, ...(res || {}) })
  return res
}

export async function update${M}(id: string, formData: FormData | Record<string, any>) {
  const parsed = parsePayload(formData)
  if (Object.keys(parsed).length === 0) return __bpm_update${M}(id, parsed)
  const before = (await __bpmRow(id)) || {}
  const merged: Record<string, any> = { ...before, ...parsed }
  // "Antes de editar": o fluxo vê o registro inteiro (o atual com as mudanças) e pode bloquear ou mudar campos
  let b: { data: Record<string, any>; message: string | null; held: { taskId: string } | null }
  try { b = await bpmBefore(__bpmTable, 'UPDATE', merged, Object.keys(before).length ? before : null) } catch (err: any) { return { __bpmError: err?.message || 'Ação bloqueada pelo fluxo.' } as any }
  if (b.held) return { __bpmHeld: b.message || 'Enviado para aprovação.', __bpmTaskId: b.held.taskId } as any // retido: nada é gravado até a aprovação
  const out: Record<string, any> = { ...parsed }
  for (const k of Object.keys(b.data)) if (b.data[k] !== merged[k] && allowedColumns.has(k)) out[k] = b.data[k]
  const res: any = await __bpm_update${M}(id, out)
  bpmAfter(__bpmTable, 'UPDATE', (await __bpmRow(id)) || b.data, Object.keys(before).length ? before : null)
  return res
}

export async function delete${M}(id: string) {
  const before = await __bpmRow(id)
  try {
    // "Antes de excluir": o fluxo pode bloquear a exclusão (ou reter: só exclui depois da aprovação)
    const b = await bpmBefore(__bpmTable, 'DELETE', before || { ${JSON.stringify(pk)}: id })
    if (b.held) return { success: false, held: true, error: b.message || 'Enviado para aprovação.' }
  } catch (err: any) {
    return { success: false, error: err?.message || 'Exclusão bloqueada pelo fluxo.' }
  }
  const res: any = await __bpm_delete${M}(id)
  if (res && res.success) bpmAfter(__bpmTable, 'DELETE', before || { ${JSON.stringify(pk)}: id })
  return res
}
`
  // o import vem logo depois do 'use server'
  const m = out.match(/^(['"]use server['"]\n)/)
  return m ? m[1] + IMPORT_LINE + out.slice(m[1].length) : IMPORT_LINE + out
}

// ─────────────────────────────────────────────────────────────────────────────
// instrumentation.ts e rota de webhook
// ─────────────────────────────────────────────────────────────────────────────

const INSTRUMENTATION = `// ARQUIVO GERADO pelo MetaBuilder — liga as automações (BPM) agendadas quando o servidor sobe.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startBpm } = await import('@/lib/bpm/runtime')
    await startBpm()
  }
}
`

const WEBHOOK_ROUTE = `// ARQUIVO GERADO pelo MetaBuilder — webhook de entrada das automações (BPM).
// O segredo do fluxo vem em "Authorization: Bearer <segredo>" ou "X-Webhook-Secret" (nunca na URL). Sem segredo configurado no fluxo, não aceita chamadas.
import { NextRequest, NextResponse } from 'next/server'
import { createHash, timingSafeEqual } from 'crypto'
import { findBpmWebhook, runBpmWebhook } from '@/lib/bpm/runtime'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BODY_BYTES = 64 * 1024
const MAX_FIELDS = 100

function secretMatches(presented: string | null, storedHash: string | null): boolean {
  if (!presented || !storedHash || !/^[0-9a-f]{64}$/i.test(storedHash)) return false
  const a = Buffer.from(createHash('sha256').update(presented).digest('hex'), 'hex')
  const b = Buffer.from(storedHash.toLowerCase(), 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

function presentedSecret(req: NextRequest): string | null {
  const auth = req.headers.get('authorization')
  const m = auth ? /^Bearer\\s+(.+)$/i.exec(auth.trim()) : null
  if (m) return m[1].trim()
  const custom = req.headers.get('x-webhook-secret')
  return custom ? custom.trim() : null
}

/** Objeto plano para {{webhook.campo}}: só chaves simples, valores primitivos e com limites. */
function toFlowData(input: unknown): Record<string, any> {
  const out: Record<string, any> = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  let count = 0
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (count >= MAX_FIELDS) break
    if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) continue
    if (value === null || typeof value === 'number' || typeof value === 'boolean') out[key] = value
    else if (typeof value === 'string') out[key] = value.slice(0, 4000)
    else out[key] = JSON.stringify(value).slice(0, 4000)
    count++
  }
  return out
}

async function handle(req: NextRequest, ctx: { params: Promise<{ workflowId: string }> }, method: 'GET' | 'POST') {
  const { workflowId } = await ctx.params
  const hook = findBpmWebhook(workflowId)
  if (!hook) return NextResponse.json({ error: 'Fluxo não encontrado.' }, { status: 404 })
  if (hook.method !== method) return NextResponse.json({ error: 'Método não permitido para este fluxo.' }, { status: 405 })
  if (!secretMatches(presentedSecret(req), hook.secretHash)) return NextResponse.json({ error: 'Segredo inválido.' }, { status: 401 })

  let data: Record<string, any> = {}
  if (method === 'GET') {
    data = toFlowData(Object.fromEntries(req.nextUrl.searchParams.entries()))
  } else {
    const text = await req.text()
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) return NextResponse.json({ error: 'Corpo grande demais.' }, { status: 413 })
    if (text.trim()) {
      try { data = toFlowData(JSON.parse(text)) } catch { return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 }) }
    }
  }

  await runBpmWebhook(workflowId, data)
  return NextResponse.json({ ok: true })
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ workflowId: string }> }) { return handle(req, ctx, 'POST') }
export async function GET(req: NextRequest, ctx: { params: Promise<{ workflowId: string }> }) { return handle(req, ctx, 'GET') }
`

// ─────────────────────────────────────────────────────────────────────────────
// lib/bpm/runtime.ts
// ─────────────────────────────────────────────────────────────────────────────

/** Tabelas de apoio das automações no banco do app (o app as cria sozinho na primeira execução, se o usuário do banco puder criar tabelas). */
export const BPM_TABLES = ['mb_bpm_runs', 'mb_bpm_locks']

/** DDL das tabelas de apoio. Fonte única: o runtime do app (ensureTables), o db/automacoes.sql e o plano do npm run db:setup usam este texto. */
export function bpmTableDdl(dialect: string, approvals = false): string[] {
  const base = bpmBaseTableDdl(dialect)
  return approvals ? [...base, ...approvalTableDdl(dialect)] : base
}

function bpmBaseTableDdl(dialect: string): string[] {
  return dialect === 'oracle'
    ? [
      'CREATE TABLE mb_bpm_runs (id NUMBER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, workflow_id VARCHAR2(100), workflow_name VARCHAR2(300), status VARCHAR2(20), trigger_source VARCHAR2(200), started_at TIMESTAMP, finished_at TIMESTAMP, duration_ms NUMBER, error_message VARCHAR2(2000), details CLOB)',
      'CREATE TABLE mb_bpm_locks (name VARCHAR2(300) PRIMARY KEY, created_at TIMESTAMP DEFAULT SYSTIMESTAMP)',
    ]
    : [
      'CREATE TABLE IF NOT EXISTS mb_bpm_runs (id bigserial PRIMARY KEY, workflow_id text, workflow_name text, status text, trigger_source text, started_at timestamptz, finished_at timestamptz, duration_ms integer, error_message text, details jsonb)',
      'CREATE TABLE IF NOT EXISTS mb_bpm_locks (name text PRIMARY KEY, created_at timestamptz DEFAULT now())',
    ]
}

/** db/automacoes.sql: o script para o DBA quando o usuário do app não pode criar tabelas. */
export function bpmSetupSql(dialect: string, approvals = false): string {
  const oracle = dialect === 'oracle'
  return [
    '-- ARQUIVO GERADO pelo MetaBuilder — tabelas de apoio das automações (fluxos) deste app.',
    '--',
    '-- mb_bpm_runs: histórico das execuções dos fluxos. mb_bpm_locks: impede que duas cópias do app disparem o mesmo agendamento.',
    '-- O app as cria SOZINHO na primeira execução, se o usuário do banco puder criar tabelas. Se não puder, o cliente (DBA) precisa',
    '-- criá-las UMA vez, de um destes jeitos. Sem elas, os fluxos AGENDADOS não disparam.',
    '--   1) Na pasta do app:  npm run db:setup           (usa a conexão do .env.local)',
    '--      Com um administrador do banco:  DB_SETUP_URL="postgres://admin:SENHA@host:5432/banco" npm run db:setup',
    '--   2) Ou execute este arquivo no banco, com um usuário que possa criar tabelas.',
    oracle ? '-- Oracle: se a tabela já existir, o erro ORA-00955 é inofensivo.' : '-- Pode ser executado mais de uma vez (não apaga nada).',
    '--',
    '-- Depois, o usuário do app precisa de SELECT, INSERT e DELETE nas duas tabelas (o app apaga execuções antigas):',
    oracle ? '--   GRANT SELECT, INSERT, DELETE ON mb_bpm_runs  TO USUARIO_DO_APP;' : '--   GRANT SELECT, INSERT, DELETE ON mb_bpm_runs  TO usuario_do_app;',
    oracle ? '--   GRANT SELECT, INSERT, DELETE ON mb_bpm_locks TO USUARIO_DO_APP;' : '--   GRANT SELECT, INSERT, DELETE ON mb_bpm_locks TO usuario_do_app;',
    ...(oracle ? [] : ['--   GRANT USAGE, SELECT ON SEQUENCE mb_bpm_runs_id_seq TO usuario_do_app;']),
    ...(approvals ? [
      '--',
      '-- Aprovações ("Aguardar aprovação"): mb_approval_tasks guarda as tarefas e mb_approval_history o histórico. Sem elas, o bloco não consegue pedir nem registrar decisões.',
      oracle ? '--   GRANT SELECT, INSERT, UPDATE, DELETE ON mb_approval_tasks   TO USUARIO_DO_APP;' : '--   GRANT SELECT, INSERT, UPDATE, DELETE ON mb_approval_tasks   TO usuario_do_app;',
      oracle ? '--   GRANT SELECT, INSERT, UPDATE, DELETE ON mb_approval_history TO USUARIO_DO_APP;' : '--   GRANT SELECT, INSERT, UPDATE, DELETE ON mb_approval_history TO usuario_do_app;',
    ] : []),
    '',
    ...bpmTableDdl(dialect, approvals).map(s => s + ';'),
    '',
  ].join('\n')
}

/**
 * Onde cada tabela com gancho grava: o módulo de ações e o sufixo das funções (createX/updateX/deleteX). "Só gravar após aprovar" grava a alteração
 * aprovada chamando a PRÓPRIA ação da tabela, então vale a mesma conversão de valores e as mesmas colunas permitidas da tela.
 */
function heldActionTargets(ast: AppAST): { table: string; file: string; model: string }[] {
  const hooked = new Set(ast.bpm?.hookedTables || [])
  const out: { table: string; file: string; model: string }[] = []
  for (const model of ast.models) {
    const table = bpmTableName(model.dbTable)
    const file = (model.name || '').toLowerCase().replace(/[^a-zA-Z0-9_]/g, '')
    if (hooked.has(table) && file && /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(model.name)) out.push({ table, file, model: model.name })
  }
  return out
}

function bpmRuntimeSource(bpm: BpmExport, approvalAuth: Record<string, any> | null, held: { table: string; file: string; model: string }[] = [], recipientsAuth: Record<string, any> | null = null, opts: { files: boolean; downloads: boolean } = { files: false, downloads: false }): string {
  // e-mail para "usuários e grupos do sistema": precisa só da tabela de usuários do app (login), com ou sem aprovações
  const authCfg = approvalAuth ?? recipientsAuth
  const hasAuth = authCfg !== null
  const oracle = bpm.dialect === 'oracle'
  const approvals = approvalAuth !== null
  const rows = oracle ? '(res || [])' : '(res.rows || [])'
  // o DDL é o de bpmTableDdl (o mesmo que vai em db/automacoes.sql); no Oracle cada comando é protegido contra "tabela já existe" (ORA-00955)
  const ddl = bpmTableDdl(bpm.dialect)
  const ensure = oracle
    ? '[\n' + ddl.map(s => '  "BEGIN EXECUTE IMMEDIATE \'' + s + '\'; EXCEPTION WHEN OTHERS THEN IF SQLCODE != -955 THEN RAISE; END IF; END;",').join('\n') + '\n]'
    : '[\n' + ddl.map(s => "  '" + s + "',").join('\n') + '\n]'
  const insertRun = oracle
    ? `await dbQuery('INSERT INTO mb_bpm_runs (workflow_id, workflow_name, status, trigger_source, started_at, finished_at, duration_ms, error_message, details) VALUES (:1, :2, :3, :4, :5, :6, :7, :8, :9)', [r.workflow_id, r.workflow_name, r.status, r.trigger_source, new Date(r.started_at), new Date(r.finished_at), r.duration_ms, r.error_message ? String(r.error_message).slice(0, 2000) : null, JSON.stringify(r.details || {})])`
    : `await dbQuery('INSERT INTO mb_bpm_runs (workflow_id, workflow_name, status, trigger_source, started_at, finished_at, duration_ms, error_message, details) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)', [r.workflow_id, r.workflow_name, r.status, r.trigger_source, r.started_at, r.finished_at, r.duration_ms, r.error_message || null, JSON.stringify(r.details || {})])`
  const acquire = oracle
    ? `try { await dbQuery('INSERT INTO mb_bpm_locks (name) VALUES (:1)', [name]); return true } catch { return false }`
    : `const rows = await dbQuery('INSERT INTO mb_bpm_locks (name) VALUES ($1) ON CONFLICT (name) DO NOTHING RETURNING name', [name]); return rows.length > 0`
  const cleanup = oracle
    ? `await dbQuery("DELETE FROM mb_bpm_runs WHERE started_at < SYSTIMESTAMP - NUMTODSINTERVAL(:1, 'DAY')", [days])
    await dbQuery("DELETE FROM mb_bpm_locks WHERE created_at < SYSTIMESTAMP - NUMTODSINTERVAL(1, 'DAY')", [])`
    : `await dbQuery('DELETE FROM mb_bpm_runs WHERE started_at < now() - make_interval(days => $1)', [days])
    await dbQuery("DELETE FROM mb_bpm_locks WHERE created_at < now() - interval '1 day'", [])`

  return `// ARQUIVO GERADO pelo MetaBuilder — automações (BPM) do app: liga o núcleo (lib/bpm/core.js, o mesmo do Agente CLI) ao banco do app,
// ao SMTP do cliente (.env), ao agendador e ao registro de execuções (tabela mb_bpm_runs, criada sozinha na primeira execução).
// Os fluxos são um RETRATO (lib/bpm/workflows.json): o app só muda quando o projeto é exportado/sincronizado de novo.
import * as nodemailer from 'nodemailer'
import * as cron from 'node-cron'
import { query, afterCommit } from '@/app/actions/db'
import { BpmCore } from './core'
import { wrapEmailInTemplate } from './emailTemplates'
import data from './workflows.json'
${approvals ? "import { randomUUID } from 'crypto'\nimport { getSessionUser } from '@/lib/session-server'\nimport type { BpmActor } from './core'\n" : ''}${hasAuth ? "import { resolveSystemRecipientEmails, resolveSystemRecipientIds, listSystemUsers } from './recipients'\n" : ''}
${opts.files ? "import { buildAttachment } from './attachments'\n" : ''}${opts.downloads ? "import { saveExport } from '@/lib/export-store'\n" : ''}const g = globalThis as any
const WORKFLOWS: any[] = (data as any).workflows || []
const MODELS: Record<string, string> = (data as any).models || {}
const KNOWN_TABLES = new Set(Object.values(MODELS))
${hasAuth ? 'const APPROVAL_AUTH: Record<string, any> = ' + JSON.stringify(authCfg) + '\n' : ''}${approvals ? `
// "Só gravar após aprovar": a alteração aprovada é gravada pela própria ação da tabela (carregada na hora, sem pedir aprovação de novo)
const HELD_ACTIONS: Record<string, { load: () => Promise<any>; model: string }> = {
${held.map(h => '  ' + JSON.stringify(h.table) + ': { load: () => import(' + JSON.stringify('@/app/actions/' + h.file) + '), model: ' + JSON.stringify(h.model) + ' },').join('\n')}
}

async function applyHeld(w: { action: 'create' | 'update' | 'delete'; table: string; pk: string | null; proposal: Record<string, any>; ops?: any[]; opsKind?: string }) {
  // pedido retido COM os itens: grava o documento inteiro (mestre + itens + subitens) numa transação, como foi enviado; nenhum "Antes de..." roda (o aprovador decidiu sobre o conjunto)
  if (w.opsKind === 'document' && Array.isArray(w.ops) && w.ops.length) {
    const { saveDocument } = await import('@/app/actions/document')
    const doc: any = await getBpm().runSkipBefore(() => saveDocument({ ops: w.ops as any }))
    if (!doc || doc.ok !== true) throw new Error(String((doc && doc.error) || 'Não foi possível gravar o documento aprovado.'))
    if (doc.held) throw new Error(String(doc.held))
    return { results: [] as any[] } // as próprias ações disparam "Ao criar/editar"
  }
  const target = HELD_ACTIONS[w.table]
  if (!target) throw new Error('A tabela ' + w.table + ' não tem ações de gravação neste app.')
  const mod: any = await target.load()
  const fn = mod[w.action + target.model]
  if (typeof fn !== 'function') throw new Error('A ação de gravar da tabela ' + w.table + ' não existe neste app.')
  const res: any = await getBpm().runUnheld(() => (w.action === 'create' ? fn(w.proposal) : w.action === 'update' ? fn(w.pk, w.proposal) : fn(w.pk)))
  if (res && (res.__bpmError || res.__bpmHeld || res.error)) throw new Error(String(res.__bpmError || res.error || res.__bpmHeld))
  return { results: [] as any[] } // a própria ação dispara "Ao criar/editar/excluir"
}
` : ''}
async function dbQuery(sql: string, params: any[] = []): Promise<any[]> {
  const res: any = await query(sql, params)
  return ${rows}
}

// ── tabelas de apoio (criadas sozinhas) ──
function ensureTables(): Promise<void> {
  if (!g.__mbBpmTables) {
    g.__mbBpmTables = (async () => {
      // Já existem (npm run db:setup, db/automacoes.sql ou o DBA)? Então não tenta criar: o PostgreSQL exige permissão de CRIAR no schema
      // até para "CREATE TABLE IF NOT EXISTS" numa tabela que já existe, e o usuário do app costuma não ter essa permissão.
      try {
        await dbQuery('SELECT 1 FROM mb_bpm_runs WHERE 1 = 0', [])
        await dbQuery('SELECT 1 FROM mb_bpm_locks WHERE 1 = 0', [])
        return
      } catch { /* falta alguma tabela (ou sem acesso): tenta criar */ }
      try {
        for (const sql of ${ensure}) await dbQuery(sql, [])
      } catch (e: any) {
        throw new Error('Não foi possível criar as tabelas das automações (mb_bpm_runs e mb_bpm_locks): ' + (e?.message || e) + '. Crie-as uma vez: na pasta do app rode "npm run db:setup" (com um administrador do banco: DB_SETUP_URL) ou execute o arquivo db/automacoes.sql no banco. Sem elas, os fluxos agendados não disparam.')
      }
    })().catch((e: any) => { g.__mbBpmTables = null; throw e })
  }
  return g.__mbBpmTables
}

// ── e-mail (SMTP do cliente, no .env) ──
async function sendMail(msg: { to: string; subject: string; body: string; template: string; attachments?: { format: string; filename: string; dataset: any }[] }) {
  const host = process.env.SMTP_HOST
  if (!host) throw new Error('SMTP não configurado: defina SMTP_HOST, SMTP_PORT, SMTP_USER e SMTP_PASSWORD no .env.')
  if (!g.__mbBpmMailer) {
    const port = Number(process.env.SMTP_PORT || 587)
    g.__mbBpmMailer = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD || '' } : undefined,
    })
  }
  await g.__mbBpmMailer.sendMail({
    from: process.env.BPM_MAIL_FROM || process.env.SMTP_USER,
    to: msg.to,
    subject: msg.subject,
    html: wrapEmailInTemplate(msg.template, msg.body),
${opts.files ? "    // anexos do resultado de uma consulta (xlsx, csv, pdf, json ou ofx)\n    attachments: (msg.attachments || []).map(a => { const f = buildAttachment(a); return { filename: f.filename, content: Buffer.from(f.content, 'base64'), contentType: f.contentType } }),\n" : ''}  })
}

// ── agendador: só liga em startBpm() e só uma instância executa cada disparo (trava na tabela mb_bpm_locks) ──
async function acquireLock(name: string): Promise<boolean> {
  try {
    await ensureTables()
    ${acquire}
  } catch (e: any) {
    console.error('[BPM] Não foi possível obter a trava do agendamento:', e?.message)
    return false
  }
}

const scheduler = {
  schedule(expr: string, fn: () => any) {
    if (!g.__mbBpmSchedulerOn || process.env.BPM_SCHEDULER === 'off') return { stop() {} }
    const seq = g.__mbBpmSchedSeq = (g.__mbBpmSchedSeq || 0) + 1
    const task = cron.schedule(expr, async () => {
      const key = 'sched#' + seq + ':' + expr + ':' + new Date().toISOString().slice(0, 16)
      if (await acquireLock(key)) await fn()
    }, { timezone: process.env.BPM_TIMEZONE || 'America/Sao_Paulo' })
    return { stop: () => task.stop() }
  },
}

// ── núcleo ──
export function getBpm(): BpmCore {
  if (!g.__mbBpm) {
    g.__mbBpm = new BpmCore({
      db: { dialect: ${JSON.stringify(bpm.dialect)}, query: dbQuery },
      models: { tableOf: async (id: string) => MODELS[id] || null, isKnownTable: async (name: string) => KNOWN_TABLES.has(name) },
      http: {
        async request(cfg: any) {
          const ctrl = new AbortController()
          const timer = setTimeout(() => ctrl.abort(), cfg.timeout || 10000)
          try {
            const hasBody = cfg.data !== undefined && cfg.data !== null
            const headers: Record<string, string> = { ...(cfg.headers || {}) }
            if (hasBody && typeof cfg.data !== 'string' && !Object.keys(headers).some(h => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json'
            const res = await fetch(cfg.url, { method: cfg.method, headers, body: hasBody ? (typeof cfg.data === 'string' ? cfg.data : JSON.stringify(cfg.data)) : undefined, signal: ctrl.signal, redirect: 'follow' })
            if (!res.ok) { const e: any = new Error('HTTP ' + res.status); e.status = res.status; throw e }
            return { status: res.status, statusText: res.statusText }
          } finally {
            clearTimeout(timer)
          }
        },
      },
      mail: { send: sendMail, fallbackTo: () => process.env.BPM_MAIL_FALLBACK || process.env.SMTP_USER || '' },
${approvals ? `      // "Aguardar aprovação": as tarefas moram no banco do app; perfis e pessoas vêm das tabelas de usuários e grupos do app
      features: { approvals: true },
      ids: { next: () => randomUUID() },
      writer: { apply: applyHeld },
` : ''}${hasAuth ? `      recipients: {
        listUsers: () => listSystemUsers({ config: { auth: APPROVAL_AUTH }, query: dbQuery, dialect: ${JSON.stringify(bpm.dialect)}, log: { warn: (m: string) => console.warn(m) } }),
        resolveSystem: (d: any) => resolveSystemRecipientEmails({ data: d, config: { auth: APPROVAL_AUTH }, query: dbQuery, dialect: ${JSON.stringify(bpm.dialect)}, log: { warn: (m: string) => console.warn(m) } }),
${opts.downloads
  ? "        // quem recebe o arquivo do Download: na Central do app o dono é o e-mail do usuário\n        resolveIds: async (d: any) => String((await resolveSystemRecipientEmails({ data: d, config: { auth: APPROVAL_AUTH }, query: dbQuery, dialect: " + JSON.stringify(bpm.dialect) + ", log: { warn: (m: string) => console.warn(m) } })) || '').split(',').map(x => x.trim()).filter(Boolean),"
  : "        resolveIds: (d: any) => resolveSystemRecipientIds({ data: d, config: { auth: APPROVAL_AUTH }, query: dbQuery, dialect: " + JSON.stringify(bpm.dialect) + ", log: { warn: (m: string) => console.warn(m) } }),"}
      },
` : ''}${opts.downloads ? `      // ação "Download": cada destinatário recebe uma cópia na Central de Downloads (pasta EXPORT_DIR, a mesma das exportações das telas)
      downloads: {
        requireUuid: false,
        async deliver({ dataset, format, fileName, recipientIds, title }: any) {
          const built = buildAttachment({ format, filename: fileName, dataset })
          const body = Buffer.from(built.content, 'base64')
          if (body.length > 20 * 1024 * 1024) throw new Error('o arquivo passa de 20 MB: reduza o limite da consulta')
          const base = String(fileName).replace(/\\.[^.]+$/, '')
          let delivered = 0
          for (const owner of recipientIds) {
            const rec = saveExport(body, { ext: format, screen: base, screenTitle: title, recordCount: Array.isArray(dataset && dataset.rows) ? dataset.rows.length : 0, owner: String(owner) })
            if (!rec) throw new Error('não foi possível gravar na pasta de exportações (EXPORT_DIR)')
            delivered++
          }
          return { delivered }
        },
      },
` : ''}      scheduler,
      runs: {
        async report(r: any) {
          await ensureTables()
          ${insertRun}
          if (r.status !== 'success' && process.env.BPM_ERROR_EMAIL) {
            sendMail({ to: process.env.BPM_ERROR_EMAIL, subject: 'Falha na automação: ' + r.workflow_name, body: 'O fluxo "' + r.workflow_name + '" terminou com status ' + r.status + '.<br/>' + String(r.error_message || ''), template: 'alert' })
              .catch((e: any) => console.error('[BPM] Não foi possível enviar o aviso de falha:', e?.message))
          }
        },
      },
      log: {
        info: (m: string) => console.log(m),
        ok: (m: string) => console.log(m),
        warn: (m: string) => console.warn(m),
        error: (m: string) => console.error(m),
      },
      // modo mínimo: os dados dos registros (dados pessoais) não vão para o log; BPM_VERBOSE=1 liga o modo detalhado
      verbose: process.env.BPM_VERBOSE === '1',
    })
    g.__mbBpm.setWorkflows(WORKFLOWS)
  }
  return g.__mbBpm as BpmCore
}

/** "Antes de..." roda antes de gravar: se o fluxo bloqueia, lança erro com a mensagem dele; senão devolve os dados (possivelmente mudados pelo fluxo). */
export async function bpmBefore(table: string, type: 'INSERT' | 'UPDATE' | 'DELETE', row: Record<string, any>, oldRow: Record<string, any> | null = null): Promise<{ data: Record<string, any>; message: string | null; held: { taskId: string } | null }> {
${approvals
  ? `  // quem pediu (a sessão) entra na tarefa de aprovação: sem isso ninguém poderia cancelar o pedido
  const actor = await approvalActor().catch(() => null)
  const r = await getBpm().processSyncEvent(table, 'BEFORE_' + type, row, oldRow, actor)`
  : "  const r = await getBpm().processSyncEvent(table, 'BEFORE_' + type, row, oldRow)"}
  if (!r.success) throw new Error(r.error || 'Ação bloqueada pelo fluxo.')
  // retido ("só gravar após aprovar"): a alteração ficou na tarefa; quem chamou NÃO grava
  return { data: r.data, message: r.message, held: r.held || null }
}

/** "Ao criar/editar/excluir": depois de gravar, sem atrasar nem derrubar a gravação. */
export function bpmAfter(table: string, type: 'INSERT' | 'UPDATE' | 'DELETE', row: Record<string, any>, oldRow: Record<string, any> | null = null): void {
${approvals
  ? `  // quem agiu (a sessão) é lido já, na própria requisição; o fluxo roda depois, sem atrasar a gravação
  const actor = approvalActor().catch(() => null)
  // dentro do documento (mestre + itens numa transação) o fluxo só dispara depois do commit; se desfizer, não dispara
  afterCommit(() => { actor.then(a => getBpm().processEvent(table, type, row, oldRow, a)).catch((e: any) => console.error('[BPM] Erro ao processar ' + type + ':', e?.message)) })`
  : "  // dentro do documento (mestre + itens numa transação) o fluxo só dispara depois do commit; se desfizer, não dispara\n  afterCommit(() => { getBpm().processEvent(table, type, row, oldRow).catch((e: any) => console.error('[BPM] Erro ao processar ' + type + ':', e?.message)) })"}
}${approvals ? `

/** O documento (mestre + itens) ficou retido: guarda as operações inteiras na tarefa, para a aprovação gravar o conjunto. */
export async function bpmAttachHeldOps(taskId: string, ops: any[]): Promise<void> {
  await getBpm().attachHeldOps(taskId, ops)
}

/** Estamos gravando um documento já aprovado? (nenhum "Antes de..." roda e o pai deixou de estar travado) */
export function bpmApplyingApproved(): boolean { return getBpm().isApplyingApproved() }

/**
 * Itens de um pedido que aguarda aprovação (com a trava ligada) não são gravados. "link" vem do gerador (tabela, chave e as colunas que ligam ao pai);
 * o pai é lido do que o documento traz ou, na edição de um item existente, do próprio item no banco. Devolve a mensagem de bloqueio ou null.
 */
export async function bpmParentLock(link: { table: string; pk: string; links: { fk: string; parent: string }[] }, data: Record<string, any>, id: any): Promise<string | null> {
  for (const l of link.links) {
    let parentId: any = data[l.fk]
    if ((parentId === undefined || parentId === null || parentId === '') && id !== undefined && id !== null && !(typeof id === 'string' && id.startsWith('__mbref__'))) {
      const rows = await dbQuery('SELECT "' + l.fk + '" AS "fk" FROM "' + link.table + '" WHERE "' + link.pk + '" = ' + ${JSON.stringify(oracle ? ':1' : '$1')}, [id])
      const r = rows[0]
      const k = r ? Object.keys(r).find(x => x.toLowerCase() === 'fk') : undefined
      parentId = k ? r[k] : undefined
    }
    if (typeof parentId === 'string' && parentId.startsWith('__mbref__')) continue // o pai nasce neste mesmo documento
    const msg = await getBpm().parentLockMessage(l.parent, parentId)
    if (msg) return msg
  }
  return null
}

/** Quem está logado no app: a sessão assinada (mb_session) e, na tabela de usuários, o id que as aprovações usam. Nunca vem do navegador. */
export async function approvalActor(): Promise<BpmActor | null> {
  const u = await getSessionUser()
  if (!u || !u.email) return null
  let id = String(u.email)
  const table = APPROVAL_AUTH.db_table_name
  if (table) {
    try {
      const rows = await dbQuery('SELECT * FROM "' + table + '" WHERE "' + (APPROVAL_AUTH.db_email_column || 'email') + '" = ' + ${JSON.stringify(oracle ? ':1' : '$1')} + ' ' + ${JSON.stringify(oracle ? 'FETCH FIRST 1 ROWS ONLY' : 'LIMIT 1')}, [u.email])
      const pk = String(APPROVAL_AUTH.users_pk_column || 'id').toLowerCase()
      const row = rows[0]
      const key = row ? Object.keys(row).find(k => k.toLowerCase() === pk) : undefined
      if (row && key && row[key] !== null && row[key] !== undefined) id = String(row[key])
    } catch { /* sem a tabela de usuários: vale o e-mail */ }
  }
  return { id, email: u.email, name: u.name || undefined, roles: (u.acc && u.acc.gr) || [] }
}` : ''}

/** O gatilho de webhook de entrada do fluxo (segredo guardado só como hash SHA-256). */
export function findBpmWebhook(workflowId: string): { secretHash: string | null; method: 'GET' | 'POST' } | null {
  const flow = WORKFLOWS.find(w => w.id === workflowId)
  for (const node of flow?.flow_data?.nodes || []) {
    if (node?.type !== 'trigger') continue
    const raw = node.data?.triggerType
    const types: string[] = (Array.isArray(raw) ? raw : raw ? [raw] : []).map((t: any) => String(t).toLowerCase())
    if (!types.includes('webhook')) continue
    return {
      secretHash: typeof node.data?.triggerWebhookSecretHash === 'string' ? node.data.triggerWebhookSecretHash : null,
      method: String(node.data?.triggerWebhookMethod || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST',
    }
  }
  return null
}

/** Botão ligado a fluxos: cada fluxo roda com a tabela do próprio gatilho (é dela que vêm as variáveis {{tabela.campo}}). */
export async function runBpmCustomAction(workflowIds: string[], row: Record<string, any>): Promise<void> {
  for (const id of workflowIds) {
    const flow = WORKFLOWS.find(w => w.id === id)
    const trigger = (flow?.flow_data?.nodes || []).find((n: any) => n?.type === 'trigger')
    const table = trigger ? MODELS[trigger.data?.triggerModelId] : undefined
${approvals ? "    await getBpm().processCustomAction([id], table || '', row, await approvalActor().catch(() => null))" : "    await getBpm().processCustomAction([id], table || '', row)"}
  }
}

export async function runBpmWebhook(workflowId: string, payload: Record<string, any>): Promise<void> {
  await getBpm().processWebhook(workflowId, payload)
}

/** Liga os agendamentos (chamado pelo instrumentation.ts quando o servidor sobe) e a limpeza diária do histórico. */
export async function startBpm(): Promise<void> {
  if (g.__mbBpmStarted) return
  g.__mbBpmStarted = true
  const bpm = getBpm()
  if (process.env.BPM_SCHEDULER !== 'off') {
    g.__mbBpmSchedulerOn = true
    g.__mbBpmSchedSeq = 0
    bpm.setWorkflows(WORKFLOWS)
  }
  const days = Math.max(1, Number(process.env.BPM_RUNS_RETENTION_DAYS || 30))
  const cleanup = async () => {
    try {
      await ensureTables()
      ${cleanup}
    } catch (e: any) {
      console.error('[BPM] Limpeza do histórico falhou:', e?.message)
    }
  }
  setTimeout(cleanup, 30_000).unref?.()
  setInterval(cleanup, 24 * 60 * 60 * 1000).unref?.()
}
`
}

/** Modelos de e-mail do app exportado: o nome do app no lugar do nome da ferramenta (quem recebe é o cliente do cliente). */
export function debrandEmails(content: string, appName: string): string {
  return content
    .split('MetaBuilder PRO Enterprise Solutions').join(appName)
    .split('Sistema de Gestão MetaBuilder PRO').join(appName)
    .split('MetaBuilder PRO').join(appName)
}
