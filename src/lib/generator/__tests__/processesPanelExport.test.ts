import { describe, it, expect, vi } from 'vitest'
import ts from 'typescript'
import { buildProjectSource } from '../projectSource'
import { PROCESSES_EXPORT_SLUG } from '../accessAdmin'
import { processesPanelEnabledFor } from '../layers/approvals'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/**
 * Painel "Processos em andamento" (somente leitura) nos apps exportados (docs/bpm-plano-evolucao.md, onda 4, item A).
 * Decisão do dono: quem vê é decidido por perfil na tela de Permissões do app, padrão NEGADO. Por isso o painel só existe com gestão de acesso.
 */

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
  { id: 'a', type: 'approval', data: { label: 'Gerência', approvalTitle: 'Pedido {{pedidos.id}}', emailGroupsUsers: { Gerentes: 'all' } } },
], [{ source: 't', target: 'a' }])
const PLAIN_FLOW = flow('w2', [{ id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'mp' } }])

const world = (db: string, flows: any[], rawAccessPerms: any[] = []) => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: db },
  models: [
    { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public', fields: [f('c', 'mu', 'id', 'integer', true), f('d', 'mu', 'email', 'varchar'), f('e', 'mu', 'nome', 'varchar'), f('g', 'mu', 'hash_senha', 'varchar')] },
    { id: 'mp', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', fields: [f('h', 'mp', 'id', 'integer', true), f('i', 'mp', 'total', 'integer')] },
  ],
  ui_views: [{ id: 'v1', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'mp', layout_config: {}, ui_components: [] }],
  relations: [],
  project_enumerations: [],
  project_auth_config: { auth_type: 'database', db_table_name: 'usuarios', db_email_column: 'email', db_password_column: 'hash_senha', db_password_hash_type: 'bcrypt', ui_config: {} },
  bpm_workflows: flows,
  project_role_permissions: rawAccessPerms,
})

const conn = (db: string) => (db === 'oracle' ? 'oracle://u:p@h:1521/s' : 'postgresql://u:p@h:5432/d')
const build = (db: string, flows: any[], opts: Record<string, any> = {}) =>
  buildProjectSource(world(db, flows), { projectId: 'p1', dbStack: db as any, dbConnectionString: conn(db), ...opts } as any)
const syntaxErrors = (src: string, name = 'x.tsx') => (ts.transpileModule(src, { fileName: name, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext } }).diagnostics || []).map(d => String(d.messageText))

const PANEL = `app/(protected)/${PROCESSES_EXPORT_SLUG}`

describe('painel de processos em andamento: app Node exportado', () => {
  for (const db of ['postgres', 'oracle']) {
    it(`${db}: com aprovação e gestão de acesso gera as ações, a tela, a trava por perfil e o contador; sintaxe válida`, async () => {
      const { files } = await build(db, [APPROVAL_FLOW], { accessAdmin: true })
      for (const p of ['lib/processes-access.ts', `${PANEL}/page.tsx`, `${PANEL}/ProcessesClient.tsx`, 'app/actions/approvals.ts', 'app/components/AppSidebar.tsx']) {
        expect(files.has(p), p).toBe(true)
        expect(syntaxErrors(files.get(p)!, p), p).toEqual([])
      }
      const actions = files.get('app/actions/approvals.ts')!
      expect(actions).toContain('export async function listProcesses')
      expect(actions).toContain('export async function countProcesses')
      expect(actions).toContain("'approval_overview'")
      // a permissão é conferida ANTES de ler, no servidor, nas duas ações
      expect(actions.indexOf('mayViewProcesses()')).toBeLessThan(actions.indexOf("'approval_overview', {}"))
      expect(actions).toContain('export async function processMetrics')
      expect(actions.split('mayViewProcesses()').length - 1).toBe(3)
      // somente leitura: o painel não chama decidir nem cancelar
      const client = files.get(`${PANEL}/ProcessesClient.tsx`)!
      expect(client).toContain("from '@/app/actions/approvals'")
      expect(client).not.toMatch(/decideApproval|cancelApproval/)
      // prazo-limite opcional: cartões só aparecem quando alguma aprovação teve prazo
      expect(client).toContain('Atrasadas agora')
      expect(client).toContain('metrics.deadlineMet')      // a página volta ao início para quem não tem permissão
      expect(files.get(`${PANEL}/page.tsx`)).toContain("redirect('/')")
      // padrão NEGADO: sem sessão com permissões, nega
      const access = files.get('lib/processes-access.ts')!
      expect(access).toContain('!user.acc')
      expect(access).toContain(`'${PROCESSES_EXPORT_SLUG}'`)
      // contador no menu
      expect(files.get('app/components/AppSidebar.tsx')).toContain('countProcesses')
    })
  }

  it('a tela entra na matriz de permissões com padrão NEGADO e no menu', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW], { accessAdmin: true })
    const setup = files.get('lib/access-setup.ts')!
    const cfg = JSON.parse(setup.slice(setup.indexOf('= {') + 2, setup.lastIndexOf(' as const')))
    const v = cfg.views.find((x: any) => x.slug === PROCESSES_EXPORT_SLUG)
    expect(v).toMatchObject({ denyByDefault: true, table: null })
    // nenhum grupo é liberado de início (nem os de administração): o dono liga em Permissões
    expect(cfg.seed).toBeUndefined()
    expect(files.get('db/access-control.sql')!).not.toMatch(new RegExp(`'${PROCESSES_EXPORT_SLUG}',\\s*'(read|write)'`))
  })

  it('sem gestão de acesso (não há perfis para decidir) o painel não é gerado e as ações não mudam', async () => {
    const { files } = await build('postgres', [APPROVAL_FLOW])
    expect(files.has('lib/processes-access.ts')).toBe(false)
    expect([...files.keys()].some(k => k.includes(PROCESSES_EXPORT_SLUG))).toBe(false)
    expect(files.get('app/actions/approvals.ts')).not.toContain('listProcesses')
  })

  it('sem bloco de aprovação o app não ganha o painel', async () => {
    const { files } = await build('postgres', [PLAIN_FLOW], { accessAdmin: true })
    expect([...files.keys()].some(k => k.includes(PROCESSES_EXPORT_SLUG) || k.includes('processes-access'))).toBe(false)
    const setup = files.get('lib/access-setup.ts')!
    expect(setup).not.toContain(PROCESSES_EXPORT_SLUG)
  })

  it('processesPanelEnabledFor: só com aprovação E gestão de acesso', () => {
    const bpm = { flows: [{ id: 'x', name: 'x', flow_data: { nodes: [{ type: 'approval' }], edges: [] } }] }
    expect(processesPanelEnabledFor({ bpm, authConfig: { authType: 'database' }, accessAdmin: { views: [] } } as any)).toBe(true)
    expect(processesPanelEnabledFor({ bpm, authConfig: { authType: 'database' } } as any)).toBe(false)
    expect(processesPanelEnabledFor({ authConfig: { authType: 'database' }, accessAdmin: { views: [] } } as any)).toBe(false)
  })
})
