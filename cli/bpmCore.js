'use strict'

/**
 * Núcleo do motor de BPM (Automações): JavaScript PURO, sem dependências além de módulos nativos do Node, para ser usado em dois lugares com o MESMO comportamento:
 *  - o Agente CLI (cli/bpmEngine.js, que liga as portas à plataforma: Supabase, API de e-mail e de execuções);
 *  - o app Node exportado (lib/bpm/core.js, copiado pelo gerador; ver scripts/gen-bpm-runtime.mjs), com as portas ligadas ao banco do app, ao SMTP do cliente e à
 *    tabela mb_bpm_runs.
 * Tipos em src/lib/bpm/bpmCore.d.ts. Fixtures de conformidade (fluxo + dado -> o que deve acontecer) em src/lib/bpm/conformance/*.json: o porte para Java
 * precisa passar nas mesmas.
 *
 * O núcleo não conhece Supabase, axios, chalk, node-cron nem banco nenhum: tudo isso chega pelas PORTAS (objeto passado ao construtor):
 *   db         { dialect: 'postgres' | 'oracle', query(sql, params) -> Promise<linhas[]> }            (obrigatória)
 *   models     { tableOf(modelId) -> Promise<string|null>, isKnownTable?(nome) -> Promise<boolean> }  (obrigatória; isKnownTable restringe as tabelas lidas por {{tabela.campo}})
 *   http       { request({ method, url, headers, data, timeout }) } -> { status, statusText }; em falha, lança erro com `status` quando houver
 *   mail       { send({ to, subject, body, template }), fallbackTo?() -> string }                    (body já com <br/>; o adaptador aplica o modelo de e-mail)
 *   recipients { resolveSystem(nodeData) -> Promise<string> }   e-mails (separados por vírgula) dos usuários e grupos do sistema; sem a porta, nenhum
 *   scheduler  { schedule(cron, fn) -> { stop() } }
 *   runs       { report(execução) }                              registro de cada execução; falha aqui nunca derruba nem atrasa o fluxo
 *   downloads  { deliver({ dataset, format, fileName, recipientIds, title }) -> { delivered } }  ação "Download": gera o arquivo e o põe na
 *              Central de Downloads de cada usuário (só o Agente CLI tem; sem a porta, a ação para com aviso)
 *   recipients também pode ter resolveIds(nodeData) -> Promise<string[]>  ids dos usuários e grupos do sistema (para o Download)
 *   features   { approvals }  liga o bloco "Aguardar aprovação" (o Agente CLI e o app Node exportado com login; as tarefas moram no banco do cliente)
 *   ids        { next() -> uuid }  gerador de ids das tarefas de aprovação (opcional)
 *   log        { debug, info, ok, warn, error, sql, danger, mail }  (todas opcionais)
 *   verbose    false = registro mínimo: os dados dos registros (dados pessoais) não vão para o log (padrão: true, como no CLI)
 */

const { AsyncLocalStorage } = require('async_hooks')

/** Passos máximos de um fluxo; acima disso é "laço" e o fluxo é interrompido. */
const MAX_STEPS = 100
/** Tempo máximo de uma chamada de webhook de saída. */
const WEBHOOK_TIMEOUT_MS = 10000

/** Nome de campo/coluna vindo da configuração do fluxo: só letras, números e _ (o resto é descartado). */
const safeIdent = (name) => String(name == null ? '' : name).replace(/[^a-zA-Z0-9_]/g, '')

const toList = (raw) => {
  const list = typeof raw === 'string' ? [raw] : (Array.isArray(raw) ? raw : [])
  return list.map(t => String(t).toUpperCase())
}

/** Corpo de mensagem (HTML do editor) → texto simples para o aviso na tela. */
const htmlToText = (html) => String(html == null ? '' : html)
  .replace(/<\s*br\s*\/?>/gi, '\n')
  .replace(/<\/\s*(p|div|li|tr|h[1-6])\s*>/gi, '\n')
  .replace(/<\/\s*t[dh]\s*>/gi, ' | ')
  .replace(/<[^>]*>/g, '')
  .replace(/ \| *\n/g, '\n')
  .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n')
  .trim()

// ===== Consultar dados (relatórios agendados) =====
const QUERY_DEFAULT_ROWS = 200
const QUERY_MAX_ROWS = 5000
const QUERY_BODY_COLS = 12 // teto de colunas na tabela do corpo do e-mail (o Studio deixa escolher quais; a planilha anexa leva todas)
const QUERY_BODY_BYTES = 90000 // tamanho máximo das linhas da tabela no corpo: o Gmail corta a mensagem perto de 100 KB
const QUERY_BODY_ROWS = 1000 // teto de linhas da tabela no corpo do e-mail (o limite de verdade é o tamanho: QUERY_BODY_BYTES); o restante só vai na planilha anexa
const QUERY_TIMEOUT_MS = 60000
const QUERY_MAX_ORDERS = 5 // critérios de ordenação do "Consultar dados" (Data desc + Cliente asc + ...)
const QUERY_MAX_JOIN_DEPTH = 4 // níveis de relacionamento encadeados (pedido > cliente > cidade...)
const QUERY_OPS = new Set(['=', '==', '!=', '<>', '>', '<', '>=', '<='])
const AGG_FNS = { count: 'COUNT', sum: 'SUM', avg: 'AVG', min: 'MIN', max: 'MAX' }

/** Identificador de tabela/coluna: só letras, números e "_" (vem da configuração do fluxo e entra no SQL). null se inválido. */
const strictIdent = (name) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name == null ? '' : name)) ? String(name) : null)
/** Nome do resultado da consulta ({{nome.tabela}}): minúsculas, números e "_". */
const datasetNameOf = (name) => {
  const n = String(name || '').trim().toLowerCase()
  return /^[a-z][a-z0-9_]{0,30}$/.test(n) ? n : 'consulta'
}

// ===== Ação "Download": arquivo do resultado de uma consulta na Central de Downloads dos usuários escolhidos =====
const DOWNLOAD_FORMATS = ['xlsx', 'csv', 'pdf', 'json', 'ofx']
const DOWNLOAD_MAX_RECIPIENTS = 200
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Nome de arquivo seguro: sem acento, só letras, números, ponto, hífen e sublinhado; sem ponto no começo; até 80 caracteres. */
const safeFileBase = (text) => String(text == null ? '' : text)
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_{2,}/g, '_')
  .replace(/^[._-]+/, '').replace(/\.+$/, '').slice(0, 80)

/**
 * Data relativa de um filtro: "agora menos N horas/dias/semanas/meses" ou o início de hoje, da semana (segunda-feira),
 * da semana passada, do mês, do mês passado e do ano. Usa o relógio da máquina do Agente. null se o tipo for desconhecido.
 */
function relativeDate(cfg, now = new Date()) {
  const d = new Date(now.getTime())
  const midnight = (x) => { x.setHours(0, 0, 0, 0); return x }
  switch (cfg && cfg.relKind) {
    case 'now_minus': {
      const n = Math.max(0, Math.min(100000, Number(cfg.relAmount) || 0))
      if (cfg.relUnit === 'hours') d.setHours(d.getHours() - n)
      else if (cfg.relUnit === 'weeks') d.setDate(d.getDate() - 7 * n)
      else if (cfg.relUnit === 'months') d.setMonth(d.getMonth() - n)
      else d.setDate(d.getDate() - n)
      return d
    }
    case 'start_of_today': return midnight(d)
    case 'start_of_week': midnight(d); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d
    case 'start_of_last_week': midnight(d); d.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7); return d
    case 'start_of_month': midnight(d); d.setDate(1); return d
    case 'start_of_last_month': midnight(d); d.setDate(1); d.setMonth(d.getMonth() - 1); return d
    case 'start_of_year': midnight(d); d.setMonth(0, 1); return d
    default: return null
  }
}

/**
 * Cron de um agendamento "A cada N minutos/horas/dias". Minutos e horas seguem o relógio (a cada 2 horas: 0h, 2h, 4h...);
 * dias rodam no horário informado. '' se a configuração for inválida.
 */
function intervalCron(sched) {
  const n = Math.floor(Number(sched && sched.every))
  if (!Number.isFinite(n) || n < 1) return ''
  switch (sched.unit) {
    case 'minutes': return n <= 59 ? `*/${n} * * * *` : ''
    case 'hours': return n <= 23 ? `0 */${n} * * *` : ''
    case 'days': {
      if (n > 30) return ''
      const [h, m] = String(sched.time || '00:00').split(':')
      return `${Number(m) || 0} ${Number(h) || 0} */${n} * *`
    }
    default: return ''
  }
}

/** Data para gente: dd/MM/aaaa (com HH:mm se tiver hora). */
const humanDate = (v) => {
  const p = (n) => String(n).padStart(2, '0')
  const date = `${p(v.getDate())}/${p(v.getMonth() + 1)}/${v.getFullYear()}`
  return v.getHours() || v.getMinutes() || v.getSeconds() ? `${date} ${p(v.getHours())}:${p(v.getMinutes())}` : date
}

/** 1234.5 → "1.234,50" (formato brasileiro, sem depender do ICU do Node). */
const fmtNumber = (value, decimals) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return String(value)
  const [int, dec] = Math.abs(n).toFixed(decimals).split('.')
  return (n < 0 ? '-' : '') + int.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (dec ? ',' + dec : '')
}

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const NUMERIC_TYPE = /numeric|decimal|double|real|float|money/i
const INTEGER_TYPE = /^(small|big)?int(eger)?\d*$|serial/i

/** Valor de uma célula para ler na tela/e-mail, conforme o tipo da coluna. */
function formatCell(value, type) {
  if (value === null || value === undefined) return ''
  const t = String(type || '')
  if (value instanceof Date) return isNaN(value.getTime()) ? '' : humanDate(value)
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não'
  if (NUMERIC_TYPE.test(t)) return fmtNumber(value, 2)
  if (INTEGER_TYPE.test(t)) return fmtNumber(value, 0)
  if (/date|time/i.test(t) && typeof value === 'string') {
    const d = new Date(value)
    if (!isNaN(d.getTime())) return humanDate(d)
  }
  return String(value)
}

/**
 * Tabela HTML do resultado, para o corpo do e-mail. SEM quebras de linha (o envio troca "\n" por <br/> e quebraria a tabela).
 * Mostra no máximo `maxRows` linhas e avisa quantas ficaram de fora.
 */
/**
 * Tabela do corpo do e-mail. A planilha anexa leva todas as colunas e linhas; o corpo é um resumo que respeita dois limites:
 *  - colunas: com escolha feita (alguma coluna com `body` true ou false) mostra as marcadas; sem escolha, todas; em ambos até QUERY_BODY_COLS;
 *  - tamanho: as linhas entram até QUERY_BODY_BYTES (ou maxRows), para o Gmail não cortar a mensagem ("[Mensagem cortada]").
 * As células levam só o estilo essencial (o espaçamento vai no cellpadding) para caber mais linhas. A tabela fica numa caixa com
 * rolagem horizontal (nos clientes de e-mail que a aceitam) para a tabela larga não ser cortada.
 */
function buildHtmlTable(dataset, maxRows = QUERY_BODY_ROWS) {
  const allCols = dataset.columns || []
  const explicit = allCols.some((c) => c && (c.body === true || c.body === false))
  const cols = (explicit ? allCols.filter((c) => c.body !== false) : allCols).slice(0, QUERY_BODY_COLS)
  const rows = dataset.rows || []
  if (rows.length === 0) return '<p>Nenhum registro encontrado.</p>'
  const cell = 'border:1px solid #e2e8f0;font-size:12px'
  const th = `style="text-align:left;background:#f1f5f9;${cell}"`
  const head = '<tr>' + cols.map((c) => `<th ${th}>${escapeHtml(c.label || c.key)}</th>`).join('') + '</tr>'
  const numeric = cols.map((c) => NUMERIC_TYPE.test(String(c.type || '')) || INTEGER_TYPE.test(String(c.type || '')))
  const bodyRows = []
  let used = 0
  for (const r of rows.slice(0, maxRows)) {
    const tr = '<tr>' + cols.map((c, i) => `<td style="${cell}${numeric[i] ? ';text-align:right' : ''}">${escapeHtml(formatCell(r[c.key], c.type))}</td>`).join('') + '</tr>'
    if (bodyRows.length > 0 && used + tr.length > QUERY_BODY_BYTES) break
    used += tr.length
    bodyRows.push(tr)
  }
  const more = rows.length > bodyRows.length ? `<p style="font-size:12px;color:#64748b">Mostrando ${bodyRows.length} de ${rows.length} linhas.</p>` : ''
  const fewer = cols.length < allCols.length ? `<p style="font-size:12px;color:#64748b">Mostrando ${cols.length} de ${allCols.length} colunas.</p>` : ''
  const minWidth = cols.length > 4 ? `min-width:${cols.length * 110}px;` : ''
  return `<div style="overflow-x:auto;max-width:100%"><table cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;${minWidth}">${head}${bodyRows.join('')}</table></div>${more}${fewer}`
}

/** Espera `promise` no máximo `ms`; passado disso rejeita (a consulta não segura o Agente para sempre). */
function withTimeout(promise, ms, message) {
  let timer
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms) })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/** Quem agiu (vindo da sessão assinada): só textos curtos; sem id, não há usuário. */
const cleanActor = (a) => {
  if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !a.id) return null
  const clip = (v) => (typeof v === 'string' && v ? v.slice(0, 200) : undefined)
  // perfis (nomes dos grupos) do usuário: o servidor os põe DENTRO do comando assinado; servem ao "Aguardar aprovação" por perfil
  const roles = Array.isArray(a.roles) ? a.roles.filter(r => typeof r === 'string' && r).slice(0, 50).map(r => r.slice(0, 200)) : undefined
  return { id: a.id.slice(0, 200), email: clip(a.email), name: clip(a.name), ...(roles && roles.length ? { roles } : {}) }
}

// ===== Aguardar aprovação (nó "approval"): tarefas humanas =====
const APPROVAL_SNAPSHOT_BYTES = 40000 // tamanho máximo do registro guardado na tarefa
const APPROVAL_CTX_BYTES = 60000 // tamanho máximo do que é guardado para retomar o fluxo (resultados de consultas)
const APPROVAL_SENSITIVE = /(senha|password|passwd|pwd|hash|secret|totp|mfa|token)/i
const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'cancelled']
const APPROVAL_SWEEP_CRON = '*/15 * * * *' // o varredor de lembretes roda a cada 15 minutos
const APPROVAL_MAX_REMINDERS = 3 // lembretes por tarefa (o primeiro no prazo; os demais, se houver "repetir a cada")

/**
 * Tabelas das aprovações, no banco do cliente. Uma instrução por item. Datas em texto ISO-8601 e ids em texto: assim o mesmo SQL de
 * leitura e gravação serve a PostgreSQL e a Oracle (só o DDL muda). Em Oracle, "comment" é palavra reservada: a coluna é comment_text.
 */
function approvalDdl(dialect) {
  const o = dialect === 'oracle'
  const id = o ? 'VARCHAR2(64)' : 'TEXT'
  const s = (n) => (o ? `VARCHAR2(${n})` : 'TEXT')
  const big = o ? 'CLOB' : 'TEXT'
  const ts = o ? 'VARCHAR2(30)' : 'TEXT'
  const flag = o ? 'NUMBER(1) DEFAULT 0 NOT NULL' : 'SMALLINT NOT NULL DEFAULT 0'
  const count = o ? 'NUMBER(10) DEFAULT 0 NOT NULL' : 'INTEGER NOT NULL DEFAULT 0'
  const ifNot = o ? '' : 'IF NOT EXISTS '
  return [
    `CREATE TABLE ${ifNot}mb_approval_tasks (
  id ${id} PRIMARY KEY,
  workflow_id ${s(64)},
  workflow_name ${s(300)},
  node_id ${s(100)},
  table_name ${s(200)},
  record_pk ${s(200)},
  record_snapshot ${big},
  ctx ${big},
  assignees ${big},
  status ${s(20)} NOT NULL,
  title ${s(500)},
  allow_self ${flag},
  requested_by ${s(200)},
  requested_by_name ${s(200)},
  created_at ${ts} NOT NULL,
  decided_by ${s(200)},
  decided_by_name ${s(200)},
  decided_at ${ts},
  decision_comment ${s(2000)},
  due_at ${ts},
  reminded_at ${o ? 'VARCHAR2(60)' : 'TEXT'},
  reminder_count ${count}
)`,
    `CREATE INDEX ${ifNot}idx_mb_apr_tasks_st ON mb_approval_tasks (status, created_at)`,
    `CREATE TABLE ${ifNot}mb_approval_history (
  id ${id} PRIMARY KEY,
  task_id ${id} NOT NULL,
  table_name ${s(200)},
  record_pk ${s(200)},
  event ${s(30)} NOT NULL,
  actor_id ${s(200)},
  actor_name ${s(200)},
  comment_text ${s(2000)},
  created_at ${ts} NOT NULL
)`,
    `CREATE INDEX ${ifNot}idx_mb_apr_hist_rec ON mb_approval_history (table_name, record_pk, created_at)`,
  ]
}

/** Quem pode decidir, a partir dos usuários e grupos escolhidos no nó (mesma escolha do e-mail: emailGroupsUsers = { grupo: 'all' | [ids] }). */
function approvalAssignees(data) {
  const users = []
  const groups = []
  const sel = (data && data.emailGroupsUsers) || {}
  for (const [groupName, selection] of Object.entries(sel)) {
    if (Array.isArray(selection)) { for (const u of selection) if (u !== null && u !== undefined && String(u)) users.push(String(u)) }
    else if (selection === 'all' && groupName) groups.push(String(groupName))
  }
  return { users: [...new Set(users)], groups: [...new Set(groups)] }
}

/**
 * Regra de aprovação do bloco: `approvalQuorum` (quantas pessoas diferentes precisam aprovar, 2 a 20) e `approvalStages` (etapas seguintes, em sequência:
 * cada uma é uma escolha de usuários e perfis como a do bloco; até 5). Qualquer rejeição rejeita na hora. Vai para o ctx da tarefa.
 */
function approvalRule(data) {
  const q = Math.floor(Number(data && data.approvalQuorum))
  const stages = (Array.isArray(data && data.approvalStages) ? data.approvalStages : []).slice(0, 5)
    .map(st => (st && typeof st === 'object' ? st.emailGroupsUsers : null))
    .filter(sel => { if (!sel || typeof sel !== 'object') return false; const a = approvalAssignees({ emailGroupsUsers: sel }); return a.users.length > 0 || a.groups.length > 0 })
  return { ...(Number.isFinite(q) && q > 1 ? { quorum: Math.min(q, 20) } : {}), ...(stages.length ? { stagesLeft: stages, stage: 1 } : {}) }
}

/** O ator (da sessão assinada) é um dos aprovadores? Pessoa pelo id; perfil pelos nomes de grupo que o servidor assinou. */
function approvalAllows(assignees, actor) {
  if (!actor || !actor.id || !assignees) return false
  // quem delegou a sua vaga (tarefa com quórum) deixa de valer, mesmo que o perfil dele continue na lista
  if ((assignees.exclude || []).includes(String(actor.id))) return false
  if ((assignees.users || []).includes(String(actor.id))) return true
  const roles = Array.isArray(actor.roles) ? actor.roles : []
  return (assignees.groups || []).some(g => roles.includes(g))
}

/** Registro guardado na tarefa: sem colunas sensíveis, binários nem textos enormes, e dentro do limite de tamanho. */
function approvalSnapshot(row) {
  const out = {}
  let size = 2
  for (const [k, v] of Object.entries(row || {})) {
    if (APPROVAL_SENSITIVE.test(k)) continue
    if (typeof v === 'bigint') { out[k] = String(v); continue }
    if (v && typeof v === 'object' && !(v instanceof Date) && (Buffer.isBuffer(v) || typeof v.getData === 'function')) continue
    if (typeof v === 'string' && v.length > 2000) continue
    const piece = JSON.stringify(v === undefined ? null : v)
    size += k.length + (piece ? piece.length : 4) + 6
    if (size > APPROVAL_SNAPSHOT_BYTES) break
    out[k] = v
  }
  return JSON.stringify(out)
}

