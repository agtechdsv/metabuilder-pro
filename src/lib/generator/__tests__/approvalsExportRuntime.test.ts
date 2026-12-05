import { describe, it, expect, vi, beforeAll } from 'vitest'
import ts from 'typescript'
import { createRequire } from 'node:module'
import { buildProjectSource } from '../projectSource'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/**
 * Executa DE VERDADE o código gerado para o app exportado (lib/bpm/runtime.ts + app/actions/approvals.ts + o núcleo e os destinatários),
 * com um banco de mentira e uma sessão de mentira: confere que o pedido de aprovação sai de um INSERT, que o ator vem da sessão
 * (e o id dele, da tabela de usuários), que só o aprovador decide e que o histórico fica registrado.
 */
const nodeRequire = createRequire(import.meta.url)

const f = (id: string, model: string, col: string, type: string, pk = false) =>
  ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, is_primary_key: pk })

function fakeSupabase(data: Record<string, any>) {
  return {
    from: (table: string) => {
      const rows = data[table]
      const chain: any = {
        select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
        single: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
        maybeSingle: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
        then: (res: any) => res({ data: Array.isArray(rows) ? rows : rows ? [rows] : [], error: null }),
      }
      return chain
    },
  } as any
}

const FLOW = {
  id: 'w1', name: 'Aprovar pedido', is_active: true,
  flow_data: {
    nodes: [
      { id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'mp' } },
      { id: 'a', type: 'approval', data: { approvalTitle: 'Pedido {{pedidos.id}}', emailGroupsUsers: { __usuarios: ['5'] } } },
      { id: 'ok', type: 'action', data: { actionType: 'email', emailRecipientType: 'custom', customEmailField: 'ana@x.com', actionSubject: 'Aprovado', actionBody: 'Por {{aprovacao.por}}' } },
    ],
    edges: [{ id: 'e1', source: 't', target: 'a' }, { id: 'e2', source: 'a', target: 'ok', sourceHandle: 'approved' }],
  },
}

const USERS = [
  { id: 3, email: 'ana@x.com', nome: 'Ana' },
  { id: 5, email: 'gerente@x.com', nome: 'Gil' },
]

