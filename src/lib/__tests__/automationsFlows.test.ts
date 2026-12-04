import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { duplicateSource, endUserMayDeleteFlow, FLOW_HISTORY_ACTION, FLOW_MAX_BYTES, flowNameTaken, flowStateOf, parseFlowRequest } from '../automationsFlows'
import { endUserMayEditAutomations } from '../automationsAccess'

const PID = '123e4567-e89b-42d3-a456-426614174000'
const WID = '9f1c2a3b-0000-4000-8000-123456789abc'
const flow = { nodes: [], edges: [] }

describe('parseFlowRequest', () => {
  it('aceita criar, salvar rascunho, publicar, renomear e excluir', () => {
    expect(parseFlowRequest({ projectId: PID, op: 'create', name: ' Novo ', flow })).toMatchObject({ ok: true, req: { op: 'create', name: 'Novo' } })
    expect(parseFlowRequest({ projectId: PID, op: 'save_draft', workflowId: WID, flow })).toMatchObject({ ok: true })
    expect(parseFlowRequest({ projectId: PID, op: 'publish', workflowId: WID, flow })).toMatchObject({ ok: true })
    expect(parseFlowRequest({ projectId: PID, op: 'rename', workflowId: WID, name: 'X' })).toMatchObject({ ok: true })
    expect(parseFlowRequest({ projectId: PID, op: 'delete', workflowId: WID })).toMatchObject({ ok: true })
  })
  it('recusa pedido malformado', () => {
    expect(parseFlowRequest(null)).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: 'x', op: 'publish' })).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: PID, op: 'apagar_tudo' })).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: PID, op: 'publish', workflowId: 'abc', flow })).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: PID, op: 'publish', workflowId: WID, flow: { nodes: 'x', edges: [] } })).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: PID, op: 'create', name: '   ', flow })).toMatchObject({ ok: false })
  })
  it('recusa fluxo grande demais', () => {
    const big = { nodes: [{ data: 'x'.repeat(FLOW_MAX_BYTES) }], edges: [] }
    expect(parseFlowRequest({ projectId: PID, op: 'publish', workflowId: WID, flow: big })).toMatchObject({ ok: false })
  })
  it('usuário final só exclui rascunho; publicado é do dono/dev', () => {
    expect(endUserMayDeleteFlow({ is_active: false, flow_data: null })).toBe(true)
    expect(endUserMayDeleteFlow({ is_active: false, flow_data: flow })).toBe(true)
    expect(endUserMayDeleteFlow({ is_active: true, flow_data: flow })).toBe(false)
    expect(endUserMayDeleteFlow(null)).toBe(false)
  })
})

describe('desativar e reativar um fluxo', () => {
  const P = '11111111-1111-4111-8111-111111111111'
  const W = '22222222-2222-4222-8222-222222222222'
  it('aceita deactivate e activate só com o id do fluxo e deixa trilha no histórico', () => {
    for (const op of ['deactivate', 'activate'] as const) {
      expect(parseFlowRequest({ projectId: P, op, workflowId: W })).toMatchObject({ ok: true, req: { op, workflowId: W } })
      expect(parseFlowRequest({ projectId: P, op })).toMatchObject({ ok: false })
    }
    expect(FLOW_HISTORY_ACTION.deactivate).toBe('deactivated')
    expect(FLOW_HISTORY_ACTION.activate).toBe('activated')
  })
  it('flowStateOf: publicado, com rascunho, desativado e rascunho', () => {
    expect(flowStateOf({ is_active: true, flow_data: {} })).toBe('published')
    expect(flowStateOf({ is_active: true, flow_data: {}, draft_flow_data: {} })).toBe('pending')
    expect(flowStateOf({ is_active: false, flow_data: {} })).toBe('inactive')
    expect(flowStateOf({ is_active: false, flow_data: null, draft_flow_data: {} })).toBe('draft')
    expect(flowStateOf(null)).toBe('draft')
  })
  it('a rota desativa e reativa, avisa o Agente e recusa reativar o que nunca foi publicado', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/automations/flows/route.ts'), 'utf8')
    expect(route).toContain("r.op === 'deactivate'")
    expect(route).toContain("is_active: false")
    expect(route).toContain('Este fluxo nunca foi publicado')
    expect(route).toContain("r.op === 'deactivate' || r.op === 'activate'")
  })
})

describe('duplicar um fluxo', () => {
  const P = '11111111-1111-4111-8111-111111111111'
  const W = '22222222-2222-4222-8222-222222222222'
  it('exige o fluxo de origem e o nome; deixa trilha no histórico', () => {
    expect(parseFlowRequest({ projectId: P, op: 'duplicate', workflowId: W, name: ' Cópia ' })).toMatchObject({ ok: true, req: { op: 'duplicate', workflowId: W, name: 'Cópia' } })
    expect(parseFlowRequest({ projectId: P, op: 'duplicate', workflowId: W })).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: P, op: 'duplicate', workflowId: W, name: '   ' })).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: P, op: 'duplicate', name: 'X' })).toMatchObject({ ok: false })
    expect(FLOW_HISTORY_ACTION.duplicate).toBe('duplicated')
  })
  it('a cópia vem do rascunho (senão do publicado), é independente do original e vazio não duplica', () => {
    const pub = { nodes: [{ id: 'a', data: { x: 1 } }], edges: [] }
    const draft = { nodes: [{ id: 'b' }], edges: [] }
    expect(duplicateSource({ flow_data: pub, draft_flow_data: draft })).toEqual(draft)
    const copy = duplicateSource({ flow_data: pub })!
    expect(copy).toEqual(pub)
    ;(copy.nodes[0] as any).data.x = 2
    expect(pub.nodes[0].data.x).toBe(1)
    expect(duplicateSource({ flow_data: null })).toBeNull()
    expect(duplicateSource(null)).toBeNull()
    expect(duplicateSource({ flow_data: { nodes: 'x', edges: [] } })).toBeNull()
  })
  it('nome repetido (sem diferenciar maiúsculas) é recusado', () => {
    expect(flowNameTaken(' aprovação pedido ', [{ name: 'Aprovação Pedido' }, { name: 'Outro' }])).toBe(true)
    expect(flowNameTaken('Novo', [{ name: 'Aprovação Pedido' }, {}])).toBe(false)
  })
  it('a rota cria rascunho inativo, recusa nome repetido e não mexe no botão do original', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/automations/flows/route.ts'), 'utf8')
    const at = route.indexOf("r.op === 'duplicate'")
    const block = route.slice(at, route.indexOf('} else {', at))
    expect(block).toContain('is_active: false')
    expect(block).toContain('draft_flow_data: flow')
    expect(block).not.toMatch(/(^|[^_])flow_data: flow/)
    expect(block).toContain('fail(409')
    expect(block).not.toContain('ui_views')
    // duplicar não muda o que roda: não pede ao Agente que recarregue
    expect(route).not.toContain("r.op === 'duplicate' ||")
  })
})

