import { describe, it, expect, vi } from 'vitest'
import ts from 'typescript'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildProjectSource } from '../projectSource'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/**
 * Rede de proteção: gera projetos completos (como a IDE faz) e COMPILA o resultado.
 * Os testes do gerador conferem texto e sintaxe; "Executar o app" usa `next dev` (não confere tipos). Foi assim que o build do app
 * exportado quebrou sem ninguém ver (função de outro componente colada no ApprovalLockBanner, tipos do motor desatualizados, import
 * inexistente no frontend Java). Aqui o TypeScript confere tipos e imports de verdade.
 *
 *  - Node (PostgreSQL e Oracle) e frontend Java: tsc sobre uma cópia no diretório temporário (nunca na pasta do cliente).
 *    As dependências vêm do node_modules da própria plataforma (junção), então não há npm install.
 *  - Backend Java: `mvn -o compile` na cópia; só roda com MB_COMPILE_JAVA=1 (precisa de JDK 21 e do repositório Maven local).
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
const comp = (id: string, field: string, i: number, config: any = {}) => ({ id, field_id: field, is_visible: true, order_index: i, config })
const btn = [
  { id: 'add', label: 'Novo', visible: true }, { id: 'export', label: 'Exportar', visible: true },
  { id: 'view', label: 'Ver', visible: true }, { id: 'edit', label: 'Editar', visible: true }, { id: 'delete', label: 'Excluir', visible: true },
]

const APPROVAL_FLOW = { id: 'w1', name: 'Aprova pedido', is_active: true, flow_data: {
  nodes: [
    { id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'mp' } },
    { id: 'a', type: 'approval', data: { approvalTitle: 'Pedido {{pedidos.id}}', emailGroupsUsers: { Gerentes: 'all' }, approvalLockEdit: true } },
  ],
  edges: [{ source: 't', target: 'a' }] } }

const world = (db: string) => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: db },
  models: [
    { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public', fields: [f('u1', 'mu', 'id', 'integer', true), f('u2', 'mu', 'email', 'varchar'), f('u3', 'mu', 'nome', 'varchar'), f('u4', 'mu', 'hash_senha', 'varchar')] },
    { id: 'mc', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', fields: [f('c1', 'mc', 'id', 'integer', true), f('c2', 'mc', 'nome', 'varchar'), f('c3', 'mc', 'ativo', 'boolean')] },
    { id: 'mp', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', fields: [f('p1', 'mp', 'id', 'integer', true), f('p2', 'mp', 'cliente_id', 'integer'), f('p3', 'mp', 'total', 'numeric'), f('p4', 'mp', 'data_pedido', 'timestamp')] },
    { id: 'mi', db_table_name: 'itens_pedido', display_name: 'ItensPedido', db_schema_name: 'public', fields: [f('i1', 'mi', 'id', 'integer', true), f('i2', 'mi', 'pedido_id', 'integer'), f('i3', 'mi', 'descricao', 'varchar'), f('i4', 'mi', 'qtd', 'integer')] },
  ],
  ui_views: [
    { id: 'v1', slug: 'clientes', name: 'Clientes', logic_type: 'pesquisa_cadastro', model_id: 'mc', layout_config: {}, buttons_config: btn, ui_components: [comp('x1', 'c2', 0), comp('x2', 'c3', 1)] },
    { id: 'v2', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'mp',
      layout_config: { form_fields: ['p3', 'p4', 'i3', 'i4'], details_tab_titles: { mi: 'Itens' } }, buttons_config: btn,
      ui_components: [comp('y1', 'p3', 0), comp('y2', 'p4', 1), comp('d1', 'i3', 20), comp('d2', 'i4', 21)] },
  ],
  relations: [
    { id: 'r1', from_model_id: 'mp', to_model_id: 'mc', from_field_id: 'p2', to_field_id: 'c1' },
    { id: 'r2', from_model_id: 'mi', to_model_id: 'mp', from_field_id: 'i2', to_field_id: 'p1' },
  ],
  project_enumerations: [],
  project_auth_config: { auth_type: 'database', db_table_name: 'usuarios', db_email_column: 'email', db_password_column: 'hash_senha', db_password_hash_type: 'bcrypt', ui_config: {} },
  bpm_workflows: [APPROVAL_FLOW],
})

const conn = (db: string) => (db === 'oracle' ? 'oracle://u:p@h:1521/s' : 'postgresql://u:p@h:5432/d')

/** Grava os arquivos numa pasta nova do diretório temporário e liga o node_modules da plataforma. */
function materialize(files: Map<string, string>, withNodeModules = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-gen-'))
  for (const [p, c] of files) {
    const fp = path.join(dir, p)
    fs.mkdirSync(path.dirname(fp), { recursive: true })
    fs.writeFileSync(fp, c)
  }
  return dir
}

function linkNodeModules(dir: string) {
  const target = path.join(process.cwd(), 'node_modules')
  fs.symlinkSync(target, path.join(dir, 'node_modules'), 'junction')
}

