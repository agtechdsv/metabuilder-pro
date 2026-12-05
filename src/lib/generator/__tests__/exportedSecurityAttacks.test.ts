import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import ts from 'typescript'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseMetaBuilderJSON } from '../parser'
import { generateNodeProject } from '../emitter/node-project'
import { generateJavaSpringProject } from '../emitter/java-spring-project'
import { writeGeneratedAccess, localImports } from './generatedAccess'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/**
 * Fase 1 da auditoria de 04/12 (segurança do código exportado): as explorações do relatório, tentadas contra o código GERADO.
 *  - Node: tarefas de aprovação graváveis por qualquer usuário logado; ações sem sessão; troca de senha e de grupo pelas ações de tabela.
 *  - Java: tabelas de usuários/grupos/aprovações graváveis pela API; token sem usuário; documento com qualquer tabela.
 */

const f = (id: string, model: string, col: string, type: string, pk = false) =>
  ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, is_primary_key: pk })

// o banco do cliente devolve também as tabelas internas (mb_approval_tasks) e as de usuários/grupos: viram modelos como as outras
const raw = () => ({
  project: { id: 'p1', name: 'Vendas', slug: 'vendas' },
  auth_config: { auth_type: 'database', table_name: 'usuarios', email_column: 'email', password_column: 'hash_senha', hash_format: 'bcrypt' },
  models: [
    { id: 'm-ped', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public' },
    { id: 'm-usr', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public' },
    { id: 'm-pu', db_table_name: 'grupo_membros', display_name: 'GrupoMembros', db_schema_name: 'public' },
    { id: 'm-at', db_table_name: 'mb_approval_tasks', display_name: 'MbApprovalTasks', db_schema_name: 'public' },
  ],
  fields: [
    f('f1', 'm-ped', 'id', 'integer', true), f('f2', 'm-ped', 'status', 'varchar'),
    f('f3', 'm-usr', 'id', 'integer', true), f('f4', 'm-usr', 'email', 'varchar'), f('f5', 'm-usr', 'hash_senha', 'varchar'), f('f6', 'm-usr', 'nome', 'varchar'),
    f('f7', 'm-pu', 'id', 'integer', true), f('f8', 'm-pu', 'membro', 'integer'), f('f9', 'm-pu', 'grupo', 'integer'),
    f('f10', 'm-at', 'id', 'varchar', true), f('f11', 'm-at', 'assignees', 'text'), f('f12', 'm-at', 'status', 'varchar'),
  ],
  relations: [],
  // só pedidos (e usuários, numa tela comum de cadastro) têm tela
  views: [
    { id: 'v1', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'm-ped', layout_config: {} },
    { id: 'v2', slug: 'usuarios', name: 'Usuários', logic_type: 'pesquisa_cadastro', model_id: 'm-usr', layout_config: {} },
  ],
})

describe('app Node exportado: as explorações do relatório são recusadas (código gerado rodando)', () => {
  const dir = join(__dirname, '.tmp-gen-attacks')
  const sqls: string[] = []
  const g = globalThis as any
  let files: Map<string, string>
  const mods: Record<string, any> = {}

  beforeAll(async () => {
    files = generateNodeProject(parseMetaBuilderJSON(raw(), 'postgres'))
    mkdirSync(dir, { recursive: true })
    writeGeneratedAccess(dir, files)
    writeFileSync(join(dir, 'session.ts'), 'export async function getSessionUser() { return (globalThis as any).__user ?? null }\n')
    writeFileSync(join(dir, 'db.ts'), "export async function query(sql: string, params?: any[]) {\n  (globalThis as any).__sqls.push(sql)\n  return { rows: [{ id: 1, c: 1 }] }\n}\nexport async function runInTransaction(fn: any) { return fn() }\nexport async function tolerate(fn: any, _w: string) { try { await fn() } catch {} }\n")
    for (const name of ['pedidos', 'usuarios', 'grupo_membros', 'mb_approval_tasks', 'document']) {
      writeFileSync(join(dir, name + '.ts'), localImports(files.get('app/actions/' + name + '.ts')!).split("'@/app/actions/").join("'./"))
    }
    g.__sqls = sqls
    for (const name of ['pedidos', 'usuarios', 'grupo_membros', 'mb_approval_tasks', 'document']) mods[name] = await import(/* @vite-ignore */ join(dir, name + '.ts'))
  })
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); delete g.__user })

  const ana = { email: 'ana@x.com', attrs: {} }

  it('sem sessão nenhuma ação roda (inclusive as chamadas pelo id da ação a partir do /login)', async () => {
    g.__user = null
    sqls.length = 0
    await expect(mods.pedidos.getPedidosList()).rejects.toThrow(/Sessão expirada/)
    await expect(mods.pedidos.createPedidos({ status: 'x' })).rejects.toThrow(/Sessão expirada/)
    await expect(mods.usuarios.updateUsuarios('1', { nome: 'x' })).rejects.toThrow(/Sessão expirada/)
    await expect(mods.document.saveDocument({ ops: [{ ref: 'a', kind: 'create', table: 'pedidos', data: { status: 'x' } }] })).rejects.toThrow(/Sessão expirada/)
    expect(sqls).toHaveLength(0)
  })

  it('crítico 1: usuário logado não grava nem lê as tarefas de aprovação (pela ação da tabela ou pelo documento)', async () => {
    g.__user = ana
    sqls.length = 0
    await expect(mods.mb_approval_tasks.createMbApprovalTasks({ id: 't1', assignees: '{"users":["3"]}', status: 'pending' })).rejects.toThrow(/não pode ser alterada/)
    await expect(mods.mb_approval_tasks.updateMbApprovalTasks('t1', { assignees: '{"users":["3"]}' })).rejects.toThrow(/não pode ser alterada/)
    await expect(mods.mb_approval_tasks.getMbApprovalTasksList()).rejects.toThrow(/interna/)
    const doc = await mods.document.saveDocument({ ops: [{ ref: 'a', kind: 'update', table: 'mb_approval_tasks', id: 't1', data: { assignees: '{"users":["3"]}' } }] })
    expect(doc.ok).toBe(false)
    expect(sqls.some(s => /mb_approval_tasks/.test(s))).toBe(false)
    // nem a busca do autocomplete conhece a tabela
    expect(files.get('app/actions/autocomplete.ts')).not.toContain('"mb_approval_tasks"')
  })

  it('usuário logado não entra num grupo pela tabela de vínculo (sem tela) nem troca a senha de outra conta', async () => {
    g.__user = ana
    sqls.length = 0
    await expect(mods.grupo_membros.createGrupoMembros({ membro: 7, grupo: 1 })).rejects.toThrow(/não pode ser alterada/)
    expect(sqls).toHaveLength(0)
    // a tela de usuários edita o cadastro, mas editar nunca troca a senha
    await mods.usuarios.updateUsuarios('1', { nome: 'Novo nome', hash_senha: '$2b$10$senhaDoAtacante' })
    const update = sqls.find(s => /^UPDATE/i.test(s)) || ''
    expect(update).toContain('"nome"')
    expect(update).not.toContain('hash_senha')
  })

  it('documento não carrega operação de outra tabela (fora do mestre e das abas da tela)', async () => {
    g.__user = ana
    sqls.length = 0
    const doc = await mods.document.saveDocument({ ops: [
      { ref: 'a', kind: 'create', table: 'pedidos', data: { status: 'novo' } },
      { ref: 'b', kind: 'update', table: 'usuarios', id: '1', data: { nome: 'carona' } },
    ] })
    expect(doc).toEqual({ ok: false, error: 'O documento só grava o registro e os itens dele.' })
    expect(sqls.some(s => /usuarios/.test(s))).toBe(false)
  })

  it('o que a tela legítima faz continua funcionando', async () => {
    g.__user = ana
    sqls.length = 0
    await mods.pedidos.createPedidos({ status: 'novo' })
    expect(sqls.some(s => /INSERT INTO "pedidos"/.test(s))).toBe(true)
    const doc = await mods.document.saveDocument({ ops: [{ ref: 'a', kind: 'create', table: 'pedidos', data: { status: 'novo' } }] })
    expect(doc.ok).toBe(true)
  })
})

