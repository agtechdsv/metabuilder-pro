import { describe, it, expect, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildProjectSource } from '../projectSource'
import { BPM_JAVA_FILES } from '../bpmJavaFiles.generated'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

const f = (id: string, model: string, col: string, type: string, pk = false) =>
  ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, is_primary_key: pk })
function fakeSupabase(data: Record<string, any>) {
  return { from: (table: string) => { const rows = data[table]; const chain: any = {
    select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
    single: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
    maybeSingle: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
    then: (res: any) => res({ data: Array.isArray(rows) ? rows : rows ? [rows] : [], error: null }) }; return chain } } as any
}

const flow = (id: string, nodes: any[], edges: any[] = []) => ({ id, name: 'Fluxo ' + id, is_active: true, flow_data: { nodes, edges } })
const FLOWS = [
  // validação em clientes: bloqueia nome vazio
  flow('w1', [
    { id: 't', type: 'trigger', data: { triggerType: ['BEFORE_INSERT', 'INSERT'], triggerModelId: 'mc' } },
    { id: 'c', type: 'condition', data: { conditionGroups: [{ logic: 'AND', rules: [{ field: 'nome', operator: 'empty', value: '' }] }] } },
    { id: 'r', type: 'response', data: { responseAllowAction: false, responseMessage: 'Informe o nome' } },
  ], [{ source: 't', target: 'c' }, { source: 'c', target: 'r', sourceHandle: 'true' }]),
  flow('w2', [{ id: 't', type: 'trigger', data: { triggerType: ['WEBHOOK'], triggerWebhookSecretHash: 'a'.repeat(64) } }]),
  flow('w3', [{ id: 't', type: 'trigger', data: { triggerType: ['SCHEDULED'], triggerSchedules: [{ type: 'recurring', days: [1], time: '08:00' }] } }]),
]

const world = (flows: any[] = FLOWS, db = 'postgres') => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: db },
  models: [
    { id: 'mc', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', fields: [f('a', 'mc', 'id', 'integer', true), f('b', 'mc', 'nome', 'varchar')] },
    { id: 'mp', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', fields: [f('p1', 'mp', 'id', 'integer', true), f('p2', 'mp', 'total', 'numeric')] },
  ],
  ui_views: [{ id: 'v1', slug: 'clientes', name: 'Clientes', logic_type: 'pesquisa_cadastro', model_id: 'mc', layout_config: {}, ui_components: [] }],
  relations: [],
  project_enumerations: [],
  project_auth_config: { auth_type: 'none', ui_config: {} },
  bpm_workflows: flows,
})

const gen = async (flows: any[] = FLOWS, extra: Record<string, unknown> = {}) =>
  (await buildProjectSource(world(flows, (extra.dbStack as string) || 'postgres'), { projectId: 'p1', backendStack: 'java-spring', javaGroupId: 'com.vendas', dbStack: 'postgres', dbConnectionString: 'postgresql://crm:x@localhost:5432/crm', jwtEnabled: true, ...extra } as any)).files
const java = (files: Map<string, string>, p: string) => files.get(`backend/src/main/java/com/vendas/${p}`)!

