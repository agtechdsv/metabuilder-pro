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

const APPROVAL_FLOW = flow('w4', [
  { id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'mp' } },
  { id: 'a', type: 'approval', data: { approvalTitle: 'Pedido {{pedidos.id}}', emailGroupsUsers: { Gerentes: 'all' } } },
], [{ source: 't', target: 'a' }])
const FLOWS_APPROVAL = [...FLOWS, APPROVAL_FLOW]
const DOWNLOAD_FLOW = flow('w5', [
  { id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'mp' } },
  { id: 'q', type: 'action', data: { actionType: 'query', queryName: 'pend', queryModelId: 'mp', queryColumns: [{ field: 'id', label: 'Pedido', type: 'integer' }] } },
  { id: 'd', type: 'action', data: { actionType: 'download', downloadDataset: 'pend', downloadFormat: 'pdf', emailGroupsUsers: { Gerentes: 'all' } } },
], [{ source: 't', target: 'q' }, { source: 'q', target: 'd' }])
const FLOWS_DOWNLOAD = [...FLOWS, DOWNLOAD_FLOW]

const world = (flows: any[] = FLOWS, db = 'postgres', auth = false, withItens = false) => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: db },
  models: [
    // itens do pedido (a tabela filha liga ao pai por pedido_id): o documento grava pedido + itens
    ...(withItens ? [{ id: 'mi', db_table_name: 'itens', display_name: 'Itens', db_schema_name: 'public', fields: [f('i1', 'mi', 'id', 'integer', true), f('i2', 'mi', 'pedido_id', 'integer'), f('i3', 'mi', 'qtd', 'integer')] }] : []),
    { id: 'mc', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', fields: [f('a', 'mc', 'id', 'integer', true), f('b', 'mc', 'nome', 'varchar')] },
    { id: 'mp', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', fields: [f('p1', 'mp', 'id', 'integer', true), f('p2', 'mp', 'total', 'numeric')] },
    { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public', fields: [f('u1', 'mu', 'id', 'integer', true), f('u2', 'mu', 'email', 'varchar'), f('u3', 'mu', 'hash_senha', 'varchar')] },
  ],
  ui_views: [
    { id: 'v1', slug: 'clientes', name: 'Clientes', logic_type: 'pesquisa_cadastro', model_id: 'mc', layout_config: {}, ui_components: [] },
    { id: 'v2', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'mp', layout_config: {}, ui_components: [] },
  ],
  relations: [],
  project_enumerations: [],
  project_auth_config: auth
    ? { auth_type: 'database', db_table_name: 'usuarios', db_email_column: 'email', db_password_column: 'hash_senha', db_password_hash_type: 'bcrypt', ui_config: {} }
    : { auth_type: 'none', ui_config: {} },
  bpm_workflows: flows,
})

const gen = async (flows: any[] = FLOWS, extra: Record<string, unknown> = {}, auth = false, withItens = false) =>
  (await buildProjectSource(world(flows, (extra.dbStack as string) || 'postgres', auth, withItens), { projectId: 'p1', backendStack: 'java-spring', javaGroupId: 'com.vendas', dbStack: 'postgres', dbConnectionString: 'postgresql://crm:x@localhost:5432/crm', jwtEnabled: true, ...extra } as any)).files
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
    expect(snap.models).toEqual({ mc: 'clientes', mp: 'pedidos', mu: 'usuarios' })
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

  it('painel Processos em andamento no app Java: endpoint somente leitura, ações com a permissão conferida antes, tela, menu e matriz padrão negado', async () => {
    const files = await gen(FLOWS_APPROVAL, { accessAdmin: true }, true)
    const ctrl = java(files, 'bpm/BpmApprovalController.java')
    expect(ctrl).toContain('@PostMapping("/overview")')
    expect(ctrl).toContain('"approval_overview"')
    const actions = files.get('frontend/app/actions/approvals.ts')!
    expect(actions).toContain("apiPost('/api/bpm/approvals/overview'")
    expect(actions).toContain('export async function listProcesses')
    expect(actions).toContain('export async function countProcesses')
    expect(actions.split('mayViewProcesses()').length - 1).toBe(3)
    for (const p of ['frontend/lib/processes-access.ts', 'frontend/app/(protected)/processos-andamento/page.tsx', 'frontend/app/(protected)/processos-andamento/ProcessesClient.tsx']) expect(files.has(p), p).toBe(true)
    expect(files.get('frontend/app/(protected)/layout.tsx')).toContain('"id": "processos-andamento"')
    expect(files.get('frontend/app/components/AppSidebar.tsx')).toContain('countProcesses')
    expect(files.get('frontend/lib/access-setup.ts')).toContain('"slug": "processos-andamento"')
    // sem gestão de acesso não há perfis para decidir: nada do painel
    const sem = await gen(FLOWS_APPROVAL, {}, true)
    expect([...sem.keys()].some(k => k.includes('processos-andamento') || k.includes('processes-access'))).toBe(false)
    expect(sem.get('frontend/app/actions/approvals.ts')).not.toContain('listProcesses')
  })

  it('aprovações no app Java: API, destinatários, tabelas, tela Minhas tarefas, menu, bolinha e histórico no registro', async () => {
    const files = await gen(FLOWS_APPROVAL, { accessAdmin: true }, true)
    for (const n of ['BpmRecipients', 'BpmApprovalController']) {
      const src = java(files, `bpm/${n}.java`)
      expect(src, n).toContain('package com.vendas.bpm;')
      expect(src, n).not.toContain('__GROUP__')
    }
    expect(java(files, 'bpm/BpmApprovalController.java')).toContain('import com.vendas.security.JwtUtil;')
    const auth = JSON.parse(files.get('backend/src/main/resources/bpm/approvals.json')!).auth
    expect(auth).toMatchObject({ db_table_name: 'usuarios', db_email_column: 'email', sync_legacy_groups: true })
    expect(files.get('db/automacoes.sql')).toContain('CREATE TABLE IF NOT EXISTS mb_approval_tasks')
    expect(files.get('db/automacoes.sql')).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON mb_approval_tasks')
    expect(files.get('backend/README.md')).toContain('Aprovações ("Aguardar aprovação")')
    // frontend: as ações falam com a API, as telas são as mesmas do app Node
    const actions = files.get('frontend/app/actions/approvals.ts')!
    expect(actions).toContain("call('/api/bpm/approvals/decide'")
    expect(actions).not.toMatch(/async function \w+__impl\([^)]*(actor|user|role|email)/i)
    for (const m of actions.matchAll(/^export async function \w+\(([^)]*)\)/gm)) expect(m[1]).toMatch(/^\.\.\.args: Parameters<typeof \w+__impl>$/)
    expect(files.get('frontend/app/(protected)/minhas-tarefas/TasksClient.tsx')).toContain("from '@/app/actions/approvals'")
    expect(files.get('frontend/app/(protected)/layout.tsx')).toContain('"id": "minhas-tarefas"')
    expect(files.get('frontend/app/components/AppSidebar.tsx')).toContain('pendingApprovals')
    expect(files.get('frontend/lib/api-client.ts')).toContain('userClaims')
    // o registro das tabelas com fluxo de aprovação ganha o botão de histórico
    expect([...files.entries()].some(([p, c]) => p.startsWith('frontend/') && c.includes('<ApprovalHistoryButton table={"pedidos"}'))).toBe(true)
    expect(files.has('frontend/components/ApprovalHistoryButton.tsx')).toBe(true)
  })

  it('"só gravar após aprovar" no app Java: a tabela com gancho registra o gravador (criar, editar, excluir) e o serviço o liga ao motor', async () => {
    const files = await gen(FLOWS_APPROVAL, {}, true)
    const controllers = [...files.entries()].filter(([p, c]) => p.endsWith('Controller.java') && c.includes('bpmWriteHeld'))
    expect(controllers.length).toBeGreaterThan(0)
    for (const [p, c] of controllers) {
      expect(c, p).toContain('import jakarta.annotation.PostConstruct;')
      expect(c, p).toContain('bpm.registerHeldWriter(BPM_TABLE, this::bpmWriteHeld);')
      expect(c, p).toContain('case "create": {')
      expect(c, p).toContain('case "update": {')
      expect(c, p).toContain('case "delete": {')
      // a proposta só leva colunas da tabela; a chave e a auditoria não mudam pela proposta (como na edição pela API)
      expect(c, p).toContain('BPM_COLUMNS.contains(e.getKey())')
      expect(c, p).toContain('patch.remove(')
      // o gravador NÃO passa pelos "Antes de..." (a alteração já foi aprovada)
      const body = c.slice(c.indexOf('private BpmPorts.Written bpmWriteHeld'))
      expect(body.slice(0, body.indexOf('default:')), p).not.toContain('bpm.before(')
    }
    const svc = java(files, 'bpm/BpmService.java')
    expect(svc).toContain('p.writer = new BpmPorts.Writer()')
    expect(svc).toContain('public void registerHeldWriter(String table, HeldWriter writer)')
  })
  it('aprovações no app Java: sem bloco de aprovação, sem login ou sem JWT nada disso é gerado', async () => {
    const has = (files: Map<string, string>) => [...files.keys()].some(k => k.includes('BpmApprovalController') || k.includes('app/actions/approvals') || k.includes('minhas-tarefas'))
    expect(has(await gen(FLOWS, {}, true))).toBe(false) // sem bloco de aprovação
    expect(has(await gen(FLOWS_APPROVAL, {}, false))).toBe(false) // sem login
    const noJwt = await gen(FLOWS_APPROVAL, { jwtEnabled: false }, true)
    expect(has(noJwt)).toBe(false) // sem JWT
    expect(java(noJwt, 'bpm/BpmService.java')).toBeTruthy() // as demais automações seguem
    expect(noJwt.get('backend/README.md')).toContain('precisa de JWT ligado')
  })

  it('e-mail para usuários e grupos do sistema: com login a tabela de usuários vai no app (mesmo sem aprovações); sem login, não', async () => {
    const sem = await gen(FLOWS, {}, true)
    const j = JSON.parse(sem.get('backend/src/main/resources/bpm/approvals.json')!)
    expect(j.approvals).toBe(false)
    expect(j.auth).toMatchObject({ db_table_name: 'usuarios', db_email_column: 'email' })
    expect(java(sem, 'bpm/BpmService.java')).toContain('p.recipients = new BpmPorts.Recipients()')
    expect(sem.has('backend/src/main/java/com/vendas/bpm/BpmApprovalController.java')).toBe(false)
    const com = JSON.parse((await gen(FLOWS_APPROVAL, { accessAdmin: true }, true)).get('backend/src/main/resources/bpm/approvals.json')!)
    expect(com.approvals).toBe(true)
    expect((await gen(FLOWS, {}, false)).has('backend/src/main/resources/bpm/approvals.json')).toBe(false)
  })

  it('ação Download: com login liga a porta, a pasta da Central (EXPORT_DIR) e o volume compartilhado; sem login ou sem a ação, nada disso', async () => {
    const com = await gen(FLOWS_DOWNLOAD, { generateEnvExample: true }, true)
    expect(JSON.parse(com.get('backend/src/main/resources/bpm/approvals.json')!).downloads).toBe(true)
    expect(com.get('backend/src/main/resources/application.properties')).toContain('app.bpm.export-dir=${EXPORT_DIR:}')
    expect(com.get('backend/.env.example') || '').toContain('EXPORT_DIR=')
    expect(java(com, 'bpm/BpmService.java')).toContain('p.downloads = this::deliverDownload')
    const compose = [...com.entries()].filter(([k]) => /docker-compose/.test(k)).map(([, v]) => v).join('\n')
    if (compose) expect(compose).toContain('EXPORT_DIR: /data/exports')
    const semLogin = await gen(FLOWS_DOWNLOAD, {}, false)
    expect(semLogin.has('backend/src/main/resources/bpm/approvals.json')).toBe(false)
    const semAcao = await gen(FLOWS, {}, true)
    expect(JSON.parse(semAcao.get('backend/src/main/resources/bpm/approvals.json')!).downloads).toBe(false)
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

/** Teste JUnit das aprovações (só do teste): o Spring sobe SEM banco (JdbcTemplate de mentira) e a API confere o JWT, valida as entradas e responde. */
const JUNIT_APPROVALS = `package com.vendas;

import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.charset.StandardCharsets;
import java.util.List;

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
    "jwt.secret=0123456789012345678901234567890123456789",
    "app.bpm.scheduler=off"
})
@AutoConfigureMockMvc
class BpmApprovalTest {

    private static final String SECRET = "0123456789012345678901234567890123456789";

    @Autowired
    MockMvc mvc;

    @MockBean
    JdbcTemplate jdbc;

    private String token(String email, String... groups) {
        var b = Jwts.builder().subject(email == null ? "mb-frontend" : email);
        if (email != null) b.claim("email", email).claim("name", "Gil").claim("groups", List.of(groups));
        return "Bearer " + b.signWith(Keys.hmacShaKeyFor(SECRET.getBytes(StandardCharsets.UTF_8)), Jwts.SIG.HS256).compact();
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder call(String path, String auth, String json) {
        var r = post(path).contentType(MediaType.APPLICATION_JSON).content(json);
        return auth == null ? r : r.header("Authorization", auth);
    }

    @Test
    void semTokenOuComTokenInvalidoNaoEntra() throws Exception {
        mvc.perform(call("/api/bpm/approvals/list", null, "{}")).andExpect(status().is4xxClientError());
        mvc.perform(call("/api/bpm/approvals/list", "Bearer lixo", "{}")).andExpect(status().is4xxClientError());
    }

    @Test
    void chamadaInternaSemUsuarioNaoTemQuemAprove() throws Exception {
        mvc.perform(call("/api/bpm/approvals/list", token(null), "{}"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.message").value("Sessão expirada. Entre novamente."));
    }

    @Test
    void listaEContagemDoUsuarioDoToken() throws Exception {
        mvc.perform(call("/api/bpm/approvals/list", token("gil@x.com", "Gerentes"), "{\\"view\\":\\"pending\\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.tasks").isArray());
        mvc.perform(call("/api/bpm/approvals/list", token("gil@x.com", "Gerentes"), "{\\"view\\":\\"pending\\",\\"countOnly\\":true}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.count").value(0));
    }

    @Test
    void painelDeProcessosEmAndamentoExigeUsuarioELeSemEscrever() throws Exception {
        mvc.perform(call("/api/bpm/approvals/overview", null, "{}")).andExpect(status().is4xxClientError());
        mvc.perform(call("/api/bpm/approvals/overview", token(null), "{}")).andExpect(status().isUnauthorized());
        mvc.perform(call("/api/bpm/approvals/overview", token("gil@x.com", "Gerentes"), "{}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.count").value(0))
            .andExpect(jsonPath("$.tasks").isArray());
        mvc.perform(call("/api/bpm/approvals/overview", token("gil@x.com", "Gerentes"), "{\\"countOnly\\":true}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.count").value(0));
    }

    @Test
    void entradasInvalidasSaoRecusadasAntesDeTocarNoBanco() throws Exception {
        String t = token("gil@x.com", "Gerentes");
        mvc.perform(call("/api/bpm/approvals/list", t, "{\\"view\\":\\"outra\\"}")).andExpect(status().isBadRequest()).andExpect(jsonPath("$.message").value("Lista inválida."));
        mvc.perform(call("/api/bpm/approvals/decide", t, "{\\"taskId\\":\\"x\\",\\"decision\\":\\"approved\\"}")).andExpect(status().isBadRequest()).andExpect(jsonPath("$.message").value("Tarefa inválida."));
        mvc.perform(call("/api/bpm/approvals/decide", t, "{\\"taskId\\":\\"abcdefgh-1234\\",\\"decision\\":\\"talvez\\"}")).andExpect(status().isBadRequest()).andExpect(jsonPath("$.message").value("Decisão inválida."));
        mvc.perform(call("/api/bpm/approvals/history", t, "{\\"table\\":\\"pedidos; drop table x\\",\\"pk\\":\\"1\\"}")).andExpect(status().isBadRequest()).andExpect(jsonPath("$.message").value("Registro inválido."));
    }

    @Test
    void decidirTarefaQueNaoExisteDaMensagemDoMotor() throws Exception {
        mvc.perform(call("/api/bpm/approvals/decide", token("gil@x.com", "Gerentes"), "{\\"taskId\\":\\"abcdefgh-1234\\",\\"decision\\":\\"approved\\"}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.message").value("Tarefa não encontrada."));
    }
}
`

/** Teste JUnit do gravador pós-aprovação (só do teste): o Spring sobe SEM banco, o serviço da tabela é de mentira e o gravador registrado pelo controlador grava criar, editar e excluir. */
const JUNIT_HELD = `package com.vendas;

import com.vendas.bpm.BpmPorts;
import com.vendas.bpm.BpmService;
import com.vendas.entities.Pedidos;
import com.vendas.services.PedidosService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.jdbc.core.JdbcTemplate;

import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@SpringBootTest(properties = {
    "spring.datasource.url=jdbc:postgresql://localhost:1/x",
    "spring.datasource.hikari.initialization-fail-timeout=-1",
    "spring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false",
    "spring.jpa.hibernate.ddl-auto=none",
    "spring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect",
    "spring.sql.init.mode=never",
    "jwt.secret=0123456789012345678901234567890123456789",
    "app.bpm.scheduler=off"
})
class BpmHeldWriterTest {

    @Autowired
    BpmService bpm;

    @MockBean
    JdbcTemplate jdbc;

    @MockBean
    PedidosService service;

    @Test
    void ocontroladorRegistraOGravadorDaTabela() {
        assertNotNull(bpm.heldWriterOf("pedidos"));
    }

    @Test
    void criarGravaPelaEntidadeComSoAsColunasDaTabela() throws Exception {
        when(service.save(any(Pedidos.class))).thenAnswer(i -> i.getArgument(0));
        Map<String, Object> proposal = new LinkedHashMap<>();
        proposal.put("total", 10);
        proposal.put("naoExiste", "x");
        BpmPorts.Written w = bpm.heldWriterOf("pedidos").write("create", null, proposal);
        ArgumentCaptor<Pedidos> saved = ArgumentCaptor.forClass(Pedidos.class);
        verify(service).save(saved.capture());
        assertEquals(0, new BigDecimal("10").compareTo(saved.getValue().getTotal()));
        assertEquals("insert", w.action);
        assertEquals("pedidos", w.table);
    }

    @Test
    void editarMisturaAProposta() throws Exception {
        Pedidos existing = new Pedidos();
        existing.setId(7);
        existing.setTotal(new BigDecimal("5"));
        when(service.findById(7)).thenReturn(Optional.of(existing));
        when(service.save(any(Pedidos.class))).thenAnswer(i -> i.getArgument(0));
        Map<String, Object> proposal = new LinkedHashMap<>();
        proposal.put("id", 99);
        proposal.put("total", 20);
        BpmPorts.Written w = bpm.heldWriterOf("pedidos").write("update", "7", proposal);
        assertEquals(0, new BigDecimal("20").compareTo(existing.getTotal()));
        assertEquals(7, existing.getId()); // a chave nunca muda pela proposta
        assertEquals("update", w.action);
        assertEquals(0, new BigDecimal("5").compareTo((BigDecimal) w.oldRow.get("total")));
    }

    @Test
    void editarOuExcluirRegistroQueSumiuDaErro() {
        when(service.findById(8)).thenReturn(Optional.empty());
        assertThrows(IllegalStateException.class, () -> bpm.heldWriterOf("pedidos").write("update", "8", new LinkedHashMap<>()));
        assertThrows(IllegalStateException.class, () -> bpm.heldWriterOf("pedidos").write("delete", "8", new LinkedHashMap<>()));
    }

    @Test
    void excluirApagaPeloServico() throws Exception {
        Pedidos existing = new Pedidos();
        existing.setId(9);
        when(service.findById(9)).thenReturn(Optional.of(existing));
        BpmPorts.Written w = bpm.heldWriterOf("pedidos").write("delete", "9", new LinkedHashMap<>());
        verify(service).delete(9);
        assertEquals("delete", w.action);
    }

    @Test
    void acaoDesconhecidaNaoGravaNada() {
        assertThrows(IllegalStateException.class, () -> bpm.heldWriterOf("pedidos").write("truncate", null, new LinkedHashMap<>()));
        verify(service, never()).save(any(Pedidos.class));
    }
}
`

/** Teste JUnit puro (sem Spring) dos destinatários do sistema: perfil por tabela de ligação, perfil por coluna do usuário, usuário escolhido e chaves próprias. */
const JUNIT_RECIPIENTS = `package com.vendas.bpm;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class BpmRecipientsTest {

    private static Map<String, Object> row(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i < kv.length; i += 2) m.put(String.valueOf(kv[i]), kv[i + 1]);
        return m;
    }

    private static BpmPorts.Db db(String dialect, List<String> log) {
        return new BpmPorts.Db() {
            public String dialect() { return dialect; }
            public List<Map<String, Object>> query(String sql, List<Object> params) {
                log.add(sql);
                List<Map<String, Object>> out = new ArrayList<>();
                if (sql.startsWith("SELECT * FROM \\"perfis\\" WHERE \\"nome\\"")) out.add(row("PERFIL_ID", 7, "NOME", "Gerentes"));
                else if (sql.startsWith("SELECT \\"usuario_id\\" FROM \\"usuarios_perfis\\"")) { out.add(row("USUARIO_ID", 3)); out.add(row("USUARIO_ID", 4)); }
                else if (sql.startsWith("SELECT \\"email\\" FROM \\"usuarios\\"")) { for (Object p : params) out.add(row("EMAIL", "u" + p + "@x.com")); }
                return out;
            }
        };
    }

    private static Map<String, Object> authLink() {
        Map<String, Object> a = new LinkedHashMap<>();
        a.put("db_table_name", "usuarios");
        a.put("db_email_column", "email");
        a.put("users_pk_column", "usuario_id");
        a.put("groups_table", "perfis");
        a.put("groups_name_column", "nome");
        a.put("groups_pk_column", "perfil_id");
        a.put("sync_legacy_groups", true);
        a.put("user_groups_type", "n_to_n");
        a.put("user_roles_table", "usuarios_perfis");
        a.put("user_roles_user_col", "usuario_id");
        a.put("user_roles_role_col", "perfil_id");
        return a;
    }

    @Test
    void perfilPorTabelaDeLigacaoAchaOsMembrosEOsEmails() throws Exception {
        List<String> log = new ArrayList<>();
        var data = new ObjectMapper().readTree("{\\"emailGroupsUsers\\":{\\"Gerentes\\":\\"all\\",\\"__usuarios\\":[9]}}");
        assertEquals(List.of("3", "4", "9"), BpmRecipients.collectUserIds(data, authLink(), db("postgres", log), null));
        assertEquals("u3@x.com,u4@x.com,u9@x.com", BpmRecipients.emails(data, authLink(), db("postgres", log), null));
        assertTrue(log.stream().anyMatch(q -> q.contains("\\"usuario_id\\" IN (")), "a chave própria da tabela de usuários entra no IN");
    }

    @Test
    void semGestaoDeAcessoPerfilNaoResolveMasUsuarioEscolhidoSim() throws Exception {
        Map<String, Object> only = new LinkedHashMap<>();
        only.put("db_table_name", "usuarios");
        only.put("db_email_column", "email");
        only.put("users_pk_column", "usuario_id");
        var data = new ObjectMapper().readTree("{\\"emailGroupsUsers\\":{\\"Gerentes\\":\\"all\\",\\"__usuarios\\":[5]}}");
        assertEquals(List.of("5"), BpmRecipients.collectUserIds(data, only, db("oracle", new ArrayList<>()), null));
        assertEquals("u5@x.com", BpmRecipients.emails(data, only, db("oracle", new ArrayList<>()), null));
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

/** Grava o backend gerado numa pasta de teste. O Maven roda offline (-o) com o cache ~/.m2; para baixar versões novas, rode uma vez com MB_MVN_ONLINE=1. */
function writeProject(files: Map<string, string>, dir: string, extra: Record<string, string> = {}) {
  for (const [p, c] of files) {
    if (!p.startsWith('backend/')) continue
    const target = join(dir, p.slice('backend/'.length))
    mkdirSync(dirname(target), { recursive: true })
    const text = c
    writeFileSync(target, text, 'utf8')
  }
  for (const [p, c] of Object.entries(extra)) {
    const target = join(dir, p)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, c, 'utf8')
  }
}

function maven(dir: string, args: string[]) {
  const run = spawnSync(mvn!, [...(process.env.MB_MVN_ONLINE ? [] : ['-o']), '-q', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, JAVA_HOME: jdk }, shell: process.platform === 'win32' })
  return { out: (run.stdout || '') + (run.stderr || ''), status: run.status }
}

describe('app Java exportado: pedido retido com os itens', () => {
  it('o DocumentController guarda o documento inteiro na tarefa, grava o conjunto na aprovação e trava os itens', async () => {
    const files = await gen(FLOWS_APPROVAL, {}, true, true)
    const doc = java(files, 'controllers/DocumentController.java')
    expect(doc).toContain('private final BpmService bpm;')
    expect(doc).toContain('Map.entry("itens", new ChildLink("itens", "id", List.<String[]>of(new String[]{"pedido_id", "pedidos"})))')
    expect(doc).toContain('bpm.attachHeldOps(rootTask')
    expect(doc).toContain('bpm.registerDocumentWriter(')
    expect(doc).toContain('bpm.runSkipBefore(() -> saveOps(mapper.valueToTree(ops), true))')
    expect(doc).toContain('childLock(t, data, idText)')
    // o controlador do mestre devolve a chave da tarefa junto com o aviso
    expect(java(files, 'controllers/PedidosController.java')).toContain('"taskId", String.valueOf(bpmBefore.held.get("taskId"))')
    const svc = java(files, 'bpm/BpmService.java')
    expect(svc).toContain('public void registerDocumentWriter(DocumentWriter writer)')
    expect(svc).toContain('"document".equals(opsKind)')
  })

  it('sem aprovações no app, o DocumentController não ganha nada disto', async () => {
    const doc = java(await gen(FLOWS, { jwtEnabled: false }, false, true), 'controllers/DocumentController.java')
    expect(doc).not.toContain('attachHeldOps')
    expect(doc).not.toContain('ChildLink')
  })
})

describe.skipIf(!jdk || !mvn)('app Java exportado: o backend com automações (Maven offline, JDK real)', () => {
  it('pedido com itens e aprovações: compila (PostgreSQL e Oracle)', async () => {
    for (const db of ['postgres', 'oracle'] as const) {
      const files = await gen(FLOWS_APPROVAL, db === 'oracle' ? { dbStack: 'oracle', dbConnectionString: 'oracle://u:p@h:1521/s' } : {}, true, true)
      const dir = mkdtempSync(join(tmpdir(), 'mb-java-doc-'))
      try {
        writeProject(files, dir)
        const r = maven(dir, ['compile', '-DskipTests'])
        const failures = r.out.split(/\r?\n/).filter(l => /FAIL|ERROR\]|error:/.test(l)).slice(0, 12).join('\n')
        expect(failures, db + ': ' + r.out.slice(-3000)).toBe('')
        expect(r.status).toBe(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }, 600000)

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

  it('com ação Download: compila (PostgreSQL e Oracle)', async () => {
    for (const db of ['postgres', 'oracle'] as const) {
      const files = await gen(FLOWS_DOWNLOAD, db === 'oracle' ? { dbStack: 'oracle', dbConnectionString: 'oracle://u:p@h:1521/s' } : {}, true)
      const dir = mkdtempSync(join(tmpdir(), 'mb-java-dl-'))
      try {
        writeProject(files, dir)
        const r = maven(dir, ['compile', '-DskipTests'])
        expect(r.out.split(/\r?\n/).filter(l => /ERROR|error:/.test(l)).join('\n'), db + ': saída do Maven').toBe('')
        expect(r.status).toBe(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }, 1200000)

  it('com aprovações: compila (PostgreSQL e Oracle) e a API confere o JWT, valida as entradas e responde (Spring sem banco)', async () => {
    for (const db of ['postgres', 'oracle'] as const) {
      const files = await gen(FLOWS_APPROVAL, db === 'oracle' ? { dbStack: 'oracle', dbConnectionString: 'oracle://u:p@h:1521/s' } : {}, true)
      const dir = mkdtempSync(join(tmpdir(), 'mb-java-apr-'))
      try {
        writeProject(files, dir, db === 'postgres' ? { 'src/test/java/com/vendas/BpmApprovalTest.java': JUNIT_APPROVALS, 'src/test/java/com/vendas/BpmHeldWriterTest.java': JUNIT_HELD, 'src/test/java/com/vendas/bpm/BpmRecipientsTest.java': JUNIT_RECIPIENTS } : {})
        const r = db === 'postgres' ? maven(dir, ['test', '-Dtest=BpmApprovalTest,BpmHeldWriterTest,BpmRecipientsTest', '-DfailIfNoTests=false']) : maven(dir, ['compile', '-DskipTests'])
        const failures = r.out.split(/\r?\n/).filter(l => /Tests run:.*(Failures: [1-9]|Errors: [1-9])|FAIL|ERROR\]|error:/.test(l)).slice(0, 12).join('\n')
        expect(failures, db + ': ' + r.out.slice(-3000)).toBe('')
        expect(r.status).toBe(0)
        if (db === 'postgres') {
          const report = readFileSync(join(dir, 'target', 'surefire-reports', 'com.vendas.BpmApprovalTest.txt'), 'utf8')
          expect(report).toMatch(/Tests run: 6, Failures: 0, Errors: 0/)
          const held = readFileSync(join(dir, 'target', 'surefire-reports', 'com.vendas.BpmHeldWriterTest.txt'), 'utf8')
          expect(held).toMatch(/Tests run: 6, Failures: 0, Errors: 0/)
          const rec = readFileSync(join(dir, 'target', 'surefire-reports', 'com.vendas.bpm.BpmRecipientsTest.txt'), 'utf8')
          expect(rec).toMatch(/Tests run: 2, Failures: 0, Errors: 0/)
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }, 1200000)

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
