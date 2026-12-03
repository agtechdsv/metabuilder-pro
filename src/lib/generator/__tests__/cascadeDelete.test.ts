import { describe, it, expect } from 'vitest'
import { cascadeDeleteStatements, cascadeSql } from '../layers/actions'
import { javaCascadeDelete } from '../emitter/java-spring-backend'

/** Exclusão em cascata: pedido -> itens -> subitens, as mais fundas primeiro, sem nunca apagar o próprio registro por um caminho de volta. */
const field = (dbColumn: string, isPrimary = false, targetTable?: string) =>
  ({ name: dbColumn, dbColumn, isPrimary, dataType: 'integer', ...(targetTable ? { relation: { targetTable } } : {}) }) as any
const model = (name: string, dbTable: string, fields: any[]) => ({ name, dbTable, fields }) as any

const clientes = model('Clientes', 'clientes', [field('id', true), field('ultimo_pedido_id', false, 'pedidos')])
const pedidos = model('Pedidos', 'pedidos', [field('id', true), field('cliente_id', false, 'clientes')])
const itens = model('Itens', 'itens', [field('id', true), field('pedido_id', false, 'pedidos')])
const subitens = model('Subitens', 'subitens', [field('id', true), field('item_id', false, 'itens')])
const ALL = [clientes, pedidos, itens, subitens]
const pg = (m: any) => cascadeDeleteStatements(m, ALL).map(s => cascadeSql(s, '"', '"', '$1'))

describe('cascata de exclusão recursiva', () => {
  it('pedido: os subitens saem antes dos itens, por subconsulta', () => {
    const sql = pg(pedidos)
    expect(sql).toContain('DELETE FROM "subitens" WHERE "item_id" IN (SELECT "id" FROM "itens" WHERE "pedido_id" = $1)')
    expect(sql).toContain('DELETE FROM "itens" WHERE "pedido_id" = $1')
    expect(sql.indexOf('DELETE FROM "subitens" WHERE "item_id" IN (SELECT "id" FROM "itens" WHERE "pedido_id" = $1)')).toBeLessThan(sql.indexOf('DELETE FROM "itens" WHERE "pedido_id" = $1'))
  })

  it('cliente: desce três níveis (pedidos, itens, subitens) e nunca apaga o próprio cliente por um caminho de volta', () => {
    const sql = pg(clientes)
    expect(sql).toContain('DELETE FROM "subitens" WHERE "item_id" IN (SELECT "id" FROM "itens" WHERE "pedido_id" IN (SELECT "id" FROM "pedidos" WHERE "cliente_id" = $1))')
    expect(sql).toContain('DELETE FROM "itens" WHERE "pedido_id" IN (SELECT "id" FROM "pedidos" WHERE "cliente_id" = $1)')
    expect(sql).toContain('DELETE FROM "pedidos" WHERE "cliente_id" = $1')
    expect(sql.some(s => s.startsWith('DELETE FROM "clientes"'))).toBe(false)
    // a mais funda vem primeiro
    expect(sql[0]).toContain('"subitens"')
    expect(sql[sql.length - 1]).toBe('DELETE FROM "pedidos" WHERE "cliente_id" = $1')
  })

  it('sem tabelas dependentes, nada a limpar; o limite de profundidade vale', () => {
    expect(cascadeDeleteStatements(subitens, ALL)).toEqual([])
    const raso = cascadeDeleteStatements(clientes, ALL, 1).map(s => cascadeSql(s, '"', '"', '$1'))
    expect(raso).toEqual(['DELETE FROM "itens" WHERE "pedido_id" IN (SELECT "id" FROM "pedidos" WHERE "cliente_id" = $1)', 'DELETE FROM "pedidos" WHERE "cliente_id" = $1'])
  })

  it('coluna de auditoria só anula a referência (o registro fica)', () => {
    const logs = model('Logs', 'logs', [field('id', true), field('criado_por', false, 'pedidos')])
    const [s] = cascadeDeleteStatements(pedidos, [pedidos, logs])
    expect(s.audit).toBe(true)
    expect(cascadeSql(s, '"', '"', '$1')).toBe('UPDATE "logs" SET "criado_por" = NULL WHERE "criado_por" = $1')
  })

  it('cada dialeto usa as próprias aspas e o próprio marcador', () => {
    const deep = cascadeDeleteStatements(pedidos, ALL).find(s => s.table === 'subitens')!
    expect(cascadeSql(deep, '[', ']', '@cascade_id')).toBe('DELETE FROM [subitens] WHERE [item_id] IN (SELECT [id] FROM [itens] WHERE [pedido_id] = @cascade_id)')
    expect(cascadeSql(deep, '"', '"', ':id')).toBe('DELETE FROM "subitens" WHERE "item_id" IN (SELECT "id" FROM "itens" WHERE "pedido_id" = :id)')
    expect(cascadeSql(deep, '\\`', '\\`', '?')).toBe('DELETE FROM \\`subitens\\` WHERE \\`item_id\\` IN (SELECT \\`id\\` FROM \\`itens\\` WHERE \\`pedido_id\\` = ?)')
  })

  it('tabela com esquema é citada por partes', () => {
    const t = model('Itens', 'vendas.itens', [field('id', true), field('pedido_id', false, 'pedidos')])
    const [s] = cascadeDeleteStatements(pedidos, [pedidos, t])
    expect(cascadeSql(s, '"', '"', '$1')).toBe('DELETE FROM "vendas"."itens" WHERE "pedido_id" = $1')
  })

  it('Java: o delete do serviço limpa itens e subitens na mesma transação', () => {
    const j = javaCascadeDelete(pedidos, { models: ALL, dbStack: 'postgres' } as any)
    expect(j.bodyCode).toContain('DELETE FROM \\"subitens\\" WHERE \\"item_id\\" IN (SELECT \\"id\\" FROM \\"itens\\" WHERE \\"pedido_id\\" = :id)')
    expect(j.bodyCode).toContain('DELETE FROM \\"itens\\" WHERE \\"pedido_id\\" = :id')
    expect(j.bodyCode.indexOf('subitens')).toBeLessThan(j.bodyCode.indexOf('DELETE FROM \\"itens\\"'))
    expect(j.bodyCode.match(/setParameter\("id", id\)/g)).toHaveLength(3)
  })
})
