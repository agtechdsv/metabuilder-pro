import { describe, it, expect } from 'vitest'
import { parseMetaBuilderJSON } from '../parser'
import { generateJavaSpringProject } from '../emitter/java-spring-project'
import { inactiveUserCheck } from '../emitter/auth-flow'
import { getGeneratorDictionary } from '../i18n'
import { buildProjectSource } from '../projectSource'

/**
 * Segunda rodada de correções do gerador:
 *  - POST no backend Java não pode sobrescrever um registro existente só porque o cliente mandou o id;
 *  - o login não deixa entrar usuário desativado no cadastro;
 *  - a busca do Autocomplete só usa colunas reais da tabela (nunca a da senha).
 */
const f = (id: string, model: string, col: string, type: string, extra: Record<string, unknown> = {}) =>
  ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, ...extra })

describe('backend Java: POST não sobrescreve registro existente', () => {
  const raw = () => ({
    project: { id: 'p1', name: 'Vendas', slug: 'vendas' },
    models: [
      { id: 'm1', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public' },
      { id: 'm2', db_table_name: 'paises', display_name: 'Paises', db_schema_name: 'public' },
      { id: 'm3', db_table_name: 'contadores', display_name: 'Contadores', db_schema_name: 'public' },
      { id: 'm4', db_table_name: 'itens', display_name: 'Itens', db_schema_name: 'public' },
    ],
    fields: [
      f('a1', 'm1', 'id', 'uuid', { is_primary_key: true, default_value: 'gen_random_uuid()' }), f('a2', 'm1', 'nome', 'text'),
      f('b1', 'm2', 'sigla', 'varchar', { is_primary_key: true }), f('b2', 'm2', 'nome', 'text'),
      f('c1', 'm3', 'id', 'integer', { is_primary_key: true }), f('c2', 'm3', 'nome', 'text'),
      f('d1', 'm4', 'pedido_id', 'uuid', { is_primary_key: true }), f('d2', 'm4', 'produto_id', 'uuid', { is_primary_key: true }), f('d3', 'm4', 'qtd', 'integer'),
    ],
    relations: [], views: [],
  })
  const files = generateJavaSpringProject(parseMetaBuilderJSON(raw(), 'postgres', { backendStack: 'java-spring', javaGroupId: 'com.vendas' } as any))
  const ctl = (n: string) => files.get(`backend/src/main/java/com/vendas/controllers/${n}Controller.java`)!
  const create = (n: string) => ctl(n).split('public ResponseEntity<?> create(')[1].split('@PutMapping')[0]

  it('chave gerada pelo banco (UUID ou número): o id vindo do cliente é descartado antes de gravar', () => {
    expect(create('Clientes')).toContain('entity.setId(null);')
    expect(create('Contadores')).toContain('entity.setId(null);')
    expect(create('Clientes').indexOf('entity.setId(null);')).toBeLessThan(create('Clientes').indexOf('service.save(entity)'))
  })

  it('chave informada por quem cadastra (sigla): se já existe responde 409 em vez de sobrescrever', () => {
    const body = create('Paises')
    expect(body).toContain('entity.getSigla() != null && service.findById(entity.getSigla()).isPresent()')
    expect(body).toContain('status(409)')
  })

  it('chave composta: se já existe responde 409', () => {
    expect(create('Itens')).toContain('entity.getId() != null && service.findById(entity.getId()).isPresent()')
  })
})

describe('login do app exportado: usuário inativo', () => {
  it('coluna "ativo": bloqueia só o valor explicitamente desligado, depois de conferir a senha', () => {
    const code = inactiveUserCheck([{ dbColumn: 'id' }, { dbColumn: 'email' }, { dbColumn: 'ativo' }])
    expect(code).toContain("user?.['ativo']")
    expect(code).toContain('if (isOff) {')
    expect(code).toContain("/login?error=inactive")
  })

  it('coluna "bloqueado": bloqueia o valor ligado', () => {
    const code = inactiveUserCheck([{ dbColumn: 'id' }, { dbColumn: 'bloqueado' }])
    expect(code).toContain('if (isOn) {')
  })

  it('sem coluna de situação: não muda nada no login', () => {
    expect(inactiveUserCheck([{ dbColumn: 'id' }, { dbColumn: 'email' }])).toBe('')
  })

  it('a tela de login tem a mensagem nos 3 idiomas', () => {
    for (const lang of ['pt', 'en', 'es']) expect((getGeneratorDictionary(lang) as any).login.err_inactive).toBeTruthy()
  })
})

describe('busca do Autocomplete: só colunas reais da tabela', () => {
  function fakeSupabase(data: Record<string, any>) {
    return { from: (table: string) => { const rows = data[table]; const chain: any = {
      select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
      single: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
      maybeSingle: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
      then: (res: any) => res({ data: Array.isArray(rows) ? rows : rows ? [rows] : [], error: null }) }; return chain } } as any
  }
  const world = fakeSupabase({
    projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: 'postgres' },
    models: [{ id: 'm1', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public',
      fields: [f('a', 'm1', 'id', 'uuid', { is_primary_key: true }), f('b', 'm1', 'email', 'varchar'), f('c', 'm1', 'hash_senha', 'varchar')] }],
    ui_views: [], relations: [], project_enumerations: [],
    project_auth_config: { auth_type: 'database', table_name: 'usuarios', email_column: 'email', password_column: 'hash_senha', hash_format: 'bcrypt' },
  })
  const opts = { projectId: 'p1', backendStack: 'node', dbStack: 'postgres', dbConnectionString: 'postgresql://u:p@h:5432/d', authStrategy: 'database' }

  it('lista as colunas permitidas por tabela, sem a coluna da senha, e confere antes de consultar', async () => {
    const { files } = await buildProjectSource(world, opts as any)
    const action = files.get('app/actions/autocomplete.ts')!
    expect(action).toContain('const COLUMNS: Record<string, string[]> = {')
    expect(action).toMatch(/"usuarios": \["id","email"\]/)
    expect(action).not.toContain('hash_senha')
    expect(action).toContain('!colsOk(String(table')
  })
})
