import { describe, it, expect, vi } from 'vitest'
import ts from 'typescript'
import { createRequire } from 'node:module'
import { buildProjectSource } from '../projectSource'
import { approvalTableDdl, approvalAuthConfig, bpmHasApproval, approvalsEnabledFor } from '../layers/approvals'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

const req = createRequire(import.meta.url)
const core = req('../../../../cli/bpmCore.js') as { approvalDdl: (d: string) => string[] }
const recipients = req('../../../../cli/recipients.js') as { resolveSystemRecipientEmails: (a: any) => Promise<string>; resolveSystemRecipientIds: (a: any) => Promise<string[]> }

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

const flow = (id: string, nodes: any[], edges: any[] = []) => ({ id, name: 'Fluxo ' + id, is_active: true, flow_data: { nodes, edges } })
const APPROVAL_FLOW = flow('w1', [
  { id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'mp' } },
  { id: 'a', type: 'approval', data: { approvalTitle: 'Pedido {{pedidos.id}}', emailGroupsUsers: { Gerentes: 'all' } } },
], [{ source: 't', target: 'a' }])
const PLAIN_FLOW = flow('w2', [{ id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'mp' } }])

const world = (db: string, flows: any[], authType = 'database') => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: db },
  models: [
    { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public', fields: [f('c', 'mu', 'id', 'integer', true), f('d', 'mu', 'email', 'varchar'), f('e', 'mu', 'nome', 'varchar'), f('g', 'mu', 'hash_senha', 'varchar')] },
    { id: 'mp', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', fields: [f('h', 'mp', 'id', 'integer', true), f('i', 'mp', 'total', 'integer')] },
  ],
  ui_views: [{ id: 'v1', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'mp', layout_config: {}, ui_components: [] }],
  relations: [],
  project_enumerations: [],
  project_auth_config: authType === 'none'
    ? { auth_type: 'none', ui_config: {} }
    : { auth_type: 'database', db_table_name: 'usuarios', db_email_column: 'email', db_password_column: 'hash_senha', db_password_hash_type: 'bcrypt', ui_config: {} },
  bpm_workflows: flows,
})

const conn = (db: string) => (db === 'oracle' ? 'oracle://u:p@h:1521/s' : 'postgresql://u:p@h:5432/d')
const build = (db: string, flows: any[], opts: Record<string, any> = {}, authType = 'database') =>
  buildProjectSource(world(db, flows, authType), { projectId: 'p1', dbStack: db as any, dbConnectionString: conn(db), ...opts } as any)
const syntaxErrors = (src: string, name = 'x.tsx') => (ts.transpileModule(src, { fileName: name, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext } }).diagnostics || []).map(d => String(d.messageText))

describe('aprovação no app Node exportado: tabelas', () => {
  it('o DDL do gerador é igual ao do núcleo (PostgreSQL e Oracle)', () => {
    for (const d of ['postgres', 'oracle']) expect(approvalTableDdl(d)).toEqual(core.approvalDdl(d))
  })

  it('só liga com bloco de aprovação E login no app', () => {
    expect(bpmHasApproval(undefined)).toBe(false)
    expect(bpmHasApproval({ flows: [{ id: 'x', name: 'x', flow_data: { nodes: [{ type: 'approval' }], edges: [] } }] } as any)).toBe(true)
    expect(approvalsEnabledFor({ bpm: { flows: [{ id: 'x', name: 'x', flow_data: { nodes: [{ type: 'approval' }], edges: [] } }] }, authConfig: { authType: 'none' } } as any)).toBe(false)
  })
})

