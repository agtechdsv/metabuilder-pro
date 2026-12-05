import type { AppAST, ModelNode } from '../ast'
import { credentialColumns, cascadeDeleteStatements, cascadeLinksFor } from '../layers/actions'
import { writableTables, internalTables, appHasLogin } from '../layers/tableGuard'

const guardTableLists = (ast: AppAST) => ({ writable: writableTables(ast), internal: internalTables(ast), login: appHasLogin(ast) })

/**
 * Testes que vão DENTRO do app exportado (tests/*.test.ts, Vitest) e rodam sem banco, sem SMTP e sem rede: `npm test`.
 * O banco, a sessão e a API são trocados por dublês dentro de cada teste.
 *
 *  - guarda de sessão e de tabelas (o que o navegador pode ler e gravar);
 *  - limite de tentativas do login;
 *  - ações de uma tabela de verdade (Node com PostgreSQL ou Oracle): sem sessão nada roda, texto continua texto, decimal com ponto, a página só
 *    ordena por coluna da tabela, e a exclusão de um registro em uso é recusada sem apagar nada;
 *  - releitura do cadastro da sessão: uma vez por minuto, sem ciclo (montar as permissões pede a sessão de novo);
 *  - banco de verdade (opcional): com TEST_DATABASE_URL (PostgreSQL) ou TEST_DB_CONNECTION_STRING/TEST_DB_USER/TEST_DB_PASSWORD (Oracle), lê uma
 *    página de uma tabela pelas ações do app (só leitura). Sem as variáveis, o teste fica pulado.
 *
 * Não há teste de CRUD contra banco real: exigiria um banco no CI de quem recebe o projeto.
 */

const bare = (t: string) => String(t || '').split('.').pop()!.toLowerCase()

/** Tabela usada nos testes das ações: tem tela, cria registros, sem regra por linha, sem automação e com uma coluna de texto comum. */
function probeModel(ast: AppAST, writable: string[]): { model: ModelNode; file: string; textCol: string | null; sortCol: string; decimalCol: string | null } | null {
  const hooked = new Set((ast.bpm?.hookedTables || []).map(t => bare(t)))
  for (const m of ast.models) {
    const t = bare(m.dbTable)
    if (!writable.includes(t) || hooked.has(t) || m.canCreate === false) continue
    if (m.rowPolicy && m.rowPolicy.rules.length > 0) continue
    if (m.fields.some(f => f.isPrimary) === false) continue
    const secrets = new Set(credentialColumns(ast, m).map(c => c.toLowerCase()))
    const audit = new Set(Object.values(m.audit?.columns || {}).filter(Boolean).map(c => String(c).toLowerCase()))
    const usable = m.fields.filter(f => !f.dbColumn.includes('.') && !f.isPrimary && !secrets.has(f.dbColumn.toLowerCase()) && !audit.has(f.dbColumn.toLowerCase()))
    const text = usable.find(f => /char|text|string/i.test(f.dataType || '') && !/\buuid\b/i.test(f.dataType || ''))
    const sort = m.fields.find(f => !f.dbColumn.includes('.') && !secrets.has(f.dbColumn.toLowerCase()))
    if (!sort) continue
    const decimal = usable.find(f => /^(numeric|decimal|number|float|real|double)/i.test(String(f.dataType || '').trim()) && !/\(\s*\d+\s*(,\s*0\s*)?\)/.test(String(f.dataType || '')))
    return { model: m, file: t, textCol: text?.dbColumn ?? null, sortCol: sort.dbColumn, decimalCol: decimal?.dbColumn ?? null }
  }
  return null
}

