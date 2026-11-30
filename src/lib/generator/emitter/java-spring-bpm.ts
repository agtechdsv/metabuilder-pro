import type { AppAST, ModelNode } from '../ast'
import { BPM_JAVA_FILES } from '../bpmJavaFiles.generated'
import { bpmTableName } from '../bpmExport'
import { bpmTableDdl, bpmLinkedFlowIds, BUTTON_IMPORT, BUTTON_BRANCH } from '../layers/bpm'

/**
 * Automações (BPM) no app Java exportado (docs/bpm-plano-evolucao.md, item 3.3):
 *  - backend: o motor em Java (pacote bpm, porte de cli/bpmCore.js, conferido pelas mesmas fixtures), a ligação ao Spring (BpmService: JdbcTemplate,
 *    JavaMail, HttpClient, agendador, tabela mb_bpm_runs), o controlador do botão e do webhook de entrada e o retrato dos fluxos (resources/bpm/workflows.json);
 *  - ganchos nos controladores de criar/editar/excluir, só das tabelas que algum fluxo escuta;
 *  - frontend: o botão ligado a fluxo chama a API e o formulário mostra a mensagem de um "Antes de..." que bloqueia.
 * Sem fluxos (ou em outra stack), NADA disto é gerado e o app fica idêntico ao de antes.
 */

export const javaBpmEnabled = (ast: AppAST): boolean => !!ast.bpm && ast.backendStack === 'java-spring'

export const javaBpmHooked = (ast: AppAST, model: ModelNode): boolean =>
  javaBpmEnabled(ast) && ast.bpm!.hookedTables.includes(bpmTableName(model.dbTable))

/** Literal de texto em Java (as aspas, barras e quebras de linha escapadas). */
const javaString = (s: string) => JSON.stringify(s)

function actorBody(jwtEnabled: boolean): string {
  if (!jwtEnabled) return '        return null; // sem JWT não há usuário da requisição'
  return [
    '        Authentication a = SecurityContextHolder.getContext().getAuthentication();',
    '        if (a == null || !a.isAuthenticated() || "anonymousUser".equals(a.getName()) || "mb-frontend".equals(a.getName())) return null;',
    '        return new BpmEngine.Actor(a.getName(), a.getName(), null, null);',
  ].join('\n')
}

