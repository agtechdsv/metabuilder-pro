import type { AppAST, ModelNode } from '../ast'
import { consolidateActionFiles } from './actionFiles'

/**
 * Guarda de tabelas e de sessão das ações de servidor do app exportado (Node e frontend do app Java).
 *
 * Por que existe: todo arquivo "use server" vira um endpoint que o navegador chama pelo id da ação, de QUALQUER página, inclusive
 * das públicas (/login). Uma ação que não confere a sessão fica aberta a quem não entrou; uma ação de uma tabela interna (mb_approval_tasks,
 * mb_bpm_runs...) ou da tabela de usuários deixa qualquer pessoa logada se pôr como aprovadora, aprovar o próprio pedido ou trocar a senha de outra.
 *
 * Regras (lib/table-guard.ts):
 *  - com login no app, toda ação exportada exige a sessão assinada (o login e os serviços internos rodam "como sistema");
 *  - gravar: só nas tabelas que as telas do app usam, e nunca nas tabelas internas das automações/aprovações;
 *  - ler: as tabelas internas (mb_*) só o próprio app lê, nunca o navegador;
 *  - a coluna da senha só é gravada ao criar o registro ou pelo próprio servidor (gestão de acesso): editar um registro nunca troca a senha.
 */

const bare = (t: unknown) => String(t ?? '').trim().split('.').pop()!.toLowerCase()

/** O app exige login? (o proxy com sessão vale para todo tipo menos "none") */
export function appHasLogin(ast: AppAST): boolean {
  return ast.authConfig?.authType !== 'none'
}

/** Tabelas das automações e aprovações: só o motor (lib/bpm) as lê e grava, sempre pelo banco direto. */
export function isEngineTable(t: string): boolean {
  const n = bare(t)
  return n.startsWith('mb_approval_') || n.startsWith('mb_bpm_')
}

/** Tabelas que alguma tela do app usa: a da tela, as abas (itens e subitens), as abas personalizadas e os níveis do mapa mental. */
export function screenTables(ast: AppAST): Set<string> {
  const out = new Set<string>()
  const add = (t: unknown) => { const n = bare(t); if (n) out.add(n) }
  for (const r of ast.routes || []) {
    add(r.modelTable)
    for (const tab of r.relationTabs || []) {
      add(tab.relatedTable)
      for (const sub of tab.subDetails || []) add(sub.relatedTable)
    }
    for (const slot of r.customSlots || []) add(slot.targetModelTable)
    for (const lvl of (r.mindmapConfig as any)?.levels || []) { add(lvl?.modelTable); add(lvl?.throughTable) }
  }
  return out
}

/**
 * Gestão de acesso: para cada tabela, as telas (slug) que a usam — a tabela da tela, as abas de itens e subitens, as abas personalizadas,
 * os níveis do mapa mental e as listas de opções dos campos (relação, combo, autocomplete) — mais as tabelas das telas de gestão.
 * Sem gestão de acesso: vazio (nenhuma restrição de leitura por tela).
 */
export function readScreens(ast: AppAST): Record<string, string[]> {
  const a = ast.accessAdmin
  if (!a) return {}
  const out = new Map<string, Set<string>>()
  // a relação de um campo às vezes guarda o id do modelo no lugar do nome da tabela
  const tableById = new Map<string, string>((ast.models || []).map(m => [String(m.id), String(m.dbTable || m.name)]))
  const add = (t: unknown, slug: string) => {
    const n = bare(tableById.get(String(t)) ?? t)
    if (!n || !slug) return
    const set = out.get(n) ?? new Set<string>()
    set.add(slug)
    out.set(n, set)
  }
  const lookups = (fields: any[] | undefined, slug: string) => {
    for (const f of fields || []) {
      const c = f?.config || {}
      add(c.relation?.targetTable, slug)
      add(c.component?.rel_table, slug)
      add(c.rel_table, slug)
      add(c.content?.rel_table, slug)
    }
  }
  for (const r of ast.routes || []) {
    const slug = r.viewSlug
    add(r.modelTable, slug)
    lookups(r.gridFields, slug); lookups(r.formFields, slug); lookups(r.filterFields, slug)
    for (const tab of r.relationTabs || []) {
      add(tab.relatedTable, slug)
      lookups(tab.gridFields, slug); lookups(tab.formFields, slug)
      for (const sub of tab.subDetails || []) { add(sub.relatedTable, slug); lookups((sub as any).gridFields, slug); lookups((sub as any).formFields, slug) }
    }
    for (const slot of r.customSlots || []) add(slot.targetModelTable, slug)
    for (const lvl of (r.mindmapConfig as any)?.levels || []) { add(lvl?.modelTable, slug); add(lvl?.throughTable, slug) }
  }
  for (const v of a.views) {
    if (v.table) add(v.table, v.slug)
    for (const t of v.tables || []) add(t, v.slug)
  }
  return Object.fromEntries([...out].map(([t, s]) => [t, [...s].sort()]).sort(([x], [y]) => String(x).localeCompare(String(y))))
}

