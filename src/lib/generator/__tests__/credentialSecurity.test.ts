import { describe, it, expect, vi } from 'vitest'
import ts from 'typescript'
import { buildProjectSource } from '../projectSource'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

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

const world = () => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: 'postgres' },
  models: [
    { id: 'mc', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', fields: [f('a', 'mc', 'id', 'integer', true), f('b', 'mc', 'nome', 'varchar')] },
    { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public', fields: [f('c', 'mu', 'id', 'integer', true), f('d', 'mu', 'email', 'varchar'), f('e', 'mu', 'hash_senha', 'varchar'), f('g', 'mu', 'nome', 'varchar')] },
  ],
  ui_views: [{ id: 'v1', slug: 'clientes', name: 'Clientes', logic_type: 'list', model_id: 'mc', layout_config: {}, ui_components: [] }],
  relations: [],
  project_enumerations: [],
  project_auth_config: { auth_type: 'database', db_table_name: 'usuarios', db_email_column: 'email', db_password_column: 'hash_senha', db_password_hash_type: 'bcrypt', ui_config: {} },
})

const syntax = (src: string) => (ts.transpileModule(src, { reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext } }).diagnostics || []).length === 0

describe('app Node exportado: a senha da tabela de login não sai pelas actions', () => {
  for (const stack of ['postgres', 'oracle', 'mysql', 'sqlserver', 'supabase'] as const) {
    it(`${stack}: leituras sem a coluna da senha, filtros sem ela e login por módulo só do servidor`, async () => {
      const { files } = await buildProjectSource(world(), { projectId: 'p1', dbStack: stack })
      const users = files.get('app/actions/usuarios.ts')!
      expect(syntax(users)).toBe(true)
      // nenhuma leitura devolve a coluna: nada de SELECT * e a lista de colunas lidas não tem a senha
      expect(users).not.toMatch(/SELECT \*/i)
      expect(users).not.toContain(".select('*')")
      const readSets = users.match(/const allowedColumns = new Set\(\[[^\]]*\]\)/)![0]
      expect(readSets).not.toContain('hash_senha')
      // gravar continua possível (cadastro do usuário), mas senha em branco no formulário não apaga a atual
      expect(users).toContain('const writableColumns = new Set(')
      expect(users).toContain('secretColumns.has(k)')
      // a tabela que não é de login segue igual
      expect(files.get('app/actions/clientes.ts')!).not.toContain('writableColumns')

      // o login busca por um módulo fora de app/actions (arquivo "use server" é endpoint público)
      const lib = files.get('lib/auth-user.ts')!
      expect(syntax(lib)).toBe(true)
      expect(lib).not.toContain("'use server'")
      expect(lib).toContain('findAuthUsers')
      const login = files.get('app/api/login/route.ts')!
      expect(login).toContain("from '@/lib/auth-user'")
      expect(login).not.toContain('ByField')
      expect(syntax(login)).toBe(true)
    })
  }

  it('login: sem comparar a senha em texto puro e com cookies Secure em HTTPS', async () => {
    const { files } = await buildProjectSource(world(), { projectId: 'p1' })
    const login = files.get('app/api/login/route.ts')!
    expect(login).not.toContain('isValid = (password === dbHash)')
    expect(login).toContain('isValid = false')
    expect(login).toContain('function isHttps(')
    expect(login).toContain('x-forwarded-proto')
    // todo cookie definido pelo login leva o secure
    const sets = (login.match(/cookies\.set\(/g) || []).length
    const secures = (login.match(/secure: isHttps\(request\)/g) || []).length
    expect(sets).toBeGreaterThan(0)
    expect(secures).toBe(sets)
    // a sessão assinada continua httpOnly
    expect(login).toMatch(/mb_session[\s\S]{0,80}httpOnly: true/)
  })
})

