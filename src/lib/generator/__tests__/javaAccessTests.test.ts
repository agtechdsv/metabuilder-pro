import { describe, it, expect, vi } from 'vitest'
import { buildProjectSource } from '../projectSource'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/**
 * Projeto Java com regra de acesso (linha, tabela fechada ou auditoria) ficava sem nenhum teste gerado, porque os testes de exemplo
 * montam o serviço sem usuário. Agora sai o AccessRulesTest: confere as regras de cada tabela sem Spring e sem banco.
 * Também cobre a segurança da API: documentação (Swagger) só liberada quando ligada, e a migração sem tabela repetida.
 */
const f = (id: string, model: string, col: string, type: string, pk = false) =>
  ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, is_primary_key: pk })
function fakeSupabase(data: Record<string, any>) {
  return { from: (table: string) => { const rows = data[table]; const chain: any = {
    select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
    single: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
    maybeSingle: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
    then: (res: any) => res({ data: Array.isArray(rows) ? rows : rows ? [rows] : [], error: null }) }; return chain } } as any
}
const usuarios = { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public', fields: [f('u1', 'mu', 'id', 'integer', true), f('u2', 'mu', 'email', 'varchar'), f('u3', 'mu', 'hash_senha', 'varchar')] }
const models = () => [
  { id: 'mc', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', can_delete: false,
    row_policy: { rules: [{ id: 'r1', column: 'vendedor_email', op: 'eq', source: 'user.email', bypass: { source: 'user.attr', attr: 'perfil', values: ['admin'] } }, { id: 'r2', column: 'regiao', op: 'in', source: 'user.attr', attr: 'regioes' }] },
    fields: [f('a', 'mc', 'id', 'integer', true), f('b', 'mc', 'vendedor_email', 'varchar'), f('c', 'mc', 'regiao', 'varchar')] },
  { id: 'mn', db_table_name: 'notas', display_name: 'Notas', db_schema_name: 'public', fields: [f('n1', 'mn', 'id', 'integer', true), f('n2', 'mn', 'texto', 'text')] },
  usuarios,
]
const world = () => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: 'postgres' },
  models: models(),
  ui_views: [{ id: 'v1', slug: 'clientes', name: 'Clientes', logic_type: 'list', model_id: 'mc', layout_config: {}, ui_components: [] }],
  relations: [], project_enumerations: [],
  project_auth_config: { auth_type: 'database', db_table_name: 'usuarios', db_email_column: 'email', db_password_column: 'hash_senha', db_password_hash_type: 'bcrypt', ui_config: { table_access: { closed: true, open: ['clientes', 'usuarios'] } } },
})
const gen = async (extra: Record<string, unknown> = {}) =>
  (await buildProjectSource(world(), { projectId: 'p1', backendStack: 'java-spring', javaGroupId: 'com.vendas', dbStack: 'postgres', dbConnectionString: 'postgresql://u:p@h:5432/d', jwtEnabled: true, generateServiceTests: true, generateControllerTests: true, ...extra } as any)).files