describe('app Java exportado: automações (BPM)', () => {
  it('sem fluxos o backend não ganha nada de BPM (idêntico ao de antes)', async () => {
    const files = await gen([])
    expect([...files.keys()].filter(k => k.includes('/bpm/') || k.includes('automacoes'))).toEqual([])
    expect(files.get('backend/pom.xml')).not.toContain('spring-boot-starter-mail')
    expect(java(files, 'controllers/ClientesController.java')).not.toContain('bpm')
  })

  it('gera o motor, a ligação ao Spring, o retrato dos fluxos, o script das tabelas, o pom e as propriedades', async () => {
    const files = await gen()
    for (const n of ['BpmPorts', 'BpmEngine', 'BpmService', 'BpmController', 'BpmEmailTemplates']) {
      const src = java(files, `bpm/${n}.java`)
      expect(src, n).toContain('package com.vendas.bpm;')
      expect(src, n).not.toContain('__GROUP__')
    }
    const svc = java(files, 'bpm/BpmService.java')
    expect(svc).toContain('private static final String DIALECT = "postgres";')
    for (const marker of ['__DIALECT__', '__DDL__', '__ACTOR_BODY__', '__SECURITY_IMPORTS__']) expect(svc).not.toContain(marker)
    expect(svc).toContain('"CREATE TABLE IF NOT EXISTS mb_bpm_runs')
    expect(svc).toContain('SecurityContextHolder') // JWT ligado: o usuário da requisição entra como ator
    expect(java(files, 'bpm/BpmController.java')).not.toContain('__ALLOWED_IDS__')
    const snap = JSON.parse(files.get('backend/src/main/resources/bpm/workflows.json')!)
    expect(snap.models).toEqual({ mc: 'clientes', mp: 'pedidos' })
    expect(snap.workflows.map((w: any) => w.id)).toEqual(['w1', 'w2', 'w3'])
    expect(files.get('db/automacoes.sql')).toContain('CREATE TABLE IF NOT EXISTS mb_bpm_runs')
    expect(files.get('db/automacoes.sql')).not.toContain('npm run')
    expect(files.get('backend/pom.xml')).toContain('spring-boot-starter-mail')
    const props = files.get('backend/src/main/resources/application.properties')!
    for (const k of ['spring.mail.host=${SMTP_HOST:}', 'app.bpm.scheduler=${BPM_SCHEDULER:on}', 'app.bpm.timezone=${BPM_TIMEZONE:America/Sao_Paulo}']) expect(props).toContain(k)
    expect(files.get('backend/README.md')).toContain('Automações (BPM)')
  })

  it('só a tabela que algum fluxo escuta ganha os ganchos (e o original continua dentro)', async () => {
    const files = await gen()
    const c = java(files, 'controllers/ClientesController.java')
    expect(c).toContain('private final BpmService bpm;')
    expect(c).toContain('bpm.before(BPM_TABLE, "INSERT"')
    expect(c).toContain('bpm.after(BPM_TABLE, "INSERT"')
    expect(c).toContain('bpm.before(BPM_TABLE, "UPDATE"')
    expect(c).toContain('bpm.before(BPM_TABLE, "DELETE"')
    expect(c).toContain('ResponseEntity.status(422)')
    expect(c).toContain('service.save(entity)')
    expect(c).toContain('private static final String BPM_PK = "id";')
    expect(c).toContain('Set.of("id", "nome")')
    expect(java(files, 'controllers/PedidosController.java')).not.toContain('bpm')
  })

  it('o webhook de entrada fica fora do JWT (tem o próprio segredo por fluxo)', async () => {
    const files = await gen()
    expect(java(files, 'config/SecurityConfig.java')).toContain('"/api/bpm/webhook/**"')
    const noHook = await gen([FLOWS[0]])
    expect(java(noHook, 'config/SecurityConfig.java')).not.toContain('/api/bpm/webhook')
  })

  it('o formulário mostra a mensagem do bloqueio: a ação REST devolve o erro como resultado', async () => {
    const files = await gen()
    const actions = files.get('frontend/app/actions/clientes.ts')!
    expect(actions).toContain('async function __bpm_createClientes(')
    expect(actions).toContain('{ __bpmError:')
    expect(actions).toContain("return { success: false, error:")
    // as ações de uma tabela sem fluxo não mudam
    expect(files.get('frontend/app/actions/pedidos.ts')).not.toContain('__bpm_')
    const form = [...files.entries()].filter(([p, s]) => p.endsWith('.tsx') && s.includes('const created: any = await createAction(payload)'))
    expect(form.length).toBeGreaterThan(0)
    for (const [, s] of form) expect(s).toContain('created.__bpmError')
  })

  it('Oracle: dialeto e DDL do Oracle', async () => {
    const files = await gen(FLOWS, { dbStack: 'oracle', dbConnectionString: 'oracle://u:p@h:1521/s' })
    const svc = java(files, 'bpm/BpmService.java')
    expect(svc).toContain('private static final String DIALECT = "oracle";')
    expect(svc).toContain('VARCHAR2')
    expect(svc).not.toContain('CREATE TABLE IF NOT EXISTS')
  })

  it('o app Node continua sem os arquivos Java e o app Java sem os do Node', async () => {
    const node = (await buildProjectSource(world(), { projectId: 'p1', dbStack: 'postgres', dbConnectionString: 'postgresql://u:p@h:5432/d' } as any)).files
    expect([...node.keys()].some(k => k.endsWith('.java'))).toBe(false)
    const files = await gen()
    expect(files.has('backend/lib/bpm/core.js')).toBe(false)
    expect([...files.keys()].some(k => k.includes('lib/bpm/runtime'))).toBe(false)
    expect(Object.keys(BPM_JAVA_FILES)).toContain('BpmService.java')
  })
})

