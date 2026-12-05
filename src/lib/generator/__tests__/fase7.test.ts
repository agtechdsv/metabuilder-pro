import { describe, it, expect } from 'vitest'
import { generateActions } from '../layers/actions'

/** Fase 7 (docs/fase7-primeira-impressao-2026-12-05.md): ajustes de primeira impressão do código exportado. */
const field = (dbColumn: string, dataType: string, isPrimary = false) => ({ name: dbColumn, dbColumn, isPrimary, dataType, type: 'string' }) as any
const clientes = { name: 'Clientes', dbTable: 'CLIENTES', fields: [field('ID', 'NUMBER', true), field('NOME', 'VARCHAR2'), field('CODIGO_DATA', 'VARCHAR2'), field('NASCIMENTO', 'DATE')] } as any

describe('B2: Oracle Node não converte texto com cara de data numa coluna de texto', () => {
  it('a ação informa as colunas de texto e o cliente do banco as deixa como texto', () => {
    const files = new Map<string, string>()
    generateActions({ models: [clientes], routes: [], dbStack: 'oracle', bpm: undefined } as any, files)
    const actions = [...files].find(([k]) => /clientes/i.test(k) && k.startsWith('app/actions/'))![1]
    expect(actions).toContain('const TEXT_COLS: string[] = ["NOME","CODIGO_DATA"]')
    expect(actions).toContain('{ ...clean, __mbTextCols: TEXT_COLS }')
    expect(actions).toContain('{ ...clean, id, __mbTextCols: TEXT_COLS }')
    const db = files.get('app/actions/db.ts')!
    expect(db).toContain("if (k === '__mbTextCols') continue;")
    expect(db).toContain('textCols.has(k.toLowerCase())')
  })
})

describe('B6: tabelas internas (mb_logs...) só do sistema também na API do Java', () => {
  it('mb_logs sem tela vira systemOnly no mb-access.json', async () => {
    const { parseMetaBuilderJSON } = await import('../parser')
    const { generateJavaSpringProject } = await import('../emitter/java-spring-project')
    const f = (id: string, model: string, col: string, type: string, pk = false) => ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, is_primary_key: pk })
    const raw = {
      project: { id: 'p1', name: 'Vendas', slug: 'vendas' },
      auth_config: { auth_type: 'database', table_name: 'usuarios', email_column: 'email', password_column: 'senha', hash_format: 'bcrypt' },
      models: [
        { id: 'mp', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', row_policy: { rules: [{ id: 'r', column: 'vendedor', op: 'eq', source: 'user.attr', attr: 'vendedor' }] } },
        { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public' },
        { id: 'ml', db_table_name: 'mb_logs', display_name: 'MbLogs', db_schema_name: 'public' },
      ],
      fields: [f('p1', 'mp', 'id', 'integer', true), f('p2', 'mp', 'vendedor', 'varchar'), f('u1', 'mu', 'id', 'integer', true), f('u2', 'mu', 'email', 'varchar'), f('u3', 'mu', 'senha', 'varchar'), f('l1', 'ml', 'id', 'integer', true), f('l2', 'ml', 'msg', 'text')],
      relations: [],
      views: [{ id: 'v', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'mp', layout_config: {} }],
    }
    const files = generateJavaSpringProject(parseMetaBuilderJSON(raw as any, 'postgres', { backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true } as any))
    const cfg = JSON.parse(files.get('backend/src/main/resources/mb-access.json')!)
    expect(cfg.tables.find((t: any) => t.table === 'mb_logs')).toMatchObject({ systemOnly: true })
    expect(cfg.tables.find((t: any) => t.table === 'pedidos')).toMatchObject({ systemOnly: false })
  })
})

describe('B8: SQL fora do log por padrão', () => {
  it('Node (PG e Oracle) só loga o SQL com DB_LOG_SQL=1 (ou consulta lenta); Java com o SQL do Hibernate em WARN', async () => {
    for (const dbStack of ['postgres', 'oracle']) {
      const files = new Map<string, string>()
      generateActions({ models: [clientes], routes: [], dbStack, bpm: undefined } as any, files)
      const db = files.get('app/actions/db.ts')!
      expect(db).toContain("if (process.env.DB_LOG_SQL === '1') console.log('Executed query'")
      expect(db.match(/console\.log\('Executed query'/g)).toHaveLength(1)
    }
  })
})
