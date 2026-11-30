import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

/**
 * Condição com a regra "Usar o valor anterior (do banco)": o caso do roteiro Oracle (30/11/2026). O fluxo "Antes de salvar (edição)" com
 * `STATUS == Entregue` olhava o valor NOVO e deixava trocar o status de um pedido entregue para Pendente. Com a regra marcada, olha o
 * registro como estava antes da edição.
 */
const req = createRequire(import.meta.url)
const { BpmCore } = req('../../../../cli/bpmCore.js') as { BpmCore: new (ports: any) => any }

function makeCore(flowData: any, dialect: 'postgres' | 'oracle' = 'postgres') {
  const core = new BpmCore({
    db: { dialect, async query() { return [] } },
    models: { tableOf: async (id: string) => ({ m_ped: 'pedidos' } as any)[id] || null, isKnownTable: async (n: string) => n === 'pedidos' },
    http: { async request() { return { status: 200 } } },
    mail: { async send() {} },
    runs: { async report() {} },
    verbose: false,
  })
  core.setWorkflows([{ id: 'f1', name: 'Pedido entregue não edita', flow_data: flowData } as any])
  return core
}

/** Gatilho Antes de editar → condição (STATUS == Entregue) → bloqueio. */
const flow = (rule: Record<string, any>, triggerTypes = ['BEFORE_UPDATE']) => ({
  nodes: [
    { id: 't', type: 'trigger', data: { triggerType: triggerTypes, triggerModelId: 'm_ped' } },
    { id: 'c', type: 'condition', data: { conditionGroups: [{ logic: 'AND', rules: [{ modelId: 'm_ped', field: 'status', operator: '==', value: 'Entregue', ...rule }] }] } },
    { id: 'r', type: 'response', data: { responseAllowAction: false, responseMessage: 'Pedido entregue não pode ser editado' } },
  ],
  edges: [{ source: 't', target: 'c' }, { source: 'c', target: 'r', sourceHandle: 'true' }],
})

describe('condição com "valor anterior"', () => {
  it('sem a regra, olha o valor NOVO: trocar Entregue por Pendente passa (o comportamento antigo)', async () => {
    const core = makeCore(flow({}))
    const r = await core.processSyncEvent('pedidos', 'BEFORE_UPDATE', { id: 1, status: 'Pendente' }, { id: 1, status: 'Entregue' })
    expect(r.success).toBe(true)
  })

  it('com a regra, bloqueia a troca de um pedido que JÁ está Entregue no banco', async () => {
    const core = makeCore(flow({ useOld: true }))
    const r = await core.processSyncEvent('pedidos', 'BEFORE_UPDATE', { id: 1, status: 'Pendente' }, { id: 1, status: 'Entregue' })
    expect(r.success).toBe(false)
    expect(r.error).toBe('Pedido entregue não pode ser editado')
  })

  it('com a regra, ENVIAR → ENTREGUE passa (o pedido ainda não estava entregue)', async () => {
    const core = makeCore(flow({ useOld: true }))
    const r = await core.processSyncEvent('pedidos', 'BEFORE_UPDATE', { id: 1, status: 'Entregue' }, { id: 1, status: 'Enviado' })
    expect(r.success).toBe(true)
  })

  it('editar outro campo de um pedido entregue continua bloqueado', async () => {
    const core = makeCore(flow({ useOld: true }))
    const r = await core.processSyncEvent('pedidos', 'BEFORE_UPDATE', { id: 1, status: 'Entregue', funcionario_id: 'f2' }, { id: 1, status: 'Entregue', funcionario_id: 'f1' })
    expect(r.success).toBe(false)
  })

  it('registro novo (sem anterior): o campo vale vazio e nada é bloqueado', async () => {
    const core = makeCore(flow({ useOld: true }, ['BEFORE_INSERT']))
    const r = await core.processSyncEvent('pedidos', 'BEFORE_INSERT', { status: 'Entregue' }, null)
    expect(r.success).toBe(true)
  })

  it('não vaza para a próxima execução (cada evento tem o seu registro anterior)', async () => {
    const core = makeCore(flow({ useOld: true }))
    const a = await core.processSyncEvent('pedidos', 'BEFORE_UPDATE', { id: 1, status: 'x' }, { id: 1, status: 'Entregue' })
    const b = await core.processSyncEvent('pedidos', 'BEFORE_UPDATE', { id: 2, status: 'x' }, { id: 2, status: 'Pendente' })
    expect([a.success, b.success]).toEqual([false, true])
  })

  it('no Oracle o registro anterior vem com chaves em MAIÚSCULAS e a regra funciona do mesmo jeito', async () => {
    const core = makeCore(flow({ useOld: true }), 'oracle')
    const r = await core.processSyncEvent('pedidos', 'BEFORE_UPDATE', { id: 1, status: 'Pendente' }, { ID: 1, STATUS: 'Entregue' })
    expect(r.success).toBe(false)
  })
})

describe('needsOldRow: o Agente só lê o registro anterior quando algum fluxo precisa', () => {
  it('fluxo com regra "valor anterior" num gatilho de edição da tabela: precisa', async () => {
    expect(await makeCore(flow({ useOld: true })).needsOldRow('pedidos')).toBe(true)
  })
  it('sem a regra (e sem gatilho restrito a campo): não precisa', async () => {
    expect(await makeCore(flow({})).needsOldRow('pedidos')).toBe(false)
  })
  it('regra "valor anterior" mas o gatilho é só de criação: não precisa', async () => {
    expect(await makeCore(flow({ useOld: true }, ['BEFORE_INSERT'])).needsOldRow('pedidos')).toBe(false)
  })
  it('outra tabela: não precisa', async () => {
    expect(await makeCore(flow({ useOld: true })).needsOldRow('clientes')).toBe(false)
  })
})
