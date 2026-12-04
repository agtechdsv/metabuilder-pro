import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import scenariosFile from '../conformance/approvals.json'

/**
 * Conformidade do bloco "Aguardar aprovação": os MESMOS cenários (src/lib/bpm/conformance/approvals.json) rodam no motor JavaScript (aqui) e no motor
 * Java (BpmApprovalRunner.java, no JDK). Cada cenário é uma sequência de passos (evento, lista, decisão, cancelamento, histórico, lembrete) sobre um
 * banco de mentira que entende só o SQL das aprovações.
 */
const require = createRequire(import.meta.url)
const { BpmCore } = require('../../../../cli/bpmCore.js') as { BpmCore: new (ports: any) => any }

type Step = any

function fakeDb(initialTables: Record<string, any[]> = {}, created0 = false) {
  const tables: Record<string, any[]> = JSON.parse(JSON.stringify(initialTables))
  const tasks: any[] = []
  const history: any[] = []
  const queries: { sql: string; params: any[] }[] = []
  let created = created0
  const insert = (sql: string, params: any[], into: any[]) => {
    const cols = /\(([^)]+)\) VALUES/.exec(sql)![1].split(',').map(s => s.trim())
    const row: any = {}
    cols.forEach((c, i) => { row[c] = params[i] })
    into.push(row)
  }
  const marker = /[:$](\d+)/
  async function query(sql: string, params: any[] = []) {
    queries.push({ sql, params })
    if (/^CREATE /.test(sql)) { created = true; return [] }
    if (/^SELECT 1 FROM mb_approval_/.test(sql)) {
      if (!created) { const e: any = new Error('relation "mb_approval_tasks" does not exist'); e.code = '42P01'; throw e }
      return []
    }
    if (/^INSERT INTO mb_approval_tasks/.test(sql)) { insert(sql, params, tasks); return [] }
    if (/^INSERT INTO mb_approval_history/.test(sql)) { insert(sql, params, history); return [] }
    if (/^SELECT decided_by, decided_at FROM mb_approval_tasks/.test(sql)) return tasks.filter(t => t.id === params[0]).map(t => ({ decided_by: t.decided_by, decided_at: t.decided_at }))
    if (/^SELECT reminded_at, reminder_count FROM mb_approval_tasks/.test(sql)) return tasks.filter(t => t.id === params[0]).map(t => ({ reminded_at: t.reminded_at, reminder_count: t.reminder_count }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE id =/.test(sql)) return tasks.filter(t => t.id === params[0]).map(t => ({ ...t }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE status = 'pending' AND table_name =/.test(sql)) return tasks.filter(t => t.status === 'pending' && t.table_name === params[0]).map(t => ({ ...t }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE status = 'pending' AND due_at IS NOT NULL/.test(sql)) return tasks.filter(t => t.status === 'pending' && t.due_at && t.due_at <= params[0]).map(t => ({ ...t }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE status <> 'pending'/.test(sql)) return tasks.filter(t => t.status !== 'pending').map(t => ({ ...t }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE status = 'pending'/.test(sql)) return tasks.filter(t => t.status === 'pending').map(t => ({ ...t }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE requested_by =/.test(sql)) return tasks.filter(t => t.requested_by === params[0]).map(t => ({ ...t }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE decided_by =/.test(sql)) return tasks.filter(t => t.decided_by === params[0]).map(t => ({ ...t }))
    if (/^SELECT event, actor_name/.test(sql)) return history.filter(h => h.table_name === params[0] && h.record_pk === params[1]).map(h => ({ ...h }))
    if (/^UPDATE mb_approval_history SET record_pk =/.test(sql)) { for (const h of history) if (h.task_id === params[1]) h.record_pk = params[0]; return [] }
    if (/^UPDATE mb_approval_tasks SET/.test(sql)) {
      const id = params[Number(/WHERE id = [:$](\d+)/.exec(sql)![1]) - 1]
      const t = tasks.find(x => x.id === id)
      if (!t) return []
      if (/AND status = 'pending'/.test(sql) && t.status !== 'pending') return []
      const dueGuard = /AND due_at = [:$](\d+)/.exec(sql)
      if (dueGuard && t.due_at !== params[Number(dueGuard[1]) - 1]) return [] // outra instância já lembrou
      const remGuard = /AND reminded_at = [:$](\d+)/.exec(sql)
      if (remGuard && t.reminded_at !== params[Number(remGuard[1]) - 1]) return []
      const set = /SET (.+?) WHERE/.exec(sql)![1]
      for (const m of set.matchAll(/(\w+) = ([:$]\d+|'[^']*')/g)) t[m[1]] = m[2].startsWith('$') || m[2].startsWith(':') ? params[Number(m[2].slice(1)) - 1] : m[2].slice(1, -1)
      return []
    }
    // o registro da tabela do cenário (lido pelo motor) e o UPDATE do campo de estado
    const rec = /^SELECT \* FROM "(\w+)" WHERE (?:"id"|id) = [:$]1/.exec(sql)
    if (rec) return (tables[rec[1]] || []).filter(r => String(r.id) === String(params[0])).map(r => ({ ...r }))
    const upd = /^UPDATE "(\w+)" SET "(\w+)" = [:$]1 WHERE (?:"id"|id) = [:$]2$/.exec(sql)
    if (upd) { for (const r of tables[upd[1]] || []) if (String(r.id) === String(params[1])) r[upd[2]] = params[0]; return [] }
    void marker
    return []
  }
  return { tasks, history, queries, query, tables }
}

const isApprovalSql = (sql: string) => /mb_approval_|mb_bpm_/.test(sql)

/** O que está em `want` tem de estar em `got` (objetos campo a campo; texto JSON do banco é lido antes). */
function subset(want: any, got: any, path = ''): string | null {
  if (want !== null && typeof want === 'object' && !Array.isArray(want)) {
    let g = got
    if (typeof g === 'string') { try { g = JSON.parse(g) } catch { /* texto */ } }
    if (g === null || typeof g !== 'object') return `${path}: esperava objeto e veio ${JSON.stringify(got)}`
    for (const [k, v] of Object.entries(want)) { const r = subset(v, g[k], `${path}.${k}`); if (r) return r }
    return null
  }
  if (Array.isArray(want)) {
    if (!Array.isArray(got) || got.length !== want.length) return `${path}: esperava ${JSON.stringify(want)} e veio ${JSON.stringify(got)}`
    for (let i = 0; i < want.length; i++) { const r = subset(want[i], got[i], `${path}[${i}]`); if (r) return r }
    return null
  }
  return String(want) === String(got) ? null : `${path}: esperava ${JSON.stringify(want)} e veio ${JSON.stringify(got)}`
}

/** Mesma regra do Java: objeto esperado dentro de um campo de texto JSON vale por igualdade exata (o snapshot não pode ter coluna a mais). */
function exactJson(want: any, got: any): boolean {
  let g = got
  if (typeof g === 'string') { try { g = JSON.parse(g) } catch { return false } }
  return JSON.stringify(sortKeys(want)) === JSON.stringify(sortKeys(g))
}
function sortKeys(v: any): any {
  if (Array.isArray(v)) return v.map(sortKeys)
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])]))
  return v
}

/**
 * A porta `writer` (gravar DEPOIS da aprovação) de mentira: registra o pedido em `writes` e mexe nas linhas do cenário (criar acrescenta, editar
 * mistura, excluir remove). `sc.writer` = { needsOps?: modo Agente, fail?: a gravação falha }.
 */
function fakeWriter(sc: any, db: ReturnType<typeof fakeDb>, writes: any[]) {
  if (!sc.writer) return undefined
  const plain = (o: any) => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => !k.startsWith('_') && (v === null || typeof v !== 'object')))
  return {
    needsOps: !!sc.writer.needsOps,
    async apply(w: any) {
      if (sc.writer.fail) throw new Error('falha do banco')
      writes.push({ action: w.action, table: w.table, pk: w.pk, proposal: w.proposal, ops: w.ops, opsKind: w.opsKind })
      const rows = (db.tables[w.table] = db.tables[w.table] || [])
      if (w.action === 'create') {
        const row = { id: 100 + rows.length, ...plain(w.proposal) }
        rows.push(row)
        return { results: [{ action: 'insert', table: w.table, row: { ...row } }] }
      }
      const at = rows.findIndex((r: any) => String(r.id) === String(w.pk))
      if (at < 0) throw new Error('registro não encontrado')
      const oldRow = { ...rows[at] }
      if (w.action === 'delete') { rows.splice(at, 1); return { results: [{ action: 'delete', table: w.table, row: oldRow, oldRow }] } }
      Object.assign(rows[at], plain(w.proposal))
      return { results: [{ action: 'update', table: w.table, row: { ...rows[at] }, oldRow }] }
    },
  }
}

async function runScenario(sc: any) {
  const db = fakeDb(sc.tables || {})
  const writes: any[] = []
  const mails: any[] = []
  const runs: any[] = []
  const models = scenariosFile.models as Record<string, string>
  const actors = scenariosFile.actors as Record<string, any>
  const core = new BpmCore({
    db: { dialect: sc.dialect, query: db.query },
    models: { tableOf: async (id: string) => models[id] || null, isKnownTable: async (n: string) => Object.values(models).includes(n) },
    mail: { async send(m: any) { mails.push(m) } },
    recipients: { async resolveSystem() { return scenariosFile.recipients }, async listUsers() { return (scenariosFile as any).users }, async resolveIds(d: any) { const gm = (scenariosFile as any).groupMembers || {}; const out: string[] = []; for (const [g, sel] of Object.entries<any>((d && d.emailGroupsUsers) || {})) { if (Array.isArray(sel)) out.push(...sel.map(String)); else if (sel === 'all') out.push(...(gm[g] || [])) } return out } },
    scheduler: undefined,
    runs: { async report(r: any) { runs.push(r) } },
    verbose: false,
    features: { approvals: true },
    writer: fakeWriter(sc, db, writes),
  })
  core.setWorkflows([{ id: 'f1', name: 'Fluxo', flow_data: (scenariosFile.flows as any)[sc.flow] }, ...((sc.flowsExtra || []) as string[]).map((n, i) => ({ id: 'f' + (i + 2), name: 'Fluxo ' + (i + 2), flow_data: (scenariosFile.flows as any)[n] }))])

  const failures: string[] = []
  for (const [i, step] of (sc.steps as Step[]).entries()) {
    const label = `passo ${i + 1} (${step.op})`
    const mailsBefore = mails.length
    const queriesBefore = db.queries.length
    let result: any = null
    let error: string | null = null
    try {
      const actor = step.actor ? actors[step.actor] : null
      if (step.op === 'event') result = await core.processEvent(step.table, step.type, step.row, null, actor)
      else if (step.op === 'list') result = await core.approvalOp('approval_list', { view: step.view, countOnly: step.countOnly || undefined, taskId: step.taskId !== undefined ? db.tasks[step.taskId]?.id : undefined }, actor)
      else if (step.op === 'overview') result = await core.approvalOp('approval_overview', { countOnly: step.countOnly || undefined }, actor)
      else if (step.op === 'decide') result = await core.approvalOp('approval_decide', { taskId: db.tasks[step.task]?.id, decision: step.decision, comment: step.comment, confirmConflict: step.confirm || undefined }, actor)
      else if (step.op === 'cancel') result = await core.approvalOp('approval_cancel', { taskId: db.tasks[step.task]?.id }, actor)
      else if (step.op === 'history') result = await core.approvalOp('approval_history', { table: step.table, pk: step.pk }, null)
      else if (step.op === 'sync') {
        const run = () => core.processSyncEvent(step.table, step.type, step.row, step.oldRow || null, actor)
        result = await (step.unheld ? core.runUnheld(run) : step.skipBefore ? core.runSkipBefore(run) : run()) // unheld/skipBefore: gravação já aprovada (app exportado)
      }
      else if (step.op === 'delegate') result = await core.approvalOp('approval_delegate', { taskId: db.tasks[step.task]?.id, to: step.to, comment: step.comment }, actor)
      else if (step.op === 'metrics') result = await core.approvalOp('approval_overview', { metrics: true }, actor)
      else if (step.op === 'users') result = await core.approvalOp('approval_users', {}, actor)
      else if (step.op === 'attach') result = { ok: await core.attachHeldOps(db.tasks[step.task]?.id, step.ops) }
      else if (step.op === 'parentLock') result = { message: await core.parentLockMessage(step.table, step.pk) }
      else if (step.op === 'intercept') result = await core.interceptWrite({ table: step.table, action: step.action, pk: step.pk, data: step.data }, actor)
      else if (step.op === 'write') await core.assertWriteAllowed(step.table, step.data || {}, step.id)
      else if (step.op === 'locks') result = await core.approvalOp('approval_locks', { table: step.table, pk: step.pk }, actor)
      else if (step.op === 'setRow') { for (const r of db.tables[step.table] || []) if (String(r.id) === String(step.id)) Object.assign(r, step.set) }
      else if (step.op === 'setTask') { const t = db.tasks[step.task]; if (t) t.ctx = JSON.stringify({ ...JSON.parse(t.ctx || '{}'), ...step.ctx }) }
      else if (step.op === 'deadlineCalc') result = { deadlineAt: core.approvalDeadlineAt(step.data || {}, new Date(step.now)) }
      else if (step.op === 'sweep') result = { sent: await core.sweepApprovalReminders(new Date(Date.now() + step.nowPlusHours * 3600 * 1000)) }
    } catch (e: any) {
      error = e.message
    }
    const ex = step.expect || {}
    const fail = (m: string) => failures.push(`${label}: ${m}`)
    if (ex.error !== undefined) { if (error !== ex.error) fail(`erro esperado "${ex.error}" e veio "${error}"`) }
    else if (error) fail(`erro inesperado: ${error}`)
    if (ex.result === null) { if (result !== null) fail(`resultado esperado vazio e veio ${JSON.stringify(result)}`) }
    else if (ex.result) { const r = subset(ex.result, result, 'result'); if (r) fail(r) }
    if (ex.sync) { const r = subset(ex.sync, result, 'sync'); if (r) fail(r) }
    if (ex.writes) { const r = subset(ex.writes, writes, 'writes'); if (r) fail(r) }
    if (ex.tableRows) for (const [t, rows] of Object.entries<any[]>(ex.tableRows)) { const r = subset(rows, db.tables[t], 'tableRows.' + t); if (r) fail(r) }
    if (ex.sent !== undefined && result?.sent !== ex.sent) fail(`lembretes enviados ${result?.sent} em vez de ${ex.sent}`)
    if (ex.count !== undefined && result?.count !== ex.count) fail(`contagem ${result?.count} em vez de ${ex.count}`)
    if (ex.titles) {
      const got = (result?.tasks || []).map((t: any) => t.title)
      if (JSON.stringify(got) !== JSON.stringify(ex.titles)) fail(`títulos ${JSON.stringify(got)} em vez de ${JSON.stringify(ex.titles)}`)
    }
    if (ex.tasks) {
      if (db.tasks.length !== ex.tasks.length) fail(`${db.tasks.length} tarefa(s) em vez de ${ex.tasks.length}`)
      else ex.tasks.forEach((want: any, ti: number) => {
        for (const [k, v] of Object.entries(want)) {
          const got = db.tasks[ti][k]
          if (k === 'ctx') { const r = subset(v, got, 'ctx'); if (r) fail(`tarefa ${ti} ${r}`) }
          else if (v !== null && typeof v === 'object') { if (!exactJson(v, got)) fail(`tarefa ${ti} ${k}: ${JSON.stringify(got)} em vez de ${JSON.stringify(v)}`) }
          else if (String(v) !== String(got)) fail(`tarefa ${ti} ${k}: ${JSON.stringify(got)} em vez de ${JSON.stringify(v)}`)
        }
      })
    }
    if (ex.events) {
      const got = db.history.map(h => h.event)
      if (JSON.stringify(got) !== JSON.stringify(ex.events)) fail(`histórico ${JSON.stringify(got)} em vez de ${JSON.stringify(ex.events)}`)
    }
    if (ex.mails) {
      const got = mails.slice(mailsBefore)
      if (got.length !== ex.mails.length) fail(`${got.length} e-mail(s) em vez de ${ex.mails.length}`)
      else ex.mails.forEach((want: any, mi: number) => {
        if (want.to !== undefined && got[mi].to !== want.to) fail(`e-mail ${mi} para ${got[mi].to}`)
        if (want.template !== undefined && got[mi].template !== want.template) fail(`e-mail ${mi} com modelo ${got[mi].template}`)
        for (const frag of want.bodyHas || []) if (!String(got[mi].body).includes(frag)) fail(`e-mail ${mi} sem o trecho "${frag}"`)
        if (want.subjectStarts !== undefined && !String(got[mi].subject).startsWith(want.subjectStarts)) fail(`e-mail ${mi} com assunto "${got[mi].subject}"`)
      })
    }
    if (ex.queries) {
      const got = db.queries.slice(queriesBefore).filter(q => !isApprovalSql(q.sql) && !/^SELECT \* FROM "/.test(q.sql))
      if (JSON.stringify(got) !== JSON.stringify(ex.queries)) fail(`consultas ${JSON.stringify(got)} em vez de ${JSON.stringify(ex.queries)}`)
    }
    if (ex.sqlHas) for (const s of ex.sqlHas) if (!db.queries.some(q => q.sql === s)) fail(`faltou o SQL: ${s}`)
    if (ex.runStatus !== undefined && runs[runs.length - 1]?.status !== ex.runStatus) fail(`execução ${runs[runs.length - 1]?.status} em vez de ${ex.runStatus}`)
  }
  return failures
}

describe('núcleo do BPM: conformidade das aprovações', () => {
  for (const sc of scenariosFile.scenarios as any[]) {
    it(sc.name, async () => {
      expect(await runScenario(sc)).toEqual([])
    })
  }
})

// só do motor JavaScript (o mecanismo existe no app Node exportado; o app Java ainda não retém)
describe('núcleo do BPM: aprovações (só JavaScript)', () => {
  for (const sc of ((scenariosFile as any).jsOnlyScenarios || []) as any[]) {
    it(sc.name, async () => {
      expect(await runScenario(sc)).toEqual([])
    })
  }
})