describe('login: limite de tentativas', () => {
  it('10 senhas erradas para a mesma conta bloqueiam a conta; entrar zera a contagem', () => {
    const files = generateNodeProject(parseMetaBuilderJSON(raw(), 'postgres'))
    const src = files.get('lib/login-limit.ts')!
    const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const m: any = { exports: {} }
    delete (globalThis as any).__mbLoginLimit
    new Function('module', 'exports', js)(m, m.exports)
    const L = m.exports
    for (let i = 0; i < 9; i++) L.loginFailed('ip:1', 'Ana@x.com')
    expect(L.loginBlocked('ip:2', 'ana@x.com')).toBe(false)
    L.loginFailed('ip:3', 'ana@x.com')
    expect(L.loginBlocked('ip:4', 'ANA@x.com')).toBe(true)
    L.loginSucceeded('ip:1', 'ana@x.com')
    expect(L.loginBlocked('ip:4', 'ana@x.com')).toBe(false)
    delete (globalThis as any).__mbLoginLimit
    const route = files.get('app/api/login/route.ts')!
    expect(route).toContain("redirect(new URL('/login?error=locked'")
    // e-mail inexistente gasta o mesmo tempo de uma conta existente (bcrypt de mentira)
    expect(route).toContain('await bcrypt.compare(password, DUMMY_HASH)')
  })
})

