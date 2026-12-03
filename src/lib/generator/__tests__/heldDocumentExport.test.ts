import { describe, it, expect, vi } from 'vitest'
import ts from 'typescript'
import { buildProjectSource } from '../projectSource'
import { childLockLinks } from '../layers/components/document-batch'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/**
 * Pedido retido COM os itens nos apps exportados (Node): o documento inteiro fica na tarefa, aprovar grava o conjunto e os itens
 * ficam travados no servidor enquanto o pedido espera. Aqui só se confere o código gerado; o comportamento do motor está em bpmHeldDocument.test.ts.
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
const HOLD_FLOW = flow('w1', [
  { id: 't', type: 'trigger', data: { triggerType: ['BEFORE_INSERT'], triggerModelId: 'mp' } },
  { id: 'a', type: 'approval', data: { approvalMode: 'hold', approvalTitle: 'Pedido', emailGroupsUsers: { Gerentes: 'all' } } },
], [{ source: 't', target: 'a' }])

const world = (db: string, flows: any[]) => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: db },
  models: [
    { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public', fields: [f('c', 'mu', 'id', 'integer', true), f('d', 'mu', 'email', 'varchar'), f('e', 'mu', 'nome', 'varchar'), f('g', 'mu', 'hash_senha', 'varchar')] },
    { id: 'mp', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', fields: [f('h', 'mp', 'id', 'integer', true), f('i', 'mp', 'total', 'integer')] },
    { id: 'mi', db_table_name: 'itens', display_name: 'Itens', db_schema_name: 'public', fields: [f('j', 'mi', 'id', 'integer', true), f('k', 'mi', 'pedido_id', 'integer'), f('l', 'mi', 'qtd', 'integer')] },
  ],
  ui_views: [{ id: 'v1', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'mp', layout_config: {}, ui_components: [] }],
  relations: [],
  project_enumerations: [],
  project_auth_config: { auth_type: 'database', db_table_name: 'usuarios', db_email_column: 'email', db_password_column: 'hash_senha', db_password_hash_type: 'bcrypt', ui_config: {} },
  bpm_workflows: flows,
})

const build = (db: string, flows: any[]) =>
  buildProjectSource(world(db, flows), { projectId: 'p1', dbStack: db as any, dbConnectionString: db === 'oracle' ? 'oracle://u:p@h:1521/s' : 'postgresql://u:p@h:5432/d' } as any)
const syntaxErrors = (src: string, name = 'x.ts') => (ts.transpileModule(src, { fileName: name, reportDiagnostics: true, compilerOptions: { module: ts.ModuleKind.ESNext } }).diagnostics || []).map(d => String(d.messageText))

describe('pedido retido com os itens: código gerado no app Node', () => {
  for (const db of ['postgres', 'oracle']) {
    it(`${db}: o documento guarda o pedido inteiro na tarefa, aprova o conjunto e trava os itens`, async () => {
      const { files } = await build(db, [HOLD_FLOW])
      const doc = files.get('app/actions/document.ts')!
      const runtime = files.get('lib/bpm/runtime.ts')!
      expect(syntaxErrors(doc, 'document.ts')).toEqual([])
      expect(syntaxErrors(runtime, 'runtime.ts')).toEqual([])
      // o mestre retido: o documento INTEIRO vai para a tarefa
      expect(doc).toContain("import { bpmAttachHeldOps, bpmApplyingApproved, bpmParentLock } from '@/lib/bpm/runtime'")
      expect(doc).toContain('await bpmAttachHeldOps(rootTask, ops)')
      expect(doc).toContain("opIndex === 0 && res && res['__bpm' + 'Held'] && res['__bpm' + 'TaskId']")
      // a trava dos itens pergunta pelo pai (e não pergunta ao gravar um documento já aprovado)
      expect(doc).toContain('CHILD_LINKS')
      expect(doc).toContain('{"itens":{"table":"itens","pk":"id","links":[{"fk":"pedido_id","parent":"pedidos"}]}}')
      expect(doc).toContain('if (link && !approved)')
      expect(doc).toContain('await bpmParentLock(link, data, targetId)')
      // a aprovação grava o documento inteiro, sem "Antes de..."
      expect(runtime).toContain("w.opsKind === 'document'")
      expect(runtime).toContain('getBpm().runSkipBefore(() => saveDocument({ ops: w.ops as any }))')
      expect(runtime).toContain('export async function bpmAttachHeldOps')
      expect(runtime).toContain('export async function bpmParentLock')
      expect(runtime).toContain(db === 'oracle' ? `'" = ' + ":1", [id]` : `'" = ' + "$1", [id]`)
      // a ação do mestre devolve a chave da tarefa junto com o aviso
      const actions = [...files.entries()].filter(([p]) => p.startsWith('app/actions/pedidos'))
      expect(actions.map(([, c]) => c).join('\n')).toContain('__bpmTaskId: b.held.taskId')
    })
  }

  it('sem aprovação no app: o documento não ganha nada disto', async () => {
    const { files } = await build('postgres', [flow('w2', [{ id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'mp' } }])])
    const doc = files.get('app/actions/document.ts')!
    expect(doc).not.toContain('bpmAttachHeldOps')
    expect(doc).not.toContain('CHILD_LINKS')
    expect(syntaxErrors(doc, 'document.ts')).toEqual([])
  })
})

describe('childLockLinks: tabelas filhas de uma tabela que pode reter registros', () => {
  const model = (name: string, table: string, pk = 'id') => ({ id: name, name, dbTable: table, fields: [{ dbColumn: pk, isPrimary: true }] })
  const ast: any = {
    bpm: { hookedTables: ['pedidos'] },
    models: [model('Pedidos', 'pedidos'), model('Itens', 'itens'), model('Subitens', 'subitens', 'sid'), model('Notas', 'notas')],
    routes: [{
      modelTable: 'pedidos',
      relationTabs: [
        { relatedTable: 'itens', foreignKey: 'pedido_id', subDetails: [{ relatedTable: 'subitens', foreignKey: 'item_id' }] },
        { relatedTable: 'notas', foreignKey: 'pedido_id' },
      ],
    }, {
      modelTable: 'clientes',
      relationTabs: [{ relatedTable: 'pedidos', foreignKey: 'cliente_id' }],
    }],
  }

  it('só entram as filhas cujo pai tem gancho; o subitem entra quando o item (pai direto) tem', () => {
    const l = childLockLinks(ast)
    expect(Object.keys(l).sort()).toEqual(['itens', 'notas'])
    expect(l.itens).toEqual({ table: 'itens', pk: 'id', links: [{ fk: 'pedido_id', parent: 'pedidos' }] })
    // pedidos não é filha de uma tabela com gancho (clientes não tem), então não entra
    expect(l.pedidos).toBeUndefined()
  })

  it('com gancho também no item, o subitem fica travado pelo item', () => {
    const l = childLockLinks({ ...ast, bpm: { hookedTables: ['pedidos', 'itens'] } })
    expect(l.subitens).toEqual({ table: 'subitens', pk: 'sid', links: [{ fk: 'item_id', parent: 'itens' }] })
  })

  it('coluna de ligação com nome estranho é ignorada (nunca entra no SQL)', () => {
    const l = childLockLinks({ ...ast, routes: [{ modelTable: 'pedidos', relationTabs: [{ relatedTable: 'itens', foreignKey: 'x"; DROP TABLE y; --' }] }] })
    expect(l).toEqual({})
  })
})