export function generateJavaBpm(ast: AppAST, files: Map<string, string>, basePkg: string, groupId: string): void {
  const bpm = ast.bpm
  if (!bpm || ast.backendStack !== 'java-spring') return
  const dialect = bpm.dialect
  const ddl = '{\n' + bpmTableDdl(dialect).map(s => '        ' + javaString(s)).join(',\n') + '\n    }'
  const allowed = bpmLinkedFlowIds(ast).map(javaString).join(', ')

  for (const [name, src] of Object.entries(BPM_JAVA_FILES)) {
    let out = src.split('__GROUP__').join(groupId)
    if (name === 'BpmService.java') {
      out = out
        .split('__DIALECT__').join(dialect)
        .split('__DDL__').join(ddl)
        .split('__SECURITY_IMPORTS__').join(ast.jwtEnabled ? 'import org.springframework.security.core.Authentication;\nimport org.springframework.security.core.context.SecurityContextHolder;' : '')
        .split('__ACTOR_BODY__').join(actorBody(!!ast.jwtEnabled))
    }
    if (name === 'BpmController.java') out = out.split('__ALLOWED_IDS__').join(allowed)
    files.set(`${basePkg}/bpm/${name}`, out)
  }

  // retrato dos fluxos ativos no momento da geração
  files.set('backend/src/main/resources/bpm/workflows.json', JSON.stringify({ models: bpm.models, workflows: bpm.flows }, null, 2))

  // script das tabelas de apoio (o app as cria sozinho na primeira execução, se o usuário do banco puder criar tabelas)
  files.set('db/automacoes.sql', javaBpmSetupSql(dialect))

  // pom: e-mail pelo SMTP da empresa
  const pom = files.get('backend/pom.xml')
  const anchor = '    <dependency>\n      <groupId>org.springframework.boot</groupId>\n      <artifactId>spring-boot-starter-web</artifactId>\n    </dependency>\n'
  if (pom && pom.includes(anchor) && !pom.includes('spring-boot-starter-mail')) {
    files.set('backend/pom.xml', pom.replace(anchor, anchor + '    <dependency>\n      <groupId>org.springframework.boot</groupId>\n      <artifactId>spring-boot-starter-mail</artifactId>\n    </dependency>\n'))
  }

  // application.properties: SMTP e agendamento (lidos das variáveis de ambiente)
  const propsPath = 'backend/src/main/resources/application.properties'
  const props = files.get(propsPath)
  if (props) {
    files.set(propsPath, props.replace(/\s*$/, '\n') + [
      '',
      '# Automações (BPM)',
      '# E-mail pelo SMTP da empresa; sem SMTP_HOST o fluxo continua e a execução fica registrada com erro.',
      'spring.mail.host=${SMTP_HOST:}',
      'spring.mail.port=${SMTP_PORT:587}',
      'spring.mail.username=${SMTP_USER:}',
      'spring.mail.password=${SMTP_PASSWORD:}',
      'spring.mail.properties.mail.smtp.auth=true',
      'spring.mail.properties.mail.smtp.starttls.enable=true',
      'app.bpm.mail-from=${BPM_MAIL_FROM:}',
      'app.bpm.mail-fallback=${BPM_MAIL_FALLBACK:}',
      'app.bpm.error-email=${BPM_ERROR_EMAIL:}',
      '# Agendamentos: on (padrão) ou off. O servidor precisa ficar ligado nos horários; com várias instâncias só uma executa cada disparo.',
      'app.bpm.scheduler=${BPM_SCHEDULER:on}',
      'app.bpm.timezone=${BPM_TIMEZONE:America/Sao_Paulo}',
      'app.bpm.runs-retention-days=${BPM_RUNS_RETENTION_DAYS:30}',
      '# Modo detalhado do log (dados dos registros são dados pessoais): só para investigação',
      'app.bpm.verbose=${BPM_VERBOSE:false}',
      '',
    ].join('\n'))
  }

  // o webhook de entrada tem o próprio segredo por fluxo, sem JWT
  if (bpm.hasWebhook) {
    const secPath = `${basePkg}/config/SecurityConfig.java`
    const sec = files.get(secPath)
    if (sec && sec.includes('"/api/auth/**",') && !sec.includes('/api/bpm/webhook')) {
      files.set(secPath, sec.replace('"/api/auth/**",', '"/api/auth/**", "/api/bpm/webhook/**",'))
    }
  }

  // variáveis no .env.example do backend
  const envPath = 'backend/.env.example'
  const env = files.get(envPath)
  if (env) {
    files.set(envPath, env.replace(/\s*$/, '\n') + [
      '',
      '# Automações (BPM): e-mail pelo SMTP da empresa (nos fluxos com ação de e-mail)',
      'SMTP_HOST=', 'SMTP_PORT=587', 'SMTP_USER=', 'SMTP_PASSWORD=',
      '# Remetente (padrão: SMTP_USER) e destinatário quando o fluxo não achar ninguém',
      'BPM_MAIL_FROM=', 'BPM_MAIL_FALLBACK=',
      '# Quem recebe o aviso quando um fluxo termina com erro (vazio = sem aviso)',
      'BPM_ERROR_EMAIL=',
      '# Agendamentos: on (padrão) ou off',
      'BPM_SCHEDULER=on', 'BPM_TIMEZONE=America/Sao_Paulo', 'BPM_RUNS_RETENTION_DAYS=30',
      '',
    ].join('\n'))
  }

  // README do backend
  const readmePath = 'backend/README.md'
  const readme = files.get(readmePath)
  if (readme) {
    const n = bpm.flows.length
    files.set(readmePath, readme.replace(/\s*$/, '\n') + [
      '',
      '## ⚙️ Automações (BPM)',
      '',
      `Este backend leva **${n} fluxo${n === 1 ? '' : 's'} de automação**, um *retrato* do que estava ativo no Studio quando o código foi gerado (\`src/main/resources/bpm/workflows.json\`): o app só muda quando o projeto é exportado de novo.`,
      '',
      '- **Validações ("Antes de criar/editar/excluir"):** rodam antes de gravar e podem bloquear a ação (a API responde 422 com a mensagem do fluxo) ou mudar os dados.',
      '- **Eventos ("Ao criar/editar/excluir"), botões ligados a fluxos (`POST /api/bpm/actions`) e webhook de entrada** (`POST /api/bpm/webhook/<id do fluxo>`, com o segredo do fluxo em `Authorization: Bearer` ou `X-Webhook-Secret`).',
      '- **E-mail:** pelo SMTP da empresa (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`). Sem SMTP o fluxo continua e a execução fica registrada com erro. Destinatários "usuários e grupos do sistema" ainda não são resolvidos no app Java: use e-mail fixo, campo da tabela ou `BPM_MAIL_FALLBACK`.',
      '- **Agendamentos:** o servidor precisa ficar ligado nos horários (`BPM_SCHEDULER=off` desliga numa instância). Com várias instâncias, só uma executa cada disparo (trava na tabela `mb_bpm_locks`).',
      '- **Tabelas de apoio:** `mb_bpm_runs` (histórico) e `mb_bpm_locks` (trava). O app as cria sozinho na primeira execução, se o usuário do banco puder criar tabelas; senão, o administrador executa `db/automacoes.sql` uma vez.',
      '- **Ainda não existem no app Java:** Consultar dados, anexos, Download e Aguardar aprovação (o fluxo para nesses passos, com aviso na execução).',
      '',
    ].join('\n'))
  }
}

