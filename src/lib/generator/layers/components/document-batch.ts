import type { AppAST } from '../../ast'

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

export function generateDocumentBatch(ast: AppAST, files: Map<string, string>) {
  const enabled = documentSaveEnabled(ast)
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

  // um modelo por tabela (a mesma tabela pode vir duas vezes) e por nome de arquivo de ação
  const seen = new Set<string>()
  const models = ast.models.filter(m => {
    if (!m.dbTable) return false
    const t = m.dbTable.split('.').pop()!.toLowerCase()
    if (seen.has(t)) return false
    seen.add(t)
    return true
  })
  const fileOf = (m: { name: string }) => m.name.toLowerCase().replace(/[^a-zA-Z0-9_]/g, '')
  const pkOf = (m: { fields: Array<{ isPrimary: boolean; dbColumn: string }> }) => m.fields.find(f => f.isPrimary)?.dbColumn || 'id'

  files.set('app/actions/document.ts', `'use server'
// ARQUIVO GERADO pelo MetaBuilder — grava o documento (mestre + itens + subitens) numa transação do banco: tudo ou nada.
import { runInTransaction } from './db'
${models.map(m => `import { create${m.name} as create_${fileOf(m)}, update${m.name} as update_${fileOf(m)} } from './${fileOf(m)}'`).join('\n')}

type Op = { ref: string; kind: 'create' | 'update'; table: string; id?: any; data?: Record<string, any> }

// cada ação é a mesma que o formulário usaria (conversões, acesso e automações incluídos); só mudam as chamadas, que passam a ser uma transação
const TABLES: Record<string, { create: (d: any) => Promise<any>; update: (id: any, d: any) => Promise<any>; pk: string }> = {
${models.map(m => `  ${JSON.stringify(m.dbTable.split('.').pop()!.toLowerCase())}: { create: create_${fileOf(m)}, update: update_${fileOf(m)}, pk: ${JSON.stringify(pkOf(m))} },`).join('\n')}
${models.filter(m => m.name.toLowerCase() !== m.dbTable.split('.').pop()!.toLowerCase()).map(m => `  ${JSON.stringify(m.name.toLowerCase())}: { create: create_${fileOf(m)}, update: update_${fileOf(m)}, pk: ${JSON.stringify(pkOf(m))} },`).join('\n')}
}

const REF = /^__mbref__\\d+$/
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
    let heldMessage = ''
    let savedCount = 0
    const ids = await runInTransaction(async () => {
      const ids: Record<string, any> = {}
      const held = new Set<string>()
      for (const op of ops) {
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
        const res: any = op.kind === 'create' ? await t.create(data) : await t.update(targetId, data)
        // "Antes de..." que bloqueia volta como resultado (o Next esconde a mensagem de um erro lançado): aqui vira erro e desfaz tudo
        if (res && res.__bpmError) throw new Error(String(res.__bpmError))
        if (res && res['__bpm' + 'Held']) { held.add(op.ref); heldMessage = heldText(res); continue }
        savedCount++
        if (op.kind === 'create') {
          const id = res?.[t.pk] ?? res?.id ?? res?.ID
          // sem chave devolvida só falha se um item depender dela (resolve() acusa a referência inválida)
          if (id !== undefined && id !== null && id !== '') ids[op.ref] = id
        }
      }
      return ids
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
  const types: Record<string, Record<string, string>> = {}
  for (const m of ast.models) {
    if (!m.dbTable) continue
    const cols: Record<string, string> = {}
    for (const f of m.fields) if (!f.dbColumn.includes('.')) cols[f.dbColumn] = (f.dataType || '').toLowerCase().replace(/(.*)/, '').trim()
    types[m.dbTable.split('.').pop()!.toLowerCase()] = cols
    types[m.name.toLowerCase()] = cols
  }
  return `'use server'
// ARQUIVO GERADO pelo MetaBuilder — grava o documento (mestre + itens + subitens) numa transação do backend: tudo ou nada.
import { apiPost } from '@/lib/api-client'

const TYPES: Record<string, Record<string, string>> = ${JSON.stringify(types)}
const INTEGER_TYPES = new Set(['integer', 'int', 'int4', 'int8', 'bigint', 'smallint'])
const NUMERIC_TYPES = new Set([...INTEGER_TYPES, 'number', 'numeric', 'decimal', 'float', 'real', 'double', 'double precision'])
const REF = /^__mbref__\d+$/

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
        const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t)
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
    const body = ops.map((o: any) => ({ ref: o.ref, kind: o.kind, table: o.table, id: o.id, data: normalize(o.table, o.data) }))
    const res: any = await apiPost('/api/documents', { ops: body })
    return { ok: true, ids: res?.ids || {}, ...(res?.held ? { held: String(res.held), saved: Number(res.saved ?? 0) } : {}) }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Erro ao salvar o documento.' }
  }
}
`
}
