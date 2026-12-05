import { describe, it, expect } from 'vitest'
import { generateActions, removeDeleteWhere } from '../layers/actions'
import { readScreens } from '../layers/tableGuard'
import { aiDbAllowedTables, generateAiDbRoute, generateJavaAiDbRoute } from '../layers/ai-db-route'

/** Bloqueadores da reauditoria de 05/12/2026 (docs/reauditoria-2026-12-05.md): exclusão por filtro, leitura pelo nível da tela e /api/ai-db. */
const field = (dbColumn: string, isPrimary = false) => ({ name: dbColumn, dbColumn, isPrimary, dataType: 'integer', type: 'number' }) as any
const model = (name: string, dbTable: string, cols: string[]) => ({ name, dbTable, fields: [field('id', true), ...cols.map(c => field(c))] }) as any

const usuarios = model('Usuarios', 'usuarios', ['email', 'hash_senha'])
const grupos = model('Grupos', 'grupos', ['nome'])
const vinculo = model('UsuarioGrupo', 'usuario_grupo', ['usuario_id', 'grupo_id'])
const permissoes = model('Permissoes', 'permissoes', ['grupo_id', 'tela', 'nivel'])
const pedidos = model('Pedidos', 'pedidos', ['cliente_id', 'total'])
const clientes = model('Clientes', 'clientes', ['nome'])
const logs = model('MbLogs', 'mb_logs', ['msg'])
const ACCESS = {
  usersTable: 'usuarios', emailCol: 'email', passCol: 'hash_senha',
  groups: { model: 'Grupos', table: 'grupos', pk: 'id', nameCol: 'nome', synthetic: false },
  link: { kind: 'table', model: 'UsuarioGrupo', table: 'usuario_grupo', pk: 'id', userCol: 'usuario_id', roleCol: 'grupo_id', synthetic: false },
  perms: { model: 'Permissoes', table: 'permissoes', pk: 'id', roleCol: 'grupo_id', viewCol: 'tela', levelCol: 'nivel' },
  views: [{ slug: 'acesso-usuarios', title: 'Usuários', path: '/acesso-usuarios', table: 'usuarios', tables: ['usuario_grupo'] }],
} as any
const ROUTES = [
  { viewSlug: 'pedidos', modelTable: 'pedidos', gridFields: [], filterFields: [], relationTabs: [],
    formFields: [{ config: { relation: { targetTable: 'public.clientes' } } }] },
  { viewSlug: 'clientes', modelTable: 'clientes', gridFields: [], formFields: [], filterFields: [], relationTabs: [] },
] as any
const AST = (dbStack: string, extra: any = {}) => ({
  models: [usuarios, grupos, vinculo, permissoes, pedidos, clientes, logs], routes: ROUTES, dbStack, accessAdmin: ACCESS,
  authConfig: { tableName: 'usuarios' }, ...extra,
}) as any

describe('exclusão por filtro (deleteXWhere)', () => {
  it('só a tabela de vínculo usuário-grupo mantém a ação; nas demais ela some', () => {
    const files = new Map<string, string>()
    generateActions(AST('postgres'), files)
    const of = (re: RegExp) => [...files].find(([k]) => k.startsWith('app/actions/') && re.test(k))![1]
    expect(of(/usuario_?grupo/i)).toContain('export async function deleteUsuarioGrupoWhere(')
    expect(of(/pedidos/i)).not.toContain('deletePedidosWhere')
    expect(of(/clientes/i)).not.toContain('deleteClientesWhere')
  })

  it('removeDeleteWhere leva junto o comentário e deixa o resto intacto', () => {
    const src = "export async function a() {\n}\n\n/** Exclui só as linhas que casam */\nexport async function deleteXWhere(f: any) {\n  return 1\n}\nexport async function b() {\n}\n"
    const out = removeDeleteWhere(src, { name: 'X' } as any)
    expect(out).not.toContain('deleteXWhere')
    expect(out).not.toContain('Exclui só as linhas')
    expect(out).toContain('export async function a()')
    expect(out).toContain('export async function b()')
  })
})

describe('leitura pelo nível da tela (READ_SCREENS)', () => {
  it('cada tabela lista as telas que a mostram: a própria, as consultas (lookup) e as da gestão de acesso', () => {
    const r = readScreens(AST('postgres'))
    expect(r.pedidos).toEqual(['pedidos'])
    expect(r.clientes).toEqual(['clientes', 'pedidos'])
    expect(r.usuarios).toEqual(['acesso-usuarios'])
    expect(r.usuario_grupo).toEqual(['acesso-usuarios'])
  })

  it('relação gravada com o id do modelo vira o nome da tabela (nunca um uuid como chave)', () => {
    const ast = AST('postgres', { models: [...AST('postgres').models, { ...model('Produtos', 'produtos', ['nome']), id: 'uuid-prod' }],
      routes: [{ viewSlug: 'pedidos', modelTable: 'pedidos', gridFields: [], filterFields: [], relationTabs: [], formFields: [{ config: { relation: { targetTable: 'uuid-prod' } } }] }] })
    const r = readScreens(ast)
    expect(r.produtos).toEqual(['pedidos'])
    expect(r['uuid-prod']).toBeUndefined()
  })

  it('sem gestão de acesso, nada (a leitura segue só a sessão)', () => {
    expect(readScreens(AST('postgres', { accessAdmin: undefined }))).toEqual({})
  })
})

describe('/api/ai-db', () => {
  it('nunca alcança a tabela de login, as da gestão de acesso nem as internas', () => {
    expect(aiDbAllowedTables(AST('postgres')).sort()).toEqual(['clientes', 'pedidos'])
  })

  it('Oracle: marcadores :n, FETCH FIRST, sem RETURNING; sessão e nível da tela conferidos; erro sem detalhe do banco', () => {
    const src = generateAiDbRoute(AST('oracle'))
    expect(src).toContain('const ORACLE = true')
    expect(src).toContain('FETCH FIRST')
    expect(src).toContain('requireActionUser')
    expect(src).toContain('assertTableRead')
    expect(src).toContain('assertTableWrite')
    expect(src).toContain('assertWriteAllowed')
    expect(src).not.toContain('information_schema')
    expect(src).not.toMatch(/err(or)?\.message\s*\}/)
  })

  it('PostgreSQL: o mesmo, com $n e LIMIT', () => {
    const src = generateAiDbRoute(AST('postgres'))
    expect(src).toContain('const ORACLE = false')
    expect(src).toContain('LIMIT')
  })

  it('frontend do app Java: fala com a API REST, só tabelas permitidas, editar e excluir pela chave', () => {
    const src = generateJavaAiDbRoute(AST('postgres', { restBackend: true }))
    expect(src).toContain('"pedidos":"/api/pedidos"')
    expect(src).not.toContain('/api/usuarios')
    expect(src).toContain('requireActionUser')
    expect(src).toContain('apiDelete')
  })
})
