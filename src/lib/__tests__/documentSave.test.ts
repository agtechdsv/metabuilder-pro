import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

/**
 * Gravação de documento em UMA transação (H1 do plano de evolução). Banco de mentira: confere o SQL de cada dialeto, a FK do filho com a
 * chave GERADA do pai, o desfazer de tudo na primeira falha, a política do usuário final e a repetição sem a coluna recusada.
 */
const req = createRequire(import.meta.url)
const doc = req('../../../cli/documentSave.js') as any
const { validateOps, executeDocument, badColumnOf } = doc

type Call = { kind: string; sql?: string; params?: any[] }

/** Transação falsa. `exec(sql, params, n)` devolve o resultado de cada comando (ou lança). */
function fakeTx(exec: (sql: string, params: any[], n: number) => any, reads: (sql: string) => any[] = () => []) {
  const calls: Call[] = []
  let n = 0
  return {
    calls,
    async begin() { calls.push({ kind: 'begin' }) },
    async commit() { calls.push({ kind: 'commit' }) },
    async rollback() { calls.push({ kind: 'rollback' }) },
    async savepoint(name: string) { calls.push({ kind: 'savepoint', sql: name }) },
    async rollbackTo(name: string) { calls.push({ kind: 'rollbackTo', sql: name }) },
    async execute(sql: string, params: any[]) { calls.push({ kind: 'exec', sql, params }); return exec(sql, params, ++n) },
    async executeRows(sql: string, params: any[]) { calls.push({ kind: 'exec', sql, params }); return exec(sql, params, ++n).rows || [] },
    async readRows(sql: string) { calls.push({ kind: 'read', sql }); return reads(sql) },
  }
}
const kinds = (tx: any): string[] => tx.calls.map((c: Call) => c.kind)
const execs = (tx: any): Call[] => tx.calls.filter((c: Call) => c.kind === 'exec')

const pedido = (extra: any = {}) => ({ ref: 'm0', action: 'insert', table: 'pedidos', pk: 'id', data: { cliente_id: 'c1', status: 'Pendente' }, ...extra })
const item = (ref: string, extra: any = {}) => ({ ref, action: 'insert', table: 'itens_pedido', pk: 'id', data: { produto_id: 'p1', quantidade: 2 }, fk: { column: 'pedido_id', parentRef: 'm0' }, ...extra })

describe('validateOps', () => {
  it('aceita mestre + itens e limpa objetos aninhados', () => {
    const r = validateOps([pedido({ data: { a: 1, b: { x: 1 } } }), item('d1')])
    expect(r.ok).toBe(true)
    expect(r.ops[0].data).toEqual({ a: 1 })
    expect(r.ops[1].fk).toEqual({ column: 'pedido_id', parentRef: 'm0' })
  })
  it('recusa documento vazio, grande demais, ref repetido, tabela/coluna inválida e ação desconhecida', () => {
    expect(validateOps([]).ok).toBe(false)
    expect(validateOps(Array.from({ length: 501 }, (_, i) => pedido({ ref: 'r' + i }))).ok).toBe(false)
    expect(validateOps([pedido(), pedido()]).ok).toBe(false)
    expect(validateOps([pedido({ table: 'pedidos; drop' })]).ok).toBe(false)
    expect(validateOps([pedido({ data: { 'a"b': 1 } })]).ok).toBe(false)
    expect(validateOps([pedido({ action: 'truncate' })]).ok).toBe(false)
  })
  it('o pai da FK precisa ser um insert que vem ANTES', () => {
    expect(validateOps([item('d1'), pedido()]).ok).toBe(false) // pai depois do filho
    expect(validateOps([{ ref: 'u0', action: 'update', table: 'pedidos', data: { a: 1 }, idColumn: 'id', idValue: 1 }, item('d1', { fk: { column: 'pedido_id', parentRef: 'u0' } })]).ok).toBe(false)
  })
  it('update e delete exigem o identificador do registro', () => {
    expect(validateOps([{ ref: 'u', action: 'update', table: 't', data: { a: 1 }, idColumn: 'id' }]).ok).toBe(false)
    expect(validateOps([{ ref: 'd', action: 'delete', table: 't', idColumn: 'id', idValue: 5 }]).ok).toBe(true)
  })
})