describe('parseFlowRequest: link_action (ligar o botão ao fluxo)', () => {
  const VID = '5aa7d580-92d1-47cf-a2ce-e65a7ff014e6'
  it('aceita ligar e desligar', () => {
    expect(parseFlowRequest({ projectId: PID, op: 'link_action', workflowId: WID, viewId: VID, actionId: 'v6dyw6bl8', link: true })).toMatchObject({ ok: true, req: { op: 'link_action', viewId: VID, actionId: 'v6dyw6bl8', link: true } })
    expect(parseFlowRequest({ projectId: PID, op: 'link_action', workflowId: WID, viewId: VID, actionId: 'Produtos', link: false })).toMatchObject({ ok: true, req: { link: false } })
  })
  it('recusa pedido incompleto ou perigoso', () => {
    expect(parseFlowRequest({ projectId: PID, op: 'link_action', workflowId: WID, viewId: 'x', actionId: 'a', link: true })).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: PID, op: 'link_action', workflowId: WID, viewId: VID, actionId: '', link: true })).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: PID, op: 'link_action', workflowId: WID, viewId: VID, actionId: 'a<script>', link: true })).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: PID, op: 'link_action', workflowId: WID, viewId: VID, actionId: 'a', link: 'sim' })).toMatchObject({ ok: false })
    expect(parseFlowRequest({ projectId: PID, op: 'link_action', viewId: VID, actionId: 'a', link: true })).toMatchObject({ ok: false })
  })
})

/** Banco de mentira: cada tabela devolve a linha configurada. */
function fakeDb(tables: Record<string, any>) {
  const q = (row: any) => {
    const chain: any = { select: () => chain, eq: () => chain, in: () => chain, limit: () => chain, maybeSingle: async () => ({ data: Array.isArray(row) ? (row[0] ?? null) : row }) }
    chain.then = (res: any) => res({ data: Array.isArray(row) ? row : row ? [row] : [] })
    return chain
  }
  return { from: (t: string) => q(tables[t] ?? null) } as any
}

describe('endUserMayEditAutomations', () => {
  const session = { sub: 'u1' }
  const base = {
    project_auth_config: { auth_type: 'db', ui_config: {} },
    project_user_roles: [{ role_id: 'r1' }],
    ui_views: { id: 'v1' },
    project_role_permissions: { id: 'p1' },
  }
  it('libera o grupo com a permissão', async () => {
    expect(await endUserMayEditAutomations(fakeDb(base), { projectId: PID, session })).toBe(true)
  })
  it('nega sem permissão na matriz', async () => {
    expect(await endUserMayEditAutomations(fakeDb({ ...base, project_role_permissions: null }), { projectId: PID, session })).toBe(false)
  })
  it('nega visitante anônimo, projeto sem login e usuário sem grupo', async () => {
    expect(await endUserMayEditAutomations(fakeDb(base), { projectId: PID, session: { sub: 'anon:1.2.3.4' } })).toBe(false)
    expect(await endUserMayEditAutomations(fakeDb(base), { projectId: PID, session: null })).toBe(false)
    expect(await endUserMayEditAutomations(fakeDb({ ...base, project_auth_config: { auth_type: 'none' } }), { projectId: PID, session })).toBe(false)
    expect(await endUserMayEditAutomations(fakeDb({ ...base, project_user_roles: [] }), { projectId: PID, session })).toBe(false)
  })
  it('falha ao ler = nega', async () => {
    const boom = { from: () => { throw new Error('x') } } as any
    expect(await endUserMayEditAutomations(boom, { projectId: PID, session })).toBe(false)
  })
})

describe('o painel do gatilho liga o botão pelo servidor (não direto do navegador)', () => {
  // gravar em ui_views direto do navegador falhava em silêncio para o usuário do aplicativo (sem login de membro)
  const nodefs = require('node:fs') as typeof import('node:fs')
  const nodepath = require('node:path') as typeof import('node:path')
  const panel = nodefs.readFileSync(nodepath.resolve(__dirname, '../../components/studio/bpm/panels/TriggerPropertiesPanel.tsx'), 'utf8')
  it('usa flowsCall(link_action) e não atualiza ui_views pelo navegador', () => {
    expect(panel).toContain("op: 'link_action'")
    expect(panel).not.toMatch(/\.from\('ui_views'\)\s*\.update/)
  })
})