/** Tabelas da gestão de acesso (usuários, grupos, vínculo e permissões): gravadas só pelas telas de gestão (que rodam como sistema). */
function accessTables(ast: AppAST): Set<string> {
  const a = ast.accessAdmin
  const out = new Set<string>()
  if (!a) return out
  out.add(bare(a.usersTable))
  out.add(bare(a.groups.table))
  out.add(bare(a.perms.table))
  if (a.link.kind === 'table') out.add(bare(a.link.table))
  return out
}

/** Tabelas em que o usuário final grava pelas ações do app: as das telas, menos as das automações. */
export function writableTables(ast: AppAST): string[] {
  return [...screenTables(ast)].filter(t => !isEngineTable(t)).sort()
}

/**
 * Tabelas internas que o navegador nunca lê pelas ações: as das automações/aprovações e as demais mb_* que nenhuma tela usa
 * (fora as da gestão de acesso, que o próprio servidor lê para montar as permissões).
 */
export function internalTables(ast: AppAST): string[] {
  const screens = screenTables(ast)
  const access = accessTables(ast)
  const out = new Set<string>()
  for (const m of ast.models) {
    const t = bare(m.dbTable)
    if (!t) continue
    if (isEngineTable(t) || (t.startsWith('mb_') && !screens.has(t) && !access.has(t))) out.add(t)
  }
  return [...out].sort()
}

export const TABLE_GUARD_IMPORT = "import { assertTableRead, assertTableWrite, stripSecretColumns } from '@/lib/table-guard'\n"

export function tableGuardSource(ast: AppAST): string {
  return `// ARQUIVO GERADO pelo MetaBuilder — guarda de sessão e de tabelas das ações de servidor.
// Toda ação "use server" é um endpoint que o navegador chama de qualquer página (inclusive do /login). Por isso:
//  - com login, cada ação exige a sessão assinada (o login e os serviços internos rodam com asSystem);
//  - só se grava nas tabelas que as telas usam; as tabelas internas (automações, aprovações) nunca são lidas nem gravadas pelo navegador.
import { AsyncLocalStorage } from 'node:async_hooks'
import { getSessionUser } from '@/lib/session-server'

export const LOGIN_REQUIRED = ${appHasLogin(ast)}
// tabelas das telas do app (as únicas que o usuário grava pelas ações)
const WRITABLE = new Set<string>(${JSON.stringify(writableTables(ast))})
// tabelas internas: só o servidor as lê (o motor de automações e a gestão de acesso usam o banco direto ou rodam como sistema)
const INTERNAL = new Set<string>(${JSON.stringify(internalTables(ast))})

// um único armazenamento por processo (o Next pode carregar este módulo em mais de um pacote). O mesmo do api-client (frontend do app Java).
const g = globalThis as any
const systemCtx: AsyncLocalStorage<boolean> = (g.__mbSystemCtx ||= new AsyncLocalStorage<boolean>())

/** Roda \`fn\` como o próprio servidor (login, gestão de acesso, gravação aprovada): sem sessão e sem as restrições do usuário final. */
export function asSystem<T>(fn: () => Promise<T>): Promise<T> {
  return systemCtx.run(true, fn)
}

/** Estamos dentro de asSystem (ou da gestão de acesso, que confere a própria permissão)? O navegador não tem como ligar isto. */
export function isSystemContext(): boolean {
  return !!systemCtx.getStore() || !!(g.__mbAccessBypass && g.__mbAccessBypass.getStore())
}

const bare = (t: string) => String(t || '').toLowerCase().split('.').pop() as string

/** Ação chamada pelo navegador: com login, só com a sessão assinada válida. */
export async function requireActionUser(): Promise<void> {
  if (!LOGIN_REQUIRED || isSystemContext()) return
  const user = await getSessionUser().catch(() => null)
  if (!user) throw new Error('Sessão expirada. Entre novamente.')
}

// gestão de acesso: as telas que usam cada tabela (a da tela, abas de itens e listas de opções dos campos). Quem não enxerga nenhuma delas
// ("nenhum" em todas) não lê a tabela pelas ações — o nível da tela vale também para os dados, não só para a navegação
const READ_SCREENS: Record<string, string[]> = ${JSON.stringify(readScreens(ast))}

export async function assertTableRead(table: string): Promise<void> {
  if (isSystemContext()) return
  const t = bare(table)
  if (INTERNAL.has(t)) throw new Error('Esta tabela é interna do app e não pode ser consultada.')
  const screens = READ_SCREENS[t]
  if (!screens || screens.length === 0) return
  const user: any = await getSessionUser().catch(() => null)
  const blocked: string[] = (user && user.acc && Array.isArray(user.acc.no)) ? user.acc.no : []
  if (user && user.acc && screens.every(s => blocked.includes(s))) throw new Error('Seu grupo de acesso não pode consultar estes dados.')
}

export async function assertTableWrite(table: string): Promise<void> {
  if (isSystemContext()) return
  await requireActionUser()
  if (!WRITABLE.has(bare(table))) throw new Error('Esta tabela não pode ser alterada por esta tela.')
}

/** Editar um registro pelo navegador nunca troca a senha (só a gestão de acesso, que roda como sistema, ou o cadastro de um registro novo). */
export function stripSecretColumns<T>(data: T, cols: string[]): T {
  if (isSystemContext() || !data || typeof data !== 'object') return data
  const drop = (k: string) => cols.some(c => c.toLowerCase() === String(k).toLowerCase())
  if (typeof FormData !== 'undefined' && data instanceof FormData) {
    const out = new FormData()
    data.forEach((v, k) => { if (!drop(k)) out.append(k, v) })
    return out as unknown as T
  }
  return Object.fromEntries(Object.entries(data as Record<string, unknown>).filter(([k]) => !drop(k))) as T
}
`
}