const GUARD_TEST = (ast: AppAST) => {
  const { writable, internal, login } = guardTableLists(ast)
  return `import { describe, it, expect, vi, beforeEach } from 'vitest'

// a sessão do teste: o módulo que lê o cookie é trocado por um dublê
const h = vi.hoisted(() => ({ session: null as null | Record<string, unknown> }))
vi.mock('@/lib/session-server', () => ({ getSessionUser: async () => h.session }))

import { LOGIN_REQUIRED, requireActionUser, assertTableRead, assertTableWrite, asSystem } from '@/lib/table-guard'

const WRITABLE: string[] = ${JSON.stringify(writable)}
const INTERNAL: string[] = ${JSON.stringify(internal)}
const USER = { email: 'teste@exemplo.com', attrs: {}, exp: 9999999999 }

describe('guarda de sessão e de tabelas', () => {
  beforeEach(() => { h.session = null })

${login
    ? `  it('o app exige login', () => {
    expect(LOGIN_REQUIRED).toBe(true)
  })

  it('sem sessão nenhuma ação roda (as ações são endpoints: valem também fora das telas)', async () => {
    await expect(requireActionUser()).rejects.toThrow(/Sessão expirada/)
    if (WRITABLE[0]) await expect(assertTableWrite(WRITABLE[0])).rejects.toThrow(/Sessão expirada/)
  })

  it('com sessão válida a ação segue', async () => {
    h.session = USER
    await expect(requireActionUser()).resolves.toBeUndefined()
  })

  it('chamada interna (login, gestão de acesso) roda como sistema, sem sessão', async () => {
    await asSystem(async () => {
      await expect(requireActionUser()).resolves.toBeUndefined()
    })
  })`
    : `  it('o app foi exportado sem login: as ações não pedem sessão', async () => {
    expect(LOGIN_REQUIRED).toBe(false)
    await expect(requireActionUser()).resolves.toBeUndefined()
  })`}

  it('o navegador grava só nas tabelas das telas', async () => {
    h.session = USER
    for (const t of WRITABLE) await expect(assertTableWrite(t)).resolves.toBeUndefined()
    await expect(assertTableWrite('tabela_que_nenhuma_tela_usa')).rejects.toThrow(/não pode ser alterada/)
  })

  it('tabelas internas (automações, aprovações) não são lidas nem gravadas pelo navegador', async () => {
    h.session = USER
    for (const t of INTERNAL) {
      await expect(assertTableRead(t)).rejects.toThrow(/interna/)
      await expect(assertTableWrite(t)).rejects.toThrow(/não pode ser alterada/)
    }
    // o servidor (asSystem) continua lendo
    for (const t of INTERNAL) await asSystem(async () => { await expect(assertTableRead(t)).resolves.toBeUndefined() })
  })
})
`
}

const LOGIN_LIMIT_TEST = `import { describe, it, expect, beforeEach } from 'vitest'
import { loginBlocked, loginFailed, loginSucceeded } from '@/lib/login-limit'

describe('limite de tentativas do login', () => {
  beforeEach(() => { delete (globalThis as { __mbLoginLimit?: unknown }).__mbLoginLimit })

  it('10 senhas erradas para a mesma conta bloqueiam a conta (e-mail sem diferenciar maiúsculas)', () => {
    for (let i = 0; i < 9; i++) loginFailed('ip:1', 'Ana@exemplo.com')
    expect(loginBlocked('ip:2', 'ana@exemplo.com')).toBe(false)
    loginFailed('ip:3', 'ana@exemplo.com')
    expect(loginBlocked('ip:4', 'ANA@exemplo.com')).toBe(true)
  })

  it('entrar zera a contagem da conta', () => {
    for (let i = 0; i < 10; i++) loginFailed('ip:1', 'ana@exemplo.com')
    loginSucceeded('ip:1', 'ana@exemplo.com')
    expect(loginBlocked('ip:9', 'ana@exemplo.com')).toBe(false)
  })

  it('30 tentativas vindas do mesmo endereço bloqueiam o endereço, qualquer que seja a conta', () => {
    for (let i = 0; i < 30; i++) loginFailed('ip:5', 'conta' + i + '@exemplo.com')
    expect(loginBlocked('ip:5', 'outra@exemplo.com')).toBe(true)
    expect(loginBlocked('ip:6', 'outra@exemplo.com')).toBe(false)
  })
})
`

