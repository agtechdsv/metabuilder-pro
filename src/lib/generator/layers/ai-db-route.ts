import type { AppAST } from '../ast'

/**
 * Rota /api/ai-db do app exportado: ponte entre as telas feitas por IA e o banco relacional local (app Node, PostgreSQL ou Oracle).
 *
 *   - só tabelas do projeto (nunca a de login, as da gestão de acesso nem as internas mb_*);
 *   - sessão relida (usuário desativado não entra) e o nível da tela vale (lib/table-guard: leitura e gravação);
 *   - colunas conhecidas do modelo (o que a tela pedir e a tabela não tiver é descartado; nada de information_schema);
 *   - operadores de uma lista fixa; UPDATE e DELETE exigem filtro;
 *   - as permissões da tabela e as regras de acesso por linha valem (app/actions/access), como nas ações;
 *   - SQL do PostgreSQL ou do Oracle, conforme o banco do app.
 * O código gerado evita crases e ${} para não precisar de escapes.
 */
const last = (t: string) => String(t || '').split('.').pop()!.toLowerCase()

export function aiDbAllowedTables(ast: AppAST): string[] {
  const authTable = last(ast.authConfig?.tableName || '')
  const aa = ast.accessAdmin
  const blocked = new Set<string>([authTable])
  if (aa) {
    blocked.add(last(aa.usersTable)); blocked.add(last(aa.groups.table)); blocked.add(last(aa.perms.table))
    if (aa.link.kind === 'table') blocked.add(last(aa.link.table))
  }
  return ast.models
    .map(m => last(m.dbTable || m.name))
    .filter(t => t && !blocked.has(t) && !t.startsWith('mb_'))
    .filter((t, i, all) => all.indexOf(t) === i)
}

/** Tabela (minúscula) → { nome real no banco, colunas: minúscula → nome real }. */
function tableColumns(ast: AppAST, allowed: string[]): Record<string, { name: string; cols: Record<string, string> }> {
  const out: Record<string, { name: string; cols: Record<string, string> }> = {}
  for (const m of ast.models) {
    const t = last(m.dbTable || m.name)
    if (!allowed.includes(t) || out[t]) continue
    const cols: Record<string, string> = {}
    for (const f of m.fields) if (!f.dbColumn.includes('.')) cols[f.dbColumn.toLowerCase()] = f.dbColumn
    out[t] = { name: String(m.dbTable || m.name).split('.').pop() as string, cols }
  }
  return out
}

