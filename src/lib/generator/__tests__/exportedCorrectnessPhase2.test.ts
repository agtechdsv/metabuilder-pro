import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseMetaBuilderJSON } from '../parser'
import { generateNodeProject } from '../emitter/node-project'
import { generateJavaSpringProject } from '../emitter/java-spring-project'
import { writeGeneratedAccess, localImports } from './generatedAccess'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/** Fase 2 da auditoria de 04/12 (correção do código exportado). */

const f = (id: string, model: string, col: string, type: string, pk = false) =>
  ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, is_primary_key: pk })

const raw = (extra: Record<string, any> = {}) => ({
  project: { id: 'p1', name: 'Vendas', slug: 'vendas' },
  auth_config: { auth_type: 'database', table_name: 'usuarios', email_column: 'email', password_column: 'hash_senha', hash_format: 'bcrypt' },
  models: [
    { id: 'm-prod', db_table_name: 'produtos', display_name: 'Produtos', db_schema_name: 'public' },
    { id: 'm-ped', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public' },
    { id: 'm-usr', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public' },
  ],
  fields: [
    f('p1', 'm-prod', 'id', 'integer', true), f('p2', 'm-prod', 'codigo', 'varchar(20)'), f('p3', 'm-prod', 'preco', 'numeric(10,2)'), f('p4', 'm-prod', 'criado_em', 'timestamptz'),
    f('d1', 'm-ped', 'id', 'integer', true), f('d2', 'm-ped', 'produto_id', 'integer'), f('d3', 'm-ped', 'data_pedido', 'timestamp with time zone'),
    f('u1', 'm-usr', 'id', 'integer', true), f('u2', 'm-usr', 'email', 'varchar(200)'), f('u3', 'm-usr', 'hash_senha', 'varchar'),
  ],
  relations: [{ id: 'r1', from_model_id: 'm-ped', to_model_id: 'm-prod', from_field_id: 'd2', to_field_id: 'p1' }],
  views: [
    { id: 'v1', slug: 'produtos', name: 'Produtos', logic_type: 'pesquisa_cadastro', model_id: 'm-prod', layout_config: {} },
    { id: 'v2', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'm-ped', layout_config: {} },
  ],
  ...extra,
})

describe('app Node (PostgreSQL): código gerado rodando', () => {
  const dir = join(__dirname, '.tmp-gen-phase2')
  const calls: Array<{ sql: string; params: any[] }> = []
  const g = globalThis as any
  let files: Map<string, string>
  let produtos: any

  beforeAll(async () => {
    files = generateNodeProject(parseMetaBuilderJSON(raw(), 'postgres'))
    mkdirSync(dir, { recursive: true })
    writeGeneratedAccess(dir, files)
    writeFileSync(join(dir, 'session.ts'), 'export async function getSessionUser() { return { email: "ana@x.com", attrs: {} } }\n')
    writeFileSync(join(dir, 'db.ts'), "export async function query(sql: string, params?: any[]) {\n  (globalThis as any).__calls.push({ sql, params: params || [] })\n  return { rows: [{ id: 1, codigo: 'A', __mb_total: '42' }] }\n}\nexport async function runInTransaction(fn: any) { return fn() }\nexport async function tolerate(fn: any, _w: string) { try { await fn() } catch {} }\n")
    writeFileSync(join(dir, 'produtos.ts'), localImports(files.get('app/actions/produtos.ts')!))
    g.__calls = calls
    produtos = await import(/* @vite-ignore */ join(dir, 'produtos.ts'))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('número só em coluna numérica: "1.000" num varchar fica texto; "1.234,56" num numeric vira 1234.56', async () => {
    calls.length = 0
    await produtos.createProdutos({ codigo: '1.000', preco: '1.234,56' })
    const insert = calls.find(c => /^INSERT/i.test(c.sql))!
    expect(insert.params).toContain('1.000')
    expect(insert.params).toContain(1234.56)
  })

  it('coluna decimal sem vírgula: o ponto é o decimal ("-23.550" é uma latitude); dois pontos só podem ser milhar', async () => {
    calls.length = 0
    await produtos.createProdutos({ codigo: 'a', preco: '-23.550' })
    expect(calls.find(c => /^INSERT/i.test(c.sql))!.params).toContain(-23.55)
    calls.length = 0
    await produtos.createProdutos({ codigo: 'b', preco: '1.234.567' })
    expect(calls.find(c => /^INSERT/i.test(c.sql))!.params).toContain(1234567)
  })

  it('a página vem do banco: ordenação permitida, LIMIT/OFFSET e total; coluna desconhecida cai na ordem padrão', async () => {
    calls.length = 0
    const pg = await produtos.getProdutosPage({ sortBy: 'codigo', sortOrder: 'desc', page: 3, limit: 10 })
    expect(pg.total).toBe(42)
    expect(pg.rows[0]).not.toHaveProperty('__mb_total')
    const sql = calls[calls.length - 1].sql
    expect(sql).toContain('ORDER BY "codigo" DESC NULLS LAST')
    expect(sql).toContain('LIMIT 10 OFFSET 20')
    expect(sql).toContain('COUNT(*) OVER() AS "__mb_total"')
    await produtos.getProdutosPage({ sortBy: 'codigo"; DROP TABLE x; --', page: 1, limit: 10 })
    // ordem padrão: os mais recentes pela coluna de criação (e não pela chave sozinha)
    expect(calls[calls.length - 1].sql).toContain('ORDER BY "criado_em" DESC NULLS LAST, "id" DESC')
    expect(calls[calls.length - 1].sql).not.toContain('DROP')
  })

  it('a lista usa a página do banco; o formulário mantém a hora de timestamptz; exclusão que falha aparece', () => {
    const list = files.get('app/(protected)/produtos/page.tsx')!
    expect(list).toContain('getProdutosPage({ filters: pageFilters, sortBy, sortOrder, page, limit })')
    expect(list).toContain('const paginatedData = serverSide ? filteredData : filteredData.slice((page - 1) * limit, page * limit)')
    const detail = [...files].filter(([p, s]) => p.includes('/pedidos/') && s.includes('name="data_pedido"')).map(([, s]) => s)
    expect(detail.length).toBeGreaterThan(0)
    for (const s of detail) expect(s.slice(s.indexOf('name="data_pedido"'), s.indexOf('name="data_pedido"') + 200)).toContain('type="datetime-local"')
    expect(files.get('components/ui/DeleteButton.tsx') ?? [...files.values()].find(s => s.includes('res.__bpmError || \'Não foi possível excluir o registro.\''))).toBeTruthy()
  })
})

describe('automações "Depois de..." só depois do commit', () => {
  it('Node: o cliente do banco adia para depois do COMMIT e o motor usa afterCommit', () => {
    const flow = { id: 'w', name: 'Avisa', is_active: true, flow_data: { nodes: [{ id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'm-prod' } }], edges: [] } }
    for (const db of ['postgres', 'oracle'] as const) {
      const files = generateNodeProject(parseMetaBuilderJSON(raw({ bpm_workflows: [flow] }), db))
      const dbts = files.get('app/actions/db.ts')!
      expect(dbts, db).toContain('export function afterCommit(fn: () => void): void')
      expect(dbts, db).toContain('runAfter(store.after)')
      expect(files.get('lib/bpm/runtime.ts'), db).toContain('afterCommit(() =>')
    }
  })
})

describe('Oracle no app Node', () => {
  it('sem engolir exceções, sem alterar ArrayBuffer fora do Node 24, duas grafias por coluna e busca filtrada no banco', () => {
    const files = generateNodeProject(parseMetaBuilderJSON(raw(), 'oracle'))
    const dbts = files.get('app/actions/db.ts')!
    expect(dbts).toContain('nodeMajor >= 24')
    expect(dbts).toContain('process.exit(1)')
    expect(dbts).not.toContain('normalized[k.toUpperCase()] = val')
    expect(files.get('app/actions/produtos.ts')).toContain('UPPER(TO_CHAR(')
    expect(files.get('app/actions/autocomplete.ts')).not.toContain('limit: 5000')
  })
})

describe('Java: Flyway instala num banco vazio', () => {
  const access = {
    enabled: true, ui: {}, roles: [{ id: '1', name: 'Administrador' }], permissions: [], userRoles: [],
  }
  for (const db of ['postgres', 'oracle'] as const) {
    it(db + ': chave gerada pelo banco, tipos fiéis, FK, e-mail único; acesso na V2 sem spring.sql.init', () => {
      const files = generateJavaSpringProject(parseMetaBuilderJSON(raw({ access_admin: access }), db, { backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true, generateMigrations: true, migrationEngine: 'flyway' } as any))
      const v1 = files.get('backend/src/main/resources/db/migration/V1__init.sql')!
      expect(v1).toMatch(db === 'oracle' ? /id NUMBER\(19\) GENERATED BY DEFAULT ON NULL AS IDENTITY PRIMARY KEY/ : /id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY/)
      expect(v1).toContain(db === 'oracle' ? 'NUMBER(10,2)' : 'NUMERIC(10,2)')
      expect(v1).toContain(db === 'oracle' ? 'VARCHAR2(20)' : 'VARCHAR(20)')
      if (db === 'postgres') expect(v1).toContain('TIMESTAMPTZ')
      expect(v1).toMatch(/FOREIGN KEY \(produto_id\) REFERENCES produtos \(id\)/)
      expect(v1).toMatch(/email VARCHAR2?\(200\)[^,\n]* UNIQUE/)
      const v2 = files.get('backend/src/main/resources/db/migration/V2__access_control.sql')!
      expect(v2).toBeTruthy()
      if (db === 'oracle') expect(v2).toContain('IF SQLCODE != -955 THEN RAISE; END IF;')
      const props = files.get('backend/src/main/resources/application.properties')!
      expect(props).not.toContain('spring.sql.init.mode=always')
      expect(props).toContain('spring.flyway.enabled=true')
    })
  }

  it('o BpmService adia o "Depois de..." para depois do commit da transação', () => {
    const flow = { id: 'w', name: 'Avisa', is_active: true, flow_data: { nodes: [{ id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'm-prod' } }], edges: [] } }
    const files = generateJavaSpringProject(parseMetaBuilderJSON(raw({ bpm_workflows: [flow] }), 'postgres', { backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true } as any))
    const svc = [...files].find(([p]) => p.endsWith('bpm/BpmService.java'))![1]
    expect(svc).toContain('public void afterCommit() { run.run(); }')
  })
})