describe('aprovação no app Node exportado: arquivos gerados', () => {
  for (const db of ['postgres', 'oracle']) {
    it(`${db}: gera as ações, a tela Minhas tarefas, o menu e as tabelas; tudo com sintaxe válida`, async () => {
      const { files } = await build(db, [APPROVAL_FLOW])
      for (const p of ['app/actions/approvals.ts', 'app/(protected)/minhas-tarefas/page.tsx', 'app/(protected)/minhas-tarefas/TasksClient.tsx', 'lib/bpm/recipients.js', 'lib/bpm/recipients.d.ts']) {
        expect(files.has(p), p).toBe(true)
      }
      for (const p of ['app/actions/approvals.ts', 'app/(protected)/minhas-tarefas/page.tsx', 'app/(protected)/minhas-tarefas/TasksClient.tsx', 'lib/bpm/runtime.ts', 'app/components/AppSidebar.tsx']) {
        expect(syntaxErrors(files.get(p)!, p), p).toEqual([])
      }
      // o núcleo recebe as portas das aprovações
      const rt = files.get('lib/bpm/runtime.ts')!
      expect(rt).toContain('features: { approvals: true }')
      expect(rt).toContain('ids: { next: () => randomUUID() }')
      expect(rt).toContain('resolveSystemRecipientEmails')
      expect(rt).toContain('export async function approvalActor()')
      expect(rt).toContain("import { getSessionUser } from '@/lib/session-server'")
      // o fluxo roda com quem agiu (sessão)
      expect(rt).toContain('processEvent(table, type, row, oldRow, a)')
      // menu com a bolinha
      const bar = files.get('app/components/AppSidebar.tsx')!
      expect(bar).toContain("import { countApprovals } from '@/app/actions/approvals'")
      expect(bar).toContain('pendingApprovals')
      expect(files.get('app/(protected)/layout.tsx')).toContain('"id": "minhas-tarefas"')
      // tabelas: plano do db:setup, script do DBA e o texto das tabelas
      const plan = JSON.parse(files.get('db/automacoes.json')!)
      expect(plan.tables).toEqual(['mb_bpm_runs', 'mb_bpm_locks', 'mb_approval_tasks', 'mb_approval_history'])
      expect(plan.statements.join('\n')).toContain('mb_approval_tasks')
      expect(files.get('db/automacoes.sql')).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON mb_approval_tasks')
      expect(files.get('db/automacoes.sql')).toContain('CREATE TABLE')
    })
  }

  it('o registro da tabela com fluxo de aprovação ganha o botão "Histórico de aprovações" (e as outras telas não)', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW])
    const detail = [...files.entries()].filter(([, s]) => s.includes('<DetailMasterForm id={id}'))
    expect(detail.length).toBeGreaterThan(0)
    const withButton = detail.filter(([, s]) => s.includes('<ApprovalHistoryButton table={"pedidos"} pk={id} />'))
    expect(withButton.length).toBeGreaterThan(0)
    for (const [p, s] of withButton) {
      expect(s, p).toContain("import { ApprovalHistoryButton } from '@/components/ApprovalHistoryButton'")
      expect(syntaxErrors(s, p), p).toEqual([])
    }
    expect(syntaxErrors(files.get('components/ApprovalHistoryButton.tsx')!, 'b.tsx')).toEqual([])
    expect(files.get('components/ApprovalHistoryButton.tsx')).not.toContain('${')

    // sem aprovação: nenhuma tela leva o botão
    const plain = await build('postgres', [PLAIN_FLOW])
    expect([...plain.files.values()].some(s => s.includes('ApprovalHistoryButton'))).toBe(false)
    expect(plain.files.has('components/ApprovalHistoryButton.tsx')).toBe(false)
  })

  it('a tela Minhas tarefas do app exportado mostra o motivo e "Aprovação X de N deste pedido" (cartão e detalhe)', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW])
    const client = files.get('app/(protected)/minhas-tarefas/TasksClient.tsx')!
    expect(client).toContain('{t.reason &&')
    expect(client).toContain('{open.reason &&')
    expect(client).toContain("'Aprovação ' + t.part + ' de ' + t.parts + ' deste pedido'")
    expect(client).toContain("'Aprovação ' + open.part + ' de ' + open.parts + ' deste pedido'")
    expect(syntaxErrors(client, 'TasksClient.tsx')).toEqual([])
    expect(client).not.toContain('${')
  })

  it('trava de edição: o registro abre somente leitura com aviso e a lista ganha o cadeado (só nas tabelas com aprovação)', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW])
    const detail = [...files.entries()].filter(([, s]) => s.includes('<ApprovalLockBanner table={"pedidos"} pk={id} onLock={setApprovalLock} />'))
    expect(detail.length).toBeGreaterThan(0)
    for (const [p, s] of detail) {
      expect(s, p).toContain("import { ApprovalLockBanner } from '@/components/ApprovalLockBanner'")
      expect(s, p).toContain("initialMode === 'view' || !!approvalLock")
      expect(syntaxErrors(s, p), p).toEqual([])
    }
    const lists = [...files.entries()].filter(([, s]) => s.includes('lockedPks.has(String(itemId))'))
    expect(lists.length).toBeGreaterThan(0)
    for (const [p, s] of lists) {
      expect(s, p).toContain('approvalLocks("pedidos")')
      expect(syntaxErrors(s, p), p).toEqual([])
    }
    const banner = files.get('components/ApprovalLockBanner.tsx')!
    expect(syntaxErrors(banner, 'banner.tsx')).toEqual([])
    expect(banner).not.toContain('${')
    expect(files.get('app/actions/approvals.ts')).toContain('export async function approvalLocks(')

    const plain = await build('postgres', [PLAIN_FLOW])
    expect([...plain.files.values()].some(s => s.includes('ApprovalLockBanner') || s.includes('lockedPks'))).toBe(false)
    expect(plain.files.has('components/ApprovalLockBanner.tsx')).toBe(false)
  })

  it('"só gravar após aprovar": o runtime grava a alteração aprovada pela ação da tabela e os ganchos não gravam quando o fluxo retém', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW])
    const rt = files.get('lib/bpm/runtime.ts')!
    expect(rt).toMatch(/"pedidos": \{ load: \(\) => import\("@\/app\/actions\/\w+"\), model: "\w+" \}/)
    expect(rt).toContain('writer: { apply: applyHeld }')
    expect(rt).toContain('getBpm().runUnheld(')
    // quem pediu (a sessão) entra no pedido do "Antes de..."
    expect(rt).toContain("const actor = await approvalActor().catch(() => null)")
    expect(rt).toContain('held: r.held || null')
    expect(syntaxErrors(rt, 'runtime.ts')).toEqual([])
    const hooked = [...files.entries()].filter(([p, c]) => p.startsWith('app/actions/') && c.includes('__bpmHeld'))
    expect(hooked.length).toBeGreaterThan(0)
    for (const [p, c] of hooked) {
      expect(c, p).toContain('if (b.held) return { __bpmHeld:')
      expect(c, p).toContain('held: true')
      expect(syntaxErrors(c, p), p).toEqual([])
    }
    const forms = [...files.entries()].filter(([, c]) => c.includes('created.__bpmHeld'))
    expect(forms.length).toBeGreaterThan(0)
    for (const [p, c] of forms) expect(syntaxErrors(c, p), p).toEqual([])

    // sem aprovação: o runtime não tem a porta de gravar depois da aprovação (um bloco nesse modo falha fechado; os ganchos só checam `held`, que nunca vem)
    const plain = await build('postgres', [PLAIN_FLOW])
    expect(plain.files.get('lib/bpm/runtime.ts')).not.toContain('HELD_ACTIONS')
    expect(plain.files.get('lib/bpm/runtime.ts')).not.toContain('writer: { apply')
  })

  it('o guia de implantação (DEPLOY.md) explica as aprovações só quando o app as leva', async () => {
    const withApproval = (await build('postgres', [APPROVAL_FLOW])).files.get('DEPLOY.md') || ''
    expect(withApproval).toContain('Minhas tarefas')
    expect(withApproval).toContain('Gestão de acesso')
    expect(withApproval).toContain('mb_approval_tasks')
    const plain = (await build('postgres', [PLAIN_FLOW])).files.get('DEPLOY.md') || ''
    expect(plain).not.toContain('Minhas tarefas')
    expect(plain).toContain('Automações (BPM)')
  })

  it('sem bloco de aprovação o app não ganha nada das aprovações (idêntico ao de antes)', async () => {
    const { files } = await build('postgres', [PLAIN_FLOW])
    expect(files.has('app/actions/approvals.ts')).toBe(false)
    expect(files.has('lib/bpm/runtime.ts')).toBe(true)
    expect(files.get('lib/bpm/runtime.ts')).not.toContain('features: { approvals')
    expect(files.get('lib/bpm/runtime.ts')).not.toContain('approvalActor')
    expect(files.get('app/components/AppSidebar.tsx')).not.toContain('pendingApprovals')
    expect(files.get('app/components/AppSidebar.tsx')).not.toContain('minhas-tarefas')
    expect(JSON.parse(files.get('db/automacoes.json')!).tables).toEqual(['mb_bpm_runs', 'mb_bpm_locks'])
  })

  it('e-mail para usuários e grupos do sistema: com login o runtime resolve pela tabela de usuários, mesmo sem aprovações; sem login, não', async () => {
    for (const db of ['postgres', 'oracle']) {
      const { files } = await build(db, [PLAIN_FLOW])
      const rt = files.get('lib/bpm/runtime.ts')!
      expect(rt, db).toContain("import { resolveSystemRecipientEmails, resolveSystemRecipientIds, listSystemUsers } from './recipients'")
      expect(rt, db).toContain('resolveSystem: (d: any) => resolveSystemRecipientEmails(')
      expect(rt, db).toContain('"db_table_name":"usuarios"')
      expect(rt, db).not.toContain('features: { approvals: true }')
      expect(syntaxErrors(rt, 'runtime.ts')).toEqual([])
    }
    const semLogin = (await build('postgres', [PLAIN_FLOW], {}, 'none')).files.get('lib/bpm/runtime.ts')!
    expect(semLogin).not.toContain('resolveSystemRecipientEmails')
  })

  it('app sem login: o bloco de aprovação não liga (não há quem decida) e o app não quebra', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW], {}, 'none')
    expect(files.has('app/actions/approvals.ts')).toBe(false)
    expect(files.get('lib/bpm/runtime.ts')).not.toContain('features: { approvals')
  })

  it('quem age vem SEMPRE da sessão: nenhuma ação recebe o ator pelo navegador', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW])
    const actions = files.get('app/actions/approvals.ts')!
    // as ações públicas não têm parâmetro de ator, usuário, perfil ou e-mail
    expect(actions).not.toMatch(/async function \w+__impl\([^)]*(actor|user|role|email)/i)
    for (const m of actions.matchAll(/^export async function \w+\(([^)]*)\)/gm)) expect(m[1]).toMatch(/^\.\.\.args: Parameters<typeof \w+__impl>$/)
    // todo approvalOp usa o ator da sessão
    const calls = actions.match(/approvalOp\(/g) || []
    expect(calls.length).toBeGreaterThanOrEqual(5)
    for (const line of actions.split('\n').filter(l => l.includes('approvalOp('))) expect(line, line).toMatch(/needActor\(\)|, actor\)/)
    // a decisão só aceita aprovar ou rejeitar, e o comentário é cortado
    expect(actions).toContain("decision !== 'approved' && decision !== 'rejected'")
    expect(actions).toContain('.slice(0, 1000)')
    // erros voltam como resultado (em produção o Next esconde a mensagem de um erro lançado numa action)
    expect(actions).toContain('{ ok: false, error:')
  })

  it('o código gerado não tem marcas de modelo ({{...}}), crase solta nem ${} (sem escapes)', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW])
    for (const p of ['app/actions/approvals.ts', 'app/(protected)/minhas-tarefas/TasksClient.tsx', 'app/(protected)/minhas-tarefas/page.tsx']) {
      const src = files.get(p)!
      expect(src, p).not.toContain('${')
      expect(src, p).not.toContain('`')
      expect(src, p).not.toMatch(/\{\{\w+\}\}/)
    }
  })
})