/**
 * Pacotes que o app gerado instala sozinho (estão no package.json dele) e a plataforma não tem (oracledb, node-cron...): sem eles o TypeScript
 * só diz "não encontro o módulo", e as funções passadas a eles perdem o tipo (TS7006 nesses arquivos). Isso é ignorado, mas SÓ para o que o
 * package.json gerado declara: import de pacote não declarado, tipo errado, nome que não existe ou arquivo ausente falham o teste.
 */
function typecheck(dir: string): string[] {
  const cfgPath = path.join(dir, 'tsconfig.json')
  const cfg = ts.readConfigFile(cfgPath, ts.sys.readFile)
  const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, dir)
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const declared = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })
  const platformModules = path.join(process.cwd(), 'node_modules')
  const absent = new Set(declared.filter(p => !fs.existsSync(path.join(platformModules, p))))
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true, incremental: false, skipLibCheck: true } })
  const importsAbsent = new Set<string>()
  const out: string[] = []
  const flat = (d: ts.Diagnostic) => ts.flattenDiagnosticMessageText(d.messageText, ' ')
  const isAbsentModule = (d: ts.Diagnostic) => {
    const m = /Cannot find module '([^']+)'/.exec(flat(d))
    return d.code === 2307 && !!m && [...absent].some(p => m[1] === p || m[1].startsWith(p + '/'))
  }
  const all = ts.getPreEmitDiagnostics(program).filter(d => d.file)
  for (const d of all) if (isAbsentModule(d)) importsAbsent.add(d.file!.fileName)
  for (const d of all) {
    if (isAbsentModule(d)) continue
    if ((d.code === 7006 || d.code === 7031) && importsAbsent.has(d.file!.fileName)) continue
    const { line } = d.file!.getLineAndCharacterOfPosition(d.start || 0)
    const rel = path.relative(dir, d.file!.fileName).split(path.sep).join('/')
    out.push(rel + ':' + (line + 1) + ' TS' + d.code + ' ' + flat(d).slice(0, 300))
  }
  return out
}

/** JDK 21 e Maven: do ambiente (JAVA_HOME, MB_MVN ou o mvn do PATH) ou, na máquina do dono, do JDK portátil da IDE e do Maven do wrapper. */
function javaTools(): { mvn: string; javaHome?: string } {
  const home = os.homedir()
  const jdk = path.join(home, '.metabuilder', 'jdk21')
  const javaHome = process.env.JAVA_HOME || (fs.existsSync(jdk) ? jdk : undefined)
  if (process.env.MB_MVN) return { mvn: process.env.MB_MVN, javaHome }
  const dists = path.join(home, '.m2', 'wrapper', 'dists')
  const bin = process.platform === 'win32' ? 'mvn.cmd' : 'mvn'
  if (fs.existsSync(dists)) {
    const stack = [dists]
    while (stack.length) {
      const d = stack.pop()!
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory() && e.name !== 'lib') stack.push(p)
        else if (e.isFile() && e.name === bin && path.basename(d) === 'bin') return { mvn: p, javaHome }
      }
    }
  }
  return { mvn: 'mvn', javaHome }
}

describe('projeto gerado compila', () => {
  for (const db of ['postgres', 'oracle']) {
    it(`app Node (${db}) com login e aprovação: tsc sem erros`, async () => {
      const { files } = await buildProjectSource(world(db), { projectId: 'p1', dbStack: db as any, dbConnectionString: conn(db) } as any)
      const dir = materialize(files)
      try {
        linkNodeModules(dir)
        expect(typecheck(dir)).toEqual([])
      } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    }, 300_000)
  }

  it('frontend do app Java compila (tsc), sem importar nada que só existe no app Node', async () => {
    const { files } = await buildProjectSource(world('postgres'), { projectId: 'p1', dbStack: 'postgres', dbConnectionString: conn('postgres'), backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true } as any)
    const dir = materialize(files)
    try {
      const front = path.join(dir, 'frontend')
      linkNodeModules(front)
      expect(typecheck(front)).toEqual([])
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  }, 300_000)

  const mvn = process.env.MB_COMPILE_JAVA === '1'
  for (const db of ['postgres', 'oracle']) {
    it.skipIf(!mvn)(`backend Java (${db}): mvn compile, e nenhum arquivo repetido só pela caixa do nome`, async () => {
      const { files } = await buildProjectSource(world(db), { projectId: 'p1', dbStack: db as any, dbConnectionString: conn(db), backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true } as any)
      const seen = new Map<string, string>()
      for (const p of files.keys()) {
        const k = p.toLowerCase()
        expect(seen.has(k) ? `${p} repete ${seen.get(k)}` : '').toBe('')
        seen.set(k, p)
      }
      const dir = materialize(files)
      try {
        const backend = path.join(dir, 'backend')
        const tools = javaTools()
        const r = spawnSync('"' + tools.mvn + '"', ['-o', '-B', '-q', 'compile'], { cwd: backend, shell: true, encoding: 'utf8', env: { ...process.env, ...(tools.javaHome ? { JAVA_HOME: tools.javaHome } : {}) } })
        expect(`${r.stdout}\n${r.stderr}`.split('\n').filter(l => /ERROR/.test(l)).slice(0, 20)).toEqual([])
        expect(r.status).toBe(0)
      } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    }, 600_000)
  }
})