function javaBpmSetupSql(dialect: string): string {
  const oracle = dialect === 'oracle'
  const user = oracle ? 'USUARIO_DO_APP' : 'usuario_do_app'
  return [
    '-- ARQUIVO GERADO pelo MetaBuilder — tabelas de apoio das automações (fluxos) deste app.',
    '--',
    '-- mb_bpm_runs: histórico das execuções dos fluxos. mb_bpm_locks: impede que duas instâncias disparem o mesmo agendamento.',
    '-- O app as cria SOZINHO na primeira execução, se o usuário do banco puder criar tabelas. Se não puder, o administrador do banco',
    '-- executa este arquivo UMA vez. Sem elas, os fluxos AGENDADOS não disparam.',
    oracle ? '-- Oracle: se a tabela já existir, o erro ORA-00955 é inofensivo.' : '-- Pode ser executado mais de uma vez (não apaga nada).',
    '--',
    '-- Depois, o usuário do app precisa de SELECT, INSERT e DELETE nas duas tabelas (o app apaga execuções antigas):',
    `--   GRANT SELECT, INSERT, DELETE ON mb_bpm_runs  TO ${user};`,
    `--   GRANT SELECT, INSERT, DELETE ON mb_bpm_locks TO ${user};`,
    ...(oracle ? [] : [`--   GRANT USAGE, SELECT ON SEQUENCE mb_bpm_runs_id_seq TO ${user};`]),
    '',
    ...bpmTableDdl(dialect).map(s => s + ';'),
    '',
  ].join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────
// Ganchos no controlador (criar / editar / excluir) das tabelas que algum fluxo escuta
// ─────────────────────────────────────────────────────────────────────────────

export interface JavaBpmControllerParts {
  imports: string[]
  field: string
  helpers: string
  createBody: string
  updateBody: (patchRemovals: string[], keyExpr: string, guarded: boolean) => string
  deleteBody: (keyExpr: string, guarded: boolean) => string
}

export function javaBpmControllerParts(groupId: string, model: ModelNode, pkColumns: string[]): JavaBpmControllerParts {
  const table = bpmTableName(model.dbTable)
  const cols = [...new Set(model.fields.filter(f => !f.dbColumn.includes('.')).map(f => f.dbColumn))]
  const pk = pkColumns.length === 1 ? pkColumns[0] : null
  const blocked = (v: string) => `        if (!${v}.success) return ResponseEntity.status(422).body(Map.of("message", ${v}.error));\n`
  return {
    imports: [
      `import ${groupId}.bpm.BpmEngine;`,
      `import ${groupId}.bpm.BpmService;`,
      'import com.fasterxml.jackson.core.type.TypeReference;',
      'import java.util.LinkedHashMap;',
      'import java.util.Objects;',
      'import java.util.Set;',
    ],
    field: '    private final BpmService bpm;',
    helpers: `
    // ── Automações (BPM): gatilhos da tabela ${table} ──
    private static final String BPM_TABLE = ${javaString(table)};
    private static final String BPM_PK = ${pk ? javaString(pk) : 'null'};
    private static final Set<String> BPM_COLUMNS = Set.of(${cols.map(javaString).join(', ')});

    /** O registro como o fluxo o vê: colunas do banco (o JSON da entidade já usa o nome da coluna). */
    private Map<String, Object> bpmMap(Object entity) {
        return mapper.convertValue(entity, new TypeReference<LinkedHashMap<String, Object>>() { });
    }

    private Object bpmPk(Object entity) {
        return BPM_PK == null ? null : bpmMap(entity).get(BPM_PK);
    }

    /** O que o fluxo mudou nos dados (ação "mudar dados") volta para a entidade; só colunas da tabela. */
    private void bpmApply(Object entity, Map<String, Object> before, Map<String, Object> after) throws Exception {
        ObjectNode changes = mapper.createObjectNode();
        for (Map.Entry<String, Object> e : after.entrySet()) {
            if (BPM_COLUMNS.contains(e.getKey()) && !Objects.equals(before.get(e.getKey()), e.getValue())) changes.set(e.getKey(), mapper.valueToTree(e.getValue()));
        }
        if (changes.size() > 0) mapper.readerForUpdating(entity).readValue(changes);
    }
`,
    createBody: `        Map<String, Object> bpmRow = bpmMap(entity);
        BpmEngine.SyncResult bpmBefore = bpm.before(BPM_TABLE, "INSERT", bpmRow, null);
${blocked('bpmBefore')}        bpmApply(entity, bpmRow, bpmBefore.data);
        var saved = service.save(entity);
        bpm.after(BPM_TABLE, "INSERT", bpm.reload(BPM_TABLE, BPM_PK, bpmPk(saved), bpmMap(saved)), null);
        return ResponseEntity.status(201).body(saved);
`,
    updateBody: (patchRemovals, keyExpr, guarded) => `        if (!body.isObject()) return ResponseEntity.badRequest().body(Map.of("message", "Corpo inválido: esperado um objeto JSON."));
        var existing = service.findById(${keyExpr});
        if (existing.isEmpty()) return ResponseEntity.notFound().build();
        // atualização parcial: só as colunas enviadas mudam (o resto do registro é mantido); a chave vem sempre da URL
        ObjectNode patch = ((ObjectNode) body).deepCopy();
${patchRemovals.map(c => `        patch.remove("${c}");`).join('\n')}
        Map<String, Object> bpmOld = bpmMap(existing.get());
        mapper.readerForUpdating(existing.get()).readValue(patch);
        Map<String, Object> bpmNew = bpmMap(existing.get());
        BpmEngine.SyncResult bpmBefore = bpm.before(BPM_TABLE, "UPDATE", bpmNew, bpmOld);
${blocked('bpmBefore')}        bpmApply(existing.get(), bpmNew, bpmBefore.data);
        var saved = service.${guarded ? 'update' : 'save'}(existing.get());
        bpm.after(BPM_TABLE, "UPDATE", bpm.reload(BPM_TABLE, BPM_PK, bpmPk(saved), bpmMap(saved)), bpmOld);
        return ResponseEntity.ok(saved);
`,
    deleteBody: (keyExpr, guarded) => `        var bpmExisting = service.findById(${keyExpr});
${guarded ? '        if (bpmExisting.isEmpty()) return ResponseEntity.notFound().build();\n' : ''}        Map<String, Object> bpmRow = bpmExisting.isPresent() ? bpmMap(bpmExisting.get()) : null;
        if (bpmRow != null) {
            BpmEngine.SyncResult bpmBefore = bpm.before(BPM_TABLE, "DELETE", bpmRow, null);
    ${blocked('bpmBefore').replace(/^ {8}/, '        ')}        }
        service.delete(${keyExpr});
        if (bpmRow != null) bpm.after(BPM_TABLE, "DELETE", bpmRow, null);
        return ResponseEntity.noContent().build();
`,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Frontend
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Ações REST das tabelas que algum fluxo escuta: o erro da API (a mensagem de um "Antes de..." que bloqueia vem como 422) volta como resultado,
 * porque em produção o Next esconde a mensagem de um erro lançado numa action. O formulário (patchBpmForm) mostra essa mensagem.
 */
export function applyJavaBpmRestWrappers(content: string, model: ModelNode): string {
  const mn = model.name
  let out = content
  for (const kind of ['create', 'update', 'delete']) {
    const sig = `export async function ${kind}${mn}(`
    if (!out.includes(sig)) return content // forma inesperada: melhor sem o envoltório do que quebrar a ação
    out = out.replace(sig, `async function __bpm_${kind}${mn}(`)
  }
  return out + `
// ── Automações (BPM): o erro da API vira resultado (o Next esconde a mensagem de um erro lançado numa action) ──
export async function create${mn}(formData: FormData | Record<string, any>) {
  try { return await __bpm_create${mn}(formData) } catch (err: any) { return { __bpmError: err?.message || 'Ação bloqueada pelo fluxo.' } as any }
}

export async function update${mn}(id: string, formData: FormData | Record<string, any>) {
  try { return await __bpm_update${mn}(id, formData) } catch (err: any) { return { __bpmError: err?.message || 'Ação bloqueada pelo fluxo.' } as any }
}

export async function delete${mn}(id: string) {
  try { return await __bpm_delete${mn}(id) } catch (err: any) { return { success: false, error: err?.message || 'Exclusão bloqueada pelo fluxo.' } }
}
`
}

/** Botão ligado a um fluxo: a ação do servidor do frontend chama a API do backend (só os fluxos ligados a algum botão). */
export function patchJavaBpmCustomActions(ast: AppAST, files: Map<string, string>): void {
  if (!javaBpmEnabled(ast)) return
  const ids = bpmLinkedFlowIds(ast)
  if (ids.length === 0) return
  const path = 'frontend/components/ui/custom-action-button.tsx'
  let src = files.get(path)
  if (!src) return
  src = src.replace('  linkTarget?: string\n}', '  linkTarget?: string\n  linkedBpmWorkflows?: string[]\n}')
  const at = src.indexOf('    if (onClick) {\n      onClick(action, item)')
  if (at < 0 || !src.includes('linkedBpmWorkflows?: string[]')) return // forma inesperada: melhor sem o gancho do que quebrar o componente
  files.set('frontend/app/actions/bpm.ts', `'use server'
// ARQUIVO GERADO pelo MetaBuilder — dispara os fluxos de automação (BPM) ligados a botões. A API do backend só aceita os fluxos ligados a algum botão.
import { apiPost } from '@/lib/api-client'

export async function runBpmAction(workflowIds: string[], recordId: unknown) {
  const ids = (Array.isArray(workflowIds) ? workflowIds : []).map(String)
  // só o id do registro vem do navegador; o fluxo lê o registro do banco
  return apiPost('/api/bpm/actions', { workflowIds: ids, recordId: recordId === undefined || recordId === null ? null : recordId })
}
`)
  src = src.slice(0, at) + BUTTON_BRANCH + src.slice(at)
  const m = src.match(/^(['"]use client['"]\n)/)
  files.set(path, m ? m[1] + BUTTON_IMPORT + src.slice(m[1].length) : BUTTON_IMPORT + src)
}