describe('aprovação no app Node exportado: quem são os usuários e os grupos', () => {
  it('com gestão de acesso, usa as tabelas de usuários e grupos do app (nomes de perfil e ligação)', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW], { accessAdmin: true })
    const rt = files.get('lib/bpm/runtime.ts')!
    const m = rt.match(/const APPROVAL_AUTH: Record<string, any> = (\{.*\})/)!
    const auth = JSON.parse(m[1])
    expect(auth).toMatchObject({ db_table_name: 'usuarios', db_email_column: 'email', sync_legacy_groups: true })
    expect(auth.groups_table).toBeTruthy()
    expect(auth.groups_name_column).toBeTruthy()
    expect(auth.user_groups_type).toBeTruthy()
  })

  it('sem gestão de acesso, só há a tabela de login (pessoas sim, perfis não)', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW])
    const m = files.get('lib/bpm/runtime.ts')!.match(/const APPROVAL_AUTH: Record<string, any> = (\{.*\})/)!
    expect(JSON.parse(m[1])).toEqual({ db_table_name: 'usuarios', db_email_column: 'email' })
  })

  it('approvalAuthConfig: ligação por tabela e por coluna', () => {
    const base = { usersTable: 'public.usuarios', usersPk: 'id', emailCol: 'email', groups: { table: 'public.mb_roles', pk: 'id', nameCol: 'name' } }
    const t: any = approvalAuthConfig({ accessAdmin: { ...base, link: { kind: 'table', table: 'public.mb_user_roles', userCol: 'user_id', roleCol: 'role_id' } } } as any)
    expect(t).toMatchObject({ user_groups_type: 'n_to_n', user_roles_table: 'mb_user_roles', user_roles_user_col: 'user_id', groups_table: 'mb_roles' })
    const c: any = approvalAuthConfig({ accessAdmin: { ...base, link: { kind: 'column', col: 'perfil_id' } } } as any)
    expect(c).toMatchObject({ user_groups_type: 'n_to_1', user_role_column: 'perfil_id' })
  })
})