/** Tabela cuja exclusão é recusada enquanto outra tabela a usa (sem "Em cascata"): o teste confere que nada é apagado. */
function blockedModel(ast: AppAST, writable: string[]): { model: ModelNode; file: string; table: string } | null {
  const hooked = new Set((ast.bpm?.hookedTables || []).map(t => bare(t)))
  for (const m of ast.models) {
    const t = bare(m.dbTable)
    if (!writable.includes(t) || hooked.has(t) || m.canDelete === false || (m.rowPolicy && m.rowPolicy.rules.length > 0)) continue
    if (m.fields.filter(f => f.isPrimary).length !== 1) continue
    const block = cascadeDeleteStatements(m, ast.models, 3, cascadeLinksFor(ast, m)).find(s => s.block)
    if (block) return { model: m, file: t, table: bare(block.table) }
  }
  return null
}

/** Testes das ações de uma tabela (app Node com PostgreSQL ou Oracle). */
function actionsTest(ast: AppAST, probe: NonNullable<ReturnType<typeof probeModel>>, login: boolean, blocked: ReturnType<typeof blockedModel>): string {
  const oracle = ast.dbStack === 'oracle'
  const M = probe.model.name
  const result = oracle ? "[{ ID: 1, __MB_TOTAL: 42 }]" : "{ rows: [{ id: 1, __mb_total: '42' }] }"
  const needsHeaders = !!ast.accessAdmin
  return `import { describe, it, expect, vi, beforeEach } from 'vitest'

// o banco, a sessão e o cache do Next são dublês: o teste não precisa de banco
const h = vi.hoisted(() => ({
  session: null as null | Record<string, unknown>,
  calls: [] as Array<{ sql: string; params: unknown }>,
}))
vi.mock('@/lib/session-server', () => ({ getSessionUser: async () => h.session }))
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
${needsHeaders ? "vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))\n" : ''}vi.mock('@/app/actions/db', () => ({
  query: async (sql: string, params?: unknown) => {
    h.calls.push({ sql, params })
    return ${result}
  },
  runInTransaction: async <T,>(fn: () => Promise<T>) => fn(),
  tolerate: async (fn: () => Promise<unknown>) => { await fn() },
  afterCommit: (fn: () => void) => fn(),
}))

import { create${M}, get${M}Page, get${M}List } from '@/app/actions/${probe.file}'
${blocked ? `import { delete${blocked.model.name} } from '@/app/actions/${blocked.file}'\n` : ''}

const USER = { email: 'teste@exemplo.com', attrs: {}, exp: 9999999999, acc: { no: [], ro: [], wt: [], gr: [] } }

describe('ações da tabela ${probe.file}', () => {
  beforeEach(() => { h.session = USER; h.calls.length = 0 })

${login
    ? `  it('sem sessão a ação recusa e o banco nem é tocado', async () => {
    h.session = null
    await expect(get${M}List()).rejects.toThrow(/Sessão expirada/)
    await expect(create${M}({})).rejects.toThrow(/Sessão expirada/)
    expect(h.calls).toHaveLength(0)
  })

` : ''}${probe.textCol
    ? `  it('texto continua texto: "1.000" numa coluna de texto não vira número', async () => {
    await create${M}({ ${JSON.stringify(probe.textCol)}: '1.000' })
    const insert = h.calls.find(c => /^INSERT/i.test(c.sql))
    expect(insert, 'a ação deveria gravar').toBeTruthy()
    expect(JSON.stringify(insert!.params)).toContain('"1.000"')
  })

` : ''}${probe.decimalCol
    ? `  it('decimal: com vírgula é pt-BR ("1.234,56"); sem vírgula o ponto é o decimal ("-23.550" continua -23.55)', async () => {
    await create${M}({ ${JSON.stringify(probe.decimalCol)}: '1.234,56' })
    expect(JSON.stringify(h.calls.find(c => /^INSERT/i.test(c.sql))!.params)).toContain('1234.56')
    h.calls.length = 0
    await create${M}({ ${JSON.stringify(probe.decimalCol)}: '-23.550' })
    expect(JSON.stringify(h.calls.find(c => /^INSERT/i.test(c.sql))!.params)).toContain('-23.55')
  })

` : ''}${blocked
    ? `  it('excluir um registro de ${blocked.file} que ${blocked.table} usa é recusado, e nada é apagado', async () => {
    const res: any = await delete${blocked.model.name}('1')
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/relacionamentos ativos/)
    expect(h.calls.some(c => /^DELETE/i.test(c.sql))).toBe(false)
  })

