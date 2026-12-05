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
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: db, navigation: [
    // grupo do menu: abre ao passar o mouse e tem dashboard próprio (o card de Pedidos foi tirado do dashboard)
    { id: 'g1', type: 'folder', label: 'Cadastros', icon: 'Layers', expand_on_hover: true, children: [
      { id: 'n1', type: 'view', label: 'Clientes', target: 'clientes' },
      { id: 'n2', type: 'view', label: 'Pedidos', target: 'pedidos', show_dashboard: false },
    ] },
    { id: 'n3', type: 'view', label: 'Dashboard', target: 'dashboard' },
  ] },
  models: [
    { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public', fields: [f('u1', 'mu', 'id', 'integer', true), f('u2', 'mu', 'email', 'varchar'), f('u3', 'mu', 'nome', 'varchar'), f('u4', 'mu', 'hash_senha', 'varchar')] },
    { id: 'mc', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', fields: [f('c1', 'mc', 'id', 'integer', true), f('c2', 'mc', 'nome', 'varchar'), f('c3', 'mc', 'ativo', 'boolean')] },
    { id: 'mp', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', fields: [f('p1', 'mp', 'id', 'integer', true), f('p2', 'mp', 'cliente_id', 'integer'), f('p3', 'mp', 'total', 'numeric'), f('p4', 'mp', 'data_pedido', 'timestamp')] },
    { id: 'mi', db_table_name: 'itens_pedido', display_name: 'ItensPedido', db_schema_name: 'public', fields: [f('i1', 'mi', 'id', 'integer', true), f('i2', 'mi', 'pedido_id', 'integer'), f('i3', 'mi', 'descricao', 'varchar'), f('i4', 'mi', 'qtd', 'integer')] },
  ],
  ui_views: [
    { id: 'v1', slug: 'clientes', name: 'Clientes', logic_type: 'pesquisa_cadastro', model_id: 'mc', layout_config: {}, buttons_config: btn, ui_components: [comp('x1', 'c2', 0), comp('x2', 'c3', 1)] },
    { id: 'v2', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'mp',
      layout_config: { form_fields: ['p3', 'p4', 'i3', 'i4'], details_tab_titles: { mi: 'Itens' } },
      // "Em cascata" marcado no Excluir dos pedidos (os itens saem junto); na tela de clientes não
      buttons_config: btn.map(b => (b.id === 'delete' ? { ...b, cascade_delete: true } : b)),
      ui_components: [comp('y1', 'p3', 0), comp('y2', 'p4', 1), comp('d1', 'i3', 20), comp('d2', 'i4', 21)] },
    // tela de BI: o AnalyticsClient também vai para o frontend do app Java (já quebrou lá sem o teste ver)
    { id: 'v3', slug: 'dashboard', name: 'Dashboard', logic_type: 'analytics', model_id: 'mp', buttons_config: [], ui_components: [],
      layout_config: { analytics_config: { widgets: [
        { id: 'w-kpi', type: 'kpi', title: 'Faturamento', model_id: 'mp', field: 'pedidos.total', calc: 'SUM' },
        { id: 'w-bar', type: 'bar', title: 'Por cliente', model_id: 'mp', field: '*', calc: 'COUNT', group_by: 'pedidos.cliente_id', drill_records: true },
      ] } } },
    // tela feita por IA: leva a rota /api/ai-db (Node: SQL do banco; Java: pela API REST)
    { id: 'v4', slug: 'painel-ia', name: 'Painel IA', view_type: 'advanced_use_case', model_id: 'mp', buttons_config: [], ui_components: [],
      layout_config: { generated_by_ai: true, component_code: "'use client'\nexport default function PainelIa() { return <div>Painel</div> }" } },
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

/** Apaga a cópia temporária; com MB_KEEP_GEN=1 ela fica (e o caminho é impresso) para olhar o que o compilador reclamou. */
function cleanup(dir: string) {
  if (process.env.MB_KEEP_GEN === '1') { console.log('MB_KEEP_GEN: ' + dir); return }
  fs.rmSync(dir, { recursive: true, force: true })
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
      } finally { cleanup(dir) }
    }, 300_000)
  }

  it('frontend do app Java compila (tsc), sem importar nada que só existe no app Node', async () => {
    const { files } = await buildProjectSource(world('postgres'), { projectId: 'p1', dbStack: 'postgres', dbConnectionString: conn('postgres'), backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true, generateServiceTests: true, generateControllerTests: true } as any)
    const dir = materialize(files)
    try {
      const front = path.join(dir, 'frontend')
      linkNodeModules(front)
      expect(typecheck(front)).toEqual([])
    } finally { cleanup(dir) }
  }, 300_000)

  it('o que o tsc com o node_modules da plataforma não vê: vite declarado, login do Java pelo backend, BI no frontend Java', async () => {
    const node = (await buildProjectSource(world('postgres'), { projectId: 'p1', dbStack: 'postgres', dbConnectionString: conn('postgres') } as any)).files
    const java = (await buildProjectSource(world('postgres'), { projectId: 'p1', dbStack: 'postgres', dbConnectionString: conn('postgres'), backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true } as any)).files
    // o vitest 5 pede o vite como peer, e o .npmrc (legacy-peer-deps) impede o npm de instalá-lo sozinho
    expect(JSON.parse(node.get('package.json')!).devDependencies.vite).toBeTruthy()
    expect(JSON.parse(java.get('frontend/package.json')!).devDependencies.vite).toBeTruthy()
    // a senha nunca sai do backend Java (hash_senha é só de escrita): quem confere é o próprio backend
    const ctrl = [...java.keys()].find(k => k.endsWith('/controllers/SystemLoginController.java'))
    expect(ctrl).toBeTruthy()
    expect(java.get(ctrl!)).toContain('@RequestMapping("/api/system")')
    const authUser = java.get('frontend/lib/auth-user.ts')!
    expect(authUser).toContain('/api/system/login')
    expect(authUser).not.toContain('hash_senha')
    expect([...java.keys()].some(k => k.startsWith('frontend/') && k.endsWith('AnalyticsClient.tsx'))).toBe(true)
    // grupo do menu: card do dashboard abre /grupo/<id>, que mostra os itens do grupo; o menu abre o grupo ao passar o mouse
    expect(node.get('app/(protected)/page.tsx')).toContain('href="/grupo/g1"')
    const grupo = node.get('app/(protected)/grupo/g1/page.tsx')!
    expect(grupo).toContain('href="/clientes"')
    expect(grupo).not.toContain('href="/pedidos"')
    expect(java.get('frontend/app/(protected)/grupo/g1/page.tsx')).toBeTruthy()
    expect(node.get('app/components/AppSidebar.tsx')).toContain('item.expand_on_hover ? () => setHoveredFolder(item.id)')
    expect(node.get('app/(protected)/layout.tsx')).toContain('"expand_on_hover": true')
    // a tela de IA leva a rota nos dois (o tsc acima compila as duas)
    expect(node.get('app/api/ai-db/route.ts')).toContain('requireActionUser')
    expect(java.get('frontend/app/api/ai-db/route.ts')).toContain('apiGet')
    // exclusão: o pedido (com "Em cascata") leva os itens; o cliente (sem) com pedidos é recusado, nunca apaga os pedidos
    const cli = node.get('app/actions/clientes.ts') ?? [...node].find(([k]) => /^app\/actions\/clientes/i.test(k))![1]
    // a aba de itens dividida em arquivos menores (o tsc acima compila a divisão); quem importa os tipos do arquivo principal continua funcionando
    for (const [files, p] of [[node, ''], [java, 'frontend/']] as const) {
      expect(files.get(p + 'components/detail-relation/SubItemAccordion.tsx')).toContain('export const SubItemAccordion = React.forwardRef(')
      expect(files.get(p + 'components/detail-relation/field-helpers.ts')).toContain('export function evaluateFormula(')
      const main = files.get(p + 'components/DetailRelationSection.tsx')!
      expect(main).toContain("export type { DetailFieldConfig")
      expect(main.split('\n').length).toBeLessThan(2500)
    }
    // a marca da ferramenta não aparece nas telas nem nos e-mails (o app é do cliente)
    for (const [k, v] of [...node, ...java]) {
      if (!/\.(tsx|ts|js|java)$/.test(k)) continue
      expect(/SISTEMA METABUILDER|POWERED BY METABUILDER|METABUILDER SYSTEM/i.test(v), k).toBe(false)
    }
    expect(node.get('lib/bpm/emailTemplates.js') ?? '').not.toContain('MetaBuilder PRO')
    // trava do pai (pedido aguardando aprovação): as ações e a API dos itens também recusam, não só o documento
    const itensNode = node.get('app/actions/itens_pedido.ts')!
    expect(itensNode.match(/bpmParentLock\(PARENT_LOCK/g)!.length).toBeGreaterThanOrEqual(3)
    expect(itensNode).toContain("import { bpmParentLock, bpmApplyingApproved } from '@/lib/bpm/runtime'")
    const itensCtl = [...java.entries()].find(([k]) => k.endsWith('/controllers/ItensPedidoController.java'))![1]
    expect(itensCtl.match(/parentLock\(/g)!.length).toBe(4)
    expect(itensCtl).toContain('ResponseEntity.status(409)')
    expect(itensCtl).toContain('bpm.isApplyingApproved()')
    // exclusão recusada: o modal mostra só o motivo e "Fechar" (sem o "Você tem certeza?" e sem o botão de confirmar)
    const delBtn = node.get('components/ui/delete-button.tsx')!
    expect(delBtn).toContain("{errorMsg ? 'Fechar' : 'Cancelar'}")
    expect(delBtn.match(/\{!errorMsg && \(/g)).toHaveLength(2)
    const ped = node.get('app/actions/pedidos.ts')!
    expect(ped).toContain('DELETE FROM "itens_pedido" WHERE "pedido_id" = $1')
    expect(cli).toContain('relacionamentos ativos com a tabela pedidos')
    expect(cli).not.toMatch(/DELETE FROM "pedidos"/)
  }, 120_000)

  const mvn = process.env.MB_COMPILE_JAVA === '1'
  for (const db of ['postgres', 'oracle']) {
    it.skipIf(!mvn)(`backend Java (${db}): mvn compile, e nenhum arquivo repetido só pela caixa do nome`, async () => {
      const { files } = await buildProjectSource(world(db), { projectId: 'p1', dbStack: db as any, dbConnectionString: conn(db), backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true, generateServiceTests: true, generateControllerTests: true } as any)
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
        const r = spawnSync('"' + tools.mvn + '"', ['-o', '-B', '-q', 'test'], { cwd: backend, shell: true, encoding: 'utf8', env: { ...process.env, ...(tools.javaHome ? { JAVA_HOME: tools.javaHome } : {}) } })
        expect(`${r.stdout}\n${r.stderr}`.split('\n').filter(l => /ERROR/.test(l)).slice(0, 20)).toEqual([])
        expect(r.status).toBe(0)
      } finally { cleanup(dir) }
    }, 600_000)
  }
})

/**
 * Projeto com TODA a segurança ligada: gestão de acesso (grupos do banco legado), regra por linha, auditoria e aprovação.
 * É o caminho do backend Java "com regras" (AccessRules, serviços guardados, JwtFilter com usuário) e das guardas do app Node.
 */
const POLICY = { rules: [{ id: 'r1', column: 'vendedor_id', op: 'eq', source: 'user.attr', attr: 'vendedor_id', bypass: { source: 'user.group', values: ['Administrador'] } }] }
const secureRaw = () => ({
  project: { id: 'p1', name: 'Vendas', slug: 'vendas' },
  auth_config: { auth_type: 'database', table_name: 'usuarios', email_column: 'email', password_column: 'hash_senha', hash_format: 'bcrypt' },
  models: [
    { id: 'm-ped', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', can_delete: false, row_policy: POLICY },
    { id: 'm-cli', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public' },
    { id: 'm-usr', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public' },
    { id: 'm-per', db_table_name: 'perfis', display_name: 'Perfis', db_schema_name: 'public' },
    { id: 'm-pu', db_table_name: 'perfis_usuarios', display_name: 'PerfisUsuarios', db_schema_name: 'public' },
    { id: 'm-at', db_table_name: 'mb_approval_tasks', display_name: 'MbApprovalTasks', db_schema_name: 'public' },
  ],
  fields: [
    f('f1', 'm-ped', 'id', 'integer', true), f('f2', 'm-ped', 'status', 'varchar'), f('f3', 'm-ped', 'vendedor_id', 'integer'), f('f4', 'm-ped', 'criado_em', 'timestamp'), f('f5', 'm-ped', 'criado_por', 'varchar'),
    f('f6', 'm-cli', 'id', 'integer', true), f('f7', 'm-cli', 'nome', 'varchar'),
    f('f8', 'm-usr', 'id', 'integer', true), f('f9', 'm-usr', 'email', 'varchar'), f('f10', 'm-usr', 'hash_senha', 'varchar'), f('f11', 'm-usr', 'nome_completo', 'varchar'), f('f12', 'm-usr', 'ativo', 'boolean'),
    f('f13', 'm-per', 'id', 'integer', true), f('f14', 'm-per', 'nome', 'varchar'),
    f('f15', 'm-pu', 'id', 'integer', true), f('f16', 'm-pu', 'usuario_id', 'integer'), f('f17', 'm-pu', 'perfil_id', 'integer'),
    f('f18', 'm-at', 'id', 'varchar', true), f('f19', 'm-at', 'assignees', 'text'), f('f20', 'm-at', 'status', 'varchar'),
  ],
  relations: [],
  views: [
    { id: 'v-ped', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'm-ped', layout_config: {} },
    { id: 'v-cli', slug: 'clientes', name: 'Clientes', logic_type: 'pesquisa_cadastro', model_id: 'm-cli', layout_config: {} },
  ],
  bpm_workflows: [{ id: 'w1', name: 'Aprova pedido', is_active: true, flow_data: {
    nodes: [
      { id: 't', type: 'trigger', data: { triggerType: ['BEFORE_UPDATE'], triggerModelId: 'm-ped' } },
      { id: 'a', type: 'approval', data: { approvalTitle: 'Pedido {{pedidos.id}}', emailGroupsUsers: { Administrador: 'all' }, approvalMode: 'retain' } },
    ],
    edges: [{ source: 't', target: 'a' }] } }],
  access_admin: {
    enabled: true,
    ui: { sync_legacy_groups: true, db_groups_table: 'perfis', db_groups_name_column: 'nome', db_user_groups_type: 'n_to_n', db_user_roles_table: 'perfis_usuarios', db_user_roles_user_id_column: 'usuario_id', db_user_roles_role_id_column: 'perfil_id', db_display_name_column: 'nome_completo' },
    roles: [{ id: '1', name: 'Administrador' }, { id: '2', name: 'Vendedor' }],
    permissions: [{ role_id: '2', view_id: 'v-cli', can_read: true, can_write: false }],
    userRoles: [],
  },
})

describe('projeto gerado com toda a segurança ligada compila', () => {
  it('app Node (PostgreSQL): tsc sem erros', async () => {
    const { generateNodeProject } = await import('../emitter/node-project')
    const { parseMetaBuilderJSON } = await import('../parser')
    const files = generateNodeProject(parseMetaBuilderJSON(secureRaw(), 'postgres'))
    const dir = materialize(files)
    try {
      linkNodeModules(dir)
      expect(typecheck(dir)).toEqual([])
    } finally { cleanup(dir) }
  }, 300_000)

  const javaFiles = async (db: 'postgres' | 'oracle') => {
    const { generateJavaSpringProject } = await import('../emitter/java-spring-project')
    const { parseMetaBuilderJSON } = await import('../parser')
    return generateJavaSpringProject(parseMetaBuilderJSON(secureRaw(), db, { backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true, generateServiceTests: true, generateControllerTests: true } as any))
  }

  it('banco vazio: primeiro administrador por MB_ADMIN_EMAIL/MB_ADMIN_PASSWORD; a V2 só dá permissão a grupo que existe', async () => {
    const { generateJavaSpringProject } = await import('../emitter/java-spring-project')
    const { parseMetaBuilderJSON } = await import('../parser')
    for (const db of ['postgres', 'oracle'] as const) {
      const files = generateJavaSpringProject(parseMetaBuilderJSON(secureRaw(), db, { backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true, generateMigrations: true, generateServiceTests: true } as any))
      const setup = files.get('backend/src/main/java/com/vendas/config/FirstAdminSetup.java')!
      expect(setup).toContain('@Value("${MB_ADMIN_EMAIL:}")')
      expect(setup).toContain('BCryptPasswordEncoder().encode(raw)')
      expect(setup).toContain('"acesso-usuarios"')
      expect(setup).toContain("VALUES (?, ?, 'write')")
      // README do backend fala a verdade: onde ficam as credenciais, o primeiro acesso, o teste que existe, o login que responde 501
      const readme = files.get('backend/README.md')!
      expect(readme).toContain('MB_ADMIN_EMAIL')
      expect(readme).toContain('backend/local.properties')
      expect(readme).toContain('-Dtest=AccessRulesTest')
      expect(readme).toContain('responde **501**')
      expect(readme).not.toContain('senhaSegura123')
      expect(readme).not.toContain('cp .env.example .env\n')
      expect(readme).not.toContain('Faça login em `POST /api/auth/login`')
      const v2 = files.get('backend/src/main/resources/db/migration/V2__access_control.sql')!
      const perm = v2.split('\n').find(l => /INSERT INTO mb_role_permissions/i.test(l))!
      expect(perm).toMatch(/AND EXISTS \(SELECT 1 FROM perfis WHERE (CAST\(id AS TEXT\)|id) = '2'\)/i)
    }
  })

  it('excluir grupo ou usuário é tudo ou nada: transação no Node; no Java o backend apaga vínculos e permissões junto', async () => {
    const { generateNodeProject } = await import('../emitter/node-project')
    const { parseMetaBuilderJSON } = await import('../parser')
    const node = generateNodeProject(parseMetaBuilderJSON(secureRaw(), 'postgres')).get('app/actions/access-admin.ts')!
    expect(node).toContain("import { runInTransaction } from '@/app/actions/db'")
    expect(node).toContain('await asAccessAdmin(() => atomic(async () => {')
    expect(node).toContain('const BACKEND_DELETES_LINKS = false')
    const java = await javaFiles('postgres')
    expect(java.get('frontend/app/actions/access-admin.ts')).toContain('const BACKEND_DELETES_LINKS = true')
    const svc = java.get('backend/src/main/java/com/vendas/services/PerfisService.java')!
    expect(svc).toContain('DELETE FROM mb_role_permissions WHERE CAST(role_id AS VARCHAR(64)) = CAST(:id AS VARCHAR(64))')
    expect(svc).toContain('DELETE FROM perfis_usuarios WHERE CAST(perfil_id AS VARCHAR(64))')
    expect(java.get('backend/src/main/java/com/vendas/services/UsuariosService.java')).toContain('DELETE FROM perfis_usuarios WHERE CAST(usuario_id AS VARCHAR(64))')
  })

  it('frontend do app Java: tsc sem erros', async () => {
    const files = await javaFiles('postgres')
    const dir = materialize(files)
    try {
      const front = path.join(dir, 'frontend')
      linkNodeModules(front)
      expect(typecheck(front)).toEqual([])
    } finally { cleanup(dir) }
  }, 300_000)

  for (const db of ['postgres', 'oracle'] as const) {
    it.skipIf(process.env.MB_COMPILE_JAVA !== '1')(`backend Java (${db}) com regras: mvn compile`, async () => {
      const files = await javaFiles(db)
      expect(files.get('backend/src/main/resources/mb-access.json'), 'o backend precisa sair com as regras').toBeTruthy()
      const dir = materialize(files)
      try {
        const tools = javaTools()
        const r = spawnSync('"' + tools.mvn + '"', ['-o', '-B', '-q', 'test'], { cwd: path.join(dir, 'backend'), shell: true, encoding: 'utf8', env: { ...process.env, ...(tools.javaHome ? { JAVA_HOME: tools.javaHome } : {}) } })
        expect(`${r.stdout}\n${r.stderr}`.split('\n').filter(l => /ERROR/.test(l)).slice(0, 20)).toEqual([])
        expect(r.status).toBe(0)
      } finally { cleanup(dir) }
    }, 600_000)
  }
})

/** O mesmo projeto como o Oracle o devolve: tabelas, colunas e nomes de modelo em MAIÚSCULAS. */
const upperRaw = () => {
  const r: any = secureRaw()
  const up = (s: any) => (typeof s === 'string' ? s.toUpperCase() : s)
  r.auth_config = { ...r.auth_config, table_name: up(r.auth_config.table_name), email_column: up(r.auth_config.email_column), password_column: up(r.auth_config.password_column) }
  r.models = r.models.map((m: any) => ({ ...m, db_table_name: up(m.db_table_name), display_name: up(m.db_table_name).replace(/_/g, '') }))
  r.fields = r.fields.map((x: any) => ({ ...x, db_column_name: up(x.db_column_name), display_name: up(x.display_name) }))
  r.models[0].row_policy = { rules: [{ ...POLICY.rules[0], column: 'VENDEDOR_ID' }] }
  const ui = r.access_admin.ui
  r.access_admin.ui = { ...ui, db_groups_table: up(ui.db_groups_table), db_groups_name_column: up(ui.db_groups_name_column), db_user_roles_table: up(ui.db_user_roles_table), db_user_roles_user_id_column: up(ui.db_user_roles_user_id_column), db_user_roles_role_id_column: up(ui.db_user_roles_role_id_column), db_display_name_column: up(ui.db_display_name_column) }
  return r
}

describe('Oracle em MAIÚSCULAS: nomes Java idiomáticos e o projeto compila', () => {
  const files = async () => {
    const { generateJavaSpringProject } = await import('../emitter/java-spring-project')
    const { parseMetaBuilderJSON } = await import('../parser')
    return generateJavaSpringProject(parseMetaBuilderJSON(upperRaw(), 'oracle', { backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true, generateServiceTests: true, generateControllerTests: true } as any))
  }

  it('classes PascalCase e atributos camelCase; JSON com os nomes do banco', async () => {
    const f = await files()
    const entity = [...f].find(([p]) => /entities\/Pedidos\.java$/.test(p))
    expect(entity, 'entidade Pedidos (não PEDIDOS)').toBeTruthy()
    expect(entity![1]).toContain('private Integer vendedorId;')
    expect(entity![1]).toContain('@JsonProperty("VENDEDOR_ID")')
    expect([...f.keys()].some(p => /\/[A-Z]{4,}(Controller|Service|Repository)\.java$/.test(p))).toBe(false)
  })

  it('frontend do app Java: tsc sem erros', async () => {
    const dir = materialize(await files())
    try {
      const front = path.join(dir, 'frontend')
      linkNodeModules(front)
      expect(typecheck(front)).toEqual([])
    } finally { cleanup(dir) }
  }, 300_000)

  it.skipIf(process.env.MB_COMPILE_JAVA !== '1')('backend: mvn compile', async () => {
    const dir = materialize(await files())
    try {
      const tools = javaTools()
      const r = spawnSync('"' + tools.mvn + '"', ['-o', '-B', '-q', 'test'], { cwd: path.join(dir, 'backend'), shell: true, encoding: 'utf8', env: { ...process.env, ...(tools.javaHome ? { JAVA_HOME: tools.javaHome } : {}) } })
      expect(`${r.stdout}\n${r.stderr}`.split('\n').filter(l => /ERROR/.test(l)).slice(0, 20)).toEqual([])
      expect(r.status).toBe(0)
    } finally { cleanup(dir) }
  }, 600_000)
})

/**
 * As ferramentas que o projeto gerado traz: `npm test` (Vitest, sem banco) e `npm run lint` (ESLint). Rodam com os binários da plataforma
 * (a pasta temporária usa o node_modules dela). Lint: só ERRO reprova (o código gerado ainda tem avisos de `any` e variável sem uso).
 */
function runNodeTool(dir: string, script: string, args: string[]) {
  return spawnSync(process.execPath, [path.join(dir, 'node_modules', script), ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: '1' } })
}
const outputOf = (r: { stdout?: string; stderr?: string }) => `${r.stdout || ''}\n${r.stderr || ''}`

describe('ferramentas do projeto gerado: testes e lint rodam', () => {
  const variants: Array<[string, () => Promise<{ files: Map<string, string>; dir: string }>]> = [
    ['app Node (PostgreSQL)', async () => ({ files: (await buildProjectSource(world('postgres'), { projectId: 'p1', dbStack: 'postgres', dbConnectionString: conn('postgres') } as any)).files, dir: '' })],
    ['app Node (Oracle)', async () => ({ files: (await buildProjectSource(world('oracle'), { projectId: 'p1', dbStack: 'oracle', dbConnectionString: conn('oracle') } as any)).files, dir: '' })],
    ['app Node com acesso, regra por linha e aprovação', async () => {
      const { generateNodeProject } = await import('../emitter/node-project')
      const { parseMetaBuilderJSON } = await import('../parser')
      return { files: generateNodeProject(parseMetaBuilderJSON(secureRaw(), 'postgres')), dir: '' }
    }],
  ]
  for (const [label, build] of variants) {
    it(`${label}: npm test e lint passam, e os arquivos de ferramenta existem`, async () => {
      const { files } = await build()
      for (const p of ['.editorconfig', '.gitattributes', '.prettierrc.json', 'eslint.config.mjs', 'vitest.config.mts', '.github/workflows/ci.yml', 'tests/table-guard.test.ts']) expect(files.has(p), p).toBe(true)
      const pkg = JSON.parse(files.get('package.json')!)
      for (const s of ['typecheck', 'lint', 'test', 'format']) expect(pkg.scripts[s], s).toBeTruthy()
      const dir = materialize(files)
      try {
        linkNodeModules(dir)
        const t = runNodeTool(dir, 'vitest/vitest.mjs', ['run', '--configLoader', 'native'])
        expect(outputOf(t).split('\n').filter(l => /FAIL|AssertionError|Error:/.test(l)).slice(0, 10)).toEqual([])
        expect(t.status).toBe(0)
        const l = runNodeTool(dir, 'eslint/bin/eslint.js', ['.', '--quiet'])
        expect(outputOf(l).split('\n').filter(x => /error/.test(x)).slice(0, 10)).toEqual([])
        expect(l.status).toBe(0)
        // os testes gerados também passam no verificador de tipos
        expect(typecheck(dir)).toEqual([])
      } finally { cleanup(dir) }
    }, 600_000)
  }

  it('frontend do app Java: npm test e lint passam', async () => {
    const { generateJavaSpringProject } = await import('../emitter/java-spring-project')
    const { parseMetaBuilderJSON } = await import('../parser')
    const files = generateJavaSpringProject(parseMetaBuilderJSON(secureRaw(), 'postgres', { backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true } as any))
    for (const p of ['.editorconfig', '.gitattributes', '.github/workflows/ci.yml', 'frontend/eslint.config.mjs', 'frontend/tests/table-guard.test.ts', 'frontend/tests/actions.test.ts']) expect(files.has(p), p).toBe(true)
    const dir = materialize(files)
    try {
      const front = path.join(dir, 'frontend')
      linkNodeModules(front)
      const t = runNodeTool(front, 'vitest/vitest.mjs', ['run', '--configLoader', 'native'])
      expect(outputOf(t).split('\n').filter(l => /FAIL|AssertionError|Error:/.test(l)).slice(0, 10)).toEqual([])
      expect(t.status).toBe(0)
      const l = runNodeTool(front, 'eslint/bin/eslint.js', ['.', '--quiet'])
      expect(outputOf(l).split('\n').filter(x => /error/.test(x)).slice(0, 10)).toEqual([])
      expect(l.status).toBe(0)
      expect(typecheck(front)).toEqual([])
    } finally { cleanup(dir) }
  }, 600_000)
})
