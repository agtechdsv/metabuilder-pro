import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

/**
 * Roteiro Oracle (30/11/2026): o fluxo do botão tinha "Permitir e continuar com mensagem" e a mensagem nunca aparecia. O bloco Resposta só
 * era tratado nos fluxos de VALIDAÇÃO ("Antes de..."); nos demais (botão, "Ao criar/editar/excluir", agendado) ele caía no ramo do gatilho
 * e a mensagem se perdia.
 */
const req = createRequire(import.meta.url)
const { BpmCore } = req('../../../../cli/bpmCore.js') as { BpmCore: new (ports: any) => any }

function makeCore(flowData: any) {
  const mails: any[] = []
  const core = new BpmCore({
    db: { dialect: 'postgres', async query() { return [] } },
    models: { tableOf: async (id: string) => ({ m_ped: 'pedidos' } as any)[id] || null, isKnownTable: async (n: string) => n === 'pedidos' },
    http: { async request() { return { status: 200 } } },
    mail: { async send(m: any) { mails.push(m) } },
    runs: { async report() {} },
    verbose: false,
  })
  core.setWorkflows([{ id: 'f1', name: 'button', flow_data: flowData } as any])
  return { core, mails }
}

const trigger = { id: 't', type: 'trigger', data: { triggerType: ['manual'], triggerModelId: 'm_ped' } }
const mailNode = { id: 'a', type: 'action', data: { actionType: 'email', emailRecipientType: 'custom', customEmailField: 'x@y.com', actionSubject: 'S', actionBody: 'B' } }

describe('bloco Resposta em fluxo sem validação (botão)', () => {
  it('"Permitir e continuar" com mensagem: a mensagem vai ao usuário (e usa variáveis do registro)', async () => {
    const { core } = makeCore({
      nodes: [trigger, { id: 'r', type: 'response', data: { responseAllowAction: true, responseMessage: 'Edição do pedido {{pedidos.id}} - Teste' } }],
      edges: [{ source: 't', target: 'r' }],
    })
    const msgs = await core.processCustomAction(['f1'], 'pedidos', { id: 7 })
    expect(msgs).toEqual([{ text: 'Edição do pedido 7 - Teste', type: 'success' }])
  })

  it('segue o fluxo depois da mensagem (o e-mail seguinte sai)', async () => {
    const { core, mails } = makeCore({
      nodes: [trigger, { id: 'r', type: 'response', data: { responseAllowAction: true, responseMessage: 'ok' } }, mailNode],
      edges: [{ source: 't', target: 'r' }, { source: 'r', target: 'a' }],
    })
    const msgs = await core.processCustomAction(['f1'], 'pedidos', { id: 1 })
    expect(msgs.map((m: any) => m.text)).toEqual(['ok'])
    expect(mails).toHaveLength(1)
  })

  it('"Bloquear" mostra a mensagem como aviso e interrompe o fluxo (o e-mail seguinte não sai)', async () => {
    const { core, mails } = makeCore({
      nodes: [trigger, { id: 'r', type: 'response', data: { responseAllowAction: false, responseMessage: 'Não pode' } }, mailNode],
      edges: [{ source: 't', target: 'r' }, { source: 'r', target: 'a' }],
    })
    const msgs = await core.processCustomAction(['f1'], 'pedidos', { id: 1 })
    expect(msgs).toEqual([{ text: 'Não pode', type: 'warning' }])
    expect(mails).toHaveLength(0)
  })

  it('mensagem vazia: não gera aviso', async () => {
    const { core } = makeCore({
      nodes: [trigger, { id: 'r', type: 'response', data: { responseAllowAction: true, responseMessage: '' } }],
      edges: [{ source: 't', target: 'r' }],
    })
    expect(await core.processCustomAction(['f1'], 'pedidos', { id: 1 })).toEqual([])
  })

  it('a validação síncrona (Antes de salvar) continua bloqueando como antes', async () => {
    const { core } = makeCore({
      nodes: [{ id: 't', type: 'trigger', data: { triggerType: ['BEFORE_INSERT'], triggerModelId: 'm_ped' } }, { id: 'r', type: 'response', data: { responseAllowAction: false, responseMessage: 'Bloqueado' } }],
      edges: [{ source: 't', target: 'r' }],
    })
    const r = await core.processSyncEvent('pedidos', 'BEFORE_INSERT', { id: 1 }, null)
    expect(r.success).toBe(false)
    expect(r.error).toBe('Bloqueado')
  })
})