describe('app Java exportado: as mesmas explorações, no backend e no frontend', () => {
  const java = () => generateJavaSpringProject(parseMetaBuilderJSON({ ...raw(), models: raw().models.map(m => m.id === 'm-ped' ? { ...m, row_policy: { rules: [{ id: 'r', column: 'status', op: 'eq', source: 'user.attr', attr: 'status' }] } } : m) } as any, 'postgres', { backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true } as any))

  it('usuários, vínculo de grupos e aprovações: só o próprio app grava; a tela de usuários não troca a senha', () => {
    const files = java()
    const cfg = JSON.parse(files.get('backend/src/main/resources/mb-access.json')!)
    const t = (n: string) => cfg.tables.find((x: any) => x.table === n)
    expect(t('mb_approval_tasks').systemWrite).toBe(true)
    expect(t('grupo_membros').systemWrite).toBe(false) // sem gestão de acesso o vínculo é só uma tabela; o frontend já a recusa (sem tela)
    expect(t('pedidos').systemWrite).toBe(false)
    const enforcer = [...files].find(([p]) => p.endsWith('access/AccessEnforcer.java'))![1]
    expect(enforcer).toContain('checkSystemWrite(r);')
    expect(enforcer).toContain('public void checkDelete(String table)')
    const ctl = [...files].find(([p]) => p.endsWith('controllers/UsuariosController.java'))![1]
    expect(ctl).toContain('if (!com.vendas.access.CurrentUser.isSystem()) patch.remove("hash_senha");')
  })

  it('token sem usuário não autentica; o documento só aceita as tabelas das telas', () => {
    const files = java()
    const filter = [...files].find(([p]) => p.endsWith('security/JwtFilter.java'))![1]
    expect(filter).toContain('(system || (email != null && !email.isBlank()))')
    const doc = [...files].find(([p]) => p.endsWith('controllers/DocumentController.java'))![1]
    expect(doc).toContain('case "pedidos"')
    expect(doc).not.toContain('case "mb_approval_tasks"')
    expect(doc).not.toContain('case "grupo_membros"')
    const front = files.get('frontend/app/actions/document.ts')!
    expect(front).toContain('await assertTableWrite(t)')
    expect(front).not.toContain('"mb_approval_tasks"')
    // toda ação do frontend exige a sessão
    for (const [p, s] of files) if (p.startsWith('frontend/') && /^['"]use server['"]/.test(s) && /export async function/.test(s)) expect(s, p).toContain('await requireActionUser()')
  })

  it('segredos fora do Git: application.properties só lê variáveis', () => {
    const files = java()
    const props = files.get('backend/src/main/resources/application.properties')!
    expect(props).not.toMatch(/^spring\.datasource\.password=(?!\$\{)/m)
    expect(props).not.toMatch(/jwt\.secret=\$\{JWT_SECRET:.+\}/)
    expect(files.get('backend/local.properties')).toMatch(/^jwt\.secret=.{32,}$/m)
  })
})