describe('executeDocument: PostgreSQL', () => {
  it('grava o pedido e os itens na mesma transação, com a FK vinda da chave gerada do pai', async () => {
    const tx = fakeTx((sql) => (/INTO "pedidos"/.test(sql) ? { rows: [{ id: 'P-77', status: 'Pendente' }] } : { rows: [{ id: 'I-1' }] }))
    const { ops } = validateOps([pedido(), item('d1'), item('d2', { data: { produto_id: 'p2', quantidade: 5 } })])
    const out = await executeDocument({ ops, tx, dbType: 'postgres' })
    expect(kinds(tx)[0]).toBe('begin')
    expect(kinds(tx).at(-1)).toBe('commit')
    expect(kinds(tx)).not.toContain('rollback')
    const ex = execs(tx)
    expect(ex[0].sql).toBe('INSERT INTO "pedidos" ("cliente_id", "status") VALUES ($1, $2) RETURNING *')
    expect(ex[1].sql).toBe('INSERT INTO "itens_pedido" ("produto_id", "quantidade", "pedido_id") VALUES ($1, $2, $3) RETURNING *')
    expect(ex[1].params).toEqual(['p1', 2, 'P-77']) // FK = chave gerada do pai
    expect(ex[2].params).toEqual(['p2', 5, 'P-77'])
    expect(out.results.map((r: any) => r.ref)).toEqual(['m0', 'd1', 'd2'])
  })

  it('se um item falha, DESFAZ tudo (nada de pedido gravado sem itens) e relança o erro', async () => {
    const tx = fakeTx((_sql, _p, n) => {
      if (n === 3) throw Object.assign(new Error('insert or update on table "itens_pedido" violates foreign key constraint'), { code: '23503' })
      return { rows: [{ id: 'P-1' }] }
    })
    const { ops } = validateOps([pedido(), item('d1'), item('d2')])
    await expect(executeDocument({ ops, tx, dbType: 'postgres' })).rejects.toMatchObject({ message: expect.stringContaining('Nada foi salvo'), raw: expect.stringMatching(/foreign key/) })
    expect(kinds(tx)).toContain('rollback')
    expect(kinds(tx)).not.toContain('commit')
  })

  it('pai sem chave gerada: não grava o filho e desfaz', async () => {
    const tx = fakeTx(() => ({ rows: [{ status: 'x' }] })) // sem id
    const { ops } = validateOps([pedido(), item('d1')])
    await expect(executeDocument({ ops, tx, dbType: 'postgres' })).rejects.toThrow(/ID gerado/)
    expect(kinds(tx)).toContain('rollback')
  })

  it('coluna recusada pelo banco (não existe): repete SEM ela, dentro de um SAVEPOINT (a transação não aborta)', async () => {
    const tx = fakeTx((_sql, _params, n) => {
      if (n === 1) throw Object.assign(new Error('column "fantasma" of relation "pedidos" does not exist'), { code: '42703' })
      return { rows: [{ id: 'P-1' }] }
    })
    const { ops } = validateOps([pedido({ data: { status: 'Pendente', fantasma: 'x' } })])
    await executeDocument({ ops, tx, dbType: 'postgres' })
    expect(kinds(tx).filter((k) => k === 'rollbackTo')).toHaveLength(1)
    expect(execs(tx)[1].sql).toBe('INSERT INTO "pedidos" ("status") VALUES ($1) RETURNING *')
    expect(kinds(tx).at(-1)).toBe('commit')
  })

  it('update de registro que não existe mais: erro claro e desfaz', async () => {
    const tx = fakeTx(() => ({ rows: [] }))
    const { ops } = validateOps([{ ref: 'm0', action: 'update', table: 'pedidos', data: { status: 'x' }, idColumn: 'id', idValue: 9 }])
    await expect(executeDocument({ ops, tx, dbType: 'postgres' })).rejects.toThrow(/não encontrado/)
    expect(kinds(tx)).toContain('rollback')
  })

  it('update + insert de item novo + delete na mesma transação; o delete lê a linha antes', async () => {
    const tx = fakeTx(
      (sql) => (/^DELETE/.test(sql) ? { rowCount: 1 } : /^UPDATE/.test(sql) ? { rows: [{ id: 5, status: 'Aprovado' }] } : { rows: [{ id: 'I-9' }] }),
      () => [{ id: 'I-3', quantidade: 1 }],
    )
    const { ops } = validateOps([
      { ref: 'm0', action: 'update', table: 'pedidos', data: { status: 'Aprovado' }, idColumn: 'id', idValue: 5 },
      { ref: 'd1', action: 'insert', table: 'itens_pedido', pk: 'id', data: { produto_id: 'p9' } },
      { ref: 'd2', action: 'delete', table: 'itens_pedido', idColumn: 'id', idValue: 'I-3' },
    ])
    const out = await executeDocument({ ops, tx, dbType: 'postgres' })
    expect(execs(tx)[0].sql).toBe('UPDATE "pedidos" SET "status" = $1 WHERE "id" = $2 RETURNING *')
    expect(execs(tx)[2].sql).toBe('DELETE FROM "itens_pedido" WHERE "id" = $1')
    expect(out.results[2].oldRow).toEqual({ id: 'I-3', quantidade: 1 })
    expect(kinds(tx).at(-1)).toBe('commit')
  })

  it('pede o registro anterior ao motor de automação só quando ele precisa (wantOldRow)', async () => {
    const { ops } = validateOps([{ ref: 'm0', action: 'update', table: 'pedidos', data: { status: 'Aprovado' }, idColumn: 'id', idValue: 5 }])
    const tx = fakeTx(() => ({ rows: [{ id: 5, status: 'Aprovado' }] }), () => [{ id: 5, status: 'Entregue' }])
    const withOld = await executeDocument({ ops, tx, dbType: 'postgres', wantOldRow: async (t: string) => t === 'pedidos' })
    expect(withOld.results[0].oldRow).toEqual({ id: 5, status: 'Entregue' })
    const tx2 = fakeTx(() => ({ rows: [{ id: 5 }] }), () => { throw new Error('não devia ler') })
    const noOld = await executeDocument({ ops, tx: tx2, dbType: 'postgres', wantOldRow: async () => false })
    expect(noOld.results[0].oldRow).toBeNull()
  })
})