const parseJson = (text, fallback) => {
  if (text && typeof text === 'object') return text
  try { const v = JSON.parse(String(text)); return v === null ? fallback : v } catch (e) { return fallback }
}

const pkOfRow = (row) => {
  const v = row && (row.id !== undefined ? row.id : (row.ID !== undefined ? row.ID : row.Id))
  return v === undefined || v === null ? null : String(v)
}

/** Resumo curto do registro para a lista de tarefas (a lista não leva o registro inteiro). */
const approvalSummary = (snapshot) => Object.entries(snapshot || {}).slice(0, 6).map(([k, v]) => [k, v === null || v === undefined ? '' : String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 80)])

// modo "gravar como pendente" (nível 1) e trava de edição do registro que aguarda aprovação (módulo à parte, para o núcleo não crescer)
const hold = require('./approvalHold')({ approvalAssignees, safeIdent, pkOfRow, parseJson })
// modo "só gravar após aprovar" (nível 2, retenção): a proposta fica na tarefa e só é gravada na aprovação (módulo à parte)
const retain = require('./approvalRetain')({ approvalAssignees, safeIdent, pkOfRow, parseJson })

class BpmCore {
  constructor(ports) {
    if (!ports || !ports.db || typeof ports.db.query !== 'function') throw new Error('BpmCore: a porta "db" é obrigatória.')
    if (!ports.models || typeof ports.models.tableOf !== 'function') throw new Error('BpmCore: a porta "models" é obrigatória.')
    this.ports = ports
    const noop = () => {}
    this.log = { debug: noop, info: noop, ok: noop, warn: noop, error: noop, sql: noop, danger: noop, mail: noop, ...(ports.log || {}) }
    this.verbose = ports.verbose !== false
    this.runCtx = new AsyncLocalStorage()
    this.actorCtx = new AsyncLocalStorage() // quem agiu, durante o processamento de um evento
    this.oldRowCtx = new AsyncLocalStorage() // o registro como estava ANTES da edição (para regras "valor anterior" das condições)
    this.holdGroupCtx = new AsyncLocalStorage() // uma gravação, vários fluxos "Antes de..." que retêm: { primary, peers, notices } (a 1ª tarefa guarda a proposta)
    this.unheldCtx = new AsyncLocalStorage() // dentro de runUnheld: os blocos "só gravar após aprovar" deixam passar (a gravação JÁ foi aprovada)
    this.skipBeforeCtx = new AsyncLocalStorage() // dentro de runSkipBefore: nenhum "Antes de..." roda (os itens de um documento já aprovado)
    this.workflows = []
    this.scheduledJobs = []
  }

  get dbType() { return this.ports.db.dialect }

  /**
   * Roda `fn` com os blocos "só gravar após aprovar" desligados. É como o app exportado grava a alteração aprovada pela PRÓPRIA ação da tabela (mesmas
   * conversões e colunas permitidas) sem que o "Antes de..." peça a aprovação de novo.
   */
  runUnheld(fn) { return this.unheldCtx.run(true, fn) }

  /** Estamos gravando um documento JÁ aprovado (dentro de runSkipBefore)? O pai deixou de estar travado e nenhum "Antes de..." roda. */
  isApplyingApproved() { return !!this.skipBeforeCtx.getStore() }

  /** Roda `fn` sem nenhum "Antes de..." (só os "Ao criar/editar/excluir" disparam depois): o documento (mestre e itens) que o aprovador já decidiu. */
  runSkipBefore(fn) { return this.skipBeforeCtx.run(true, fn) }

  /** App exportado: anexa à tarefa retida o documento inteiro (mestre + itens), para a aprovação gravar o conjunto (veja approvalRetain.attachOps). */
  async attachHeldOps(taskId, ops) { return await retain.attachOps(this, taskId, ops) }

  /**
   * App exportado: o registro `pk` da tabela `table` aguarda aprovação com a trava ligada? Devolve a mensagem de bloqueio ou null. É como os itens
   * de um pedido ficam travados no servidor enquanto o pedido espera (o gerador pergunta pelo pai de cada item que um documento grava).
   */
  async parentLockMessage(table, pk) {
    if (!this.approvalsEnabled() || pk === undefined || pk === null || pk === '') return null
    const lock = await hold.lockFor(this, table, { id: pk })
    return lock ? hold.lockMessage(lock) : null
  }

  /** O ambiente sabe gravar DEPOIS da aprovação (porta `writer`)? Sem isso o modo "só gravar após aprovar" falha fechado. */
  canApplyHeld() { return !!(this.ports.writer && typeof this.ports.writer.apply === 'function') }

  /** Os dados de um registro só vão para o log no modo detalhado (no exportado, são dados pessoais). */
  show(value) {
    if (!this.verbose) return '[omitido]'
    try { return JSON.stringify(value) } catch { return '[ilegível]' }
  }

  /** Anota uma falha que não interrompe o fluxo (webhook, e-mail): a execução termina, mas é reportada como erro. */
  noteIssue(message) {
    const ctx = this.runCtx.getStore()
    if (ctx && ctx.issues.length < 5) ctx.issues.push(String(message).slice(0, 400))
  }

  /** Troca a lista de fluxos ativos e refaz os agendamentos. */
  setWorkflows(list) {
    this.workflows = list || []
    this.clearScheduledJobs()
    this.initScheduledJobs()
  }

  clearScheduledJobs() {
    for (const job of this.scheduledJobs) {
      if (job && typeof job.stop === 'function') job.stop()
    }
    this.scheduledJobs = []
  }

  initScheduledJobs() {
    let cronCount = 0
    const scheduler = this.ports.scheduler

    for (const flow of this.workflows) {
      const flowData = flow.flow_data
      if (!flowData || !flowData.nodes) continue

      const triggerNodes = flowData.nodes.filter(n => n.type === 'trigger')
      for (const triggerNode of triggerNodes) {
        const triggerTypes = toList(triggerNode.data?.triggerType)

        if (triggerTypes.includes('SCHEDULED')) {
          const rawSchedules = triggerNode.data?.triggerSchedules || []

          for (const sched of rawSchedules) {
            let cronStr = ''
            let runOnce = false

            if (sched.type === 'recurring') {
              // days: [0, 1, 2] (Dom, Seg, Ter)
              const days = (sched.days && sched.days.length > 0) ? sched.days.join(',') : '*'
              const time = sched.time || '00:00'
              const [hour, min] = time.split(':')
              cronStr = `${min || '0'} ${hour || '0'} * * ${days}`
            } else if (sched.type === 'interval') {
              cronStr = intervalCron(sched)
              if (!cronStr) this.log.warn(`[BPM] Fluxo "${flow.name}": o agendamento "A cada" está inválido (informe um número e a unidade): ignorado.`)
            } else if (sched.type === 'once') {
              // dateTime: "2026-06-04T18:30" (só este campo vale para "Apenas uma vez"; dia da semana e horário são do recorrente)
              const dt = new Date(sched.dateTime)
              if (isNaN(dt.getTime())) {
                this.log.warn(`[BPM] Fluxo "${flow.name}": o agendamento "Apenas uma vez" está sem data e hora específicas: ignorado. Informe a data e a hora.`)
              } else if (dt.getTime() <= Date.now()) {
                this.log.warn(`[BPM] Fluxo "${flow.name}": o agendamento "Apenas uma vez" (${sched.dateTime}) já passou: ignorado.`)
              } else {
                cronStr = `${dt.getMinutes()} ${dt.getHours()} ${dt.getDate()} ${dt.getMonth() + 1} *`
                runOnce = true
              }
            }

            if (cronStr) {
              if (!scheduler || typeof scheduler.schedule !== 'function') {
                this.log.warn(`[BPM] Fluxo "${flow.name}" tem agendamento, mas este ambiente não tem agendador: ignorado.`)
                continue
              }
              let job = null
              job = scheduler.schedule(cronStr, async () => {
                // "Apenas uma vez" é uma vez só: o cron de data fixa repetiria no mesmo dia do ano seguinte
                if (runOnce && job && typeof job.stop === 'function') job.stop()
                this.log.info(`\n[BPM] ⏰ Agendamento disparado para o fluxo "${flow.name}"!`)
                const triggerTable = await this.getModelTable(triggerNode.data?.triggerModelId)
                await this.runFlow(flow, triggerNode, triggerTable || 'global', {}, 'agendamento')
              })
              this.scheduledJobs.push(job)
              cronCount++
            }
          }
        }
      }
    }

    if (cronCount > 0) this.log.ok(`[BPM] ${cronCount} gatilho(s) agendado(s) configurado(s) com sucesso.`)

    // lembretes de aprovação (prazo): um varredor próprio, só quando algum fluxo ativo tem o bloco "Aguardar aprovação"
    const hasApproval = this.workflows.some(w => w && w.flow_data && Array.isArray(w.flow_data.nodes) && w.flow_data.nodes.some(n => n.type === 'approval'))
    if (hasApproval && this.approvalsEnabled() && scheduler && typeof scheduler.schedule === 'function') {
      this.scheduledJobs.push(scheduler.schedule(APPROVAL_SWEEP_CRON, () => {
        this.sweepApprovalReminders().catch(e => this.log.error(`[BPM] Erro ao enviar lembretes de aprovação: ${e.message}`))
      }))
    }
  }

  /** Dois nomes de tabela iguais sem depender do caso (o Studio guarda o nome como o banco o tem; no Oracle, em MAIÚSCULAS). */
  sameName(a, b) {
    return a !== undefined && a !== null && b !== undefined && b !== null && String(a).toLowerCase() === String(b).toLowerCase()
  }

  /** Valor de um campo do registro (o banco pode devolver a coluna em outra caixa, como no Oracle). */
  rowField(row, name) {
    if (!row || !name) return undefined
    if (Object.prototype.hasOwnProperty.call(row, name)) return row[name]
    const wanted = String(name).toLowerCase()
    const key = Object.keys(row).find(k => k.toLowerCase() === wanted)
    return key === undefined ? undefined : row[key]
  }

  /** Igualdade tolerante entre o valor do banco e o digitado no Studio ("5" e 5.00 são iguais; vazio e nulo também). */
  sameValue(a, b) {
    const norm = (v) => (v === null || v === undefined) ? '' : (v instanceof Date ? v.toISOString() : String(v).trim())
    const x = norm(a), y = norm(b)
    if (x === y) return true
    if (x !== '' && y !== '' && Number.isFinite(Number(x)) && Number.isFinite(Number(y))) return Number(x) === Number(y)
    return false
  }

  /** "Restringir a um campo" (De/Para) do gatilho de edição: o campo precisa ter mudado e, se informados, o valor anterior (De) e o novo (Para) conferem. */
  fieldChangeMatches(triggerNode, actionType, newRow, oldRow) {
    const d = triggerNode.data || {}
    if (!d.triggerSpecificField || !d.triggerField) return true
    if (!/UPDATE/.test(String(actionType).toUpperCase())) return true // só vale para edição
    if (!oldRow || Object.keys(oldRow).length === 0) {
      this.log.warn(`[BPM] Gatilho restrito ao campo "${d.triggerField}", mas o valor anterior do registro não está disponível: não disparado.`)
      return false
    }
    const before = this.rowField(oldRow, d.triggerField)
    const after = this.rowField(newRow, d.triggerField)
    if (after === undefined) return false // a edição não trouxe esse campo: ele não mudou
    if (this.sameValue(before, after)) return false
    const from = d.triggerFromValue, to = d.triggerToValue
    const has = (v) => v !== undefined && v !== null && String(v).trim() !== ''
    if (has(from) && !this.sameValue(before, from)) return false
    if (has(to) && !this.sameValue(after, to)) return false
    return true
  }

  /** Algum fluxo ativo escuta a edição desta tabela restrita a um campo? (quem grava só precisa ler o registro anterior nesse caso) */
  async needsOldRow(tableName) {
    for (const flow of this.workflows || []) {
      // condição com regra "valor anterior" num fluxo que dispara em edição desta tabela
      const usesOld = ((flow.flow_data && flow.flow_data.nodes) || []).some(n => n.type === 'condition' && (n.data?.conditionGroups || []).some(g => (g?.rules || []).some(r => r && r.useOld)))
      if (usesOld) {
        for (const node of flow.flow_data.nodes) {
          if (node.type !== 'trigger' || !node.data || !toList(node.data.triggerType).some(t => /UPDATE/.test(t))) continue
          if ((await this.getModelTable(node.data.triggerModelId)) === tableName) return true
        }
      }
      for (const node of (flow.flow_data && flow.flow_data.nodes) || []) {
        if (node.type !== 'trigger' || !node.data || !node.data.triggerSpecificField || !node.data.triggerField) continue
        if (!toList(node.data.triggerType).some(t => /UPDATE/.test(t))) continue
        if ((await this.getModelTable(node.data.triggerModelId)) === tableName) return true
      }
    }
    return false
  }

  async getModelTable(modelId) {
    if (!modelId) return null
    const table = await this.ports.models.tableOf(modelId)
    this.log.debug(`[BPM-DEBUG] getModelTable chamou com modelId=${modelId}. Encontrado=${!!table}`)
    return table || null
  }

  async isKnownTable(table) {
    const fn = this.ports.models.isKnownTable
    return typeof fn === 'function' ? !!(await fn.call(this.ports.models, table)) : true
  }

  /**
   * Valor para texto lido por gente (e-mail, mensagem): data vira dd/MM/aaaa (com HH:mm se tiver hora), no lugar do texto cru do JavaScript
   * ("Wed Nov 25 2026 00:00:00 GMT-0300"). Fora disso o valor segue como veio.
   */
  humanValue(v) {
    if (!(v instanceof Date) || isNaN(v.getTime())) return v
    return humanDate(v)
  }

  /**
   * Variáveis do sistema (não vêm de tabela): {{sistema.data}}, {{sistema.hora}}, {{sistema.data_hora}} e do usuário que agiu:
   * {{usuario.id}}, {{usuario.nome}}, {{usuario.email}}. Em texto lido por gente (e-mail, mensagem) a data sai dd/MM/aaaa;
   * nos demais usos (filtro, valor gravado) sai ISO (aaaa-MM-dd), que o banco entende. Desconhecida ou sem usuário: vazia em texto de e-mail/mensagem e undefined (fica literal) nos demais usos.
   */
  specialVariable(table, field, human) {
    // resultado de uma ação "Consultar dados" desta execução: {{nome.tabela}} (HTML) e {{nome.total}} (quantidade de linhas)
    const store = this.runCtx.getStore()
    const dataset = store && store.datasets && store.datasets[table]
    if (dataset) {
      if (field === 'total') return String(dataset.total)
      if (field === 'tabela') return buildHtmlTable(dataset, QUERY_BODY_ROWS)
      return undefined
    }
    if (table === 'aprovacao') {
      // decisão que retomou o fluxo: {{aprovacao.decisao}} (aprovado/rejeitado), {{aprovacao.comentario}} e {{aprovacao.por}}
      const ap = store && store.approval
      const known = field === 'decisao' || field === 'comentario' || field === 'por' || field === 'motivo' || field === 'parte' || field === 'titulo'
      if (ap && known) return String(ap[field] || '')
      if (human && known) return ''
      return undefined
    }
    if (table === 'sistema') {
      const now = new Date()
      const p = (n) => String(n).padStart(2, '0')
      const iso = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
      const br = `${p(now.getDate())}/${p(now.getMonth() + 1)}/${now.getFullYear()}`
      const hm = `${p(now.getHours())}:${p(now.getMinutes())}`
      const hms = `${hm}:${p(now.getSeconds())}`
      if (field === 'data') return human ? br : iso
      if (field === 'hora') return human ? hm : hms
      if (field === 'data_hora') return human ? `${br} ${hm}` : `${iso} ${hms}`
      return undefined
    }
    if (table === 'usuario') {
      const actor = this.actorCtx.getStore()
      if (actor) {
        if (field === 'id' && actor.id) return actor.id
        if ((field === 'nome' || field === 'name') && actor.name) return actor.name
        if (field === 'email' && actor.email) return actor.email
      }
      // em texto lido por gente (e-mail, mensagem), sem usuário que agiu (agendado, webhook) a variável conhecida sai vazia;
      // nos demais usos (filtro, valor gravado) continua literal, para não virar um valor vazio sem querer
      if (human && (field === 'id' || field === 'nome' || field === 'name' || field === 'email')) return ''
    }
    return undefined
  }

  async replaceVariables(text, triggerTable, triggerData, actionTable = null, actionData = null, human = false) {
    if (typeof text !== 'string') return text

    // 1. Encontrar quais tabelas extras estão sendo referenciadas
    const regex = /\{\{([^}]+)\}\}/g
    let match
    const extraTables = new Set()
    while ((match = regex.exec(text)) !== null) {
      const parts = match[1].split('.')
      if (parts.length === 2) {
        const table = parts[0]
        if (!this.sameName(table, triggerTable) && !this.sameName(table, actionTable) && table !== 'webhook' && table !== 'sistema' && table !== 'usuario' && table !== 'aprovacao' && !(this.runCtx.getStore() && this.runCtx.getStore().datasets && this.runCtx.getStore().datasets[table])) {
          extraTables.add(table)
        }
      }
    }

    // 2. Buscar as foreign keys na tabela de trigger
    const extraData = {}
    for (const table of extraTables) {
      // só tabelas dos modelos do projeto: o nome vem do texto do fluxo e entra no SQL
      if (!(await this.isKnownTable(table))) {
        this.log.debug(`[BPM-DEBUG] Tabela '${table}' não é um modelo do projeto: ignorada.`)
        continue
      }
      let fkName = /s$/i.test(table) ? table.slice(0, -1) + '_id' : table + '_id'

      // Fallbacks se o fkName padrão não existir em triggerData
      let fkValue = triggerData ? this.rowField(triggerData, fkName) : null

      if (!fkValue) {
        if (triggerData && this.rowField(triggerData, `${table}_id`)) { fkName = `${table}_id`; fkValue = this.rowField(triggerData, fkName) }
        else if (triggerData && this.rowField(triggerData, 'id_' + table)) { fkName = 'id_' + table; fkValue = this.rowField(triggerData, fkName) }
        else if (actionData && this.rowField(actionData, fkName)) { fkValue = this.rowField(actionData, fkName) }
        else if (actionData && this.rowField(actionData, `${table}_id`)) { fkName = `${table}_id`; fkValue = this.rowField(actionData, fkName) }
        else if (actionData && this.rowField(actionData, 'id_' + table)) { fkName = 'id_' + table; fkValue = this.rowField(actionData, fkName) }
      }

      this.log.debug(`[BPM-DEBUG] Tentando resolver tabela extra '${table}'. Usando fkName='${fkName}'. Valor='${this.verbose ? fkValue : '[omitido]'}'`)

      if (fkValue) {
        try {
          const q = this.dbType === 'oracle' ? `SELECT * FROM "${table}" WHERE id = :1 FETCH FIRST 1 ROWS ONLY` : `SELECT * FROM "${table}" WHERE "id" = $1 LIMIT 1`
          const rows = await this.executeQuery(q, [fkValue])
          if (rows.length > 0) {
            extraData[table] = rows[0]
            this.log.debug(`[BPM-DEBUG] Dados extras carregados para '${table}' com sucesso!`)
          } else {
            this.log.debug(`[BPM-DEBUG] Nenhum registro encontrado na tabela '${table}' com id=${this.verbose ? fkValue : '[omitido]'}`)
          }
        } catch (e) {
          this.log.debug(`[BPM-DEBUG] Erro ao buscar FK ${fkName} na tabela ${table}: ${e.message}`)
        }
      } else {
        this.log.debug(`[BPM-DEBUG] FK '${fkName}' não encontrada nos dados de origem: ${this.show(triggerData)}`)
      }
    }