/** Teste JUnit (só do teste: não vai no app do cliente): sobe o Spring do backend gerado SEM banco e chama a API com MockMvc. */
const JUNIT_TEST = `package com.vendas;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {
    "spring.datasource.url=jdbc:postgresql://localhost:1/x",
    "spring.datasource.hikari.initialization-fail-timeout=-1",
    "spring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false",
    "spring.jpa.hibernate.ddl-auto=none",
    "spring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect",
    "spring.sql.init.mode=never",
    "app.bpm.scheduler=off"
})
@AutoConfigureMockMvc
class BpmFlowTest {

    @Autowired
    MockMvc mvc;

    @Test
    void validacaoAntesDeCriarBloqueiaComAMensagemDoFluxo() throws Exception {
        mvc.perform(post("/api/clientes").contentType(MediaType.APPLICATION_JSON).content("{\\"nome\\":\\"\\"}"))
            .andExpect(status().isUnprocessableEntity())
            .andExpect(jsonPath("$.message").value("Informe o nome"));
    }

    @Test
    void webhookSemSegredoOuComSegredoErradoEhRecusado() throws Exception {
        mvc.perform(post("/api/bpm/webhook/w2")).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/bpm/webhook/w2").header("Authorization", "Bearer errado")).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/bpm/webhook/w2").header("X-Webhook-Secret", "errado")).andExpect(status().isUnauthorized());
    }

    @Test
    void webhookDeFluxoInexistenteOuComMetodoErrado() throws Exception {
        mvc.perform(post("/api/bpm/webhook/nao-existe")).andExpect(status().isNotFound());
        mvc.perform(get("/api/bpm/webhook/w2")).andExpect(status().isMethodNotAllowed());
    }

    @Test
    void botaoSoDisparaFluxosLigadosAAlgumBotao() throws Exception {
        mvc.perform(post("/api/bpm/actions").contentType(MediaType.APPLICATION_JSON).content("{\\"workflowIds\\":[\\"w1\\"],\\"recordId\\":1}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.message").value("Automação indisponível."));
    }
}
`

// ── compila o backend gerado de verdade (Maven offline, JDK 21 da máquina); pula onde não houver ──
const exe = process.platform === 'win32' ? '.exe' : ''
const jdk = [process.env.JAVA_HOME, join(homedir(), '.metabuilder', 'jdk21')].filter(Boolean).find(p => existsSync(join(p as string, 'bin', 'javac' + exe))) as string | undefined
function findMvn(): string | null {
  const root = join(homedir(), '.m2', 'wrapper', 'dists', 'apache-maven-3.9.16')
  if (!existsSync(root)) return null
  for (const d of readdirSync(root)) {
    const bin = join(root, d, 'bin', process.platform === 'win32' ? 'mvn.cmd' : 'mvn')
    if (existsSync(bin)) return bin
  }
  return null
}
const mvn = findMvn()