const KIND_OF = (fn: string): 'read' | 'write' | null =>
  /^(create|update|delete)/.test(fn) ? 'write' : /^get/.test(fn) ? 'read' : null

/**
 * Ações de uma tabela: cada função exportada confere a tabela (gravar: lista das telas; ler: nada de tabela interna).
 * As funções de compatibilidade (aliases) chamam as principais e herdam a conferência.
 */
export function applyTableGuard(content: string, model: ModelNode, secretCols: string[] = []): string {
  let out = content
  const re = new RegExp('export async function ((?:get|create|update|delete)' + model.name + '\\w*)\\(', 'g')
  const names = [...content.matchAll(re)].map(m => m[1])
  let touched = false
  for (const name of names) {
    const kind = KIND_OF(name)
    if (!kind) continue
    const start = out.indexOf('export async function ' + name + '(')
    const open = out.indexOf('{\n', start)
    if (start < 0 || open < 0) continue
    let line = kind === 'write' ? '  await assertTableWrite(' + JSON.stringify(model.dbTable) + ')\n' : '  await assertTableRead(' + JSON.stringify(model.dbTable) + ')\n'
    // editar não troca a senha (o parâmetro dos dados se chama formData em todas as ações de editar geradas)
    if (name === 'update' + model.name && secretCols.length > 0 && /\(id: [^,]+, formData\b/.test(out.slice(start, open))) {
      line += '  formData = stripSecretColumns(formData, ' + JSON.stringify(secretCols) + ')\n'
    }
    out = out.slice(0, open + 2) + line + out.slice(open + 2)
    touched = true
  }
  if (!touched) return content
  const m = out.match(/^(['"]use server['"]\r?\n)/)
  return m ? m[1] + TABLE_GUARD_IMPORT + out.slice(m[1].length) : TABLE_GUARD_IMPORT + out
}

const EXPORT_FN = /^export async function (\w+)(<[^>]*>)?\(/gm

/**
 * Sessão obrigatória em TODA ação exportada dos arquivos "use server" (as de tabela, documento, busca, BI, aprovações, gestão de acesso...).
 * A função original vira \`nome__impl\` e a exportada confere a sessão antes de chamá-la (o mesmo nome: quem importa não muda).
 */
export function wrapServerActions(src: string): string {
  if (!/^['"]use server['"]/.test(src)) return src
  if (src.includes('requireActionUser()') && src.includes('__impl(...args)')) return src
  const names: string[] = []
  const renamed = src.replace(EXPORT_FN, (_m, n: string, gen?: string) => { names.push(n); return 'async function ' + n + '__impl' + (gen || '') + '(' })
  if (names.length === 0) return src
  const wrappers = names.map(n =>
    '\nexport async function ' + n + '(...args: Parameters<typeof ' + n + '__impl>): Promise<Awaited<ReturnType<typeof ' + n + '__impl>>> {\n' +
    '  await requireActionUser()\n' +
    '  return ' + n + '__impl(...args)\n' +
    '}\n').join('')
  const head = renamed.match(/^(['"]use server['"]\r?\n)/)!
  return head[1] + "import { requireActionUser } from '@/lib/table-guard'\n" + renamed.slice(head[1].length) + '\n// ── sessão obrigatória: cada ação confere a sessão assinada antes de rodar ──' + wrappers
}

/** Aplica a guarda de sessão a todos os arquivos "use server" do app (prefixo: '' no Node, 'frontend/' no app Java). */
export function guardAllServerActions(files: Map<string, string>, prefix = ''): void {
  for (const [path, src] of files) {
    if (!path.startsWith(prefix) || !/\.(ts|tsx)$/.test(path)) continue
    if (!/^['"]use server['"]/.test(src)) continue
    files.set(path, wrapServerActions(src))
  }
}

/** Gera lib/table-guard.ts e protege todas as ações. Chamar no FIM da geração (depois de todas as camadas que criam ações). */
export function finalizeActionGuards(ast: AppAST, files: Map<string, string>, prefix = ''): void {
  files.set(prefix + 'lib/table-guard.ts', tableGuardSource(ast))
  // um arquivo de ações por tabela (sem cópias sob outros nomes nem funções de compatibilidade sem uso), antes de envolver as ações
  consolidateActionFiles(files, prefix, ast.models)
  guardAllServerActions(files, prefix)
}