describe('backend Java com regras de acesso: testes gerados', () => {
  it('gera o AccessRulesTest (sem Spring e sem banco) com a tabela fechada, a regra por linha e a permissão desligada', async () => {
    const files = await gen()
    const t = files.get('backend/src/test/java/com/vendas/access/AccessRulesTest.java')!
    expect(t).toBeTruthy()
    expect(t).toContain('new AccessRules()')
    expect(t).not.toContain('@SpringBootTest')
    expect(t).not.toContain('@WebMvcTest')
    // tabela fechada pelo "bloquear por padrão"
    expect(t).toMatch(/for \(String t : new String\[\] \{"notas"\}\) \{\s+assertThat\(rules\.resolve\(t, COMUM\)\.denied\(\)\)/)
    // permissão de excluir desligada no projeto
    expect(t).toContain('naoPermiteExcluir')
    expect(t).toContain('new String[] {"clientes"}')
    expect(t).toContain('.canDelete()')
    // regra por linha: o usuário com dados leva o e-mail e as colunas que as regras pedem
    expect(t).toContain('regraPorLinha_clientes')
    expect(t).toContain('"regioes", "1"')
    expect(t).toContain('new CurrentUser("teste@exemplo.com", "Usuário Teste"')
  })

  it('sem regras de acesso o gerador segue com os testes de exemplo (sem AccessRulesTest)', async () => {
    const w = fakeSupabase({
      projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: 'postgres' },
      models: [{ id: 'mc', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', fields: [f('a', 'mc', 'id', 'integer', true), f('b', 'mc', 'nome', 'varchar')] }],
      ui_views: [], relations: [], project_enumerations: [], project_auth_config: { auth_type: 'none', ui_config: {} },
    })
    const files = (await buildProjectSource(w, { projectId: 'p1', backendStack: 'java-spring', javaGroupId: 'com.vendas', dbStack: 'postgres', dbConnectionString: 'postgresql://u:p@h:5432/d', jwtEnabled: true, generateServiceTests: true, generateControllerTests: true } as any)).files
    expect(files.get('backend/src/test/java/com/vendas/access/AccessRulesTest.java')).toBeUndefined()
    expect(files.get('backend/src/test/java/com/vendas/controllers/ClientesControllerTest.java')).toBeTruthy()
  })
})

describe('backend Java: documentação (Swagger) só é liberada quando ligada', () => {
  it('o SecurityConfig libera sem login só /api/auth e, com SWAGGER_ENABLED, os caminhos da documentação', async () => {
    const files = await gen()
    const sec = files.get('backend/src/main/java/com/vendas/config/SecurityConfig.java')!
    expect(sec).toContain('@Value("${springdoc.swagger-ui.enabled:false}")')
    expect(sec).toContain('auth.requestMatchers("/api/auth/**").permitAll();')
    expect(sec).toMatch(/if \(swaggerEnabled\) \{\s+auth\.requestMatchers\("\/swagger-ui\/\*\*"/)
    expect(sec).not.toMatch(/requestMatchers\("\/api\/auth\/\*\*", "\/swagger-ui/)
    expect(sec).toContain('auth.anyRequest().authenticated();')
  })
})

describe('migração Flyway/Liquibase: a mesma tabela só é criada uma vez', () => {
  const dup = () => fakeSupabase({
    projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: 'oracle' },
    models: [
      { id: 'm1', db_table_name: 'mb_role_permissions', display_name: 'MbRolePermissions', db_schema_name: 'public', fields: [f('a', 'm1', 'id', 'integer', true), f('b', 'm1', 'role_id', 'integer')] },
      { id: 'm2', db_table_name: 'mb_role_permissions', display_name: 'MbRolePermissions', db_schema_name: 'public', fields: [f('c', 'm2', 'id', 'integer', true), f('d', 'm2', 'role_id', 'integer')] },
      { id: 'm3', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', fields: [f('e', 'm3', 'id', 'integer', true)] },
    ],
    ui_views: [], relations: [], project_enumerations: [], project_auth_config: { auth_type: 'none', ui_config: {} },
  })
  const run = async (engine: string) => (await buildProjectSource(dup(), { projectId: 'p1', backendStack: 'java-spring', javaGroupId: 'com.vendas', dbStack: 'oracle', dbConnectionString: 'jdbc:oracle:thin:@h:1521/x', generateMigrations: true, migrationEngine: engine } as any)).files

  it('Flyway (Oracle): um CREATE TABLE por tabela', async () => {
    const sql = (await run('flyway')).get('backend/src/main/resources/db/migration/V1__init.sql')!
    expect((sql.match(/CREATE TABLE mb_role_permissions/gi) || []).length).toBe(1)
    expect((sql.match(/CREATE TABLE clientes/gi) || []).length).toBe(1)
  })

  it('Liquibase: um createTable por tabela', async () => {
    const yaml = (await run('liquibase')).get('backend/src/main/resources/db/changelog/db.changelog-master.yaml')!
    expect((yaml.match(/tableName: mb_role_permissions/g) || []).length).toBe(1)
  })
})