describe('executeDocument: Oracle', () => {
  const oracledb = { STRING: 2001, BIND_OUT: 3003 }

  it('tabela e colunas em MAIÚSCULAS, datas com TO_TIMESTAMP, ROWID para reler a linha e FK do filho em maiúsculas', async () => {
    const tx = fakeTx((sql) => {
      if (/^INSERT INTO "PEDIDOS"/.test(sql)) return { outBinds: [['AAAROWID']] }
      if (/^INSERT INTO "ITENS_PEDIDO"/.test(sql)) return { outBinds: [['AAAROWID2']] }
      if (/FROM "PEDIDOS" WHERE ROWID/.test(sql)) return { rows: [{ ID: 'P-1', STATUS: 'Pendente' }] }
      return { rows: [{ ID: 'I-1' }] }
    })
    const { ops } = validateOps([pedido({ pk: 'ID', data: { cliente_id: 'c1', data_pedido: '2026-11-30' } }), item('d1', { pk: 'ID' })])
    const out = await executeDocument({ ops, tx, dbType: 'oracle', oracledb })
    const ex = execs(tx)
    expect(ex[0].sql).toBe(`INSERT INTO "PEDIDOS" ("CLIENTE_ID", "DATA_PEDIDO") VALUES (:1, TO_TIMESTAMP(:2, 'YYYY-MM-DD HH24:MI:SS')) RETURNING ROWID INTO :3`)
    expect(ex[0].params!.slice(0, 2)).toEqual(['c1', '2026-11-30'])
    expect(ex[1].sql).toMatch(/FROM "PEDIDOS" WHERE ROWID = :1/)
    expect(ex[2].sql).toBe('INSERT INTO "ITENS_PEDIDO" ("PRODUTO_ID", "QUANTIDADE", "PEDIDO_ID") VALUES (:1, :2, :3) RETURNING ROWID INTO :4')
    expect(ex[2].params!.slice(0, 3)).toEqual(['p1', 2, 'P-1'])
    expect(out.results[0].row).toEqual({ ID: 'P-1', STATUS: 'Pendente' })
    expect(kinds(tx).at(-1)).toBe('commit')
  })

  it('ORA-00904 (coluna inválida) repete sem a coluna', async () => {
    let first = true
    const tx = fakeTx((sql) => {
      if (/^INSERT/.test(sql) && first) { first = false; throw new Error('ORA-00904: "FANTASMA": invalid identifier') }
      if (/^INSERT/.test(sql)) return { outBinds: [['R']] }
      return { rows: [{ ID: 'P-1' }] }
    })
    const { ops } = validateOps([pedido({ data: { status: 'x', fantasma: 'y' } })])
    await executeDocument({ ops, tx, dbType: 'oracle', oracledb })
    const inserts = execs(tx).filter((c) => /^INSERT/.test(c.sql || ''))
    expect(inserts[1].sql).toBe('INSERT INTO "PEDIDOS" ("STATUS") VALUES (:1) RETURNING ROWID INTO :2')
  })

  it('update: 0 linhas atingidas desfaz tudo', async () => {
    const tx = fakeTx(() => ({ rowsAffected: 0 }))
    const { ops } = validateOps([{ ref: 'm0', action: 'update', table: 'pedidos', data: { status: 'x' }, idColumn: 'id', idValue: 'P-9' }])
    await expect(executeDocument({ ops, tx, dbType: 'oracle', oracledb })).rejects.toThrow(/não encontrado/)
    expect(kinds(tx)).toContain('rollback')
  })
})

