import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

/**
 * E-mail por "Tabela dinâmica" com mais de uma origem (pedido do dono, 30/11/2026): cada origem busca os seus registros e cada
 * registro recebe a SUA mensagem (variáveis da linha daquela origem); o mesmo endereço em duas origens recebe uma só;
 * origem sem registro ou sem filtro não impede as outras.
 */
const req = createRequire(import.meta.url)
const { BpmCore } = req('../../../../cli/bpmCore.js') as { BpmCore: new (ports: any) => any }

const TABLES: Record<string, string> = { m_ped: 'pedidos', m_cli: 'clientes', m_fun: 'funcionarios' }

function makeCore(rowsByTable: Record<string, any[]>, nodeData: any) {
  const mails: any[] = []
  const queries: string[] = []
  const core = new BpmCore({
    db: {
      dialect: 'postgres',
      async query(sql: string) {
        queries.push(sql)
        const t = Object.keys(rowsByTable).find((n) => sql.includes(`FROM "${n}"`))
        return t ? rowsByTable[t] : []
      },
    },
    models: { tableOf: async (id: string) => TABLES[id] || null, isKnownTable: async (n: string) => Object.values(TABLES).includes(n) },
    http: { async request() { return { status: 200 } } },
    mail: { async send(m: any) { mails.push(m) } },
    runs: { async report() {} },
    verbose: false,
  })
  core.setWorkflows([{
    id: 'f1', name: 'email',
    flow_data: {
      nodes: [
        { id: 't', type: 'trigger', data: { triggerType: ['manual'], triggerModelId: 'm_ped' } },
        { id: 'a', type: 'action', data: { actionType: 'email', emailRecipientType: 'table', actionSubject: 'Pedido {{pedidos.id}}', actionBody: 'Olá {{clientes.nome}}{{funcionarios.nome}}', ...nodeData } },
      ],
      edges: [{ source: 't', target: 'a' }],
    },
  } as any])
  return { core, mails, queries }
}

const filt = [{ field: 'id', operator: '==', value: '{{pedidos.id}}' }]
const primary = { actionModelId: 'm_cli', actionEmailField: 'email', actionFilters: filt }
const extra = { modelId: 'm_fun', emailField: 'email', filters: filt }
const run = (core: any) => core.processCustomAction(['f1'], 'pedidos', { id: 5 })

describe('e-mail: várias origens de destinatários', () => {
  it('cada origem manda a sua mensagem, com as variáveis da linha daquela origem', async () => {
    const { core, mails } = makeCore({ clientes: [{ id: 1, nome: 'Ana', email: 'ana@c.com' }], funcionarios: [{ id: 5, nome: 'Bruno', email: 'bruno@f.com' }] }, { ...primary, emailExtraSources: [extra] })
    await run(core)
    expect(mails.map((m) => m.to).sort()).toEqual(['ana@c.com', 'bruno@f.com'])
    expect(mails.find((m) => m.to === 'ana@c.com').body).toContain('Olá Ana')
    expect(mails.find((m) => m.to === 'bruno@f.com').body).toContain('Olá Bruno')
    expect(mails.every((m) => !String(m.to).includes(','))).toBe(true) // ninguém vê o endereço do outro
  })

  it('o mesmo endereço em duas origens recebe uma só mensagem', async () => {
    const { core, mails } = makeCore({ clientes: [{ nome: 'Ana', email: 'Mesmo@x.com' }], funcionarios: [{ nome: 'Bruno', email: 'mesmo@x.com' }] }, { ...primary, emailExtraSources: [extra] })
    await run(core)
    expect(mails).toHaveLength(1)
  })

  it('origem principal sem registro não impede as extras', async () => {
    const { core, mails } = makeCore({ clientes: [], funcionarios: [{ nome: 'Bruno', email: 'bruno@f.com' }] }, { ...primary, emailExtraSources: [extra] })
    await run(core)
    expect(mails.map((m) => m.to)).toEqual(['bruno@f.com'])
  })

  it('origem extra sem filtro é ignorada (nunca manda a TODOS os registros) e as outras seguem', async () => {
    const { core, mails, queries } = makeCore({ clientes: [{ nome: 'Ana', email: 'ana@c.com' }], funcionarios: [{ nome: 'Bruno', email: 'bruno@f.com' }] }, { ...primary, emailExtraSources: [{ ...extra, filters: [] }] })
    await run(core)
    expect(mails.map((m) => m.to)).toEqual(['ana@c.com'])
    expect(queries.some((q) => q.includes('FROM "funcionarios"'))).toBe(false)
  })

  it('origem extra incompleta (sem campo de e-mail) é ignorada', async () => {
    const { core, mails } = makeCore({ clientes: [{ nome: 'Ana', email: 'ana@c.com' }], funcionarios: [{ nome: 'Bruno', email: 'bruno@f.com' }] }, { ...primary, emailExtraSources: [{ ...extra, emailField: '' }, { modelId: '', emailField: 'email', filters: filt }] })
    await run(core)
    expect(mails.map((m) => m.to)).toEqual(['ana@c.com'])
  })

  it('várias linhas na mesma origem: uma mensagem para cada', async () => {
    const { core, mails } = makeCore({ clientes: [{ nome: 'Ana', email: 'a@c.com' }, { nome: 'Davi', email: 'd@c.com' }], funcionarios: [{ nome: 'Bruno', email: 'b@f.com' }] }, { ...primary, emailExtraSources: [extra] })
    await run(core)
    expect(mails.map((m) => m.to).sort()).toEqual(['a@c.com', 'b@f.com', 'd@c.com'])
  })

  it('sem origens extras o comportamento é o de sempre (inclusive endereço repetido na mesma origem)', async () => {
    const { core, mails } = makeCore({ clientes: [{ nome: 'Ana', email: 'x@c.com' }, { nome: 'Davi', email: 'x@c.com' }] }, primary)
    await run(core)
    expect(mails).toHaveLength(2)
  })

  it('extras só valem no modo "Tabela dinâmica": com destinatário personalizado são ignoradas', async () => {
    const { core, mails, queries } = makeCore({ funcionarios: [{ nome: 'Bruno', email: 'bruno@f.com' }] }, { emailRecipientType: 'custom', customEmailField: 'fixo@x.com', emailExtraSources: [extra] })
    await run(core)
    expect(mails.map((m) => m.to)).toEqual(['fixo@x.com'])
    expect(queries.some((q) => q.includes('FROM "funcionarios"'))).toBe(false)
  })
})
