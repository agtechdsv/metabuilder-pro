import type { AppAST } from '../../ast'
import { approvalsEnabledFor } from '../approvals'
import { bpmTableName } from '../../bpmExport'
import { writableTables } from '../tableGuard'
import { credentialColumns } from '../actions'

/**
 * Gravação atômica do documento (mestre + itens + subitens) no app exportado (H1, fatia 3).
 *
 * Sem isto, o formulário grava o mestre e depois cada item em chamadas separadas: se um item falha, o pedido já ficou salvo sem ele.
 * Agora, enquanto o formulário salva, as ações de criar/editar do mestre e das abas só entram numa fila (lib/document-batch.ts); no fim,
 * uma única chamada (app/actions/document.ts) executa tudo numa transação: o banco grava tudo ou nada. Os itens ligam ao pai por uma
 * referência (__mbref__N) trocada pelo id que o banco gerou.
 *
 * Vale no app Node com PostgreSQL (transação pelo cliente do banco) e no app Java (endpoint transacional do backend). Nos demais bancos
 * o formulário segue como antes (DOCUMENT_SAVE = false): as ações passam direto, sem fila.
 */
export function documentSaveEnabled(ast: AppAST): boolean {
  if (ast.backendStack === 'java-spring') return true // o backend grava pelo endpoint transacional (qualquer banco: o JPA devolve o id criado)
  return ast.dbStack === 'postgres' || ast.dbStack === 'oracle'
}

/**
 * Tabelas filhas (itens e subitens) de uma tabela que tem fluxo "Antes de..." (onde um bloco de aprovação pode reter o registro): { filha: { pk, links: [{ fk, parent }] } }.
 * Enquanto o pai aguarda aprovação com a trava ligada, o servidor recusa gravar os itens dele (a interface só esconde os botões).
 */
export function childLockLinks(ast: AppAST): Record<string, { table: string; pk: string; links: { fk: string; parent: string }[] }> {
  const hooked = new Set((ast.bpm?.hookedTables || []).map(t => String(t).toLowerCase()))
  const out: Record<string, { table: string; pk: string; links: { fk: string; parent: string }[] }> = {}
  const modelOf = (table: string) => ast.models.find(m => m.dbTable && bpmTableName(m.dbTable).toLowerCase() === table.toLowerCase())
  const add = (child: string, fk: string, parent: string) => {
    const c = String(child || '').split('.').pop()!.toLowerCase()
    const p = String(parent || '').split('.').pop()!.toLowerCase()
    if (!c || !p || !fk || !hooked.has(p) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(fk)) return
    const m = modelOf(c)
    if (!m) return
    const pk = m.fields.find(f => f.isPrimary)?.dbColumn || 'id'
    const e = (out[c] ||= { table: m.dbTable, pk, links: [] })
    // o nome do pai como o gatilho o grava na tarefa (a caixa original da tabela: no Oracle é MAIÚSCULA)
    const parentName = (ast.bpm?.hookedTables || []).find(t => String(t).toLowerCase() === p) || p
    if (!e.links.some(l => l.fk === fk && l.parent === parentName)) e.links.push({ fk, parent: parentName })
  }
  for (const r of ast.routes || []) {
    for (const tab of r.relationTabs || []) {
      add(tab.relatedTable, tab.foreignKey, r.modelTable)
      for (const sub of tab.subDetails || []) add(sub.relatedTable, sub.foreignKey, tab.relatedTable)
    }
  }
  return out
}

/**
 * O que um documento pode levar: a tabela do mestre e as dos itens e subitens das abas da tela (family), como cada item aponta para o pai
 * (links: coluna da chave estrangeira e tabela do pai) e o nome canônico de cada tabela (canon: nome do modelo ou da tabela → tabela sem esquema).
 * Um documento que traga operação de outra tabela é recusado; retido para aprovação, cada item precisa apontar para o próprio documento.
 */