describe('executeDocument: usuário final (política de acesso)', () => {
  it('cada operação passa pelo enforceWrite; a primeira recusa desfaz o documento inteiro', async () => {
    const seen: any[] = []
    const enforceWrite = async (a: any) => {
      seen.push({ action: a.action, table: a.table })
      if (a.table === 'itens_pedido') throw Object.assign(new Error('Você não pode criar itens.'), { name: 'PolicyError' })
      return { ...a.data, criado_por: 'u1' } // auditoria do servidor
    }
    const tx = fakeTx(() => ({ rows: [{ id: 'P-1' }] }))
    const { ops } = validateOps([pedido(), item('d1')])
    await expect(executeDocument({ ops, tx, dbType: 'postgres', access: { policies: [] }, enforceWrite })).rejects.toThrow(/não pode criar itens/)
    expect(seen).toEqual([{ action: 'insert', table: 'pedidos' }, { action: 'insert', table: 'itens_pedido' }])
    expect(kinds(tx)).toContain('rollback')
    expect(execs(tx)[0].sql).toContain('"criado_por"') // o valor de auditoria do servidor entrou no INSERT do pedido
  })

  it('a FK do filho já está preenchida quando a política confere o filho (a regra por linha enxerga o vínculo)', async () => {
    let childData: any
    const enforceWrite = async (a: any) => { if (a.table === 'itens_pedido') childData = a.data; return a.data }
    const tx = fakeTx(() => ({ rows: [{ id: 'P-5' }] }))
    const { ops } = validateOps([pedido(), item('d1')])
    await executeDocument({ ops, tx, dbType: 'postgres', access: { policies: [] }, enforceWrite })
    expect(childData.pedido_id).toBe('P-5')
  })
})

describe('badColumnOf', () => {
  it('reconhece coluna inexistente e GENERATED nos dois bancos', () => {
    expect(badColumnOf({ message: 'ORA-00904: "X": invalid identifier' }, { x: 1 })).toBe('x')
    expect(badColumnOf({ message: 'column "y" of relation "t" does not exist', code: '42703' }, { y: 1 })).toBe('y')
    expect(badColumnOf({ message: 'cannot insert a non-DEFAULT value into column "id"' }, { id: 1 })).toBe('id')
    expect(badColumnOf({ message: 'deadlock detected' }, { a: 1 })).toBeNull()
  })
})