` : ''}  it('a página vem do banco: ordena só por coluna da tabela, com deslocamento e total', async () => {
    const page = await get${M}Page({ sortBy: ${JSON.stringify(probe.sortCol)}, sortOrder: 'desc', page: 2, limit: 10 })
    expect(page.total).toBe(42)
    const sql = h.calls[h.calls.length - 1].sql
    expect(sql).toMatch(/ORDER BY[^;]*DESC/)
    expect(sql).toContain(${oracle ? "'OFFSET 10 ROWS'" : "'OFFSET 10'"})
  })

  it('nome de coluna vindo do navegador nunca entra no SQL', async () => {
    await get${M}Page({ sortBy: 'id; DROP TABLE usuarios; --', page: 1, limit: 10 })
    expect(h.calls[h.calls.length - 1].sql).not.toMatch(/DROP/i)
  })
})
`
}

/** Teste das ações do frontend do app Java: sem sessão a API nem é chamada. */
function javaActionsTest(probe: NonNullable<ReturnType<typeof probeModel>>): string {
  const M = probe.model.name
  return `import { describe, it, expect, vi, beforeEach } from 'vitest'

// a API Spring e a sessão são dublês: o teste não precisa do backend
const h = vi.hoisted(() => ({ session: null as null | Record<string, unknown>, calls: 0 }))
vi.mock('@/lib/session-server', () => ({ getSessionUser: async () => h.session }))
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
vi.mock('@/lib/api-client', () => {
  const hit = async () => { h.calls++; return { content: [], page: { totalPages: 1 } } }
  return { apiGet: hit, apiPost: hit, apiPut: hit, apiDelete: hit, asSystem: <T,>(fn: () => Promise<T>) => fn() }
})

import { create${M}, get${M}List } from '@/app/actions/${probe.file}'

describe('ações da tabela ${probe.file} (frontend do app Java)', () => {
  beforeEach(() => { h.session = null; h.calls = 0 })

  it('sem sessão a ação recusa e a API nem é chamada', async () => {
    await expect(get${M}List()).rejects.toThrow(/Sessão expirada/)
    await expect(create${M}({})).rejects.toThrow(/Sessão expirada/)
    expect(h.calls).toBe(0)
  })
})
`
}

/** Teste opcional contra um banco de verdade (só leitura): pulado sem as variáveis TEST_*. */
function dbIntegrationTest(ast: AppAST, probe: NonNullable<ReturnType<typeof probeModel>>): string {
  const oracle = ast.dbStack === 'oracle'
  const M = probe.model.name
  const envCheck = oracle ? "!!(process.env.TEST_DB_CONNECTION_STRING && process.env.TEST_DB_USER)" : '!!process.env.TEST_DATABASE_URL'
  const envSet = oracle
    ? "    process.env.DB_CONNECTION_STRING = process.env.TEST_DB_CONNECTION_STRING\n    process.env.DB_USER = process.env.TEST_DB_USER\n    process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || ''\n"
    : '    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL\n'
  return `import { describe, it, expect, vi } from 'vitest'

// Banco de verdade, só leitura. Rode com:  ${oracle ? 'TEST_DB_CONNECTION_STRING=host:1521/servico TEST_DB_USER=... TEST_DB_PASSWORD=...' : 'TEST_DATABASE_URL=postgres://usuario:senha@host:5432/banco'} npm test
// Use um banco de testes ou uma cópia: nada é gravado, mas a consulta roda de verdade.
const USER = { email: 'teste@exemplo.com', attrs: {}, exp: 9999999999, acc: { no: [], ro: [], wt: [], gr: [] } }
vi.mock('@/lib/session-server', () => ({ getSessionUser: async () => USER }))
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))

describe.skipIf(!(${envCheck}))('banco de verdade (${probe.file}, só leitura)', () => {
  it('a página vem do banco com o total', async () => {
${envSet}    const { get${M}Page } = await import('@/app/actions/${probe.file}')
    const page = await get${M}Page({ page: 1, limit: 5 })
    expect(Array.isArray(page.rows)).toBe(true)
    expect(page.rows.length).toBeLessThanOrEqual(5)
    expect(page.total).toBeGreaterThanOrEqual(page.rows.length)
  }, 30_000)
})
`
}