    // 3. Substituir no texto final
    const out = v => (human ? this.humanValue(v) : v)
    return text.replace(regex, (m, path) => {
      const parts = path.split('.')
      if (parts.length === 2) {
        const table = parts[0]
        const field = parts[1]
        // o nome do campo e o da tabela são comparados sem depender do caso: o Studio guarda os nomes como o banco os tem (no Oracle, MAIÚSCULAS)
        // e a linha pode vir em outra caixa
        if (this.sameName(table, triggerTable) && triggerData && this.rowField(triggerData, field) !== undefined) return out(this.rowField(triggerData, field))
        if (this.sameName(table, actionTable) && actionData && this.rowField(actionData, field) !== undefined) return out(this.rowField(actionData, field))
        const special = this.specialVariable(table, field, human)
        if (special !== undefined) return special
        if (extraData[table] && this.rowField(extraData[table], field) !== undefined) return out(this.rowField(extraData[table], field))
      }
      return m // Mantém original se não achar
    })
  }

  async executeQuery(sql, params = []) {
    const rows = await this.ports.db.query(sql, params)
    return rows || []
  }

  /**
   * Regras "Campo calculado" do nó (rule.source === 'calc', rule.calc = { fn, childTable, fk, localKey, expr }): calcula, no banco, o valor para o
   * registro atual (uma subconsulta correlacionada sobre a tabela filha, a mesma de "Consultar dados") e o guarda na execução para o avaliador.
   * Precisa do registro NO BANCO: vale nos gatilhos "Ao criar/editar/excluir" (a gravação do documento já terminou) e em "Antes de editar" (o valor
   * de antes da gravação); em "Antes de criar" o registro ainda não existe e o cálculo é feito sobre os itens em memória (calcInMemory).
   */
  async prepareCalcRules(node, triggerTable, triggerData) {
    const store = this.runCtx.getStore()
    if (!store) return
    for (const g of (node.data && node.data.conditionGroups) || []) {
      for (const rule of (g && g.rules) || []) {
        if (!rule || rule.source !== 'calc') continue
        if (!store.calc) store.calc = new Map()
        store.calc.set(rule, await this.calcValue(rule.calc, triggerTable, triggerData))
      }
    }
  }

  async calcValue(spec, triggerTable, triggerData) {
    try {
      const table = strictIdent(triggerTable)
      const id = this.rowField(triggerData, 'id')
      if (!table || id === undefined || id === null || id === '') return this.calcInMemory(spec, triggerData) // registro ainda não existe ("Antes de criar"): usa o documento em memória
      const sub = await this.virtualFieldSql(spec, 't')
      const sql = `SELECT ${sub} AS "v" FROM "${table}" "t" WHERE "t".${this.idCol()} = ${this.ph(1)} ${this.limitSql(1)}`
      const rows = await this.executeQuery(sql, [id])
      if (!rows.length) return undefined
      const v = this.rowField(rows[0], 'v')
      if (v === null || v === undefined) return null
      const n = Number(v)
      return typeof v !== 'object' && String(v).trim() !== '' && Number.isFinite(n) ? n : v // o resultado de uma agregação é número (o PostgreSQL o devolve como texto)
    } catch (e) {
      this.log.error(`[BPM] Campo calculado: ${e.message}`)
      this.noteIssue(`Campo calculado: ${e.message}`)
      return undefined
    }
  }

  /**
   * Campo calculado sobre o documento EM MEMÓRIA (gatilho "Antes de criar", em que o registro ainda não existe no banco): a mesma conta da subconsulta
   * (Soma, Média, Máximo, Mínimo, Contagem) feita sobre os itens que a tela mandou em `_details` (linhas criadas sozinhas e não tocadas ficam de fora, como na
   * gravação). Fórmula sem função usa os campos do próprio registro. Sem itens enviados (`_details` ausente), o campo vale "ausente", como antes.
   * Vazio ou não numérico vale nulo (como o NULL do SQL); divisão por zero vale nulo.
   */
  calcInMemory(spec, triggerData) {
    if (!spec || typeof spec !== 'object' || !Array.isArray(spec.expr) || spec.expr.length === 0 || spec.expr.length > 200) throw new Error('Campo calculado inválido.')
    let depth = 0
    for (const tk of spec.expr) {
      if (tk && tk.t === 'col' && strictIdent(tk.v)) continue
      if (tk && tk.t === 'num' && /^\d+(\.\d+)?$/.test(String(tk.v))) continue
      if (tk && tk.t === 'op' && ['+', '-', '*', '/', '(', ')'].includes(tk.v)) {
        if (tk.v === '(') depth++
        if (tk.v === ')') depth--
        if (depth < 0) break
        continue
      }
      throw new Error('Campo calculado: fórmula com termo inválido.')
    }
    if (depth !== 0) throw new Error('Campo calculado: fórmula com parênteses errados.')
    const round = (x) => (typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e8 ? Math.round(x * 1e10) / 1e10 : x)
    const evalRow = (row) => {
      let i = 0
      const num = (v) => { if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null; const n = Number(v); return Number.isFinite(n) ? n : null }
      const peek = () => spec.expr[i]
      const isOp = (v) => { const t = peek(); return !!t && t.t === 'op' && t.v === v }
      const atom = () => {
        const t = spec.expr[i++]
        if (t.t === 'num') return Number(t.v)
        if (t.t === 'col') return num(this.rowField(row, t.v))
        if (t.v === '(') { const v = sum(); i++; return v }
        if (t.v === '-') { const v = atom(); return v === null ? null : -v }
        if (t.v === '+') return atom()
        return null
      }
      const prod = () => { let a = atom(); while (isOp('*') || isOp('/')) { const op = spec.expr[i++].v; const b = atom(); a = a === null || b === null ? null : op === '*' ? a * b : (b === 0 ? null : a / b) } return a }
      const sum = () => { let a = prod(); while (isOp('+') || isOp('-')) { const op = spec.expr[i++].v; const b = prod(); a = a === null || b === null ? null : op === '+' ? a + b : a - b } return a }
      return sum()
    }
    if (!spec.fn) return triggerData ? round(evalRow(triggerData)) : undefined
    const child = strictIdent(spec.childTable)
    if (!AGG_FNS[spec.fn] || !child) throw new Error('Campo calculado com relação inválida.')
    if (!triggerData || !Array.isArray(triggerData._details)) return undefined
    const touched = (r) => !(r && r._isNew && r._auto && !r._touched && !(Array.isArray(r._details) && r._details.length > 0))
    const rows = triggerData._details.filter((d) => d && typeof d === 'object' && String(d.model_name || '').split('.').pop().toLowerCase() === child.toLowerCase() && touched(d))
    if (spec.fn === 'count') return rows.length
    const vals = rows.map(evalRow).filter((v) => v !== null)
    if (spec.fn === 'sum') return round(vals.reduce((a, b) => a + b, 0))
    if (vals.length === 0) return null
    if (spec.fn === 'avg') return round(vals.reduce((a, b) => a + b, 0) / vals.length)
    return spec.fn === 'min' ? Math.min(...vals) : Math.max(...vals)
  }

  evaluateCondition(node, triggerTable, triggerData) {
    // grupo sem nenhuma regra é como se não existisse (o Studio deixa grupos vazios); sem grupo útil, a condição passa
    const groups = (node.data?.conditionGroups || []).filter(g => g && Array.isArray(g.rules) && g.rules.length > 0)
    if (groups.length === 0) return true

    // Cada grupo se resolve sozinho (regras ligadas por E/OU do grupo); os grupos se juntam da esquerda para a direita, pelo E/OU que o
    // Studio guarda em cada grupo a partir do segundo (groupLogic; sem ele, E). Não há precedência: ((G1 op G2) op G3).
    let result = this.evaluateConditionGroup(groups[0], triggerData)
    for (let i = 1; i < groups.length; i++) {
      const next = this.evaluateConditionGroup(groups[i], triggerData)
      result = String(groups[i].groupLogic).toUpperCase() === 'OR' ? (result || next) : (result && next)
    }
    this.log.info(`[BPM-CONDITION] Condição final resultou em: ${result}`)
    return result
  }

  evaluateConditionGroup(group, triggerData) {
    const rules = (group && group.rules) || []

    let isGroupTrue = group.logic === 'AND' ? true : false

    for (const rule of rules) {
      const field = rule.field
      const operator = rule.operator
      let expectedValue = rule.value
      // regra "Usar o valor anterior (do banco)": olha o registro como estava antes da edição. Sem registro anterior (criação, ou não foi
      // possível lê-lo), o campo vale vazio: assim "STATUS == Entregue" não bloqueia um pedido novo.
      const source = rule.useOld ? (this.oldRowCtx.getStore() || {}) : (triggerData || {})
      let actualValue = this.rowField(source, field)
      // regra "Campo calculado" (SOMA, MÁXIMO, CONTAGEM... sobre a tabela filha): o valor foi calculado no banco por prepareCalcRules; sem ele (registro ainda não existe) vale "ausente"
      if (rule.source === 'calc') {
        const st = this.runCtx.getStore()
        actualValue = st && st.calc && st.calc.has(rule) ? st.calc.get(rule) : undefined
      }
      // "<nome>.total" = quantidade de linhas do resultado de uma ação Consultar dados desta execução
      const dsMatch = /^([a-z][a-z0-9_]*)\.total$/.exec(String(field))
      if (dsMatch) {
        const store = this.runCtx.getStore()
        const ds = store && store.datasets && store.datasets[dsMatch[1]]
        if (ds) actualValue = ds.total
      }

      let isRuleTrue = false

      // Converte expectedValue se for numérico e actualValue for número
      if (typeof actualValue === 'number') {
        expectedValue = Number(expectedValue)
      } else if (actualValue instanceof Date) {
        // Lógica simplificada de data
      } else {
        expectedValue = String(expectedValue)
      }

      const actualStr = String(actualValue)

      // "está vazio": campo ausente (registro novo ainda sem id), nulo ou só com espaços; dispensa o valor esperado
      const isEmptyValue = actualValue === undefined || actualValue === null || (typeof actualValue === 'string' && actualValue.trim() === '')

      switch (operator) {
        case 'empty': isRuleTrue = isEmptyValue; break
        case 'notEmpty': isRuleTrue = !isEmptyValue; break
        case '==': isRuleTrue = actualStr == String(expectedValue); break
        case '!=': isRuleTrue = actualStr != String(expectedValue); break
        case '>': isRuleTrue = Number(actualValue) > Number(expectedValue); break
        case '<': isRuleTrue = Number(actualValue) < Number(expectedValue); break
        case '>=': isRuleTrue = Number(actualValue) >= Number(expectedValue); break
        case '<=': isRuleTrue = Number(actualValue) <= Number(expectedValue); break
        // "contém": o texto do campo contém o valor, sem diferenciar maiúsculas de minúsculas; campo nulo ou ausente nunca contém
        case 'contains': isRuleTrue = actualValue !== null && actualValue !== undefined && String(actualValue).toLowerCase().includes(String(rule.value === undefined || rule.value === null ? '' : rule.value).toLowerCase()); break
      }

      this.log.info(`[BPM-CONDITION] Regra: Campo '${field}' (${this.verbose ? actualValue : '[omitido]'}) ${operator} Valor Esperado (${this.verbose ? expectedValue : '[omitido]'}) => Resultado: ${isRuleTrue}`)

      if (group.logic === 'AND') {
        isGroupTrue = isGroupTrue && isRuleTrue
      } else {
        isGroupTrue = isGroupTrue || isRuleTrue
      }
    }

    this.log.info(`[BPM-CONDITION] Grupo resultou em: ${isGroupTrue}`)
    return isGroupTrue
  }

  async buildFilters(actionFilters, triggerTable, triggerData) {
    if (!actionFilters || actionFilters.length === 0) return { where: '', params: [] }

    const clauses = []
    const params = []
    let paramIndex = 1
    const allowedOps = new Set(['=', '==', '!=', '<>', '>', '<', '>=', '<='])

    for (const filt of actionFilters) {
      if (!filt.field) continue
      const ident = safeIdent(filt.field)
      if (!ident) continue
      const field = `"${ident}"`
      const op = filt.operator === '==' ? '=' : filt.operator
      // operador vem da configuração do fluxo e entra no SQL: só os conhecidos
      if (!allowedOps.has(String(op))) continue
      const val = await this.replaceVariables(filt.value, triggerTable, triggerData)

      if (this.dbType === 'oracle') {
        clauses.push(`${field} ${op} :${paramIndex}`)
        params.push(val)
      } else {
        clauses.push(`${field} ${op} $${paramIndex}`)
        params.push(val)
      }
      paramIndex++
    }

    if (clauses.length === 0) return { where: '', params: [] }
    return { where: `WHERE ${clauses.join(' AND ')}`, params }
  }

  /**
   * SQL de um campo calculado (virtual) do caso de uso, já compilado pelo Studio (src/lib/bpm/virtualFields.ts): uma agregação sobre a
   * tabela filha (subconsulta correlacionada) ou uma fórmula linha a linha. Tudo é validado de novo aqui: o motor nunca interpreta
   * fórmula livre, só colunas (identificadores), números e + - * / ( ).
   */
  async virtualFieldSql(spec, alias) {
    if (!spec || typeof spec !== 'object' || !Array.isArray(spec.expr) || spec.expr.length === 0 || spec.expr.length > 200) {
      throw new Error('Consultar dados: campo calculado inválido.')
    }
    let depth = 0
    const sqlOf = (prefix) => spec.expr.map((tk) => {
      if (tk && tk.t === 'col' && strictIdent(tk.v)) return `"${prefix}"."${tk.v}"`
      if (tk && tk.t === 'num' && /^\d+(\.\d+)?$/.test(String(tk.v))) return String(tk.v)
      if (tk && tk.t === 'op' && ['+', '-', '*', '/', '(', ')'].includes(tk.v)) {
        if (tk.v === '(') depth++
        if (tk.v === ')') depth--
        if (depth < 0) throw new Error('Consultar dados: fórmula do campo calculado com parênteses errados.')
        return tk.v
      }
      throw new Error('Consultar dados: fórmula do campo calculado com termo inválido.')
    }).join(' ')

    if (!spec.fn) {
      const expr = sqlOf(alias)
      if (depth !== 0) throw new Error('Consultar dados: fórmula do campo calculado com parênteses errados.')
      return `(${expr})`
    }
    const fn = AGG_FNS[spec.fn]
    const child = strictIdent(spec.childTable)
    const fk = strictIdent(spec.fk)
    const localKey = strictIdent(spec.localKey)
    if (!fn || !child || !fk || !localKey || !(await this.isKnownTable(child))) throw new Error('Consultar dados: campo calculado com relação inválida.')
    const expr = sqlOf('c')
    if (depth !== 0) throw new Error('Consultar dados: fórmula do campo calculado com parênteses errados.')
    const agg = spec.fn === 'count' ? 'COUNT(*)' : spec.fn === 'sum' ? `COALESCE(SUM(${expr}), 0)` : `${fn}(${expr})`
    return `(SELECT ${agg} FROM "${child}" "c" WHERE "c"."${fk}" = "${alias}"."${localKey}")`
  }

  /**
   * Ação "Consultar dados": lê linhas do banco (SÓ LEITURA) e guarda o resultado na execução para as ações seguintes
   * ({{nome.tabela}}, {{nome.total}} e anexo de planilha/CSV/PDF no e-mail). O SQL é montado só com tabelas dos modelos do projeto,
   * colunas validadas e valores como parâmetros; há limite de linhas e de tempo. Campos calculados do caso de uso entram como
   * subconsulta (filtros sobre eles ficam numa camada externa). Devolve { stop: true } se for para não seguir (sem resultado).
   */
  async runQueryAction(node, triggerTable, triggerData) {
    const d = (node && node.data) || {}
    const name = datasetNameOf(d.queryName)
    const table = d.queryModelId ? await this.getModelTable(d.queryModelId) : null
    if (!table || !strictIdent(table) || !(await this.isKnownTable(table))) throw new Error('Consultar dados: escolha uma tabela do projeto.')

    const oracle = this.dbType === 'oracle'
    const params = []
    const bind = (value) => { params.push(value); return oracle ? `:${params.length}` : `$${params.length}` }

    // campos calculados do caso de uso (compilados pelo Studio) usados em colunas, filtros, valor agregado ou ordem
    const virtuals = d.queryVirtuals && typeof d.queryVirtuals === 'object' ? d.queryVirtuals : {}
    const isVirtual = (f) => typeof f === 'string' && /^virt_[A-Za-z0-9]+$/.test(f) && !!virtuals[f]
    const groupField = strictIdent(d.queryGroupBy)
    const grouping = !!groupField
    if (groupField && isVirtual(groupField)) throw new Error('Consultar dados: não dá para agrupar por um campo calculado (use-o como valor a somar ou calcular).')
    const aggFnName = AGG_FNS[d.queryAggregate] ? d.queryAggregate : 'count'
    const aggField = grouping && aggFnName !== 'count' ? strictIdent(d.queryAggregateField) : null
    // ordem do resultado: lista de critérios [{ field, dir }] (até QUERY_MAX_ORDERS, sem repetir campo). Fluxos antigos guardam um
    // critério só (queryOrderBy + queryOrderDir): continuam valendo quando não há a lista.
    const orderList = []
    if (!grouping) {
      const src = Array.isArray(d.queryOrders) ? d.queryOrders : [{ field: d.queryOrderBy, dir: d.queryOrderDir }]
      for (const o of src) {
        const f = strictIdent(o && o.field)
        if (!f || orderList.some((x) => x.field === f)) continue
        if (orderList.length >= QUERY_MAX_ORDERS) break
        orderList.push({ field: f, dir: String(o.dir).toLowerCase() === 'desc' ? 'DESC' : 'ASC' })
      }
    }
    const cols = !grouping ? (d.queryColumns || []).filter((c) => strictIdent(c && c.field)) : []

    // campos de tabelas relacionadas (ex.: nome do cliente do pedido): LEFT JOIN pela chave estrangeira; vêm como colunas extras
    const joins = d.queryJoins && typeof d.queryJoins === 'object' ? d.queryJoins : {}
    const isJoined = (f) => typeof f === 'string' && /^rel_[A-Za-z0-9_]+$/.test(f) && !!joins[f]
    const usedJoins = new Set()
    const joinAlias = new Map()
    const noteJoin = (f) => { if (isJoined(f) && !usedJoins.has(f)) { usedJoins.add(f); joinAlias.set(f, 'rel' + usedJoins.size) } }
    for (const c of cols) noteJoin(c.field)
    for (const f of d.queryFilters || []) noteJoin(strictIdent(f && f.field))
    for (const o of orderList) noteJoin(o.field)

    const used = new Set()
    for (const c of cols) if (isVirtual(c.field)) used.add(c.field)
    for (const f of d.queryFilters || []) if (isVirtual(strictIdent(f && f.field))) used.add(f.field)
    if (aggField && isVirtual(aggField)) used.add(aggField)
    for (const o of orderList) if (isVirtual(o.field)) used.add(o.field)
    const wrapped = used.size > 0 || usedJoins.size > 0
    const outer = (f) => `"q"."${joinAlias.get(f) || f}"` // coluna da camada externa (quando há campo calculado ou relacionado)
    const plain = (f) => (wrapped ? `"t"."${f}"` : `"${f}"`) // coluna da tabela
    const colRef = (f) => (wrapped ? outer(f) : `"${f}"`) // coluna já no nível do SELECT

    // filtros (os de campo calculado vão para a camada externa)
    const innerWhere = []
    const outerWhere = []
    for (const f of d.queryFilters || []) {
      const field = strictIdent(f && f.field)
      if (!field) continue
      let value
      if (f.valueType === 'relative') {
        value = relativeDate(f)
        if (!value) continue
      } else {
        value = await this.replaceVariables(f.value == null ? '' : String(f.value), triggerTable, triggerData)
      }
      const virt = isVirtual(field) || isJoined(field)
      const ref = virt ? outer(field) : plain(field)
      let cond
      if (f.operator === 'contains') {
        cond = oracle ? `LOWER(${ref}) LIKE LOWER(${bind('%' + String(value) + '%')})` : `CAST(${ref} AS text) ILIKE ${bind('%' + String(value) + '%')}`
      } else {
        const op = f.operator === '==' ? '=' : (f.operator || '=')
        if (!QUERY_OPS.has(String(op))) continue
        cond = `${ref} ${op} ${bind(value)}`
      }
      ;(virt ? outerWhere : innerWhere).push(cond)
    }

    const limit = Math.max(1, Math.min(QUERY_MAX_ROWS, Math.floor(Number(d.queryLimit)) || QUERY_DEFAULT_ROWS))
    const limitSql = oracle ? ` FETCH FIRST ${limit} ROWS ONLY` : ` LIMIT ${limit}`
    const dir = String(d.queryOrderDir).toLowerCase() === 'desc' ? 'DESC' : 'ASC'

    // origem: a tabela, ou (com campo calculado) a tabela com os cálculos como colunas extras
    let from
    if (wrapped) {
      const extra = []
      for (const key of used) extra.push(`${await this.virtualFieldSql(virtuals[key], 't')} AS "${key}"`)
      // cada campo relacionado é um caminho de saltos "chave estrangeira -> chave da tabela seguinte" (até QUERY_MAX_JOIN_DEPTH): sempre
      // "muitos para um" (a tabela seguinte entra pela chave dela), então nunca multiplica as linhas. Caminhos que começam igual
      // dividem as mesmas junções. O formato antigo (um salto: { fk, modelId, field, pk }) continua valendo.
      const joinSql = []
      const prefixAlias = new Map()
      for (const key of usedJoins) {
        const spec = joins[key] || {}
        const hops = Array.isArray(spec.path) && spec.path.length > 0 ? spec.path : [{ fk: spec.fk, modelId: spec.modelId, pk: spec.pk }]
        const col = strictIdent(spec.field)
        if (!col) throw new Error('Consultar dados: campo de tabela relacionada inválido.')
        if (hops.length > QUERY_MAX_JOIN_DEPTH) throw new Error(`Consultar dados: relacionamentos encadeados demais (máximo de ${QUERY_MAX_JOIN_DEPTH} níveis).`)
        let prevAlias = 't'
        let prefix = ''
        for (const hop of hops) {
          const fk = strictIdent(hop && hop.fk)
          const pk = strictIdent((hop && hop.pk) || 'id')
          const target = hop && hop.modelId ? await this.getModelTable(hop.modelId) : null
          if (!fk || !pk || !target || !strictIdent(target) || !(await this.isKnownTable(target))) throw new Error('Consultar dados: campo de tabela relacionada inválido.')
          prefix += `/${fk}>${target}`
          let alias = prefixAlias.get(prefix)
          if (!alias) {
            alias = 'j' + (prefixAlias.size + 1)
            prefixAlias.set(prefix, alias)
            joinSql.push(` LEFT JOIN "${target}" "${alias}" ON "${alias}"."${pk}" = "${prevAlias}"."${fk}"`)
          }
          prevAlias = alias
        }
        extra.push(`"${prevAlias}"."${col}" AS "${joinAlias.get(key)}"`)
      }
      const innerSql = `SELECT "t".*, ${extra.join(', ')} FROM "${table}" "t"${joinSql.join('')}${innerWhere.length ? ` WHERE ${innerWhere.join(' AND ')}` : ''}`
      from = `(${innerSql}) "q"`
    } else {
      from = `"${table}"`
    }
    const whereSql = wrapped
      ? (outerWhere.length ? ` WHERE ${outerWhere.join(' AND ')}` : '')
      : (innerWhere.length ? ` WHERE ${innerWhere.join(' AND ')}` : '')

    let sql
    let columns
    if (grouping) {
      // agrupar e calcular: uma linha por grupo
      if (aggFnName !== 'count' && !aggField) throw new Error('Consultar dados: escolha o campo a somar, calcular a média ou comparar.')
      const expr = aggFnName === 'count' ? 'COUNT(*)' : `${AGG_FNS[aggFnName]}(${colRef(aggField)})`
      sql = `SELECT ${colRef(groupField)} AS "grupo", ${expr} AS "valor" FROM ${from}${whereSql} GROUP BY ${colRef(groupField)} ORDER BY "valor" ${dir === 'ASC' && d.queryOrderDir ? 'ASC' : 'DESC'}${limitSql}`
      columns = [
        { key: 'grupo', label: d.queryGroupTitle || 'Grupo', type: 'text' },
        { key: 'valor', label: d.queryValueTitle || (aggFnName === 'count' ? 'Quantidade' : 'Total'), type: aggFnName === 'count' ? 'integer' : (d.queryValueType || 'numeric') },
      ]
    } else {
      if (cols.length === 0) throw new Error('Consultar dados: escolha ao menos uma coluna.')
      sql = `SELECT ${cols.map((c) => colRef(c.field)).join(', ')} FROM ${from}${whereSql}${orderList.length ? ` ORDER BY ${orderList.map((o) => `${colRef(o.field)} ${o.dir}`).join(', ')}` : ''}${limitSql}`
      columns = cols.map((c) => ({ key: c.field, label: c.label || c.field, type: isVirtual(c.field) ? 'numeric' : (c.type || 'text'), ...(typeof c.body === 'boolean' ? { body: c.body } : {}) }))
    }

    this.log.sql(`[BPM] Consultando dados: ${sql} | Parametros: ${this.show(params)}`)
    const raw = await withTimeout(this.executeQuery(sql, params), QUERY_TIMEOUT_MS, `Consultar dados: tempo limite de ${QUERY_TIMEOUT_MS / 1000} s atingido.`)
    const rows = raw.map((r) => (oracle ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v])) : r))
    // campos relacionados voltam com o apelido curto da junção: devolve a chave que a coluna do resultado usa
    for (const [key, alias] of joinAlias) for (const r of rows) r[key] = r[alias]

    // mostra o nome (em vez do id) quando o grupo é uma chave estrangeira
    if (grouping && d.queryGroupLabelModelId && strictIdent(d.queryGroupLabelField)) {
      const labelTable = await this.getModelTable(d.queryGroupLabelModelId)
      const ids = [...new Set(rows.map((r) => r.grupo).filter((v) => v !== null && v !== undefined))]
      if (labelTable && strictIdent(labelTable) && (await this.isKnownTable(labelTable)) && ids.length > 0) {
        const lp = ids.map((_, i) => (oracle ? `:${i + 1}` : `$${i + 1}`)).join(',')
        const labelRows = await withTimeout(
          this.executeQuery(`SELECT ${this.idCol()}, "${d.queryGroupLabelField}" AS "rotulo" FROM "${labelTable}" WHERE ${this.idCol()} IN (${lp})`, ids),
          QUERY_TIMEOUT_MS, `Consultar dados: tempo limite de ${QUERY_TIMEOUT_MS / 1000} s atingido.`)
        const byId = new Map(labelRows.map((r) => [String(r.id ?? r.ID), r.rotulo ?? r.ROTULO]))
        for (const r of rows) r.grupo = byId.get(String(r.grupo)) ?? r.grupo
      }
    }

    const dataset = { name, columns, rows, total: rows.length }
    const store = this.runCtx.getStore()
    if (store) {
      if (!store.datasets) store.datasets = {}
      store.datasets[name] = dataset
    }
    this.log.ok(`[BPM] Consulta "${name}": ${rows.length} linha(s).`)

    if (d.querySkipWhenEmpty && rows.length === 0) {
      this.log.info(`[BPM] Consulta "${name}" sem resultado: o fluxo não continua.`)
      return { stop: true }
    }
    return undefined
  }

  /**
   * Ação "Download": gera o arquivo (xlsx, csv, pdf, json ou ofx) do resultado de uma consulta feita antes, no mesmo fluxo, e o entrega
   * na Central de Downloads dos usuários escolhidos (cada um só vê o seu). O arquivo fica na pasta de exportações do Agente (porta
   * `downloads`); o app exportado não tem essa pasta, então a ação para com aviso lá.
   */
  async runDownloadAction(node, triggerTable, triggerData) {
    const d = (node && node.data) || {}
    const dl = this.ports.downloads
    if (!dl || typeof dl.deliver !== 'function') {
      this.log.warn('[BPM] "Download" não é suportado neste ambiente: o arquivo vai para a Central de Downloads, que só o Agente CLI e os apps exportados com login alimentam.')
      this.noteIssue('Download não é suportado neste ambiente (só o Agente CLI entrega arquivos na Central de Downloads).')
      return
    }
    const name = datasetNameOf(d.downloadDataset)
    const store = this.runCtx.getStore()
    const dataset = store && store.datasets && store.datasets[name]
    if (!dataset) {
      this.log.error(`[BPM] Download: o resultado "${name}" não existe neste fluxo (coloque a ação Consultar dados antes do Download).`)
      this.noteIssue(`Download: resultado "${name}" não encontrado.`)
      return
    }
    const format = DOWNLOAD_FORMATS.includes(d.downloadFormat) ? d.downloadFormat : 'xlsx'

    // nome do arquivo (aceita variáveis); sem nome, "<consulta>-AAAA-MM-DD"
    const now = new Date()
    const p2 = (n) => String(n).padStart(2, '0')
    const typed = await this.replaceVariables(String(d.downloadFileName || ''), triggerTable, triggerData, null, null, true)
    const base = safeFileBase(htmlToText(typed)) || `${name}-${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`
    const fileName = `${base}.${format}`

    // quem recebe: os mesmos usuários e grupos escolhidos no nó. A Central de Downloads identifica o dono por um id UUID.
    const rec = this.ports.recipients
    if (!rec || typeof rec.resolveIds !== 'function') {
      this.noteIssue('Download: não foi possível achar os destinatários neste ambiente.')
      return
    }
    let ids = []
    try { ids = (await rec.resolveIds(d)) || [] } catch (e) { this.log.error(`[BPM] Download: erro ao resolver os destinatários: ${e.message}`) }
    // a Central de Downloads da plataforma exige id UUID; a dos apps exportados guarda o id da tabela de usuários do app, seja qual for (porta com requireUuid: false)
    const needUuid = dl.requireUuid !== false
    const valid = [...new Set(ids.map(String).filter(id => (needUuid ? UUID_RE.test(id) : id.length > 0 && id.length <= 200)))].slice(0, DOWNLOAD_MAX_RECIPIENTS)
    const skipped = new Set(ids.map(String)).size - valid.length
    if (skipped > 0) this.log.warn(`[BPM] Download: ${skipped} destinatário(s) ${needUuid ? 'sem id UUID ' : ''}(ou além do limite de ${DOWNLOAD_MAX_RECIPIENTS}) não recebem o arquivo.`)
    if (valid.length === 0) {
      this.noteIssue(needUuid ? 'Download: nenhum destinatário válido (escolha perfis ou usuários cujo id seja UUID).' : 'Download: nenhum destinatário encontrado (escolha perfis ou usuários do sistema).');
      return
    }

    const title = `Automação: ${(store && store.flow && store.flow.name) || 'fluxo'}`.slice(0, 200)
    let result
    try {
      result = await dl.deliver({ dataset, format, fileName, recipientIds: valid, title })
    } catch (e) {
      this.log.error(`[BPM] Download: falha ao entregar "${fileName}": ${e.message}`)
      this.noteIssue(`Download: ${e.message}`)
      return
    }
    this.log.ok(`[BPM] Download "${fileName}" entregue a ${result && result.delivered != null ? result.delivered : valid.length} usuário(s).`)

    // aviso por e-mail (opcional; desmarcado por padrão): a pessoa só vê o arquivo ao abrir a Central
    if (d.downloadNotify) {
      try {
        const to = typeof rec.resolveSystem === 'function' ? ((await rec.resolveSystem(d)) || '') : ''
        if (to && this.ports.mail && typeof this.ports.mail.send === 'function') {
          const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          await this.ports.mail.send({
            to,
            subject: `Arquivo disponível: ${fileName}`.slice(0, 200),
            body: `O arquivo <b>${esc(fileName)}</b> já está na sua Central de Downloads.`,
            template: 'free',
          })
        }
      } catch (e) {
        this.log.error(`[BPM] Download: erro ao avisar por e-mail: ${e.message}`)
        this.noteIssue(`Aviso do download por e-mail: ${e.message}`)
      }
    }
  }

  /** Anexos do e-mail: a planilha (ou CSV) do resultado de uma consulta feita antes, no mesmo fluxo. */
  buildEmailAttachments(data) {
    if (!data || !data.emailAttachDataset) return []
    const name = datasetNameOf(data.emailAttachDataset)
    const store = this.runCtx.getStore()
    const dataset = store && store.datasets && store.datasets[name]
    if (!dataset) {
      this.log.error(`[BPM] Anexo: o resultado "${name}" não existe neste fluxo (coloque a ação Consultar dados antes do e-mail).`)
      this.noteIssue(`Anexo: resultado "${name}" não encontrado.`)
      return []
    }
    const format = ['csv', 'pdf', 'json', 'ofx'].includes(data.emailAttachFormat) ? data.emailAttachFormat : 'xlsx'
    const now = new Date()
    const p = (n) => String(n).padStart(2, '0')
    return [{ format, filename: `${name}-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.${format}`, dataset }]
  }

  async runNodeAction(node, triggerTable, triggerData) {
    const data = node.data || {}
    if (data.actionType === 'query') return await this.runQueryAction(node, triggerTable, triggerData)
    const actionTable = data.actionModelId ? await this.getModelTable(data.actionModelId) : null

    // Para update, a tabela é obrigatória. Para email, depende do tipo de destinatário.
    if (data.actionType === 'update' && !actionTable) {
      this.log.error('[BPM] Erro: Tabela alvo do UPDATE não encontrada no dicionário.')
      return
    }

    const { where, params } = await this.buildFilters(data.actionFilters, triggerTable, triggerData)

    if (data.actionType === 'update') {
      if (!where) {
        this.log.warn('[BPM] Cuidado: UPDATE ignorado por falta de filtros de segurança.')
        return // Evita update sem WHERE global
      }
      const fieldsToUpdate = data.actionFields || []
      if (fieldsToUpdate.length === 0) return

      const setClauses = []
      const updateParams = []
      let pIdx = 1

      for (const f of fieldsToUpdate) {
        const ident = safeIdent(f.field)
        if (!ident) continue
        const val = await this.replaceVariables(f.value, triggerTable, triggerData)
        setClauses.push(this.dbType === 'oracle' ? `"${ident}" = :${pIdx}` : `"${ident}" = $${pIdx}`)
        updateParams.push(val)
        pIdx++
      }
      if (setClauses.length === 0) return

      // Adiciona os parametros do WHERE no final: os marcadores do WHERE (:1, :2... / $1, $2...) passam a vir DEPOIS dos do SET.
      // Renumera todos de uma vez (trocar um a um, em ordem, confundia os valores quando havia 2 filtros ou mais).
      const finalParams = [...updateParams, ...params]
      const shift = updateParams.length
      const finalWhere = where.replace(/([:$])(\d+)/g, (m, p, d) => p + (Number(d) + shift))

      const sql = `UPDATE "${actionTable}" SET ${setClauses.join(', ')} ${finalWhere}`
      this.log.sql(`[BPM] Executando Update: ${sql} | Parametros: ${this.show(finalParams)}`)
      await this.executeQuery(sql, finalParams)
    }
    else if (data.actionType === 'insert') {
      const fieldsToInsert = data.actionFields || []
      if (fieldsToInsert.length === 0) {
        this.log.warn('[BPM] Cuidado: INSERT ignorado pois não há campos mapeados.')
        return
      }

      const columns = []
      const values = []
      const insertParams = []
      let pIdx = 1

      for (const f of fieldsToInsert) {
        const ident = safeIdent(f.field)
        if (!ident) continue
        const val = await this.replaceVariables(f.value, triggerTable, triggerData)
        columns.push(`"${ident}"`)
        values.push(this.dbType === 'oracle' ? `:${pIdx}` : `$${pIdx}`)
        insertParams.push(val)
        pIdx++
      }
      if (columns.length === 0) {
        this.log.warn('[BPM] Cuidado: INSERT ignorado pois não há campos mapeados.')
        return
      }

      const sql = `INSERT INTO "${actionTable}" (${columns.join(', ')}) VALUES (${values.join(', ')})`
      this.log.sql(`[BPM] Executando Insert: ${sql} | Parametros: ${this.show(insertParams)}`)
      await this.executeQuery(sql, insertParams)
    }
    else if (data.actionType === 'delete') {
      if (!where) {
        this.log.warn('[BPM] Cuidado: DELETE ignorado por falta de filtros de segurança.')
        return // Evita delete sem WHERE global
      }

      const sql = `DELETE FROM "${actionTable}" ${where}`
      this.log.danger(`[BPM] Executando Delete: ${sql} | Parametros: ${this.show(params)}`)
      await this.executeQuery(sql, params)
    }
    else if (data.actionType === 'webhook') {
      let finalUrl = await this.replaceVariables(data.webhookUrl || '', triggerTable, triggerData)
      const method = (data.webhookMethod || 'POST').toUpperCase()
      let finalHeadersStr = await this.replaceVariables(data.webhookHeaders || '', triggerTable, triggerData)
      let finalBodyStr = await this.replaceVariables(data.webhookBody || '', triggerTable, triggerData)

      if (!finalUrl) {
        this.log.warn('[BPM] Cuidado: Webhook ignorado por falta de URL.')
        return
      }
      if (!this.ports.http || typeof this.ports.http.request !== 'function') {
        this.log.warn('[BPM] Webhook ignorado: este ambiente não tem a porta de HTTP.')
        this.noteIssue('Webhook não enviado: HTTP indisponível neste ambiente.')
        return
      }

      let headers = {}
      try {
        if (String(finalHeadersStr).trim()) headers = JSON.parse(finalHeadersStr)
      } catch (e) {
        this.log.warn('[BPM] Falha ao fazer parse do Webhook Headers (JSON inválido). Usando vazio.')
      }

      let bodyData = null
      try {
        if (String(finalBodyStr).trim()) bodyData = JSON.parse(finalBodyStr)
      } catch (e) {
        bodyData = finalBodyStr // Manda como texto plano se não for JSON válido
      }

      this.log.info(`[BPM] Disparando Webhook [${method}] para: ${finalUrl}`)

      try {
        const response = await this.ports.http.request({
          method,
          url: finalUrl,
          headers,
          data: ['POST', 'PUT', 'PATCH'].includes(method) ? bodyData : undefined,
          timeout: WEBHOOK_TIMEOUT_MS,
        })
        this.log.ok(`[ OK ] Webhook Retornou: ${response?.status} ${response?.statusText || ''}`.trim())
      } catch (webhookErr) {
        this.log.error(`[ ERRO ] Falha no Webhook: ${webhookErr.message}`)
        this.noteIssue(`Webhook ${method} ${finalUrl}: ${webhookErr.status ? 'HTTP ' + webhookErr.status : webhookErr.message}`)
      }
    }
    else if (data.actionType === 'download') {
      await this.runDownloadAction(node, triggerTable, triggerData)
    }
    else if (data.actionType === 'email') {
      // 1. Origens dos destinatários: a principal (tabela, campo de e-mail e filtros da ação) e, no modo "Tabela dinâmica", as origens extras
      //    (emailExtraSources). Cada origem busca os seus registros; cada registro recebe a SUA mensagem, com as variáveis da linha daquela origem.
      const recipientType = data.emailRecipientType || 'system'
      let targetRows = [null] // Fallback se não tiver tabela alvo, roda 1 vez

      if (actionTable && where) {
        const sql = `SELECT * FROM "${actionTable}" ${where}`
        this.log.sql(`[BPM] Buscando alvos para e-mail: ${sql} | ${this.show(params)}`)
        targetRows = await this.executeQuery(sql, params)
      }

      const sources = [{ table: actionTable, emailField: data.actionEmailField, rows: targetRows }]
      const extras = recipientType === 'table' && Array.isArray(data.emailExtraSources) ? data.emailExtraSources : []
      for (const ex of extras) {
        const exTable = ex && ex.modelId ? await this.getModelTable(ex.modelId) : null
        if (!exTable || !ex.emailField) {
          this.log.warn('[BPM] Origem extra de e-mail ignorada: falta a tabela ou o campo de e-mail.')
          this.noteIssue('Origem de e-mail ignorada: falta a tabela ou o campo de e-mail.')
          continue
        }
        const exFilters = await this.buildFilters(ex.filters, triggerTable, triggerData)
        if (!exFilters.where) { // sem filtro seria mandar a TODOS os registros da tabela
          this.log.warn(`[BPM] Origem extra de e-mail (${exTable}) ignorada por falta de filtros de segurança.`)
          this.noteIssue(`Origem de e-mail ${exTable} ignorada: defina filtros.`)
          continue
        }
        const exSql = `SELECT * FROM "${exTable}" ${exFilters.where}`
        this.log.sql(`[BPM] Buscando alvos para e-mail: ${exSql} | ${this.show(exFilters.params)}`)
        try {
          sources.push({ table: exTable, emailField: ex.emailField, rows: await this.executeQuery(exSql, exFilters.params) })
        } catch (e) { // uma origem com problema não impede as outras
          this.log.error(`[BPM] Erro ao buscar destinatários em ${exTable}: ${e.message}`)
          this.noteIssue(`Origem de e-mail ${exTable}: ${e.message}`)
        }
      }

      if (recipientType === 'table' && sources.every((s) => s.rows.length === 0)) {
        this.log.warn('[BPM] Nenhum registro encontrado para disparar o e-mail.')
        return
      }

      const alreadySent = extras.length ? new Set() : null // o mesmo endereço em duas origens recebe uma só mensagem

      for (const src of sources) for (const targetRow of src.rows) {
        let subject = await this.replaceVariables(data.actionSubject, triggerTable, triggerData, src.table, targetRow, true)
        let body = await this.replaceVariables(data.actionBody, triggerTable, triggerData, src.table, targetRow, true)
        if (extras.length) {
          // o texto é um só para todas as origens: a variável de OUTRA origem ({{clientes.nome}} na mensagem de um funcionário) não tem linha aqui e sai vazia
          const others = sources.map((o) => o.table).filter((n) => n && !this.sameName(n, src.table) && !this.sameName(n, triggerTable))
          const blank = (txt) => (typeof txt === 'string' ? txt.replace(/\{\{\s*([^}.\s]+)\.[^}]*\}\}/g, (m, tn) => (others.some((n) => this.sameName(n, tn)) ? '' : m)) : txt)
          subject = blank(subject)
          body = blank(body)
        }

        let to = ''

        if (recipientType === 'table' && targetRow && src.emailField) {
          to = this.rowField(targetRow, src.emailField)
        } else if (recipientType === 'custom') {
          to = await this.replaceVariables(data.customEmailField, triggerTable, triggerData)
        } else if (recipientType === 'system') {
          const rec = this.ports.recipients
          if (rec && typeof rec.resolveSystem === 'function') {
            try { to = (await rec.resolveSystem(data)) || '' } catch (e) { this.log.error(`[BPM] Erro ao resolver destinatários do sistema: ${e.message}`) }
          }

          let specificEmails = ''
          if (data.emailSpecificUsers) {
            specificEmails = await this.replaceVariables(data.emailSpecificUsers, triggerTable, triggerData, src.table, targetRow)
          }
          if (specificEmails) {
            to = to ? `${to},${specificEmails}` : specificEmails
          }

          if (!to) {
            const fallback = this.ports.mail && typeof this.ports.mail.fallbackTo === 'function' ? this.ports.mail.fallbackTo() : ''
            if (fallback) to = fallback
          }
        }

        if (!to) {
          this.log.error('[BPM] E-mail não enviado: Destinatário não encontrado.')
          this.noteIssue('E-mail não enviado: destinatário não encontrado.')
          continue
        }
        if (!this.ports.mail || typeof this.ports.mail.send !== 'function') {
          this.log.error('[BPM] E-mail não enviado: este ambiente não tem envio de e-mail configurado.')
          this.noteIssue('E-mail não enviado: envio de e-mail não configurado.')
          continue
        }
        if (alreadySent && recipientType === 'table') {
          const key = String(to).trim().toLowerCase()
          if (alreadySent.has(key)) { this.log.debug('[BPM-DEBUG] Endereço já recebeu a mensagem por outra origem: ignorado.'); continue }
          alreadySent.add(key)
        }

        const templateType = data.emailTemplate || 'free'
        this.log.mail(`[BPM] Disparando e-mail para: ${this.verbose ? to : '[omitido]'} (Template: ${templateType})`)
        try {
          const attachments = this.buildEmailAttachments(data)
          await this.ports.mail.send({ to, subject, body: String(body).replace(/\n/g, '<br/>'), template: templateType, ...(attachments.length ? { attachments } : {}) })
          this.log.ok('[BPM] E-mail disparado com sucesso!')
        } catch (err) {
          this.log.error(`[BPM] Erro ao enviar e-mail: ${err.message}`)
          this.noteIssue(`E-mail para ${this.verbose ? to : '[omitido]'}: ${err.message}`)
        }
      }
    }
  }

  /**
   * Aba "Mensagem" da ação: depois que a ação roda sem problema, monta o texto (assunto + corpo, com as variáveis {{tabela.campo}})
   * e o guarda para ir à tela de quem fez a gravação. Sem assunto e sem corpo, não há mensagem.
   */
  async queueSuccessMessage(node, triggerTable, triggerData) {
    const d = (node && node.data) || {}
    // campo único (successMessage); fluxos antigos têm assunto + corpo: viram as duas linhas do mesmo aviso
    const raw = d.successMessage != null ? [d.successMessage] : [d.successMessageSubject, d.successMessageBody]
    const parts = []
    for (const piece of raw) parts.push(htmlToText(await this.replaceVariables(piece || '', triggerTable, triggerData, null, null, true)))
    const text = parts.filter(Boolean).join('\n')
    if (!text) return
    const type = ['success', 'info', 'warning'].includes(d.successMessageType) ? d.successMessageType : 'success'
    const store = this.runCtx.getStore()
    if (store && store.messages) store.messages.push({ text, type })
  }

  async traverseGraph(flowData, startNode, triggerTable, triggerData) {
    const queue = [startNode]
    let maxSteps = MAX_STEPS

    while (queue.length > 0 && maxSteps > 0) {
      maxSteps--
      const currentNode = queue.shift()

      if (currentNode.type === 'condition') {
        await this.prepareCalcRules(currentNode, triggerTable, triggerData)
        const isTrue = this.evaluateCondition(currentNode, triggerTable, triggerData)
        const edges = flowData.edges.filter(e => e.source === currentNode.id && e.sourceHandle === String(isTrue))

        for (const edge of edges) {
          const targetNode = flowData.nodes.find(n => n.id === edge.target)
          if (targetNode) queue.push(targetNode)
        }
      }
      else if (currentNode.type === 'action') {
        const store = this.runCtx.getStore()
        const issuesBefore = store ? store.issues.length : 0
        const outcome = await this.runNodeAction(currentNode, triggerTable, triggerData)
        if (outcome && outcome.stop) continue // ex.: consulta sem resultado e "não continuar" marcado
        if (!store || store.issues.length === issuesBefore) await this.queueSuccessMessage(currentNode, triggerTable, triggerData)
        const edges = flowData.edges.filter(e => e.source === currentNode.id)

        for (const edge of edges) {
          const targetNode = flowData.nodes.find(n => n.id === edge.target)
          if (targetNode) queue.push(targetNode)
        }
      }
      else if (currentNode.type === 'response') {
        // Resposta / Bloqueio num fluxo SEM validação (botão, "Ao criar/editar/excluir", agendado): não há ação a barrar, então a mensagem vai ao usuário
        // que acionou (aviso verde; "Bloquear" vira aviso amarelo e interrompe o fluxo). Antes este nó caía no ramo do gatilho e a mensagem se perdia.
        const d = currentNode.data || {}
        const allow = d.responseAllowAction !== false
        const text = htmlToText(await this.replaceVariables(d.responseMessage, triggerTable, triggerData, null, null, true))
        const store = this.runCtx.getStore()
        if (text && store && store.messages) store.messages.push({ text, type: allow ? 'success' : 'warning' })
        if (!allow) continue // bloqueou: o fluxo não segue por esta saída
        for (const edge of flowData.edges.filter(e => e.source === currentNode.id)) {
          const targetNode = flowData.nodes.find(n => n.id === edge.target)
          if (targetNode) queue.push(targetNode)
        }
      }
      else if (currentNode.type === 'approval') {
        if (currentNode.__resume) {
          // retomada: segue SÓ pela saída da decisão tomada ("approved" ou "rejected")
          const edges = flowData.edges.filter(e => e.source === currentNode.id && e.sourceHandle === currentNode.__resume)
          for (const edge of edges) {
            const targetNode = flowData.nodes.find(n => n.id === edge.target)
            if (targetNode) queue.push(targetNode)
          }
        } else {
          // pede a aprovação e PARA: nenhuma saída é seguida agora
          await this.requestApproval(currentNode, triggerTable, triggerData)
        }
      }
      else {
        // trigger node
        const edges = flowData.edges.filter(e => e.source === currentNode.id)
        for (const edge of edges) {
          const targetNode = flowData.nodes.find(n => n.id === edge.target)
          if (targetNode) queue.push(targetNode)
        }
      }
    }
    // fila ainda com nós ao esgotar os 100 passos = fluxo em laço
    return { steps: MAX_STEPS - maxSteps, loop: queue.length > 0 }
  }

  /**
   * Executa um fluxo e reporta o resultado (porta runs): histórico, aviso por e-mail em caso de erro/laço e retenção de logs.
   */
  async runFlow(flow, triggerNode, tableName, rowData, source) {
    return await this.runReported(flow, tableName, source, async () => {
      const result = await this.traverseGraph(flow.flow_data, triggerNode, tableName, rowData)
      return { steps: result?.steps || 0, loop: !!result?.loop }
    })
  }

  /**
   * Executa fn (que percorre o fluxo) e reporta o resultado: success, error (exceção ou falha anotada em webhook/e-mail)
   * ou loop (passou de 100 passos). fn devolve { steps, loop, details? }.
   */
  /** `awaitReport: false` = não espera o registro da execução (validação síncrona: a tela está esperando a resposta). */
  async runReported(flow, tableName, source, fn, { awaitReport = true } = {}) {
    const startedAt = new Date()
    let status = 'success'
    let errorMessage = null
    let extra = { table: tableName, source }
    let messages = []
    await this.runCtx.run({ issues: [], messages: [], datasets: {}, flow: { id: flow.id, name: flow.name } }, async () => {
      try {
        const result = await fn()
        extra = { ...extra, steps: result?.steps || 0, ...(result?.details || {}) }
        if (this.runCtx.getStore().waiting) extra.waiting = true // parou em "Aguardar aprovação": continua quando alguém decidir
        if (result?.loop) { status = 'loop'; errorMessage = `O fluxo passou de ${MAX_STEPS} passos (possível laço infinito) e foi interrompido.` }
      } catch (e) {
        status = 'error'
        errorMessage = (e && e.message) ? e.message : String(e)
        this.log.error(`[BPM] Falha na execução do fluxo ${flow.name}: ${errorMessage}`)
      }
      messages = this.runCtx.getStore().messages || []
      const issues = this.runCtx.getStore().issues
      if (issues.length > 0) {
        extra.issues = issues
        if (status === 'success') { status = 'error'; errorMessage = issues.join(' | ') }
      }
    })
    if (status === 'loop') this.log.error(`[BPM] Fluxo "${flow.name}" interrompido: ${errorMessage}`)
    if (awaitReport) await this.reportRun(flow, status, startedAt, errorMessage, extra)
    else void this.reportRun(flow, status, startedAt, errorMessage, extra) // reportRun já trata os próprios erros
    // mensagens de sucesso das ações (aba "Mensagem"): só quando o fluxo terminou bem
    return status === 'success' ? messages : []
  }

  async reportRun(flow, status, startedAt, errorMessage, details) {
    const runs = this.ports.runs
    if (!runs || typeof runs.report !== 'function') return
    try {
      const finishedAt = new Date()
      await runs.report({
        workflow_id: flow.id,
        workflow_name: flow.name,
        status,
        trigger_source: details?.source || null,
        started_at: startedAt.toISOString(),
        finished_at: finishedAt.toISOString(),
        duration_ms: finishedAt.getTime() - startedAt.getTime(),
        error_message: errorMessage || undefined,
        details,
      })
    } catch (err) {
      // o registro é um extra: nunca derruba nem atrasa o fluxo
      this.log.debug(`[BPM] Não foi possível registrar a execução: ${err.message}`)
    }
  }

  // ===== Aguardar aprovação =====

  /** O Agente CLI e o app Node exportado (com login) ligam as aprovações (as tabelas moram no banco do cliente); onde não estão ligadas, o nó é ignorado com aviso. */
  approvalsEnabled() { return !!(this.ports.features && this.ports.features.approvals) }

  /** Id novo (uuid). O núcleo só usa módulos nativos mínimos: quem tem `crypto` (o Agente) entrega o gerador pela porta `ids`. */
  newId() {
    const ids = this.ports.ids
    if (ids && typeof ids.next === 'function') return String(ids.next())
    this._idSeq = (this._idSeq || 0) + 1
    return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}${this._idSeq.toString(36)}`
  }

  ph(i) { return this.dbType === 'oracle' ? `:${i}` : `$${i}` }
  /** Coluna id: PostgreSQL entre aspas (minúsculo); Oracle SEM aspas (o Oracle guarda os nomes sem aspas em MAIÚSCULAS e "id" minúsculo entre aspas não existe). */
  idCol() { return this.dbType === 'oracle' ? 'id' : '"id"' }

  limitSql(n) { return this.dbType === 'oracle' ? `FETCH FIRST ${Number(n)} ROWS ONLY` : `LIMIT ${Number(n)}` }

  /** Linha do banco com chaves em minúsculas (Oracle devolve MAIÚSCULAS) e CLOB já lido como texto. */
  async normRow(r) {
    const o = {}
    for (const [k, v] of Object.entries(r || {})) o[k.toLowerCase()] = (v && typeof v.getData === 'function') ? await v.getData() : v
    return o
  }

  /** Cria as tabelas na primeira vez que são precisas. Sem permissão, o erro traz o caminho do script para o DBA. */
  async ensureApprovalTables() {
    if (this._approvalReady) return
    // Já existem (por exemplo, o DBA rodou o script)? Então não tenta criar: o PostgreSQL exige permissão de CRIAR no schema até para
    // "CREATE TABLE IF NOT EXISTS" numa tabela que já existe, e o usuário do Agente costuma não ter essa permissão.
    try {
      await this.executeQuery('SELECT 1 FROM mb_approval_tasks WHERE 1 = 0')
      await this.executeQuery('SELECT 1 FROM mb_approval_history WHERE 1 = 0')
      this._approvalReady = true
      return
    } catch (e) { /* falta alguma tabela (ou sem acesso): segue para a criação, que explica o que fazer */ }
    for (const stmt of approvalDdl(this.dbType)) {
      try {
        await this.executeQuery(stmt)
      } catch (e) {
        const m = String((e && e.message) || e)
        if (/ORA-00955|ORA-01408|already exists/i.test(m)) continue // Oracle não tem IF NOT EXISTS
        // o DBA do cliente não tem o repositório: o script também vai para o console do Agente
        this.log.warn(`[BPM] Peça ao DBA para executar no banco do cliente:\n${approvalDdl(this.dbType).map(s => s + ';').join('\n\n')}`)
        throw new Error(`Não foi possível criar as tabelas de aprovação (${m}). Peça ao DBA para executar o script mostrado no console do Agente (ou scripts/mb-approvals.sql).`)
      }
    }
    this._approvalReady = true
  }

  /** Leitura que não cria nada: sem as tabelas ainda (ninguém pediu aprovação), o resultado é vazio. */
  async approvalRead(fn, empty) {
    try { return await fn() } catch (e) {
      if (/42P01|ORA-00942|does not exist|não existe/i.test(String((e && (e.code || e.message)) || e) + ' ' + String((e && e.message) || ''))) return empty
      throw e
    }
  }

  async addApprovalHistory(task, event, actor, comment) {
    const id = this.newId()
    await this.executeQuery(
      `INSERT INTO mb_approval_history (id, task_id, table_name, record_pk, event, actor_id, actor_name, comment_text, created_at) VALUES (${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => this.ph(i)).join(', ')})`,
      [id, task.id, task.table_name, task.record_pk || null, event, actor && actor.id ? String(actor.id).slice(0, 200) : null, actor && actor.name ? String(actor.name).slice(0, 200) : null, comment ? String(comment).slice(0, 2000) : null, new Date().toISOString()],
    )
  }

  /**
   * Chegou no nó "Aguardar aprovação": grava a tarefa, avisa os aprovadores e ENCERRA esta execução (o fluxo continua em decideApproval).
   */
  async requestApproval(node, table, data, extraCtx = null) {
    const d = node.data || {}
    const store = this.runCtx.getStore() || {}
    if (!this.approvalsEnabled()) {
      this.log.warn('[BPM] "Aguardar aprovação" não é suportado neste ambiente: o fluxo parou neste passo.')
      this.noteIssue('Aguardar aprovação não é suportado neste ambiente (o fluxo foi interrompido neste passo).')
      return
    }
    const assignees = approvalAssignees(d)
    if (assignees.users.length === 0 && assignees.groups.length === 0) {
      this.noteIssue('Aguardar aprovação sem aprovador definido (escolha um perfil ou usuários no bloco).')
      return
    }
    await this.ensureApprovalTables()
    const actor = this.actorCtx.getStore()
    const rawTitle = await this.replaceVariables(String(d.approvalTitle || ''), table, data, null, null, true)
    const title = String(htmlToText(rawTitle) || d.label || `Aprovação em ${table}`).slice(0, 500)
    // Motivo (opcional): texto livre com variáveis, mostrado a quem aprova (e-mail, cartão) e disponível como {{aprovacao.motivo}}
    const rawReason = await this.replaceVariables(String(d.approvalReason || ''), table, data, null, null, true)
    const reason = String(htmlToText(rawReason) || '').slice(0, 500)
    const flow = store.flow || {}
    const hours = Number(d.approvalDueHours)
    const dueAt = Number.isFinite(hours) && hours > 0 ? new Date(Date.now() + Math.min(hours, 8760) * 3600 * 1000).toISOString() : null
    const repeatHours = Number(d.approvalRepeatHours)
    const repeat = Number.isFinite(repeatHours) && repeatHours > 0 ? { repeatHours: Math.min(repeatHours, 8760) } : {}
    // Prazo-limite (opcional, diferente do lembrete): conta desde o pedido e vale para a aprovação inteira; só mede, não decide nada
    const limitAt = this.approvalDeadlineAt(d, new Date())
    const deadline = limitAt ? { deadlineAt: limitAt } : {}
    const rule = { ...approvalRule(d), ...deadline, ...(reason ? { reason } : {}) }
    // "Maioria dos aprovadores": conta as pessoas escolhidas AGORA e grava o número na tarefa (não muda se o perfil mudar depois)
    if (d.approvalQuorumMode === 'majority') {
      const majority = await this.approvalMajority(d, actor)
      if (majority > 1) rule.quorum = majority
    }
    let ctx = JSON.stringify({ datasets: store.datasets || {}, ...repeat, ...rule, ...(extraCtx || {}) })
    if (Buffer.byteLength(ctx) > APPROVAL_CTX_BYTES) ctx = JSON.stringify({ ...repeat, ...rule, ...(extraCtx || {}) }) // consulta grande demais para guardar: o fluxo retoma sem ela
    const task = {
      id: this.newId(), table_name: table, record_pk: pkOfRow(data),
    }
    await this.executeQuery(
      `INSERT INTO mb_approval_tasks (id, workflow_id, workflow_name, node_id, table_name, record_pk, record_snapshot, ctx, assignees, status, title, allow_self, requested_by, requested_by_name, created_at, due_at) VALUES (${Array.from({ length: 16 }, (_, i) => this.ph(i + 1)).join(', ')})`,
      [task.id, flow.id || null, flow.name || null, node.id, table, task.record_pk, approvalSnapshot(data), ctx, JSON.stringify(assignees), 'pending', title, d.approvalAllowSelf ? 1 : 0,
        actor ? actor.id : null, actor ? (actor.name || actor.email || null) : null, new Date().toISOString(), dueAt],
    )
    await this.addApprovalHistory(task, 'requested', actor, title)
    store.waiting = true
    this.log.info(`[BPM] Aprovação pedida: "${title}" (aguardando ${assignees.groups.length} perfil(is) e ${assignees.users.length} usuário(s)).`)
    // pedido retido por vários fluxos: o aviso espera todos os fluxos terminarem (aí se sabe o "1 de 2"); sem grupo, avisa já
    const group = this.holdGroupCtx.getStore()
    if (extraCtx && extraCtx.mode === 'hold' && group) group.notices.push({ taskId: task.id, d, title, actor, reason })
    else await this.notifyApprovers(d, title, actor, false, { reason })
    return { taskId: task.id, title }
  }

  /**
   * Metade mais uma das pessoas escolhidas na primeira etapa (perfis inteiros e usuários), sem quem pediu quando o bloco não permite aprovar o próprio
   * pedido. 0 quando não dá para contar ou há menos de 2 pessoas (aí vale a aprovação simples ou o número fixo do bloco). Máximo 20.
   */
  /**
   * Prazo-limite da aprovação (opcional): "daqui a N minutos/horas/dias/semanas/meses" (contado do pedido) ou uma data/hora específica.
   * Vale também o formato antigo (approvalDeadlineHours). Devolve o instante em ISO-8601 (UTC) ou null quando não há prazo. O teto é 1 ano.
   * O Java (BpmEngine.approvalDeadlineAt) faz a mesma conta: os cenários "deadlineCalc" da conformidade conferem os dois.
   */
  approvalDeadlineAt(d, now) {
    if (d.approvalDeadlineMode === 'at') {
      const at = Date.parse(String(d.approvalDeadlineAt || ''))
      return Number.isFinite(at) ? new Date(at).toISOString() : null
    }
    const UNITS = { minutes: [60000, 525600], hours: [3600000, 8760], days: [86400000, 365], weeks: [604800000, 52], months: [0, 12] }
    const unit = String(d.approvalDeadlineUnit || '')
    const value = Number(d.approvalDeadlineValue)
    if (UNITS[unit] && Number.isFinite(value) && value > 0) {
      const [ms, max] = UNITS[unit]
      const n = Math.min(value, max)
      if (unit !== 'months') return new Date(now.getTime() + n * ms).toISOString()
      const k = Math.floor(n)
      if (k < 1) return null
      const y = now.getUTCFullYear()
      const m = now.getUTCMonth() + k
      const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
      return new Date(Date.UTC(y, m, Math.min(now.getUTCDate(), last), now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds(), now.getUTCMilliseconds())).toISOString()
    }
    const limitHours = Number(d.approvalDeadlineHours)
    return Number.isFinite(limitHours) && limitHours > 0 ? new Date(now.getTime() + Math.min(limitHours, 8760) * 3600 * 1000).toISOString() : null
  }

  async approvalMajority(d, actor) {
    const rec = this.ports.recipients
    if (!rec || typeof rec.resolveIds !== 'function') return 0
    let ids = []
    try { ids = (await rec.resolveIds({ emailGroupsUsers: d.emailGroupsUsers })) || [] } catch (e) {
      this.log.warn(`[BPM] "Maioria" não conseguiu contar os aprovadores (${e.message}): vale a regra do bloco sem ela.`)
      return 0
    }
    const people = new Set(ids.filter(id => id !== null && id !== undefined).map(String))
    if (!d.approvalAllowSelf && actor && actor.id) people.delete(String(actor.id))
    return people.size < 2 ? 0 : Math.min(20, Math.floor(people.size / 2) + 1)
  }

  /**
   * Lembretes (prazo): tarefa pendente cujo `due_at` venceu volta a avisar os aprovadores. Depois de cada lembrete, `due_at` passa a
   * ser agora + "repetir a cada N horas" (guardado em ctx.repeatHours), até APPROVAL_MAX_REMINDERS lembretes; sem repetição, `due_at`
   * fica vazio e não há novo lembrete. Só avisa; não escala nem decide nada. Devolve quantos lembretes enviou.
   */
  async sweepApprovalReminders(now = new Date()) {
    if (!this.approvalsEnabled()) return 0
    const nowIso = now.toISOString()
    const rows = await this.approvalRead(
      () => this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE status = 'pending' AND due_at IS NOT NULL AND due_at <= ${this.ph(1)} ORDER BY due_at ASC ${this.limitSql(100)}`, [nowIso]),
      [],
    )
    let sent = 0
    for (const r of rows) {
      const t = await this.normRow(r)
      const next = (Number(t.reminder_count) || 0) + 1
      const repeat = Number(parseJson(t.ctx, {}).repeatHours)
      const nextDue = repeat > 0 && next < APPROVAL_MAX_REMINDERS ? new Date(now.getTime() + repeat * 3600 * 1000).toISOString() : null
      // atômico: se outro agente já lembrou (due_at mudou), esta linha não é nossa. A marca é única por tentativa (dois agentes no mesmo
      // instante não se confundem) e logo vira só a data
      const mark = `${nowIso}~${this.newId().slice(-8)}`
      await this.executeQuery(
        `UPDATE mb_approval_tasks SET reminded_at = ${this.ph(1)}, reminder_count = ${this.ph(2)}, due_at = ${this.ph(3)} WHERE id = ${this.ph(4)} AND status = 'pending' AND due_at = ${this.ph(5)}`,
        [mark, next, nextDue, t.id, t.due_at],
      )
      const check = await this.executeQuery(`SELECT reminded_at, reminder_count FROM mb_approval_tasks WHERE id = ${this.ph(1)}`, [t.id])
      const c = check.length ? await this.normRow(check[0]) : null
      if (!c || c.reminded_at !== mark) continue
      await this.executeQuery(`UPDATE mb_approval_tasks SET reminded_at = ${this.ph(1)} WHERE id = ${this.ph(2)} AND reminded_at = ${this.ph(3)}`, [nowIso, t.id, mark])
      await this.addApprovalHistory(t, 'reminded', null, null)
      const a = parseJson(t.assignees, { users: [], groups: [] })
      // mesma escolha do bloco (perfis inteiros e usuários), remontada a partir da tarefa
      const emailGroupsUsers = { ...Object.fromEntries((a.groups || []).map(g => [g, 'all'])), ...((a.users || []).length ? { __usuarios: a.users } : {}) }
      await this.notifyApprovers({ emailGroupsUsers }, t.title, t.requested_by ? { id: t.requested_by, name: t.requested_by_name || undefined } : null, true, this.approvalMailExtra(parseJson(t.ctx, {})))
      sent++
    }
    return sent
  }

  /** Motivo e "parte X de N" que vão no e-mail ao aprovador (guardados no ctx da tarefa). */
  approvalMailExtra(ctx) {
    return { reason: ctx && ctx.reason ? String(ctx.reason) : '', part: ctx && ctx.part, parts: ctx && ctx.parts }
  }

  /** E-mail aos aprovadores (o mesmo seletor de usuários e grupos do nó de e-mail). Falha no envio não desfaz a tarefa. */
  async notifyApprovers(d, title, actor, reminder = false, extra = {}) {
    try {
      const rec = this.ports.recipients
      const to = rec && typeof rec.resolveSystem === 'function' ? ((await rec.resolveSystem(d)) || '') : ''
      if (!to) { this.noteIssue('Aprovação criada, mas nenhum e-mail de aprovador foi encontrado para avisar.'); return }
      if (!this.ports.mail || typeof this.ports.mail.send !== 'function') { this.noteIssue('Aprovação criada, mas o envio de e-mail não está configurado.'); return }
      const who = actor && (actor.name || actor.email) ? String(actor.name || actor.email) : ''
      const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const lead = reminder ? 'Esta aprovação ainda aguarda a sua decisão.' : 'Uma nova aprovação aguarda a sua decisão.'
      const row = who
        ? `<p style="margin: 0 0 6px 0; font-size: 13px; color: #6b7280;">Solicitado por <b style="color: #374151;">${esc(who)}</b></p>`
        : ''
      // moldura do MetaBuilder ('modern'; o lembrete usa 'alert'): o corpo é só o conteúdo do cartão
      const body = `<p style="margin: 0 0 20px 0; font-size: 16px;">${lead}</p>`
        + `<div style="border-left: 4px solid ${reminder ? '#ef4444' : '#3b82f6'}; background-color: #f9fafb; border-radius: 8px; padding: 16px 18px; margin: 0 0 24px 0;">`
        + `<p style="margin: 0 0 8px 0; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase; color: #9ca3af;">Aprovação</p>`
        + `<p style="margin: 0 0 10px 0; font-size: 18px; font-weight: bold; color: #111827;">${esc(title)}</p>`
        + (extra.reason ? `<p style="margin: 0 0 10px 0; font-size: 14px; color: #374151;">${esc(extra.reason)}</p>` : '')
        + (Number(extra.parts) > 1 ? `<p style="margin: 0 0 6px 0; font-size: 13px; color: #6b7280;">Aprovação <b style="color: #374151;">${Number(extra.part)} de ${Number(extra.parts)}</b> deste pedido</p>` : '')
        + row
        + `</div>`
        + `<p style="margin: 0 0 6px 0;">Para aprovar ou rejeitar, abra <b>Minhas tarefas</b> no aplicativo.</p>`
        + `<p style="margin: 0; font-size: 13px; color: #6b7280;">Você pode incluir um comentário ao decidir.</p>`
      await this.ports.mail.send({
        to,
        subject: `${reminder ? 'Lembrete: aprovação pendente' : 'Aprovação pendente'}: ${title}`.slice(0, 200),
        body,
        template: reminder ? 'alert' : 'modern',
      })
    } catch (e) {
      this.log.error(`[BPM] Erro ao avisar os aprovadores: ${e.message}`)
      this.noteIssue(`Aviso de aprovação por e-mail: ${e.message}`)
    }
  }

  /** Tarefa do banco → o que vai para a tela (a lista leva só um resumo do registro; o detalhe leva o registro todo). */
  taskView(r, full) {
    const snapshot = parseJson(r.record_snapshot, {})
    const tctx = parseJson(r.ctx, {})
    return {
      ...(tctx.reason ? { reason: String(tctx.reason) } : {}), ...(Number(tctx.parts) > 1 ? { part: Number(tctx.part), parts: Number(tctx.parts) } : {}),
      id: r.id, title: r.title, status: r.status, table: r.table_name, recordPk: r.record_pk, workflow: r.workflow_name,
      requestedBy: r.requested_by_name || r.requested_by || '', requestedById: r.requested_by || '', createdAt: r.created_at,
      decidedBy: r.decided_by_name || r.decided_by || '', decidedAt: r.decided_at || null, comment: r.decision_comment || '',
      dueAt: r.due_at || null, deadlineAt: parseJson(r.ctx, {}).deadlineAt || null, allowSelf: !!Number(r.allow_self),
      summary: approvalSummary(snapshot), ...(full ? { record: snapshot } : {}),
      ...(r.status === 'pending' ? this.approvalProgress(r) : {}),
    }
  }

  /** Andamento de uma tarefa com quórum ou etapas: { progress: { votes, needed, stage, stages } } (nada para a aprovação simples). */
  approvalProgress(r) {
    const c = parseJson(r.ctx, {})
    const stage = Number(c.stage) || 1
    const needed = stage === 1 ? Math.max(1, Number(c.quorum) || 1) : 1 // o quórum vale só para a primeira etapa (as seguintes: uma aprovação cada)
    const left = Array.isArray(c.stagesLeft) ? c.stagesLeft.length : 0
    if (needed <= 1 && left === 0) return {}
    return { progress: { votes: Array.isArray(c.votes) ? c.votes.length : 0, needed, stage, stages: stage + left } }
  }

  /** Despacha as ações approval_* do Agente CLI. `actor` vem SEMPRE da sessão assinada pelo servidor, nunca do corpo do pedido. */
  async approvalOp(action, data, actor) {
    const a = cleanActor(actor)
    switch (action) {
      case 'approval_list': return await this.listApprovals(data || {}, a)
      case 'approval_decide': return await this.decideApproval({ ...(data || {}), actor: a })
      case 'approval_history': return await this.approvalHistory(data || {})
      case 'approval_admin_list': return await this.adminListApprovals(data || {})
      case 'approval_overview': return await this.approvalOverview(data || {})
      case 'approval_locks': return await hold.listLocks(this, data || {}, a)
      case 'approval_cancel': return await this.cancelApproval(data || {}, a)
      case 'approval_delegate': return await this.delegateApproval(data || {}, a)
      case 'approval_users': return await this.approvalUsers(a)
      default: throw new Error('Ação de aprovação desconhecida.')
    }
  }

  async listApprovals({ view, taskId, countOnly }, actor) {
    if (!actor) throw new Error('Usuário não identificado.')
    return await this.approvalRead(async () => {
      if (taskId) {
        const rows = await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${this.ph(1)}`, [String(taskId)])
        if (!rows.length) return { tasks: [] }
        const t = await this.normRow(rows[0])
        const mine = approvalAllows(parseJson(t.assignees, {}), actor) || t.requested_by === actor.id || t.decided_by === actor.id
        if (!mine) return { tasks: [] }
        const view = this.taskView(t, true)
        // retida (nível 2): o que muda (valor de hoje contra o proposto) e o que mudou desde o pedido
        const held = await retain.detailOf(this, t)
        return { tasks: [held ? { ...view, hold: held } : view] }
      }
      if (view === 'requested' || view === 'decided') {
        const col = view === 'requested' ? 'requested_by' : 'decided_by'
        const order = view === 'requested' ? 'created_at' : 'decided_at'
        const rows = await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE ${col} = ${this.ph(1)} ORDER BY ${order} DESC ${this.limitSql(100)}`, [actor.id])
        return { tasks: await Promise.all(rows.map(async r => this.taskView(await this.normRow(r), false))) }
      }
      const rows = await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE status = 'pending' ORDER BY created_at DESC ${this.limitSql(300)}`)
      const out = []
      for (const r of rows) {
        const t = await this.normRow(r)
        if (!approvalAllows(parseJson(t.assignees, {}), actor)) continue
        if ((parseJson(t.ctx, {}).votes || []).some(v => v && v.id === actor.id)) continue // já votou: espera os outros
        if (!Number(t.allow_self) && t.requested_by && t.requested_by === actor.id) continue // quem pediu não decide (sem a opção do bloco)
        out.push(this.taskView(t, false))
      }
      // só a quantidade (o contador do cabeçalho): não leva as tarefas pela rede
      if (countOnly) return { count: out.length }
      return { tasks: out }
    }, countOnly ? { count: 0 } : { tasks: [] })
  }

  /**
   * Painel de processos em andamento (SOMENTE LEITURA): as tarefas de aprovação pendentes, em que etapa (bloco "Aguardar aprovação" do fluxo)
   * estão e desde quando. Quem pode ver é decidido por quem chama (servidor da plataforma, app Node ou controlador Java), não por aqui.
   * `countOnly` devolve só a quantidade (o contador). Mais antigas primeiro; até 500 tarefas (`truncated` avisa quando há mais).
   */
  /**
   * Indicadores das aprovações já concluídas (até as 1000 mais recentes): quantas por situação, tempo médio de decisão (minutos), quantas precisaram
   * de lembrete (atrasadas), e por aprovador e por etapa (a etapa mais lenta é o gargalo). Vem pela mesma ação do painel de processos (approval_overview).
   */
  async approvalMetrics() {
    // prazo-limite (opcional por bloco): cumpridas / fora do prazo / sem prazo entre as concluídas; atrasadas agora entre as pendentes
    const empty = { total: 0, approved: 0, rejected: 0, cancelled: 0, avgMinutes: 0, late: 0, deadlineMet: 0, deadlineMissed: 0, noDeadline: 0, overdueNow: 0, truncated: false, byApprover: [], byStage: [] }
    return await this.approvalRead(async () => {
      const rows = await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE status <> 'pending' ORDER BY created_at DESC ${this.limitSql(1001)}`)
      const pending = await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE status = 'pending' ORDER BY created_at ASC ${this.limitSql(501)}`)
      const truncated = rows.length > 1000
      const list = rows.slice(0, 1000)
      const m = { total: list.length, approved: 0, rejected: 0, cancelled: 0, avgMinutes: 0, late: 0, deadlineMet: 0, deadlineMissed: 0, noDeadline: 0, overdueNow: 0, truncated, byApprover: [], byStage: [] }
      const nowMs = Date.now()
      for (const r of pending.slice(0, 500)) {
        const limit = Date.parse(String(parseJson((await this.normRow(r)).ctx, {}).deadlineAt || ''))
        if (Number.isFinite(limit) && limit < nowMs) m.overdueNow += 1
      }
      let sum = 0, timed = 0
      const approvers = new Map()
      const stages = new Map()
      const bump = (map, key, base, minutes) => {
        const c = map.get(key) || { ...base, decided: 0, sum: 0, timed: 0 }
        c.decided += 1
        if (minutes !== null) { c.sum += minutes; c.timed += 1 }
        map.set(key, c)
      }
      for (const r of list) {
        const t = await this.normRow(r)
        if (t.status === 'approved') m.approved += 1
        else if (t.status === 'rejected') m.rejected += 1
        else { m.cancelled += 1; continue }
        if (Number(t.reminder_count) > 0) m.late += 1
        const a = Date.parse(String(t.created_at)), b = Date.parse(String(t.decided_at))
        const minutes = Number.isFinite(a) && Number.isFinite(b) && b >= a ? (b - a) / 60000 : null
        if (minutes !== null) { sum += minutes; timed += 1 }
        const limit = Date.parse(String(parseJson(t.ctx, {}).deadlineAt || ''))
        if (!Number.isFinite(limit)) m.noDeadline += 1
        else if (Number.isFinite(b) && b <= limit) m.deadlineMet += 1
        else m.deadlineMissed += 1
        const who = String(t.decided_by_name || t.decided_by || '')
        bump(approvers, who, { name: who }, minutes)
        const flow = (this.workflows || []).find(w => w.id === t.workflow_id)
        const node = flow && flow.flow_data && Array.isArray(flow.flow_data.nodes) ? flow.flow_data.nodes.find(n => n.id === t.node_id && n.type === 'approval') : null
        const label = node && node.data && typeof node.data.label === 'string' ? node.data.label.trim() : ''
        const stage = label || 'Aprovação'
        bump(stages, `${t.workflow_name || ''}\u0001${stage}`, { workflow: t.workflow_name || '', stage }, minutes)
      }
      m.avgMinutes = timed ? Math.round(sum / timed) : 0
      const fin = (c) => { const { sum: s2, timed: n, ...rest } = c; return { ...rest, avgMinutes: n ? Math.round(s2 / n) : 0 } }
      m.byApprover = [...approvers.values()].map(fin).sort((x, y) => y.decided - x.decided || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0)).slice(0, 10)
      m.byStage = [...stages.values()].map(fin).sort((x, y) => y.avgMinutes - x.avgMinutes || y.decided - x.decided || (x.stage < y.stage ? -1 : x.stage > y.stage ? 1 : 0)).slice(0, 10)
      return { metrics: m }
    }, { metrics: empty })
  }

  async approvalOverview({ countOnly, metrics }) {
    if (metrics) return await this.approvalMetrics()
    return await this.approvalRead(async () => {
      const rows = await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE status = 'pending' ORDER BY created_at ASC ${this.limitSql(501)}`)
      const truncated = rows.length > 500
      const list = rows.slice(0, 500)
      if (countOnly) return { count: list.length, truncated }
      const tasks = []
      const byStage = new Map()
      for (const r of list) {
        const t = await this.normRow(r)
        const flow = (this.workflows || []).find(w => w.id === t.workflow_id)
        const node = flow && flow.flow_data && Array.isArray(flow.flow_data.nodes) ? flow.flow_data.nodes.find(n => n.id === t.node_id && n.type === 'approval') : null
        const label = node && node.data && typeof node.data.label === 'string' ? node.data.label.trim() : ''
        const stage = label || 'Aprovação'
        const assignees = parseJson(t.assignees, {})
        tasks.push({
          id: t.id, title: t.title, workflow: t.workflow_name || '', stage, table: t.table_name, recordPk: t.record_pk,
          requestedBy: t.requested_by_name || t.requested_by || '', createdAt: t.created_at, dueAt: t.due_at || null,
          waitingGroups: (assignees.groups || []).map(String).slice(0, 20), waitingUsers: (assignees.users || []).length,
        })
        const key = `${t.workflow_name || ''}\u0001${stage}`
        const cur = byStage.get(key)
        if (cur) cur.count += 1
        else byStage.set(key, { workflow: t.workflow_name || '', stage, count: 1, oldestAt: t.created_at })
      }
      return { count: tasks.length, truncated, stages: [...byStage.values()].sort((a, b) => b.count - a.count || String(a.oldestAt).localeCompare(String(b.oldestAt))), tasks }
    }, countOnly ? { count: 0, truncated: false } : { count: 0, truncated: false, stages: [], tasks: [] })
  }

  async approvalHistory({ table, pk }) {
    if (!table || pk === undefined || pk === null) return { events: [] }
    return await this.approvalRead(async () => {
      const rows = await this.executeQuery(
        `SELECT event, actor_name, comment_text, created_at FROM mb_approval_history WHERE table_name = ${this.ph(1)} AND record_pk = ${this.ph(2)} ORDER BY created_at ASC ${this.limitSql(200)}`,
        [String(table), String(pk)],
      )
      return { events: await Promise.all(rows.map(async r => { const h = await this.normRow(r); return { event: h.event, by: h.actor_name || '', comment: h.comment_text || '', at: h.created_at } })) }
    }, { events: [] })
  }

  async adminListApprovals({ status }) {
    return await this.approvalRead(async () => {
      const where = APPROVAL_STATUSES.includes(status) ? `WHERE status = '${status}'` : ''
      const rows = await this.executeQuery(`SELECT * FROM mb_approval_tasks ${where} ORDER BY created_at DESC ${this.limitSql(300)}`)
      return { tasks: await Promise.all(rows.map(async r => this.taskView(await this.normRow(r), false))) }
    }, { tasks: [] })
  }

  async cancelApproval({ taskId }, actor) {
    await this.ensureApprovalTables()
    const rows = await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${this.ph(1)}`, [String(taskId || '')])
    if (!rows.length) throw new Error('Tarefa não encontrada.')
    const t = await this.normRow(rows[0])
    if (t.status !== 'pending') throw new Error('Só tarefas pendentes podem ser canceladas.')
    // o dono do projeto (id "member:...", que só o servidor monta) cancela qualquer uma; o solicitante, só o próprio pedido
    const isOwner = !!actor && String(actor.id).startsWith('member:')
    if (!isOwner && !(actor && t.requested_by && t.requested_by === actor.id)) throw new Error('Só quem pediu a aprovação, ou o dono do projeto, pode cancelá-la.')
    await this.executeQuery(`UPDATE mb_approval_tasks SET status = 'cancelled', decided_by = ${this.ph(1)}, decided_by_name = ${this.ph(2)}, decided_at = ${this.ph(3)} WHERE id = ${this.ph(4)} AND status = 'pending'`,
      [actor ? actor.id : null, actor ? (actor.name || null) : null, new Date().toISOString(), t.id])
    await this.addApprovalHistory(t, 'cancelled', actor, null)
    // pedido retido por mais de um fluxo: cancelar um cancela todos (sem a gravação, as outras aprovações não servem para nada)
    const tctx = parseJson(t.ctx, {})
    const g = tctx.mode === 'hold' ? await retain.groupOf(this, t, tctx) : null
    if (g) await retain.cancelTasks(this, g.all.map(x => x.t), actor, 'Pedido cancelado.')
    return { ok: true }
  }

  /** Pessoas que podem assumir uma tarefa (a lista do seletor de "Delegar"): { users: [{ id, email, name }] }. Vazio quando o ambiente não sabe listar. */
  async approvalUsers(actor) {
    const rec = this.ports.recipients
    if (!actor || !rec || typeof rec.listUsers !== 'function') return { users: [] }
    // a lista de pessoas só serve a quem pode delegar: o dono do projeto ou quem é aprovador de alguma tarefa pendente
    if (!String(actor.id).startsWith('member:')) {
      const rows = await this.approvalRead(() => this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE status = 'pending' ORDER BY created_at DESC ${this.limitSql(300)}`), [])
      let any = false
      for (const r of rows) { if (approvalAllows(parseJson((await this.normRow(r)).assignees, {}), actor)) { any = true; break } }
      if (!any) return { users: [] }
    }
    const users = (await rec.listUsers()) || []
    return { users: users.slice(0, 500).map(u => ({ id: String(u.id), email: u.email ? String(u.email) : '', name: u.name ? String(u.name) : '' })) }
  }

  /**
   * Delegação (reatribuição): quem pode decidir a tarefa (ou o dono do projeto) passa a tarefa PENDENTE a outra pessoa. A tarefa deixa de valer para os
   * perfis e usuários de antes e passa a valer só para a pessoa escolhida; o histórico guarda de quem para quem, e a pessoa recebe o aviso por e-mail.
   */
  async delegateApproval({ taskId, to, comment }, actor) {
    if (!actor) throw new Error('Usuário não identificado.')
    const target = String(to === undefined || to === null ? '' : to).trim()
    if (!target) throw new Error('Escolha a pessoa que vai assumir a tarefa.')
    await this.ensureApprovalTables()
    const rows = await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${this.ph(1)}`, [String(taskId || '')])
    if (!rows.length) throw new Error('Tarefa não encontrada.')
    const task = await this.normRow(rows[0])
    if (task.status !== 'pending') throw new Error('Só tarefas pendentes podem ser delegadas.')
    // o dono do projeto (id "member:...", que só o servidor monta) reatribui qualquer uma; os demais, só quem pode decidir a tarefa
    const isOwner = String(actor.id).startsWith('member:')
    const assignees = parseJson(task.assignees, { users: [], groups: [] })
    if (!isOwner && !approvalAllows(assignees, actor)) throw new Error('Só um aprovador da tarefa, ou o dono do projeto, pode delegá-la.')
    if (!isOwner && !Number(task.allow_self) && task.requested_by && task.requested_by === actor.id) throw new Error('Quem pediu a aprovação não pode delegá-la.')
    if (!Number(task.allow_self) && task.requested_by && task.requested_by === target) throw new Error('Quem pediu a aprovação não pode assumi-la.')
    if ((assignees.groups || []).length === 0 && (assignees.users || []).length === 1 && String(assignees.users[0]) === target) throw new Error('A tarefa já está com essa pessoa.')
    // tarefa com quórum na primeira etapa: o delegado toma SÓ o lugar de quem delegou (os outros aprovadores continuam); sem quórum, a tarefa passa inteira à pessoa
    const ctx = parseJson(task.ctx, {})
    const shared = (Number(ctx.stage) || 1) === 1 && Math.max(1, Number(ctx.quorum) || 1) > 1
    if (shared) {
      const votes = Array.isArray(ctx.votes) ? ctx.votes : []
      if (!isOwner && votes.some(v => v && String(v.id) === String(actor.id))) throw new Error('Quem já votou não pode delegar a tarefa.')
      const already = new Set([...(assignees.users || []).map(String), ...votes.map(v => String(v && v.id))])
      const groups = assignees.groups || []
      const rec0 = this.ports.recipients
      if (groups.length && rec0 && typeof rec0.resolveIds === 'function') {
        try {
          const sel = {}
          for (const g of groups) sel[g] = 'all'
          for (const id of (await rec0.resolveIds({ emailGroupsUsers: sel })) || []) already.add(String(id))
        } catch (e) { /* sem contar o perfil: vale a conferência pelos ids conhecidos */ }
      }
      for (const x of assignees.exclude || []) already.delete(String(x))
      if (already.has(target)) throw new Error('Essa pessoa já é aprovadora desta tarefa.')
    }
    // a pessoa precisa existir (ter e-mail cadastrado): o mesmo seletor de usuários do bloco
    const rec = this.ports.recipients
    const email = rec && typeof rec.resolveSystem === 'function' ? ((await rec.resolveSystem({ emailGroupsUsers: { __usuarios: [target] } })) || '') : ''
    if (!email) throw new Error('Não encontrei essa pessoa (ou ela não tem e-mail) para assumir a tarefa.')
    let label = target
    try {
      const known = rec && typeof rec.listUsers === 'function' ? ((await rec.listUsers()) || []).find(u => String(u.id) === target) : null
      if (known) label = String(known.name || known.email || target)
    } catch (e) { /* só o rótulo do histórico: segue com o id */ }
    const note = comment ? String(comment).slice(0, 500) : ''
    const by = actor.name || actor.email || actor.id
    let nextAssignees = { users: [target], groups: [] }
    if (shared) {
      const exclude = (assignees.exclude || []).map(String).filter(x => x !== target)
      if (!isOwner) exclude.push(String(actor.id))
      const users = (assignees.users || []).map(String).filter(x => isOwner || x !== String(actor.id))
      users.push(target)
      nextAssignees = { users: [...new Set(users)], groups: assignees.groups || [], exclude: [...new Set(exclude)] }
    }
    await this.executeQuery(
      `UPDATE mb_approval_tasks SET assignees = ${this.ph(1)} WHERE id = ${this.ph(2)} AND status = 'pending'`,
      [JSON.stringify(nextAssignees), task.id],
    )
    await this.addApprovalHistory(task, 'delegated', actor, `${by} → ${label}${note ? ': ' + note : ''}`.slice(0, 1000))
    await this.notifyApprovers({ emailGroupsUsers: { __usuarios: [target] } }, task.title, task.requested_by ? { id: task.requested_by, name: task.requested_by_name || undefined } : null, false, this.approvalMailExtra(parseJson(task.ctx, {})))
    return { ok: true }
  }

  /**
   * Quórum e etapas: uma aprovação que ainda NÃO completa a regra só registra o voto (a tarefa continua pendente) ou passa para a etapa seguinte
   * (novos aprovadores, avisados por e-mail). Devolve o resultado, ou null quando esta é a aprovação que conclui a tarefa (segue a decisão normal).
   * Dois votos no mesmo instante podem se sobrescrever: o voto é conferido depois de gravado e refeito (até 3 vezes).
   */
  async approvalStage(task, a, comment) {
    const first = parseJson(task.ctx, {})
    if (Math.max(1, Number(first.quorum) || 1) <= 1 && !(Array.isArray(first.stagesLeft) && first.stagesLeft.length)) return null
    const note = comment ? String(comment).slice(0, 1000) : null
    const label = a.name || a.email || a.id
    for (let attempt = 0; attempt < 3; attempt++) {
      const cur = attempt === 0 ? task : await this.normRow((await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${this.ph(1)}`, [task.id]))[0])
      if (cur.status !== 'pending') throw new Error('Esta tarefa já foi decidida.')
      const ctx = parseJson(cur.ctx, {})
      const votes = Array.isArray(ctx.votes) ? ctx.votes : []
      if (votes.some(v => v && v.id === a.id)) throw new Error('Você já votou nesta tarefa.')
      const got = votes.length + 1
      const stages = Array.isArray(ctx.stagesLeft) ? ctx.stagesLeft : []
      const stage = Number(ctx.stage) || 1
      const needed = stage === 1 ? Math.max(1, Number(ctx.quorum) || 1) : 1 // o quórum vale só para a primeira etapa
      if (got < needed) {
        const next = { ...ctx, votes: [...votes, { id: a.id, name: String(label).slice(0, 200), at: new Date().toISOString() }] }
        await this.executeQuery(`UPDATE mb_approval_tasks SET ctx = ${this.ph(1)} WHERE id = ${this.ph(2)} AND status = 'pending'`, [JSON.stringify(next), task.id])
        const back = await this.normRow((await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${this.ph(1)}`, [task.id]))[0])
        if (!(parseJson(back.ctx, {}).votes || []).some(v => v && v.id === a.id)) continue // outro voto passou por cima: refaz
        await this.addApprovalHistory(task, 'voted', a, note)
        return { ok: true, resumed: false, messages: [], progress: { votes: got, needed, stage, stages: stage + stages.length } }
      }
      if (stages.length === 0) return null // completou o quórum da última etapa: decisão final
      const sel = stages[0]
      const assignees = approvalAssignees({ emailGroupsUsers: sel })
      const next = { ...ctx, votes: [], stagesLeft: stages.slice(1), stage: stage + 1 }
      await this.executeQuery(`UPDATE mb_approval_tasks SET ctx = ${this.ph(1)}, assignees = ${this.ph(2)} WHERE id = ${this.ph(3)} AND status = 'pending'`, [JSON.stringify(next), JSON.stringify(assignees), task.id])
      await this.addApprovalHistory(task, 'stage_approved', a, note)
      await this.notifyApprovers({ emailGroupsUsers: sel }, task.title, task.requested_by ? { id: task.requested_by, name: task.requested_by_name || undefined } : null, false, this.approvalMailExtra(ctx))
      return { ok: true, resumed: false, messages: [], progress: { votes: 0, needed, stage: stage + 1, stages: stage + stages.length } }
    }
    throw new Error('Não foi possível registrar o seu voto agora. Tente de novo.')
  }

  /**
   * Decisão do aprovador: confere quem é (sessão assinada), grava de forma atômica (só a primeira decisão vale) e RETOMA o fluxo
   * pela saída "approved" ou "rejected" do bloco.
   */
  async decideApproval({ taskId, decision, comment, actor, confirmConflict }) {
    const a = cleanActor(actor)
    if (!a) throw new Error('Usuário não identificado.')
    if (decision !== 'approved' && decision !== 'rejected') throw new Error('Decisão inválida.')
    await this.ensureApprovalTables()
    const rows = await this.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${this.ph(1)}`, [String(taskId || '')])
    if (!rows.length) throw new Error('Tarefa não encontrada.')
    const task = await this.normRow(rows[0])
    if (task.status !== 'pending') throw new Error('Esta tarefa já foi decidida.')
    if (!approvalAllows(parseJson(task.assignees, {}), a)) throw new Error('Você não é aprovador desta tarefa.')
    if (!Number(task.allow_self) && task.requested_by && task.requested_by === a.id) throw new Error('Quem pediu a aprovação não pode aprová-la.')

    if (decision === 'approved') {
      const step = await this.approvalStage(task, a, comment)
      if (step) return step
    }
    const note = comment ? String(comment).slice(0, 1000) : null
    const taskCtx = parseJson(task.ctx, {})
    // retida (nível 2): se o registro mudou durante a espera, a política do bloco decide ANTES de gravar a decisão
    // pedido retido por mais de um fluxo: a gravação só acontece quando TODAS as tarefas do pedido estiverem aprovadas (a última decisão grava)
    const group = taskCtx.mode === 'hold' ? await retain.groupOf(this, task, taskCtx) : null
    const holder = group ? group.primary : { t: task, ctx: taskCtx } // a tarefa que guarda a proposta
    const isFinal = !group || group.all.every(x => x.t.id === task.id || x.t.status === 'approved')
    if (taskCtx.mode === 'hold' && decision === 'approved' && isFinal) {
      const outcome = await retain.resolveConflict(this, holder.t, holder.ctx, a, confirmConflict === true, [task])
      if (outcome && outcome.needsConfirm) return { ok: false, needsConfirm: true, conflict: outcome.conflict, error: 'O registro mudou desde o pedido. Confira o que mudou e confirme para gravar por cima.' }
      if (outcome && outcome.cancelled) return { ok: true, resumed: false, cancelled: true, messages: [], warning: outcome.warning }
    }
    const at = new Date().toISOString()
    await this.executeQuery(
      `UPDATE mb_approval_tasks SET status = ${this.ph(1)}, decided_by = ${this.ph(2)}, decided_by_name = ${this.ph(3)}, decided_at = ${this.ph(4)}, decision_comment = ${this.ph(5)} WHERE id = ${this.ph(6)} AND status = 'pending'`,
      [decision, a.id, a.name || a.email || null, at, note, task.id],
    )
    // gravação atômica: se outra pessoa decidiu no mesmo instante, a linha não é a nossa
    const check = await this.normRow((await this.executeQuery(`SELECT decided_by, decided_at FROM mb_approval_tasks WHERE id = ${this.ph(1)}`, [task.id]))[0])
    if (check.decided_by !== a.id || check.decided_at !== at) throw new Error('Esta tarefa já foi decidida por outra pessoa.')

    // retida (nível 2): aprovar grava a proposta (uma transação); se não gravar, a decisão é desfeita e a tarefa volta a pendente
    let heldResults = []
    if (taskCtx.mode === 'hold' && decision === 'approved' && isFinal) {
      try {
        heldResults = await retain.apply(this, holder.t, holder.ctx, a)
      } catch (e) {
        await this.executeQuery(
          `UPDATE mb_approval_tasks SET status = 'pending', decided_by = NULL, decided_by_name = NULL, decided_at = NULL, decision_comment = NULL WHERE id = ${this.ph(1)} AND decided_by = ${this.ph(2)}`,
          [task.id, a.id],
        )
        throw new Error(`Não foi possível gravar a alteração aprovada: ${e && e.message ? e.message : e}`)
      }
    }
    await this.addApprovalHistory(task, decision, a, note)
    if (heldResults.length) await retain.emitEvents(this, holder.t, heldResults, a)
    // uma rejeição derruba o pedido inteiro: as outras aprovações pendentes do mesmo pedido são canceladas
    if (group && decision === 'rejected') await retain.cancelTasks(this, group.all.map(x => x.t).filter(t => t.id !== task.id), a, 'Outra aprovação do mesmo pedido foi rejeitada: nada foi gravado.')

    // modo "gravar como pendente": aprovar aplica o valor pedido ao campo de estado; rejeitar devolve o anterior
    const stateWarning = taskCtx.mode === 'pending' ? await hold.applyStateDecision(this, task, taskCtx, decision, a) : null
    const withWarning = (r) => (stateWarning ? { ...r, warning: [stateWarning, r.warning].filter(Boolean).join(' ') } : r)

    // pedido retido por mais de um fluxo: as saídas "Aprovado" só correm quando a gravação acontece (na última aprovação), todas de uma vez;
    // antes disso esta decisão fica registrada e o fluxo espera. Rejeitar retoma só a saída "Rejeitado" desta tarefa (as outras foram canceladas)
    if (group && decision === 'approved' && !isFinal) return withWarning({ ok: true, resumed: false, waiting: true, messages: [] })
    // pedido NOVO: a linha criada pela gravação (com o id) entra no registro dos e-mails de resposta
    const createdHeld = heldResults.find(r => r && r.action === 'insert' && r.table === holder.t.table_name && r.row)
    const created = createdHeld ? createdHeld.row : null
    const queue = group && decision === 'approved'
      ? group.all.map(x => (x.t.id === task.id ? { t: task, by: a, note } : { t: x.t, by: { id: x.t.decided_by, name: x.t.decided_by_name }, note: x.t.decision_comment || null }))
      : [{ t: task, by: a, note }]
    const all = []
    let warning = null
    let resumed = false
    for (const q of queue) {
      const out = await this.resumeApprovalTask(q.t, decision, q.by, q.note, created)
      all.push(...out.messages)
      if (out.resumed) resumed = true
      else if (out.warning && q.t.id === task.id) warning = out.warning
    }
    if (!resumed) return withWarning({ ok: true, resumed: false, messages: [], warning: warning || undefined })
    return withWarning({ ok: true, resumed: true, messages: all })
  }

  /**
   * Retoma o fluxo de uma tarefa decidida pela saída "approved" ou "rejected" do bloco (com {{aprovacao.*}} disponível). Devolve
   * { resumed, messages } ou { resumed: false, warning } quando o fluxo (ou o bloco) não existe mais.
   */
  async resumeApprovalTask(task, decision, by, note, created = null) {
    const flow = (this.workflows || []).find(w => w.id === task.workflow_id)
    const node = flow && flow.flow_data && Array.isArray(flow.flow_data.nodes) ? flow.flow_data.nodes.find(n => n.id === task.node_id && n.type === 'approval') : null
    if (!node) {
      this.log.warn('[BPM] Decisão registrada, mas o fluxo (ou o bloco de aprovação) não existe mais ou está inativo.')
      return { resumed: false, messages: [], warning: 'A decisão foi registrada, mas o fluxo foi alterado ou desativado e não continuou.' }
    }
    let record = parseJson(task.record_snapshot, {})
    try { // registro como está hoje (pode ter mudado desde o pedido); sem o registro, vale o guardado
      const pk = task.record_pk
      if (pk && task.table_name) {
        const cur = await this.executeQuery(`SELECT * FROM "${safeIdent(task.table_name)}" WHERE ${this.idCol()} = ${this.ph(1)} ${this.limitSql(1)}`, [pk])
        if (cur.length) record = { ...record, ...(await this.normRowKeepCase(cur[0])) }
      }
    } catch (e) { /* segue com o registro guardado */ }
    if (created && typeof created === 'object') record = { ...record, ...created }
    const ctx = parseJson(task.ctx, {})
    const requester = task.requested_by ? { id: task.requested_by, name: task.requested_by_name || undefined } : null
    const messages = await this.actorCtx.run(requester, () => this.runReported(flow, task.table_name, 'aprovação', async () => {
      const store = this.runCtx.getStore()
      store.datasets = ctx.datasets || {}
      store.approval = {
        decisao: decision === 'approved' ? 'aprovado' : 'rejeitado', comentario: note || '', por: (by && (by.name || by.email || by.id)) || '',
        motivo: ctx.reason || '', parte: Number(ctx.parts) > 1 ? `${Number(ctx.part)} de ${Number(ctx.parts)}` : '', titulo: task.title || '',
      }
      const result = await this.traverseGraph(flow.flow_data, { ...node, __resume: decision }, task.table_name, record)
      return { steps: result?.steps || 0, loop: !!result?.loop }
    }))
    return { resumed: true, messages: messages || [] }
  }

  /** Como normRow, mas mantém o caso das chaves (o registro do app usa os nomes de coluna como estão). */
  async normRowKeepCase(r) {
    const o = {}
    for (const [k, v] of Object.entries(r || {})) o[k] = (v && typeof v.getData === 'function') ? await v.getData() : v
    return o
  }

  /**
   * Agente, nível 2: a gravação que a tela faz logo depois do pedido (`w` = { table, action: 'create' | 'update', pk?, data?, ops? }) vira a proposta da
   * tarefa e NÃO é executada. Devolve { taskId, message } quando reteve, ou null (gravação normal).
   */
  async interceptWrite(w, actor) {
    return await retain.interceptWrite(this, w, cleanActor(actor))
  }

  /** Antes de gravar (Agente): barra a edição de um registro que aguarda aprovação (veja approvalHold.checkWrite). Lança o erro com a mensagem. */
  async assertWriteAllowed(table, row, pk) {
    const message = await hold.checkWrite(this, table, row, pk)
    if (message) throw new Error(message)
  }

  /** `actor` = quem agiu (sessão assinada): habilita {{usuario.*}} nos fluxos deste evento. */
  processEvent(tableName, actionType, rowData, oldRow = null, actor = null) {
    return this.actorCtx.run(cleanActor(actor), () => this.oldRowCtx.run(oldRow || null, () => this._processEvent(tableName, actionType, rowData, oldRow)))
  }

  async _processEvent(tableName, actionType, rowData, oldRow = null) {
    this.log.debug(`[BPM-DEBUG] processEvent chamado: tableName=${tableName}, actionType=${actionType}`)

    // registro recém-criado: liga a ele a aprovação pedida em "Antes de criar" (modo "gravar como pendente"), que esperava a chave
    if (String(actionType).toUpperCase() === 'INSERT') await hold.bindCreated(this, tableName, rowData, this.actorCtx.getStore())

    const messages = []
    if (!this.workflows || this.workflows.length === 0) {
      this.log.debug('[BPM-DEBUG] Nenhum fluxo ativo encontrado.')
      return messages
    }

    for (const flow of this.workflows) {
      const flowData = flow.flow_data
      if (!flowData || !flowData.nodes) {
        this.log.debug(`[BPM-DEBUG] Fluxo ${flow.name} sem flowData válido.`)
        continue
      }

      const triggerNodes = flowData.nodes.filter(n => n.type === 'trigger')
      this.log.debug(`[BPM-DEBUG] Fluxo ${flow.name} tem ${triggerNodes.length} trigger(s).`)

      for (const triggerNode of triggerNodes) {
        const triggerTypes = toList(triggerNode.data?.triggerType)
        const triggerTable = await this.getModelTable(triggerNode.data?.triggerModelId)

        this.log.debug(`[BPM-DEBUG] Avaliando Trigger: table=${triggerTable} (esperado=${tableName}), types=[${triggerTypes.join(',')}] (esperado=${actionType})`)

        if (triggerTable === tableName && triggerTypes.includes(actionType.toUpperCase())) {
          if (!this.fieldChangeMatches(triggerNode, actionType, rowData, oldRow)) {
            this.log.debug(`[BPM-DEBUG] Fluxo "${flow.name}" ignorado: o campo restrito não mudou como o gatilho pede.`)
            continue
          }
          this.log.info(`[BPM] Disparando fluxo "${flow.name}" para a tabela ${tableName}...`)
          messages.push(...((await this.runFlow(flow, triggerNode, tableName, rowData, `evento ${actionType.toUpperCase()}`)) || []))
        }
      }
    }
    return messages
  }

  /**
   * Webhook de entrada: o servidor já conferiu o segredo do fluxo e repassou o comando.
   * Os campos recebidos ficam disponíveis no fluxo como {{webhook.campo}}.
   */
  async processWebhook(workflowId, data) {
    const flow = (this.workflows || []).find(w => w.id === workflowId)
    if (!flow || !flow.flow_data || !Array.isArray(flow.flow_data.nodes)) throw new Error('Fluxo não encontrado ou inativo neste agente.')
    const triggerNode = flow.flow_data.nodes.find(n => {
      if (n.type !== 'trigger') return false
      const raw = n.data?.triggerType || []
      return (Array.isArray(raw) ? raw : [raw]).some(t => String(t).toLowerCase() === 'webhook')
    })
    if (!triggerNode) throw new Error('O fluxo não tem gatilho de webhook.')

    this.log.info(`[BPM] Webhook recebido: disparando fluxo "${flow.name}"...`)
    await this.runFlow(flow, triggerNode, 'webhook', { ...(data || {}) }, 'WEBHOOK')
  }

  processCustomAction(workflowIds, tableName, rowData, actor = null) {
    return this.actorCtx.run(cleanActor(actor), () => this._processCustomAction(workflowIds, tableName, rowData))
  }

  async _processCustomAction(workflowIds, tableName, rowData) {
    this.log.debug(`[BPM-DEBUG] processCustomAction chamado para fluxos: ${workflowIds.join(', ')}`)
    const customMessages = []

    const messages = []
    if (!this.workflows || this.workflows.length === 0) {
      this.log.debug('[BPM-DEBUG] Nenhum fluxo ativo encontrado.')
      return messages
    }

    const targetedWorkflows = this.workflows.filter(w => workflowIds.includes(w.id))
    if (targetedWorkflows.length === 0) {
      this.log.debug('[BPM-DEBUG] Nenhum dos fluxos solicitados está ativo ou existe.')
      return
    }

    for (const flow of targetedWorkflows) {
      const flowData = flow.flow_data
      if (!flowData || !flowData.nodes) continue

      const triggerNodes = flowData.nodes.filter(n => n.type === 'trigger')
      const triggerNode = triggerNodes.length > 0 ? triggerNodes[0] : null

      if (!triggerNode) {
        this.log.debug(`[BPM-DEBUG] Fluxo ${flow.name} não possui nó de gatilho.`)
        continue
      }

      this.log.info(`[BPM] Disparando fluxo customizado "${flow.name}" via Ação de Interface...`)
      // Garantir que temos o rowData completo caso a interface tenha enviado parcial
      let fullRowData = { ...rowData }
      if (fullRowData && fullRowData.id) {
        try {
          const q = this.dbType === 'oracle' ? `SELECT * FROM "${safeIdent(tableName)}" WHERE id = :1 FETCH FIRST 1 ROWS ONLY` : `SELECT * FROM "${safeIdent(tableName)}" WHERE "id" = $1 LIMIT 1`
          const rows = await this.executeQuery(q, [fullRowData.id])
          if (rows.length > 0) fullRowData = { ...fullRowData, ...rows[0] }
        } catch (e) {}
      }

      customMessages.push(...((await this.runFlow(flow, triggerNode, tableName, fullRowData, 'ação de interface')) || []))
    }
    return customMessages
  }

  async runNodeActionSync(node, triggerTable, triggerData) {
    const data = node.data || {}

    if (data.actionType === 'mutate') {
      const fieldsToUpdate = data.actionFields || []
      if (fieldsToUpdate.length === 0) return { mutatedData: triggerData }

      const newData = { ...triggerData }
      for (const f of fieldsToUpdate) {
        if (!f.field) continue
        const val = await this.replaceVariables(f.value, triggerTable, triggerData)
        newData[f.field] = val
      }
      this.log.sql('[BPM] Dados em memória atualizados (Mutate)')
      return { mutatedData: newData }
    } else {
      // Executa a ação padrão no banco (ex: INSERT em outra tabela, Email, Webhook)
      const outcome = await this.runNodeAction(node, triggerTable, triggerData)
      return outcome && outcome.stop ? { stop: true } : null
    }
  }

  async traverseGraphSync(flowData, startNode, triggerTable, triggerData, actionType = '') {
    const queue = [startNode]
    let maxSteps = MAX_STEPS

    let currentData = { ...triggerData }
    let finalSuccess = true
    let finalError = null
    let finalMessage = null

    while (queue.length > 0 && maxSteps > 0) {
      maxSteps--
      const currentNode = queue.shift()

      if (currentNode.type === 'condition') {
        await this.prepareCalcRules(currentNode, triggerTable, currentData)
        const isTrue = this.evaluateCondition(currentNode, triggerTable, currentData)
        const edges = flowData.edges.filter(e => e.source === currentNode.id && e.sourceHandle === String(isTrue))

        for (const edge of edges) {
          const targetNode = flowData.nodes.find(n => n.id === edge.target)
          if (targetNode) queue.push(targetNode)
        }
      }
      else if (currentNode.type === 'response') {
        const data = currentNode.data || {}
        const allowAction = data.responseAllowAction !== false
        const msg = await this.replaceVariables(data.responseMessage, triggerTable, currentData, null, null, true)

        if (!allowAction) {
          finalSuccess = false
          finalError = msg || 'Ação bloqueada pelo fluxo BPM.'
          // Se bloqueou, aborta imediatamente
          return { success: finalSuccess, data: currentData, error: finalError, message: msg }
        } else {
          if (msg) finalMessage = msg
        }

        const edges = flowData.edges.filter(e => e.source === currentNode.id)
        for (const edge of edges) {
          const targetNode = flowData.nodes.find(n => n.id === edge.target)
          if (targetNode) queue.push(targetNode)
        }
      }
      else if (currentNode.type === 'action') {
        const store = this.runCtx.getStore()
        const issuesBefore = store ? store.issues.length : 0
        const actionResult = await this.runNodeActionSync(currentNode, triggerTable, currentData)
        if (actionResult && actionResult.stop) continue
        if (actionResult && actionResult.mutatedData) {
          currentData = actionResult.mutatedData
        }
        if (!store || store.issues.length === issuesBefore) await this.queueSuccessMessage(currentNode, triggerTable, currentData)

        const edges = flowData.edges.filter(e => e.source === currentNode.id)
        for (const edge of edges) {
          const targetNode = flowData.nodes.find(n => n.id === edge.target)
          if (targetNode) queue.push(targetNode)
        }
      }
      else if (currentNode.type === 'approval') {
        if (currentNode.data && currentNode.data.approvalMode === 'hold' && this.unheldCtx.getStore()) {
          // gravação já aprovada (runUnheld): o bloco não segura de novo, o fluxo segue
          for (const edge of flowData.edges.filter(e => e.source === currentNode.id)) {
            const targetNode = flowData.nodes.find(n => n.id === edge.target)
            if (targetNode) queue.push(targetNode)
          }
          continue
        }
        if (currentNode.data && currentNode.data.approvalMode === 'hold') {
          // "só gravar após aprovar": a alteração fica retida na tarefa e o chamador NÃO grava; o fluxo continua só depois da decisão
          const group = this.holdGroupCtx.getStore()
          const kept = await retain.request(this, currentNode, triggerTable, currentData, actionType, group ? group.primary : null)
          if (kept.block) return { success: false, data: currentData, error: kept.block, message: kept.block }
          if (group) { if (!group.primary) group.primary = kept.held.taskId; else group.peers.push(kept.held.taskId) }
          return { success: true, data: currentData, held: kept.held, message: kept.message, steps: MAX_STEPS - maxSteps, loop: false }
        }
        if (currentNode.data && currentNode.data.approvalMode === 'pending') {
          // "gravar como pendente": a edição entra, menos o campo de estado, que fica "aguardando" até a decisão
          const held = await hold.holdByState(this, currentNode, triggerTable, currentData, actionType)
          if (held.block) return { success: false, data: currentData, error: held.block, message: held.block }
          currentData = held.data
          if (held.message) finalMessage = held.message
          // as saídas "Aprovado" e "Rejeitado" só correm DEPOIS da decisão (decideApproval retoma o fluxo); agora seguem só as ligações sem essas saídas
          const edges = flowData.edges.filter(e => e.source === currentNode.id && e.sourceHandle !== 'approved' && e.sourceHandle !== 'rejected')
          for (const edge of edges) {
            const targetNode = flowData.nodes.find(n => n.id === edge.target)
            if (targetNode) queue.push(targetNode)
          }
          continue
        }
        // a tela espera a resposta na hora: não há como aguardar uma pessoa aqui
        this.noteIssue('"Aguardar aprovação" não funciona em fluxos "antes de salvar": use um gatilho depois de salvar (ou o modo "gravar como pendente" em "Antes de editar").')
        continue
      }
      else {
        const edges = flowData.edges.filter(e => e.source === currentNode.id)
        for (const edge of edges) {
          const targetNode = flowData.nodes.find(n => n.id === edge.target)
          if (targetNode) queue.push(targetNode)
        }
      }
    }

    return { success: finalSuccess, data: currentData, error: finalError, message: finalMessage, steps: MAX_STEPS - maxSteps, loop: queue.length > 0 }
  }

  processSyncEvent(tableName, actionType, rowData, oldRow = null, actor = null) {
    return this.actorCtx.run(cleanActor(actor), () => this.oldRowCtx.run(oldRow || null, () => this.holdGroupCtx.run({ primary: null, peers: [], notices: [] }, () => this._processSyncEvent(tableName, actionType, rowData, oldRow))))
  }

  async _processSyncEvent(tableName, actionType, rowData, oldRow = null) {
    this.log.debug(`[BPM-DEBUG] processSyncEvent chamado: tableName=${tableName}, actionType=${actionType}`)

    let currentData = { ...rowData }
    const success = true
    let message = null

    // documento já aprovado: os "Antes de..." não rodam, nem no mestre nem nos itens (o aprovador decidiu sobre o conjunto)
    if (this.skipBeforeCtx.getStore()) return { success, data: currentData, message, error: null }

    // registro que aguarda aprovação (com a trava ligada) não é editado nem excluído até a decisão
    if (/^BEFORE_(UPDATE|DELETE)$/.test(String(actionType).toUpperCase()) && this.approvalsEnabled()) {
      const lock = await hold.lockFor(this, tableName, rowData)
      if (lock) {
        const text = hold.lockMessage(lock)
        this.log.error(`[BPM] ${text}`)
        return { success: false, data: currentData, error: text, message: null }
      }
    }

    if (!this.workflows || this.workflows.length === 0) {
      return { success, data: currentData, message, error: null }
    }

    let firstHeld = null
    const heldGroup = this.holdGroupCtx.getStore()
    // um fluxo bloqueou (ou falhou) depois de outros já terem pedido aprovação: ninguém vai gravar, então essas tarefas não valem
    const discardHeld = async () => {
      if (!heldGroup || !heldGroup.primary) return
      heldGroup.notices.length = 0 // ninguém vai aprovar nada: não avisa
      try { await retain.discardIds(this, [heldGroup.primary, ...heldGroup.peers]) } catch (e) { this.log.error(`[BPM] Não foi possível cancelar as aprovações do pedido bloqueado: ${e && e.message ? e.message : e}`) }
    }

    for (const flow of this.workflows) {
      const flowData = flow.flow_data
      if (!flowData || !flowData.nodes) continue

      const triggerNodes = flowData.nodes.filter(n => n.type === 'trigger')
      for (const triggerNode of triggerNodes) {
        const triggerTypes = toList(triggerNode.data?.triggerType)
        const triggerTable = await this.getModelTable(triggerNode.data?.triggerModelId)

        if (triggerTable === tableName && triggerTypes.includes(actionType.toUpperCase())) {
          if (!this.fieldChangeMatches(triggerNode, actionType, currentData, oldRow)) continue
          this.log.info(`[BPM] Disparando fluxo SÍNCRONO "${flow.name}" para a tabela ${tableName}...`)
          try {
            let result
            let doneMessages = []
            // reporta a execução; bloquear a ação é um resultado normal do fluxo (vai nos detalhes), não uma falha
            doneMessages = await this.runReported(flow, tableName, `validação ${actionType.toUpperCase()}`, async () => {
              result = await this.traverseGraphSync(flowData, triggerNode, tableName, currentData, actionType)
              return { steps: result.steps, loop: result.loop, details: { sync: true, blocked: !result.success, ...(result.success ? {} : { message: result.error }) } }
            }, { awaitReport: false })
            if (!result) throw new Error('fluxo síncrono sem resultado')
            currentData = result.data
            if (result.message) message = result.message // Last message wins
            if (result.success && result.held) { // retido: nada é gravado agora; os outros fluxos continuam (cada um pode pedir a sua aprovação para a mesma gravação)
              if (!firstHeld) firstHeld = result.held
              continue
            }
            if (result.success && doneMessages && doneMessages.length) message = [message, ...doneMessages.map(m => m.text)].filter(Boolean).join('\n')
            if (!result.success) {
              this.log.error('[BPM] Fluxo SÍNCRONO bloqueou a ação!')
              await discardHeld()
              return { success: false, data: currentData, error: result.error || 'Ação bloqueada pelo fluxo.', message }
            }
          } catch (e) {
            this.log.error(`[BPM] Falha na execução do fluxo SÍNCRONO ${flow.name}: ${e && e.message ? e.message : e}`)
            await discardHeld()
            return { success: false, data: currentData, error: 'Erro interno na execução da automação.', message }
          }
        }
      }
    }

    if (firstHeld) {
      if (heldGroup && heldGroup.peers.length) await retain.linkGroup(this, heldGroup.primary, heldGroup.peers)
      // agora que se sabe quantas aprovações o pedido tem, avisa os aprovadores (cada e-mail diz "Aprovação 1 de 2 deste pedido")
      if (heldGroup) {
        const ids = [heldGroup.primary, ...heldGroup.peers]
        for (const n of heldGroup.notices) await this.notifyApprovers(n.d, n.title, n.actor, false, { reason: n.reason, part: ids.indexOf(n.taskId) + 1, parts: ids.length })
        heldGroup.notices.length = 0
      }
      return { success: true, data: currentData, held: firstHeld, message, error: null }
    }
    return { success, data: currentData, message, error: null }
  }
}

module.exports = { BpmCore, MAX_STEPS, WEBHOOK_TIMEOUT_MS, relativeDate, buildHtmlTable, formatCell, intervalCron, approvalDdl, approvalAssignees, approvalAllows, approvalSnapshot }