/** Banco de mentira: só o SQL que o fluxo usa (aprovações, histórico, usuários e o registro de execuções). */
function fakeDb() {
  const tasks: any[] = []
  const history: any[] = []
  let created = false
  const insert = (sql: string, params: any[], into: any[]) => {
    const cols = /\(([^)]+)\) VALUES/.exec(sql)![1].split(',').map(s => s.trim())
    const row: any = {}
    cols.forEach((c, i) => { row[c] = params[i] })
    into.push(row)
  }
  async function query(sql: string, params: any[] = []): Promise<any[]> {
    if (/^CREATE /.test(sql)) { created = true; return [] }
    if (/^SELECT 1 FROM mb_approval_/.test(sql)) {
      if (!created) { const e: any = new Error('relation does not exist'); e.code = '42P01'; throw e }
      return []
    }
    if (/^SELECT 1 FROM mb_bpm_/.test(sql) || /^INSERT INTO mb_bpm_runs/.test(sql)) return []
    if (/^INSERT INTO mb_approval_tasks/.test(sql)) { insert(sql, params, tasks); return [] }
    if (/^INSERT INTO mb_approval_history/.test(sql)) { insert(sql, params, history); return [] }
    if (/^SELECT decided_by, decided_at FROM mb_approval_tasks/.test(sql)) return tasks.filter(t => t.id === params[0]).map(t => ({ decided_by: t.decided_by, decided_at: t.decided_at }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE id =/.test(sql)) return tasks.filter(t => t.id === params[0]).map(t => ({ ...t }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE status = 'pending'/.test(sql)) return tasks.filter(t => t.status === 'pending').map(t => ({ ...t }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE requested_by =/.test(sql)) return tasks.filter(t => t.requested_by === params[0]).map(t => ({ ...t }))
    if (/^SELECT \* FROM mb_approval_tasks WHERE decided_by =/.test(sql)) return tasks.filter(t => t.decided_by === params[0]).map(t => ({ ...t }))
    if (/^SELECT event, actor_name/.test(sql)) return history.filter(h => h.table_name === params[0] && h.record_pk === params[1]).map(h => ({ ...h }))
    if (/^UPDATE mb_approval_tasks SET/.test(sql)) {
      const id = params[Number(/WHERE id = \$(\d+)/.exec(sql)![1]) - 1]
      const t = tasks.find(x => x.id === id)
      if (!t || (/AND status = 'pending'/.test(sql) && t.status !== 'pending')) return []
      const set = /SET (.+) WHERE/.exec(sql)![1]
      for (const m of set.matchAll(/(\w+) = (\$\d+|'[^']*')/g)) t[m[1]] = m[2].startsWith('$') ? params[Number(m[2].slice(1)) - 1] : m[2].slice(1, -1)
      return []
    }
    // sessão → usuário da tabela de login (o id que as aprovações usam)
    if (/^SELECT \* FROM "usuarios" WHERE "email" = \$1 LIMIT 1/.test(sql)) return USERS.filter(u => u.email === params[0]).map(u => ({ ...u }))
    // e-mails dos aprovadores escolhidos pelo id
    if (/^SELECT "email" FROM "usuarios" WHERE "id" IN/.test(sql)) return USERS.filter(u => params.map(String).includes(String(u.id))).map(u => ({ email: u.email }))
    if (/^SELECT \* FROM "pedidos" WHERE "id" =/.test(sql)) return [{ id: 1, total: 50 }]
    return []
  }
  return { tasks, history, query }
}

/** Carrega os arquivos gerados como módulos (TypeScript → CommonJS) resolvendo só o que o app resolveria. */
function loadApp(files: Map<string, string>, stubs: Record<string, any>) {
  const cache = new Map<string, any>()
  const source = (p: string) => { const s = files.get(p); if (s === undefined) throw new Error('arquivo gerado ausente: ' + p); return s }
  const run = (code: string, req: (n: string) => any) => {
    const mod: any = { exports: {} }
    new Function('require', 'module', 'exports', code)(req, mod, mod.exports)
    return mod.exports
  }
  const compile = (code: string) => ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
  const req = (name: string): any => {
    if (name in stubs) return stubs[name]
    if (cache.has(name)) return cache.get(name)
    let out: any
    if (name === '@/lib/bpm/runtime') out = run(compile(source('lib/bpm/runtime.ts')), req)
    else if (name === '@/app/actions/approvals') out = run(compile(source('app/actions/approvals.ts')), req)
    else if (name === './approvalHold') out = run(source('lib/bpm/approvalHold.js'), nodeRequire)
    else if (name === './approvalRetain') out = run(source('lib/bpm/approvalRetain.js'), nodeRequire)
    else if (name === './core') out = run(source('lib/bpm/core.js'), (n: string) => (n === './approvalHold' || n === './approvalRetain' ? req(n) : nodeRequire(n)))
    else if (name === './recipients') out = run(source('lib/bpm/recipients.js'), nodeRequire)
    else if (name === './emailTemplates') out = run(source('lib/bpm/emailTemplates.js'), nodeRequire)
    else if (name === './workflows.json') out = JSON.parse(source('lib/bpm/workflows.json'))
    else out = nodeRequire(name)
    cache.set(name, out)
    return out
  }
  return req
}

describe('aprovação no app exportado: o código gerado funcionando (banco e sessão de mentira)', () => {
  const db = fakeDb()
  const mails: any[] = []
  let session: any = null
  let runtime: any
  let actions: any

  beforeAll(async () => {
    process.env.SMTP_HOST = 'smtp.teste.local'
    process.env.BPM_SCHEDULER = 'off'
    const world = fakeSupabase({
      projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: 'postgres' },
      models: [
        { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public', fields: [f('c', 'mu', 'id', 'integer', true), f('d', 'mu', 'email', 'varchar'), f('e', 'mu', 'nome', 'varchar'), f('g', 'mu', 'hash_senha', 'varchar')] },
        { id: 'mp', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', fields: [f('h', 'mp', 'id', 'integer', true), f('i', 'mp', 'total', 'integer')] },
      ],
      ui_views: [{ id: 'v1', slug: 'pedidos', name: 'Pedidos', logic_type: 'list', model_id: 'mp', layout_config: {}, ui_components: [] }],
      relations: [],
      project_enumerations: [],
      project_auth_config: { auth_type: 'database', db_table_name: 'usuarios', db_email_column: 'email', db_password_column: 'hash_senha', db_password_hash_type: 'bcrypt', ui_config: {} },
      bpm_workflows: [FLOW],
    })
    const { files } = await buildProjectSource(world, { projectId: 'p1', dbStack: 'postgres', dbConnectionString: 'postgresql://u:p@h:5432/d' } as any)
    const req = loadApp(files, {
      '@/app/actions/db': { query: async (sql: string, params: any[]) => ({ rows: await db.query(sql, params) }), afterCommit: (fn: () => void) => fn() },
      '@/lib/session-server': { getSessionUser: async () => session },
      '@/lib/table-guard': { requireActionUser: async () => { if (!session) throw new Error('Sessão expirada. Entre novamente.') } },
      nodemailer: { createTransport: () => ({ sendMail: async (m: any) => { mails.push(m) } }) },
      'node-cron': { schedule: () => ({ stop() {} }) },
    })
    runtime = req('@/lib/bpm/runtime')
    actions = req('@/app/actions/approvals')
  })

  const waitFor = async (cond: () => boolean, ms = 2000) => {
    const end = Date.now() + ms
    while (!cond() && Date.now() < end) await new Promise(r => setTimeout(r, 10))
    if (!cond()) throw new Error('tempo esgotado')
  }

  it('um INSERT pedido por Ana abre a tarefa, em nome dela (id vindo da tabela de usuários), e avisa o aprovador', async () => {
    session = { email: 'ana@x.com', name: 'Ana', exp: 9999999999 }
    runtime.bpmAfter('pedidos', 'INSERT', { id: 1, total: 50 })
    await waitFor(() => db.tasks.length === 1)
    const t = db.tasks[0]
    expect(t).toMatchObject({ status: 'pending', table_name: 'pedidos', record_pk: '1', requested_by: '3', title: 'Pedido 1' })
    expect(JSON.parse(t.assignees)).toEqual({ users: ['5'], groups: [] })
    await waitFor(() => mails.length >= 1)
    expect(mails[0].to).toBe('gerente@x.com')
    expect(mails[0].subject).toContain('Aprovação pendente')
  })

  it('o aprovador vê a tarefa (lista e bolinha) e quem pediu não', async () => {
    session = { email: 'gerente@x.com', name: 'Gil', exp: 9999999999, acc: { no: [], ro: [], wt: [], gr: ['Gerentes'] } }
    expect(await actions.countApprovals()).toBe(1)
    const list = await actions.listApprovals('pending')
    expect(list.ok).toBe(true)
    expect(list.data.tasks).toHaveLength(1)
    expect(list.data.tasks[0].title).toBe('Pedido 1')

    session = { email: 'ana@x.com', name: 'Ana', exp: 9999999999 }
    expect(await actions.countApprovals()).toBe(0)
    const mine = await actions.listApprovals('requested')
    expect(mine.data.tasks).toHaveLength(1)
  })

  it('quem não é aprovador não decide; sem sessão nada funciona', async () => {
    const id = db.tasks[0].id
    session = { email: 'ana@x.com', name: 'Ana', exp: 9999999999 }
    const denied = await actions.decideApproval(id, 'approved', 'posso?')
    expect(denied.ok).toBe(false)
    expect(denied.error).toMatch(/não é aprovador/)
    expect(db.tasks[0].status).toBe('pending')

    // sem sessão a ação nem roda (a guarda de sessão recusa antes)
    session = null
    await expect(actions.countApprovals()).rejects.toThrow(/Sessão expirada/)
    await expect(actions.decideApproval(id, 'approved')).rejects.toThrow(/Sessão expirada/)
    await expect(actions.listApprovals()).rejects.toThrow(/Sessão expirada/)
    expect(db.tasks[0].status).toBe('pending')
  })

  it('entradas inválidas são recusadas antes de tocar no banco', async () => {
    session = { email: 'gerente@x.com', exp: 9999999999 }
    expect((await actions.decideApproval('x', 'approved')).ok).toBe(false)
    expect((await actions.decideApproval(db.tasks[0].id, 'talvez' as any)).ok).toBe(false)
    expect((await actions.approvalHistory('pedidos; drop table x', '1')).ok).toBe(false)
  })

  it('o aprovador decide: o fluxo continua pela saída "aprovado" e o histórico fica registrado', async () => {
    const id = db.tasks[0].id
    const before = mails.length
    session = { email: 'gerente@x.com', name: 'Gil', exp: 9999999999 }
    const r = await actions.decideApproval(id, 'approved', 'Pode seguir')
    expect(r.ok).toBe(true)
    expect(r.data.resumed).toBe(true)
    expect(db.tasks[0]).toMatchObject({ status: 'approved', decided_by: '5', decision_comment: 'Pode seguir' })
    // o e-mail da saída "aprovado" (fluxo retomado) usa o nome de quem decidiu
    expect(mails.length).toBeGreaterThan(before)
    expect(mails[mails.length - 1].subject).toBe('Aprovado')
    expect(mails[mails.length - 1].html).toContain('Gil')

    const h = await actions.approvalHistory('pedidos', '1')
    expect(h.ok).toBe(true)
    expect(h.data.events.map((e: any) => e.event)).toEqual(['requested', 'approved'])

    // decidida: não decide de novo
    const again = await actions.decideApproval(id, 'rejected')
    expect(again.ok).toBe(false)
  })

  it('quem pediu cancela o próprio pedido pendente (e só ele)', async () => {
    session = { email: 'ana@x.com', name: 'Ana', exp: 9999999999 }
    runtime.bpmAfter('pedidos', 'INSERT', { id: 2, total: 70 })
    await waitFor(() => db.tasks.length === 2)
    const id = db.tasks[1].id
    session = { email: 'gerente@x.com', name: 'Gil', exp: 9999999999 }
    expect((await actions.cancelApproval(id)).ok).toBe(false) // o aprovador não é o solicitante
    session = { email: 'ana@x.com', name: 'Ana', exp: 9999999999 }
    expect((await actions.cancelApproval(id)).ok).toBe(true)
    expect(db.tasks[1].status).toBe('cancelled')
  })
})
