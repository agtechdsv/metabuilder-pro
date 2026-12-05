import { describe, it, expect } from 'vitest'
import { cascadeDeleteStatements, cascadeSql, cascadeLinksFor } from '../layers/actions'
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
// telas: a de pedidos com "Em cascata" marcado no botão Excluir; a de clientes sem
const del = (cascadeDelete: boolean) => [{ actionType: 'delete', cascadeDelete }]
const ROUTES = [{ modelTable: 'pedidos', buttons: del(true) }, { modelTable: 'clientes', buttons: del(false) }] as any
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

  it('a opção "Em cascata" do botão Excluir decide, como na plataforma: sem ela, recusa; com ela, apaga tudo o que aponta', () => {
    // cliente (sem a opção): os pedidos dele recusam a exclusão; nada é apagado nem se desce por eles
    const cli = cascadeDeleteStatements(clientes, ALL, 3, cascadeLinksFor({ routes: ROUTES } as any, clientes))
    expect(cli).toHaveLength(1)
    expect(cli[0].block).toBe(true)
    expect(cascadeSql(cli[0], '"', '"', '$1')).toBe('SELECT 1 AS em_uso FROM "pedidos" WHERE "cliente_id" = $1')
    // pedido (com a opção): itens e subitens saem, e também o que aponta para o pedido (como a plataforma faz)
    expect(cascadeLinksFor({ routes: ROUTES } as any, pedidos)).toBeUndefined()
    const ped = cascadeDeleteStatements(pedidos, ALL, 3, undefined)
    expect(ped.some(s => s.block)).toBe(false)
    expect(ped.map(s => s.table)).toEqual(expect.arrayContaining(['subitens', 'itens']))
    // tabela sem tela com a opção: recusa
    expect(cascadeLinksFor({ routes: [] } as any, itens)).toEqual(new Set())
  })

  it('a gestão de acesso: o vínculo usuário-grupo e as permissões do grupo sempre saem junto', () => {
    const comp = cascadeLinksFor({ routes: [], accessAdmin: { usersTable: 'public.usuarios', groups: { table: 'grupos' }, link: { kind: 'table', table: 'usuario_grupo', userCol: 'usuario_id', roleCol: 'grupo_id' }, perms: { table: 'permissoes', roleCol: 'grupo_id' } } } as any, model('Usuarios', 'usuarios', [field('id', true)]))
    expect([...comp!].sort()).toEqual(['grupos|permissoes|grupo_id', 'grupos|usuario_grupo|grupo_id', 'usuarios|usuario_grupo|usuario_id'])
  })

  it('app Node (PG e Oracle): sem a opção confere antes e recusa com a mensagem da plataforma; com ela apaga', () => {
    for (const dbStack of ['postgres', 'oracle'] as const) {
      const files = new Map<string, string>()
      generateActions({ models: ALL, routes: ROUTES, dbStack, bpm: undefined } as any, files)
      const cli = [...files].find(([k]) => /clientes/i.test(k) && k.startsWith('app/actions/'))![1]
      expect(cli).toContain('Não é possível excluir este registro pois ele possui relacionamentos ativos com a tabela pedidos.')
      expect(cli).toContain(dbStack === 'oracle' ? 'FETCH FIRST 1 ROWS ONLY' : 'LIMIT 1')
      expect(cli).not.toContain('DELETE FROM "pedidos"')
      const ped = [...files].find(([k]) => /pedidos/i.test(k) && k.startsWith('app/actions/'))![1]
      const d = ped.slice(ped.indexOf('export async function deletePedidos('))
      expect(d).toContain('DELETE FROM "subitens"')
      expect(d).toContain('DELETE FROM "itens"')
      expect(d).not.toContain('relacionamentos ativos')
    }
  })
})