export function generateAiDbRoute(ast: AppAST): string {
  const allowed = aiDbAllowedTables(ast)
  const oracle = ast.dbStack === 'oracle'
  // com a gestão de acesso, gravar aqui segue a mesma regra das telas (grupo só de leitura não grava)
  const guard = !!ast.accessAdmin

  return `import { NextResponse } from 'next/server'
import { query } from '@/app/actions/db'
import { secureSelect, secureCustom, secureWrite } from '@/app/actions/access'
import { requireActionUser, assertTableRead, assertTableWrite } from '@/lib/table-guard'
${guard ? "import { assertWriteAllowed } from '@/lib/access-guard'\n" : ''}
// Tabelas que esta rota pode tocar: as do projeto; nunca a de login, as de gestão de acesso nem as internas (mb_*)
const ALLOWED_TABLES = new Set<string>(${JSON.stringify(allowed)})
// colunas conhecidas de cada tabela (nome em minúsculas → nome no banco)
const TABLES: Record<string, { name: string; cols: Record<string, string> }> = ${JSON.stringify(tableColumns(ast, allowed))}
const ORACLE = ${oracle}

// Operadores aceitos nos filtros (o que vier fora desta lista é recusado)
const OPS: Record<string, string> = {
  '=': '=', '!=': '<>', '<>': '<>', '>': '>', '>=': '>=', '<': '<', '<=': '<=',
  like: 'LIKE', ilike: 'ILIKE', in: 'IN',
}

const ident = (v: unknown) => String(v ?? '').replace(/[^a-zA-Z0-9_]/g, '')
const rowsOf = (r: any): any[] => r?.rows || (Array.isArray(r) ? r : [])
const runRead = async (q: string) => rowsOf(await query(q))
const q = (name: string) => '"' + name + '"'
const ph = (params: any[]) => (ORACLE ? ':' + params.length : '$' + params.length)

function fail(message: string, status = 400) {
  return NextResponse.json({ data: null, error: message }, { status })
}

/** Condição SQL de um filtro validado (IN vira uma lista de parâmetros; ILIKE no Oracle vira UPPER ... LIKE UPPER). */
function cond(f: { col: string; op: string; val: any }, params: any[]): string {
  if (f.op === 'IN') {
    const list = Array.isArray(f.val) ? f.val.slice(0, 1000) : [f.val]
    if (list.length === 0) return '1 = 0'
    return f.col + ' IN (' + list.map((v: any) => { params.push(v); return ph(params) }).join(', ') + ')'
  }
  params.push(f.val)
  if (f.op === 'ILIKE' && ORACLE) return 'UPPER(' + f.col + ') LIKE UPPER(' + ph(params) + ')'
  return f.col + ' ' + f.op + ' ' + ph(params)
}

/** Filtros validados: só colunas da tabela e operadores da lista. null = algum filtro inválido. */
function cleanFilters(filters: any[], cols: Record<string, string>): Array<{ col: string; op: string; val: any }> | null {
  const out: Array<{ col: string; op: string; val: any }> = []
  for (const f of filters || []) {
    const col = cols[ident(f?.col).toLowerCase()]
    if (!col) continue
    const op = OPS[String(f?.op ?? '=').toLowerCase()]
    if (!op) return null
    out.push({ col: q(col), op, val: f.val })
  }
  return out
}

export async function POST(request: Request) {
  try {
    // sessão relida a cada minuto (usuário desativado não passa)
    await requireActionUser()
    const body = await request.json()
    const { table, action, filters = [], orders = [], isSingle, limitCount, mutationPayload } = body

    if (!table) return fail('Table name is required')
    const key = ident(table).toLowerCase()
    if (!ALLOWED_TABLES.has(key) || !TABLES[key]) return fail('Tabela não permitida: ' + ident(table), 403)
    const t = TABLES[key]
    const valid = cleanFilters(filters, t.cols)
    if (!valid) return fail('Operador de filtro não permitido')
    // colunas do corpo que existem na tabela (as outras são descartadas)
    const payloadOf = (raw: any): Record<string, any> => {
      const out: Record<string, any> = {}
      for (const [k, v] of Object.entries(raw || {})) { const c = t.cols[ident(k).toLowerCase()]; if (c) out[c] = v }
      return out
    }

    // ── SELECT ─────────────────────────────────────────────────────────
    if (action === 'select') {
      await assertTableRead(key)
      const params: any[] = []
      let sql = 'SELECT * FROM ' + q(t.name)
      if (valid.length > 0) sql += ' WHERE ' + valid.map(f => cond(f, params)).join(' AND ')
      const ord = (Array.isArray(orders) ? orders : []).map((o: any) => t.cols[ident(o?.col).toLowerCase()] ? q(t.cols[ident(o?.col).toLowerCase()]) + ' ' + (o?.asc ? 'ASC' : 'DESC') : '').filter(Boolean)
      if (ord.length > 0) sql += ' ORDER BY ' + ord.join(', ')
      const lim = isSingle ? 1 : Number(limitCount)
      if (Number.isInteger(lim) && lim > 0) sql += ORACLE ? ' FETCH FIRST ' + Math.min(lim, 100000) + ' ROWS ONLY' : ' LIMIT ' + Math.min(lim, 100000)
      const rows = rowsOf(await query(await secureSelect(sql), params))
      return NextResponse.json({ data: isSingle ? (rows[0] || null) : rows, error: null })
    }

    // ── INSERT ─────────────────────────────────────────────────────────
    if (action === 'insert') {
      await assertTableWrite(key)
${guard ? '      await assertWriteAllowed(t.name)\n' : ''}      const payload = payloadOf(Array.isArray(mutationPayload) ? mutationPayload[0] : mutationPayload)
      if (Object.keys(payload).length === 0) return fail('Nenhum dado válido para inserção')
      // permissão da tabela e valores gravados dentro da regra de acesso
      const checked = (await secureWrite({ action: 'insert', table: t.name, data: payload, query: runRead })) || {}
      const cols = Object.keys(checked)
      const params: any[] = []
      const sql = 'INSERT INTO ' + q(t.name) + ' (' + cols.map(q).join(', ') + ') VALUES (' + cols.map(c => { params.push(checked[c]); return ph(params) }).join(', ') + ')' + (ORACLE ? '' : ' RETURNING *')
      const res = rowsOf(await query(sql, params))
      const inserted = ORACLE ? checked : (res[0] || checked)
      return NextResponse.json({ data: isSingle ? inserted : [inserted], error: null })
    }

    // ── UPDATE ─────────────────────────────────────────────────────────
    if (action === 'update') {
      await assertTableWrite(key)
${guard ? '      await assertWriteAllowed(t.name)\n' : ''}      const payload = payloadOf(mutationPayload)
      const keys = Object.keys(payload)
      if (keys.length === 0) return fail('Nenhum campo para atualizar')
      if (valid.length === 0) return fail('Atualização sem filtro não é permitida')
      // permissão da tabela e valores gravados dentro da regra de acesso (a linha atingida é conferida pelo WHERE abaixo)
      await secureWrite({ action: 'update', table: t.name, data: payload, checkRows: false, query: runRead })
      const params: any[] = []
      let sql = 'UPDATE ' + q(t.name) + ' SET ' + keys.map(k => { params.push(payload[k]); return q(k) + ' = ' + ph(params) }).join(', ')
      sql += ' WHERE ' + valid.map(f => cond(f, params)).join(' AND ')
      if (!ORACLE) sql += ' RETURNING *'
      const updated = rowsOf(await query(await secureCustom(sql), params))
      return NextResponse.json({ data: ORACLE ? null : (isSingle ? (updated[0] || null) : updated), error: null })
    }

    // ── DELETE ─────────────────────────────────────────────────────────
    if (action === 'delete') {
      await assertTableWrite(key)
${guard ? '      await assertWriteAllowed(t.name)\n' : ''}      if (valid.length === 0) return fail('Exclusão sem filtro não é permitida')
      const params: any[] = []
      const sql = 'DELETE FROM ' + q(t.name) + ' WHERE ' + valid.map(f => cond(f, params)).join(' AND ')
      await query(await secureCustom(sql), params)
      return NextResponse.json({ data: null, error: null })
    }

    return fail('Ação não suportada: ' + action)
  } catch (err: any) {
    // permissão negada (sessão, tabela fechada, criar/editar/excluir desligado, regra por linha, nível da tela): 403, não erro de banco
    if (err && (err.name === 'PolicyError' || /Sessão expirada|não pode|acesso|interna/i.test(String(err.message || '')))) return fail(err.message || 'Acesso negado', 403)
    console.error('[ai-db] Erro:', err)
    return NextResponse.json({ data: null, error: 'Não foi possível concluir a operação.' }, { status: 500 })
  }
}

`
}