describe('backend Java exportado: senha fora da API, filtros e ordenação seguros, Swagger desligado por padrão', () => {
  const gen = async () =>
    (await buildProjectSource(world(), { projectId: 'p1', backendStack: 'java-spring', javaGroupId: 'com.vendas', dbStack: 'postgres', dbConnectionString: 'postgresql://crm:x@localhost:5432/crm', jwtEnabled: true } as any)).files
  const java = (files: Map<string, string>, p: string) => files.get(`backend/src/main/java/com/vendas/${p}`)!

  it('a entidade de login aceita a senha na gravação mas não a devolve; as outras entidades seguem iguais', async () => {
    const files = await gen()
    expect(java(files, 'entities/Usuarios.java')).toContain('@JsonProperty(value = "hash_senha", access = JsonProperty.Access.WRITE_ONLY)')
    expect(java(files, 'entities/Usuarios.java')).toContain('@JsonProperty("email")')
    expect(java(files, 'entities/Clientes.java')).not.toContain('WRITE_ONLY')
  })

  it('a senha não vira filtro (descobrir o hash por prefixo) nem coluna de ordenação', async () => {
    const files = await gen()
    expect(java(files, 'specifications/UsuariosSpec.java')).not.toContain('hash_senha')
    expect(java(files, 'specifications/UsuariosSpec.java')).toContain('"email"')
    const svc = java(files, 'services/UsuariosService.java')
    expect(svc).not.toContain('hashSenha')
    expect(svc).toContain('Map.entry("email", "email")')
  })

  it('o serviço limita o tamanho da página e só ordena por coluna conhecida', async () => {
    const files = await gen()
    const svc = java(files, 'services/ClientesService.java')
    // a regra mora num lugar só (services/Paging.java); cada serviço declara as colunas que aceita em sort
    const paging = java(files, 'services/Paging.java')
    expect(paging).toContain('MAX_PAGE_SIZE = 200')
    expect(paging).toContain('sortable.get(')
    expect(svc).toContain('Paging.of(page, size, sort, SORTABLE)')
    expect(svc).toContain('private static final Map<String, String> SORTABLE')
    expect(svc).not.toContain('Sort.by(sort)')
    expect(svc).toContain('repository.findAll(pageOf(page, size, sort))')
  })

  it('Swagger/OpenAPI só liga com SWAGGER_ENABLED=true', async () => {
    const props = (await gen()).get('backend/src/main/resources/application.properties')!
    expect(props).toContain('springdoc.api-docs.enabled=${SWAGGER_ENABLED:false}')
    expect(props).toContain('springdoc.swagger-ui.enabled=${SWAGGER_ENABLED:false}')
  })
})

describe('modelo repetido não quebra o app exportado (autocomplete e ai-db)', () => {
  it('a mesma tabela duas vezes gera um só import, uma só chave e uma só entrada na lista do ai-db', async () => {
    const dup = fakeSupabase({
      projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: 'postgres' },
      models: [
        { id: 'mc', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', fields: [f('a', 'mc', 'id', 'integer', true), f('b', 'mc', 'nome', 'varchar')] },
        { id: 'm1', db_table_name: 'mb_role_permissions', display_name: 'MbRolePermissions', db_schema_name: 'public', fields: [f('r1', 'm1', 'id', 'integer', true), f('r2', 'm1', 'role_id', 'integer')] },
        { id: 'm2', db_table_name: 'mb_role_permissions', display_name: 'MbRolePermissions', db_schema_name: 'public', fields: [f('s1', 'm2', 'id', 'integer', true), f('s2', 'm2', 'role_id', 'integer')] },
      ],
      ui_views: [{ id: 'v1', slug: 'clientes', name: 'Clientes', logic_type: 'list', model_id: 'mc', layout_config: {}, ui_components: [] }],
      relations: [], project_enumerations: [],
      project_auth_config: { auth_type: 'none', ui_config: {} },
    })
    const { files } = await buildProjectSource(dup, { projectId: 'p1' })
    const ac = files.get('app/actions/autocomplete.ts')!
    // mb_role_permissions sem tela é tabela interna: fica fora da busca (o navegador escolhe a tabela); clientes entra uma vez
    expect((ac.match(/^import \{ getMbRolePermissions/gm) || []).length).toBe(0)
    expect((ac.match(/"mb_role_permissions"/g) || []).length).toBe(0)
    expect((ac.match(/"clientes": \{ list/g) || []).length).toBe(1)
    const ai = files.get('app/api/ai-db/route.ts')
    if (ai) expect((ai.match(/"mb_role_permissions"/g) || []).length).toBe(1)
    expect(syntax(ac)).toBe(true)
  })
})

describe('login e filtros: redirecionamento só interno e coluna da senha fora do filtro com ponto', () => {
  it('o redirect do login aceita só caminho deste app', async () => {
    const { files } = await buildProjectSource(world(), { projectId: 'p1' })
    const login = files.get('app/api/login/route.ts')!
    expect(login).toContain('function safeRedirect(')
    expect(login).not.toContain("searchParams.get('redirect') || '/'")
    // executa o código gerado: caminho interno passa; site externo e variações viram "/"
    const src = /function safeRedirect[\s\S]*?\n}\n/.exec(login)![0].replace(/\(value: string \| null\): string/, '(value)')
    const safe = new Function(src + '; return safeRedirect')()
    expect(safe('/pedidos?x=1')).toBe('/pedidos?x=1')
    for (const bad of ['https://site-falso.com', '//site-falso.com', '/\\site-falso.com', 'javascript:alert(1)', '', null]) expect(safe(bad)).toBe('/')
  })

  it('PostgreSQL: o filtro "tabela.coluna" não aceita a coluna da senha', async () => {
    const { files } = await buildProjectSource(world(), { projectId: 'p1', dbStack: 'postgres' })
    const users = files.get('app/actions/usuarios.ts')!
    expect(users).toContain('const deniedFilterColumns = new Set<string>(["hash_senha"])')
    expect(users).toContain('if (deniedFilterColumns.has(tCol)) continue')
    // também nas outras tabelas (o EXISTS com JOIN chega à coluna da tabela de login)
    expect(files.get('app/actions/clientes.ts')!).toContain('deniedFilterColumns = new Set<string>(["hash_senha"])')
  })
})