export function documentFamily(ast: AppAST): {
  family: Record<string, string[]>
  links: Record<string, { table: string; pk: string; links: { fk: string; parent: string }[] }>
  canon: Record<string, string>
} {
  const bare = (t: unknown) => String(t || '').split('.').pop()!.toLowerCase()
  const canon: Record<string, string> = {}
  for (const m of ast.models) { if (!m.dbTable) continue; canon[bare(m.dbTable)] = bare(m.dbTable); canon[String(m.name).toLowerCase()] = bare(m.dbTable) }
  const family: Record<string, string[]> = {}
  const links: Record<string, { table: string; pk: string; links: { fk: string; parent: string }[] }> = {}
  const addFamily = (master: string, child: string) => { const f = (family[master] ||= []); if (child && child !== master && !f.includes(child)) f.push(child) }
  const addLink = (childRaw: string, fk: string, parentRaw: string) => {
    const child = bare(childRaw), parent = bare(parentRaw)
    if (!child || !parent || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(fk || '')) return
    const m = ast.models.find(x => x.dbTable && bare(x.dbTable) === child)
    if (!m) return
    const e = (links[child] ||= { table: m.dbTable, pk: m.fields.find(f => f.isPrimary)?.dbColumn || 'id', links: [] })
    if (!e.links.some(l => l.fk === fk && l.parent === parent)) e.links.push({ fk, parent })
  }
  for (const r of ast.routes || []) {
    const master = bare(r.modelTable)
    if (!master) continue
    for (const tab of r.relationTabs || []) {
      const child = bare(tab.relatedTable)
      addFamily(master, child)
      addLink(tab.relatedTable, tab.foreignKey, r.modelTable)
      for (const sub of tab.subDetails || []) {
        addFamily(master, bare(sub.relatedTable))
        addFamily(child, bare(sub.relatedTable))
        addLink(sub.relatedTable, sub.foreignKey, tab.relatedTable)
      }
    }
  }
  return { family, links, canon }
}