/** Grava o backend gerado numa pasta de teste. O cache offline desta máquina só tem o starter de e-mail na versão 3.3.2: no teste, as mesmas
 *  bibliotecas entram com as versões que existem (o pom entregue ao cliente continua com o starter, que o Maven baixa normalmente). */
function writeProject(files: Map<string, string>, dir: string, extra: Record<string, string> = {}) {
  for (const [p, c] of files) {
    if (!p.startsWith('backend/')) continue
    const target = join(dir, p.slice('backend/'.length))
    mkdirSync(dirname(target), { recursive: true })
    const text = p === 'backend/pom.xml'
      ? c.replace('<artifactId>spring-boot-starter-mail</artifactId>\n    </dependency>', '<artifactId>spring-context-support</artifactId>\n      <version>6.1.11</version>\n    </dependency>\n    <dependency>\n      <groupId>org.eclipse.angus</groupId>\n      <artifactId>angus-mail</artifactId>\n      <version>2.0.1</version>\n    </dependency>\n    <dependency>\n      <groupId>jakarta.mail</groupId>\n      <artifactId>jakarta.mail-api</artifactId>\n      <version>2.1.1</version>\n    </dependency>')
          .replace('<groupId>org.springframework.boot</groupId>\n      <artifactId>spring-context-support', '<groupId>org.springframework</groupId>\n      <artifactId>spring-context-support')
      : c
    writeFileSync(target, text, 'utf8')
  }
  for (const [p, c] of Object.entries(extra)) {
    const target = join(dir, p)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, c, 'utf8')
  }
}

function maven(dir: string, args: string[]) {
  const run = spawnSync(mvn!, ['-o', '-q', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, JAVA_HOME: jdk }, shell: process.platform === 'win32' })
  return { out: (run.stdout || '') + (run.stderr || ''), status: run.status }
}

describe.skipIf(!jdk || !mvn)('app Java exportado: o backend com automações (Maven offline, JDK real)', () => {
  for (const db of ['postgres', 'oracle'] as const) {
    it(`${db}: compila`, async () => {
      const files = await gen(FLOWS, db === 'oracle' ? { dbStack: 'oracle', dbConnectionString: 'oracle://u:p@h:1521/s' } : {})
      const dir = mkdtempSync(join(tmpdir(), 'mb-java-bpm-'))
      try {
        writeProject(files, dir)
        const r = maven(dir, ['compile', '-DskipTests'])
        expect(r.out.split(/\r?\n/).filter(l => /ERROR|error:/.test(l)).join('\n'), 'saída do Maven').toBe('')
        expect(r.status).toBe(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }, 600000)
  }

  it('sobe o Spring sem banco: a validação bloqueia com a mensagem do fluxo, o webhook confere o segredo e o botão só chama fluxos ligados', async () => {
    // sem JWT (sem Spring Security) para chamar a API direto; o webhook e o botão têm as próprias regras
    const files = await gen(FLOWS, { jwtEnabled: false })
    const dir = mkdtempSync(join(tmpdir(), 'mb-java-bpm-run-'))
    try {
      writeProject(files, dir, { 'src/test/java/com/vendas/BpmFlowTest.java': JUNIT_TEST })
      const r = maven(dir, ['test', '-Dtest=BpmFlowTest', '-DfailIfNoTests=false'])
      const failures = r.out.split(/\r?\n/).filter(l => /Tests run:.*(Failures: [1-9]|Errors: [1-9])|FAIL|ERROR\]/.test(l)).slice(0, 12).join('\n')
      expect(failures, r.out.slice(-3000)).toBe('')
      expect(r.status).toBe(0)
      // os 4 testes rodaram de verdade (e passaram): o Maven em modo quieto não os lista, então lê o relatório do surefire
      const report = readFileSync(join(dir, 'target', 'surefire-reports', 'com.vendas.BpmFlowTest.txt'), 'utf8')
      expect(report).toMatch(/Tests run: 4, Failures: 0, Errors: 0/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 900000)
})