/**
 * Frontend do app Java: a mesma rota, falando com a API REST do backend (o frontend não acessa o banco). Suporta o que a API oferece:
 * ler com filtros de igualdade, ordenação e limite; criar; editar e excluir pela chave (filtro "=" na chave).
 */
export function generateJavaAiDbRoute(ast: AppAST): string {
  const allowed = aiDbAllowedTables(ast)
  const pks: Record<string, string> = {}
  const endpoints: Record<string, string> = {}
  for (const m of ast.models) {
    const t = last(m.dbTable || m.name)
    if (!allowed.includes(t) || endpoints[t]) continue
    endpoints[t] = '/api/' + String(m.dbTable || m.name).split('.').pop()
    pks[t] = (m.fields.find(f => f.isPrimary)?.dbColumn || 'id')
  }
  return `import { NextResponse } from 'next/server'
import { apiGet, apiPost, apiPut, apiDelete } from '@/lib/api-client'
import { requireActionUser, assertTableRead, assertTableWrite } from '@/lib/table-guard'

// Tabelas que as telas de IA alcançam pela API (nunca a de login, as de gestão de acesso nem as internas mb_*)
const ENDPOINTS: Record<string, string> = ${JSON.stringify(endpoints)}
const PKS: Record<string, string> = ${JSON.stringify(pks)}

const ident = (v: unknown) => String(v ?? '').replace(/[^a-zA-Z0-9_]/g, '')
function fail(message: string, status = 400) {
  return NextResponse.json({ data: null, error: message }, { status })
}
const rowsOf = (r: any): any[] => (Array.isArray(r) ? r : (r?.content ?? []))
/** O id do registro: filtro "=" na chave da tabela. */
const idOf = (filters: any[], pk: string) => (filters || []).find((f: any) => ident(f?.col).toLowerCase() === pk.toLowerCase() && (f?.op ?? '=') === '=')?.val

export async function POST(request: Request) {
  try {
    await requireActionUser()
    const { table, action, filters = [], orders = [], isSingle, limitCount, mutationPayload } = await request.json()
    const key = ident(table).toLowerCase()
    const endpoint = ENDPOINTS[key]
    if (!endpoint) return fail('Tabela não permitida: ' + ident(table), 403)
    const pk = PKS[key]

    if (action === 'select') {
      await assertTableRead(key)
      const params: Record<string, any> = {}
      for (const f of filters || []) {
        if ((f?.op ?? '=') !== '=') return fail('No app Java esta tela só filtra por igualdade.')
        params[ident(f.col)] = f.val
      }
      const o = (orders || [])[0]
      if (o) params.sort = ident(o.col) + ',' + (o.asc ? 'asc' : 'desc')
      params.size = isSingle ? 1 : Math.min(Math.max(Number(limitCount) || 200, 1), 200)
      const rows = rowsOf(await apiGet(endpoint, params))
      return NextResponse.json({ data: isSingle ? (rows[0] || null) : rows, error: null })
    }
    if (action === 'insert') {
      await assertTableWrite(key)
      const created = await apiPost(endpoint, Array.isArray(mutationPayload) ? mutationPayload[0] : mutationPayload)
      return NextResponse.json({ data: isSingle ? created : [created], error: null })
    }
    if (action === 'update' || action === 'delete') {
      await assertTableWrite(key)
      const id = idOf(filters, pk)
      if (id === undefined || id === null || id === '') return fail('No app Java esta tela só altera ou exclui pela chave (' + pk + ').')
      if (action === 'update') {
        const updated = await apiPut(endpoint + '/' + encodeURIComponent(String(id)), mutationPayload)
        return NextResponse.json({ data: isSingle ? updated : [updated], error: null })
      }
      await apiDelete(endpoint + '/' + encodeURIComponent(String(id)))
      return NextResponse.json({ data: null, error: null })
    }
    return fail('Ação não suportada: ' + action)
  } catch (err: any) {
    if (/Sessão expirada|não pode|acesso|interna/i.test(String(err?.message || ''))) return fail(err.message, 403)
    console.error('[ai-db] Erro:', err)
    return NextResponse.json({ data: null, error: 'Não foi possível concluir a operação.' }, { status: 500 })
  }
}
`
}
