import { describe, it, expect } from 'vitest'
import { endUserMayDeleteFlow, FLOW_MAX_BYTES, parseFlowRequest } from '../automationsFlows'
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