describe('destinatários com chave própria (recipients.js)', () => {
  const q = (log: string[], table: Record<string, any[]>) => async (sql: string) => {
    log.push(sql)
    for (const [name, rows] of Object.entries(table)) if (sql.includes(`"${name}"`)) return rows
    return []
  }

  it('perfil com chave própria: acha o id do grupo, os membros e os e-mails', async () => {
    const log: string[] = []
    const query = q(log, {
      perfis: [{ perfil_id: 7, nome: 'Gerentes' }],
      usuarios_perfis: [{ usuario_id: 3 }, { usuario_id: 4 }],
      usuarios: [{ email: 'a@x.com' }, { email: 'b@x.com' }],
    })
    const config = { auth: { db_table_name: 'usuarios', db_email_column: 'email', users_pk_column: 'usuario_id', groups_table: 'perfis', groups_name_column: 'nome', groups_pk_column: 'perfil_id', sync_legacy_groups: true, user_groups_type: 'n_to_n', user_roles_table: 'usuarios_perfis', user_roles_user_col: 'usuario_id', user_roles_role_col: 'perfil_id' } }
    const data = { emailGroupsUsers: { Gerentes: 'all' } }
    expect(await recipients.resolveSystemRecipientIds({ data, config, query, dialect: 'postgres' })).toEqual(['3', '4'])
    expect(await recipients.resolveSystemRecipientEmails({ data, config, query, dialect: 'postgres' })).toBe('a@x.com,b@x.com')
    expect(log.some(s => s.includes('"usuario_id" IN'))).toBe(true)
  })

  it('sem as chaves próprias o comportamento é o de sempre (coluna id)', async () => {
    const log: string[] = []
    const query = q(log, { usuarios: [{ email: 'a@x.com' }] })
    const out = await recipients.resolveSystemRecipientEmails({ data: { emailGroupsUsers: { x: [1] } }, config: { auth: { db_table_name: 'usuarios', db_email_column: 'email' } }, query, dialect: 'postgres' })
    expect(out).toBe('a@x.com')
    expect(log[0]).toContain('"id" IN')
  })
})