export function generateDocumentBatch(ast: AppAST, files: Map<string, string>) {
  const enabled = documentSaveEnabled(ast)
  const appr = approvalsEnabledFor(ast) && ast.backendStack !== 'java-spring'
  const childLinks = appr ? childLockLinks(ast) : {}
  files.set('lib/document-batch.ts', `// ARQUIVO GERADO pelo MetaBuilder — fila de gravação do documento (mestre + itens + subitens em uma transação).
export const DOCUMENT_SAVE = ${enabled}

export type DocOp = { ref: string; kind: 'create' | 'update'; table: string; id?: any; data: Record<string, any> }
export type DocResult = { ids: Record<string, any>; held?: string; saved?: number }
type SaveFn = (input: { ops: DocOp[] }) => Promise<any>

const plain = (d: any): Record<string, any> => {
  if (typeof FormData !== 'undefined' && d instanceof FormData) {
    const o: Record<string, any> = {}
    d.forEach((v, k) => { o[k] = v })
    return o
  }
  return { ...(d || {}) }
}

export class DocBatch {
  private ops: DocOp[] = []
  private n = 0
  constructor(private save: SaveFn) {}

  /** Enfileira a operação e devolve a referência (para criar: o id provisório que os itens usam para ligar ao pai). */
  queue(kind: 'create' | 'update', table: string, id: any, data: any): string {
    const ref = '__mbref__' + (++this.n)
    this.ops.push({ ref, kind, table, id, data: plain(data) })
    return ref
  }

  /** Grava tudo de uma vez (uma transação). Falha: nada foi gravado. */
  async flush(): Promise<DocResult> {
    if (this.ops.length === 0) return { ids: {} }
    const res = await this.save({ ops: this.ops })
    if (!res || res.ok !== true) throw new Error(res?.error || 'Erro ao salvar.')
    return { ids: res.ids || {}, held: res.held, saved: res.saved }
  }
}

let active: DocBatch | null = null
export const activeBatch = () => active
export function beginBatch(save: SaveFn): DocBatch {
  active = new DocBatch(save)
  return active
}
export function endBatch(b: DocBatch) {
  if (active === b) active = null
}

/** Criar: com um lote aberto só enfileira e devolve o id provisório; sem lote chama a ação de verdade. */
export function wrapCreate<T extends (data: any) => Promise<any>>(table: string, real: T): T {
  return (async (data: any) => {
    const b = active
    if (!DOCUMENT_SAVE || !b) return real(data)
    return { id: b.queue('create', table, undefined, data) }
  }) as unknown as T
}

/** Editar: com um lote aberto só enfileira; sem lote chama a ação de verdade. */
export function wrapUpdate<T extends (id: any, data: any) => Promise<any>>(table: string, real: T): T {
  return (async (id: any, data: any) => {
    const b = active
    if (!DOCUMENT_SAVE || !b) return real(id, data)
    b.queue('update', table, id, data)
    return undefined
  }) as unknown as T
}
`)

  if (ast.backendStack === 'java-spring') {
    files.set('app/actions/document.ts', javaDocumentAction(ast))
    return
  }

  if (!enabled) {
    // o componente importa a ação sempre; fora do Node com PostgreSQL ela nunca é chamada (DOCUMENT_SAVE = false)
    files.set('app/actions/document.ts', `'use server'
// ARQUIVO GERADO pelo MetaBuilder — a gravação do documento em uma transação só existe no app Node com PostgreSQL e no app Java; aqui o formulário grava como antes.
export async function saveDocument(_input: { ops: any[] }): Promise<any> {
  return { ok: false, error: 'Gravação do documento não disponível neste banco.' }
}
`)
    return
  }

  // um modelo por tabela (a mesma tabela pode vir duas vezes) e por nome de arquivo de ação. Só as tabelas das telas:
  // o navegador escolhe a tabela de cada operação, e uma tabela interna (mb_approval_tasks...) ou de usuários nunca pode entrar no documento
  const seen = new Set<string>()
  const writable = new Set(writableTables(ast))
  const models = ast.models.filter(m => {
    if (!m.dbTable) return false
    const t = m.dbTable.split('.').pop()!.toLowerCase()
    if (seen.has(t) || !writable.has(t)) return false
    seen.add(t)
    return true
  })
  const fileOf = (m: { name: string }) => m.name.toLowerCase().replace(/[^a-zA-Z0-9_]/g, '')
  const pkOf = (m: { fields: Array<{ isPrimary: boolean; dbColumn: string }> }) => m.fields.find(f => f.isPrimary)?.dbColumn || 'id'

  const fam = documentFamily(ast)
  const oracleDoc = ast.dbStack === 'oracle'
  files.set('app/actions/document.ts', `'use server'
// ARQUIVO GERADO pelo MetaBuilder — grava o documento (mestre + itens + subitens) numa transação do banco: tudo ou nada.
import { runInTransaction${appr ? ', query' : ''} } from './db'
${appr ? "import { bpmAttachHeldOps, bpmApplyingApproved, bpmParentLock } from '@/lib/bpm/runtime'\n" : ''}${models.map(m => `import { create${m.name} as create_${fileOf(m)}, update${m.name} as update_${fileOf(m)} } from './${fileOf(m)}'`).join('\n')}

type Op = { ref: string; kind: 'create' | 'update'; table: string; id?: any; data?: Record<string, any> }

// cada ação é a mesma que o formulário usaria (conversões, acesso e automações incluídos); só mudam as chamadas, que passam a ser uma transação
const TABLES: Record<string, { create: (d: any) => Promise<any>; update: (id: any, d: any) => Promise<any>; pk: string }> = {
${models.map(m => `  ${JSON.stringify(m.dbTable.split('.').pop()!.toLowerCase())}: { create: create_${fileOf(m)}, update: update_${fileOf(m)}, pk: ${JSON.stringify(pkOf(m))} },`).join('\n')}
${models.filter(m => m.name.toLowerCase() !== m.dbTable.split('.').pop()!.toLowerCase()).map(m => `  ${JSON.stringify(m.name.toLowerCase())}: { create: create_${fileOf(m)}, update: update_${fileOf(m)}, pk: ${JSON.stringify(pkOf(m))} },`).join('\n')}
}

// o documento leva só o mestre e os itens/subitens das abas da tela: operação de outra tabela é recusada
const CANON: Record<string, string> = ${JSON.stringify(fam.canon)}
const FAMILY: Record<string, string[]> = ${JSON.stringify(fam.family)}
const canonOf = (t: any) => { const k = String(t || '').split('.').pop()!.toLowerCase(); return CANON[k] || k }

function checkFamily(ops: Op[]): void {
  const root = canonOf(ops[0]?.table)
  const allowed = new Set([root, ...(FAMILY[root] || [])])
  for (const op of ops.slice(1)) if (!allowed.has(canonOf(op?.table))) throw new Error('O documento só grava o registro e os itens dele.')
}
${appr ? `
// retido para aprovação: a tarefa guarda o documento inteiro e a aprovação o grava sem os "Antes de..." e sem as travas. Cada item precisa
// apontar para o próprio documento (o pai é uma referência dele ou um registro editado nele), senão o aprovador gravaria o que não viu.
const DOC_LINKS: Record<string, { table: string; pk: string; links: { fk: string; parent: string }[] }> = ${JSON.stringify(fam.links)}
const quoteName = (t: string) => t.split('.').map(p => '"' + p.replace(/"/g, '') + '"').join('.')

async function checkHeldBelongs(ops: Op[]): Promise<void> {
  const refs = new Set(ops.map(o => String(o?.ref)))
  const docIds = new Set<string>()
  for (const o of ops) if (o?.kind === 'update' && o.id !== undefined && o.id !== null && !REF.test(String(o.id))) docIds.add(canonOf(o.table) + ':' + String(o.id))
  for (const o of ops.slice(1)) {
    const link = DOC_LINKS[canonOf(o?.table)]
    if (!link) throw new Error('O documento só grava o registro e os itens dele.')
    let ok = false
    for (const l of link.links) {
      let v: any = o.data ? o.data[l.fk] : undefined
      if ((v === undefined || v === null || v === '') && o.kind === 'update' && o.id !== undefined && o.id !== null) {
        const r: any = await query('SELECT ' + quoteName(l.fk) + ' AS "fk" FROM ' + quoteName(link.table) + ' WHERE ' + quoteName(link.pk) + ' = ${oracleDoc ? ':1' : '$1'}', [o.id])
        const rows: any[] = Array.isArray(r) ? r : (r?.rows || [])
        const k = rows[0] ? Object.keys(rows[0]).find(x => x.toLowerCase() === 'fk') : undefined
        v = k ? rows[0][k] : undefined
      }
      if (v === undefined || v === null || v === '') continue
      if ((REF.test(String(v)) && refs.has(String(v))) || docIds.has(l.parent + ':' + String(v))) { ok = true; break }
    }
    if (!ok) throw new Error('O documento retido para aprovação só pode levar os itens do próprio registro.')
  }
}
` : ''}
${appr ? '// itens de uma tabela com aprovação: enquanto o pai aguarda aprovação (trava ligada), o servidor não os grava\nconst CHILD_LINKS: Record<string, { table: string; pk: string; links: { fk: string; parent: string }[] }> = ' + JSON.stringify(childLinks) + '\n\n' : ''}const REF = /^__mbref__\\d+$/
class HeldRef extends Error {}

/** Troca a referência do pai pelo id que o banco gerou; se o pai ficou retido para aprovação, o item não é gravado. */
function resolve(v: any, ids: Record<string, any>, held: Set<string>): any {
  if (typeof v === 'string' && REF.test(v)) {
    if (held.has(v)) throw new HeldRef()
    if (!(v in ids)) throw new Error('Referência inválida no documento.')
    return ids[v]
  }
  return v
}

const heldText = (r: any): string => String(r?.['__bpm' + 'Held'] || '')

export async function saveDocument(input: { ops: Op[] }): Promise<{ ok: true; ids: Record<string, any>; held?: string; saved?: number } | { ok: false; error: string }> {
  try {
    const ops = Array.isArray(input?.ops) ? input.ops : []
    if (ops.length === 0) return { ok: true, ids: {} }
    if (ops.length > 5000) return { ok: false, error: 'Documento grande demais.' }
    checkFamily(ops)
    let heldMessage = ''
    let savedCount = 0
${appr ? "    let rootTask = ''\n    // gravando um documento JÁ aprovado: o pai não está mais travado e nenhum \"Antes de...\" roda (mestre e itens)\n    const approved = bpmApplyingApproved()\n" : ''}    const ids = await runInTransaction(async () => {
      const ids: Record<string, any> = {}
      const held = new Set<string>()
      for (const [opIndex, op] of ops.entries()) {
        const t = TABLES[String(op?.table || '').toLowerCase()]
        if (!t || (op.kind !== 'create' && op.kind !== 'update')) throw new Error('Operação inválida no documento.')
        let data: Record<string, any>
        let targetId: any
        try {
          data = Object.fromEntries(Object.entries(op.data || {}).map(([k, v]) => [k, resolve(v, ids, held)]))
          targetId = resolve(op.id, ids, held)
        } catch (e) {
          if (e instanceof HeldRef) { held.add(op.ref); continue }
          throw e
        }
${appr ? "        // itens de um pedido que aguarda aprovação (trava ligada) não são gravados\n        const link = CHILD_LINKS[String(op.table || '').toLowerCase()]\n        if (link && !approved) {\n          const lockMsg = await bpmParentLock(link, data, targetId)\n          if (lockMsg) throw new Error(lockMsg)\n        }\n" : ''}        const run = () => (op.kind === 'create' ? t.create(data) : t.update(targetId, data))
        const res: any = await run()
        // "Antes de..." que bloqueia volta como resultado (o Next esconde a mensagem de um erro lançado): aqui vira erro e desfaz tudo
        if (res && res.__bpmError) throw new Error(String(res.__bpmError))
${appr ? "        // o mestre (primeira operação) ficou retido: o documento INTEIRO fica guardado na tarefa e nada mais é gravado agora\n        if (opIndex === 0 && res && res['__bpm' + 'Held'] && res['__bpm' + 'TaskId']) { rootTask = String(res['__bpm' + 'TaskId']); heldMessage = heldText(res); break }\n" : ''}        if (res && res['__bpm' + 'Held']) { held.add(op.ref); heldMessage = heldText(res); continue }
        savedCount++
        if (op.kind === 'create') {
          const id = res?.[t.pk] ?? res?.id ?? res?.ID
          // sem chave devolvida só falha se um item depender dela (resolve() acusa a referência inválida)
          if (id !== undefined && id !== null && id !== '') ids[op.ref] = id
        }
      }
${appr ? "      if (rootTask) { await checkHeldBelongs(ops); await bpmAttachHeldOps(rootTask, ops) }\n" : ''}      return ids
    })
    return heldMessage ? { ok: true, ids, held: heldMessage, saved: savedCount } : { ok: true, ids }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Erro ao salvar o documento.' }
  }
}
`)
}

/** App Java: a ponte para o endpoint transacional do backend (POST /api/documents); converte os valores como as ações de cada tabela. */
function javaDocumentAction(ast: AppAST): string {
  // só as tabelas das telas entram no documento (o navegador escolhe a tabela de cada operação)
  const writable = new Set(writableTables(ast))
  const types: Record<string, Record<string, string>> = {}
  const secrets: Record<string, string[]> = {}
  for (const m of ast.models) {
    if (!m.dbTable || !writable.has(m.dbTable.split('.').pop()!.toLowerCase())) continue
    const sc = credentialColumns(ast, m)
    if (sc.length) { secrets[m.dbTable.split('.').pop()!.toLowerCase()] = sc; secrets[m.name.toLowerCase()] = sc }
    const cols: Record<string, string> = {}
    for (const f of m.fields) if (!f.dbColumn.includes('.')) cols[f.dbColumn] = (f.dataType || '').toLowerCase().replace(/\(.*\)/, '').trim()
    types[m.dbTable.split('.').pop()!.toLowerCase()] = cols
    types[m.name.toLowerCase()] = cols
  }
  return `'use server'
// ARQUIVO GERADO pelo MetaBuilder — grava o documento (mestre + itens + subitens) numa transação do backend: tudo ou nada.
import { apiPost } from '@/lib/api-client'
import { assertTableWrite, stripSecretColumns } from '@/lib/table-guard'
${ast.accessAdmin ? "import { assertWriteAllowed } from '@/lib/access-guard'\n" : ''}
const TYPES: Record<string, Record<string, string>> = ${JSON.stringify(types)}
// coluna da senha: editar pelo documento nunca a troca (como nas ações de cada tabela)
const SECRETS: Record<string, string[]> = ${JSON.stringify(secrets)}
const INTEGER_TYPES = new Set(['integer', 'int', 'int4', 'int8', 'bigint', 'smallint'])
const NUMERIC_TYPES = new Set([...INTEGER_TYPES, 'number', 'numeric', 'decimal', 'float', 'real', 'double', 'double precision'])
const REF = /^__mbref__\\d+$/

// o mesmo tratamento das ações de cada tabela: texto do formulário ("199,90", "") vira número ou null; a referência do pai passa como está
function normalize(table: string, body: Record<string, any>): Record<string, any> {
  const columnTypes = TYPES[String(table || '').split('.').pop()!.toLowerCase()] ?? {}
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(body ?? {})) {
    if (k.startsWith('$') || k.startsWith('__rsc') || k.startsWith('_next')) continue
    if (v === '' || v === undefined) { out[k] = null; continue }
    if (typeof v === 'string' && !REF.test(v)) {
      const type = columnTypes[k] ?? columnTypes[k.toLowerCase()] ?? ''
      if (NUMERIC_TYPES.has(type)) {
        const t = v.trim()
        const n = Number(t.includes(',') ? t.replace(/\\./g, '').replace(',', '.') : t)
        out[k] = Number.isNaN(n) ? v : (INTEGER_TYPES.has(type) ? Math.trunc(n) : n)
        continue
      }
    }
    out[k] = v
  }
  return out
}

export async function saveDocument(input: { ops: any[] }): Promise<{ ok: true; ids: Record<string, any>; held?: string; saved?: number } | { ok: false; error: string }> {
  try {
    const ops = Array.isArray(input?.ops) ? input.ops : []
    if (ops.length === 0) return { ok: true, ids: {} }
    if (ops.length > 5000) return { ok: false, error: 'Documento grande demais.' }
    // cada operação passa pela guarda da tabela (sessão, tabela das telas e permissão do grupo) ANTES de ir ao backend
    for (const o of ops) {
      const t = String(o?.table || '').split('.').pop()!.toLowerCase()
      if (!TYPES[t] || (o.kind !== 'create' && o.kind !== 'update')) return { ok: false, error: 'Operação inválida no documento.' }
      await assertTableWrite(t)
${ast.accessAdmin ? '      await assertWriteAllowed(t)\n' : ''}    }
    const body = ops.map((o: any) => {
      const t = String(o.table).split('.').pop()!.toLowerCase()
      const data = o.kind === 'update' && SECRETS[t] ? stripSecretColumns(o.data, SECRETS[t]) : o.data
      return { ref: o.ref, kind: o.kind, table: o.table, id: o.id, data: normalize(o.table, data) }
    })
    const res: any = await apiPost('/api/documents', { ops: body })
    return { ok: true, ids: res?.ids || {}, ...(res?.held ? { held: String(res.held), saved: Number(res.saved ?? 0) } : {}) }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Erro ao salvar o documento.' }
  }
}
`
}