/** Releitura do cadastro da sessão: lê uma vez por minuto e não entra em ciclo quando montar as permissões pede a sessão de novo. */
function sessionRefreshTest(ast: AppAST, hasAccess: boolean): string {
  const emailCol = ast.authConfig?.emailColumn || 'email'
  return `import { describe, it, expect, vi } from 'vitest'

// o cadastro e as permissões são dublês: o teste não precisa de banco
const h = vi.hoisted(() => ({ finds: 0 }))
vi.mock('@/lib/auth-user', () => ({ findAuthUsers: async (email: string) => { h.finds++; return [{ ${JSON.stringify(emailCol)}: email }] } }))
vi.mock('@/lib/session-server', () => ({ getSessionUser: async () => null }))
${hasAccess ? `// como as ações reais: montar as permissões lê grupos e vínculos pelas ações, que pedem o usuário da sessão de novo
vi.mock('@/lib/access-control', () => ({
  loadAccess: async (row: Record<string, unknown>) => {
    const m = await import('@/lib/session-refresh')
    await m.refreshSessionUser({ email: String(row[${JSON.stringify(emailCol)}]) } as never)
    return { no: [], ro: [], wt: [], gr: [] }
  },
}))
` : ''}
import { refreshSessionUser } from '@/lib/session-refresh'

describe('releitura do cadastro da sessão', () => {
  it('lê o cadastro uma vez, mesmo com pedidos simultâneos (e sem ciclo)', async () => {
    const users = await Promise.all([1, 2, 3].map(() => refreshSessionUser({ email: 'ana@exemplo.com' } as never)))
    expect(users.every(u => u && u.email === 'ana@exemplo.com')).toBe(true)
    expect(h.finds).toBe(1)
  })

  it('dentro do minuto não relê', async () => {
    const before = h.finds
    await refreshSessionUser({ email: 'ana@exemplo.com' } as never)
    expect(h.finds).toBe(before)
  })
})
`
}

/** Os arquivos de teste (caminho relativo à pasta do app) que fazem sentido para este projeto. */
export function generatedTestFiles(ast: AppAST, files: Map<string, string>, prefix: string, kind: 'node' | 'java-frontend'): Array<[string, string]> {
  const out: Array<[string, string]> = [['tests/table-guard.test.ts', GUARD_TEST(ast)]]
  if (files.has(prefix + 'lib/login-limit.ts')) out.push(['tests/login-limit.test.ts', LOGIN_LIMIT_TEST])
  const refresh = files.get(prefix + 'lib/session-refresh.ts')
  if (refresh && files.has(prefix + 'lib/auth-user.ts')) out.push(['tests/session-refresh.test.ts', sessionRefreshTest(ast, refresh.includes("from '@/lib/access-control'"))])
  const { writable, login } = guardTableLists(ast)
  const probe = probeModel(ast, writable)
  if (!probe || !files.has(prefix + 'app/actions/' + probe.file + '.ts')) return out
  const blocked = blockedModel(ast, writable)
  const blockedOk = blocked && files.has(prefix + 'app/actions/' + blocked.file + '.ts') ? blocked : null
  if (kind === 'node' && (ast.dbStack === 'postgres' || ast.dbStack === 'oracle')) {
    out.push(['tests/actions.test.ts', actionsTest(ast, probe, login, blockedOk)])
    out.push(['tests/db.integration.test.ts', dbIntegrationTest(ast, probe)])
  }
  if (kind === 'java-frontend' && login) out.push(['tests/actions.test.ts', javaActionsTest(probe)])
  return out
}
