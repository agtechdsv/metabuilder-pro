import { describe, it, expect } from 'vitest'
import { cascadeDeleteStatements, cascadeSql, compositionLinks } from '../layers/actions'
import { generateActions } from '../layers/actions'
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
// telas: pedido com a aba de itens, e os itens com subitens (composição)
const ROUTES = [{ modelTable: 'pedidos', relationTabs: [{ relatedTable: 'itens', foreignKey: 'pedido_id', composition: true, subDetails: [{ relatedTable: 'subitens', foreignKey: 'item_id' }] }] }] as any
// a aba de pedidos na tela de clientes vem só da chave estrangeira (sem campos no formulário): não é composição
ROUTES.push({ modelTable: 'clientes', relationTabs: [{ relatedTable: 'pedidos', foreignKey: 'cliente_id' }] })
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
    const j = javaCascadeDelete(pedidos, { models: ALL, dbStack: 'postgres', routes: ROUTES } as any)
    expect(j.bodyCode).toContain('DELETE FROM \\"subitens\\" WHERE \\"item_id\\" IN (SELECT \\"id\\" FROM \\"itens\\" WHERE \\"pedido_id\\" = :id)')
    expect(j.bodyCode).toContain('DELETE FROM \\"itens\\" WHERE \\"pedido_id\\" = :id')
    expect(j.bodyCode.indexOf('subitens')).toBeLessThan(j.bodyCode.indexOf('DELETE FROM \\"itens\\"'))
    expect(j.bodyCode.match(/setParameter\("id", id\)/g)).toHaveLength(3)
  })

  it('só os itens da tela são apagados: o resto recusa a exclusão (registro em uso), sem descer por ele', () => {
    const comp = compositionLinks({ routes: ROUTES } as any)
    expect([...comp].sort()).toEqual(['itens|subitens|item_id', 'pedidos|itens|pedido_id'])
    // cliente: os pedidos dele não são itens do cliente; a exclusão é recusada, nada é apagado
    const cli = cascadeDeleteStatements(clientes, ALL, 3, comp)
    expect(cli).toHaveLength(1)
    expect(cli[0].block).toBe(true)
    expect(cascadeSql(cli[0], '"', '"', '$1')).toBe('SELECT 1 AS em_uso FROM "pedidos" WHERE "cliente_id" = $1')
    // pedido: itens e subitens saem; o cliente que aponta para o pedido (ultimo_pedido_id) recusa
    const ped = cascadeDeleteStatements(pedidos, ALL, 3, comp)
    expect(ped.filter(s => s.block).map(s => s.table)).toEqual(['clientes'])
    expect(ped.filter(s => !s.block).map(s => s.table)).toEqual(['subitens', 'itens'])
  })

  it('a gestão de acesso: o vínculo usuário-grupo e as permissões do grupo são itens', () => {
    const comp = compositionLinks({ routes: [], accessAdmin: { usersTable: 'public.usuarios', groups: { table: 'grupos' }, link: { kind: 'table', table: 'usuario_grupo', userCol: 'usuario_id', roleCol: 'grupo_id' }, perms: { table: 'permissoes', roleCol: 'grupo_id' } } } as any)
    expect([...comp].sort()).toEqual(['grupos|permissoes|grupo_id', 'grupos|usuario_grupo|grupo_id', 'usuarios|usuario_grupo|usuario_id'])
  })

  it('app Node (PG e Oracle): confere antes de apagar e recusa com mensagem', () => {
    for (const dbStack of ['postgres', 'oracle'] as const) {
      const files = new Map<string, string>()
      generateActions({ models: ALL, routes: ROUTES, dbStack, bpm: undefined } as any, files)
      const cli = [...files].find(([k]) => /clientes/i.test(k) && k.startsWith('app/actions/'))![1]
      expect(cli).toContain('Não é possível excluir: o registro está em uso em pedidos.')
      expect(cli).toContain(dbStack === 'oracle' ? 'FETCH FIRST 1 ROWS ONLY' : 'LIMIT 1')
      expect(cli).not.toContain('DELETE FROM "pedidos"')
      const ped = [...files].find(([k]) => /pedidos/i.test(k) && k.startsWith('app/actions/'))![1]
      const del = ped.slice(ped.indexOf('export async function deletePedidos('))
      expect(del.indexOf('em uso em clientes')).toBeLessThan(del.indexOf('DELETE FROM "subitens"'))
      expect(del).toContain('DELETE FROM "itens"')
    }
  })
})
