import { describe, it, expect } from 'vitest'
import { APPROVAL_CLI_ACTION, MEMBER_ONLY_OPS, approvalActor, approvalCommandData, parseApprovalRequest } from '../approvals'
import { APPROVAL_ACTIONS, actionAllowed, buildCommand } from '../tunnel/relayPolicy'

const PID = '123e4567-e89b-42d3-a456-426614174000'
const TASK = '9f1c2a3b-0000-4000-8000-123456789abc'

describe('parseApprovalRequest', () => {
  it('lista: pendentes por padrão; aceita as outras visões e o detalhe de uma tarefa', () => {
    expect(parseApprovalRequest({ projectId: PID, op: 'list' })).toMatchObject({ ok: true, req: { op: 'list', view: 'pending' } })
    expect(parseApprovalRequest({ projectId: PID, op: 'list', view: 'decided' })).toMatchObject({ ok: true, req: { view: 'decided' } })
    expect(parseApprovalRequest({ projectId: PID, op: 'list', taskId: TASK })).toMatchObject({ ok: true, req: { taskId: TASK } })
    expect(parseApprovalRequest({ projectId: PID, op: 'list', view: 'todas' }).ok).toBe(false)
    // contador: só vale para pendentes; nas outras visões é ignorado
    expect(parseApprovalRequest({ projectId: PID, op: 'list', view: 'pending', countOnly: true })).toMatchObject({ ok: true, req: { countOnly: true } })
    const other = parseApprovalRequest({ projectId: PID, op: 'list', view: 'decided', countOnly: true })
    expect(other.ok && other.req.countOnly).toBeUndefined()
    expect(approvalCommandData({ projectId: PID, op: 'list', view: 'pending', countOnly: true })).toEqual({ view: 'pending', countOnly: true })
  })

  it('decidir exige tarefa e decisão válidas; o comentário é aparado e limitado', () => {
    const r = parseApprovalRequest({ projectId: PID, op: 'decide', taskId: TASK, decision: 'rejected', comment: `  ${'a'.repeat(2000)}  ` })
    expect(r.ok && r.req.comment!.length).toBe(1000)
    expect(parseApprovalRequest({ projectId: PID, op: 'decide', taskId: TASK, decision: 'talvez' }).ok).toBe(false)
    expect(parseApprovalRequest({ projectId: PID, op: 'decide', decision: 'approved' }).ok).toBe(false)
    expect(parseApprovalRequest({ projectId: PID, op: 'decide', taskId: "x'; DROP TABLE", decision: 'approved' }).ok).toBe(false)
    expect(parseApprovalRequest({ projectId: PID, op: 'decide', taskId: TASK, decision: 'approved', comment: 5 }).ok).toBe(false)
  })

  it('histórico exige tabela e chave seguras (nada de aspas ou ponto e vírgula)', () => {
    expect(parseApprovalRequest({ projectId: PID, op: 'history', table: 'pedidos', pk: 7 })).toMatchObject({ ok: true, req: { table: 'pedidos', pk: '7' } })
    expect(parseApprovalRequest({ projectId: PID, op: 'history', table: 'pedidos; drop', pk: '1' }).ok).toBe(false)
    expect(parseApprovalRequest({ projectId: PID, op: 'history', table: 'pedidos', pk: "1' OR '1'='1" }).ok).toBe(false)
  })

  it('recusa projeto inválido, operação desconhecida e corpo que não é objeto', () => {
    for (const bad of [null, 'x', [], { op: 'list' }, { projectId: 'abc', op: 'list' }, { projectId: PID, op: 'raw' }, { projectId: PID }]) expect(parseApprovalRequest(bad).ok).toBe(false)
  })

  it('o comando ao CLI leva só os campos da operação', () => {
    expect(approvalCommandData({ projectId: PID, op: 'decide', taskId: TASK, decision: 'approved', comment: 'ok' })).toEqual({ taskId: TASK, decision: 'approved', comment: 'ok' })
    expect(approvalCommandData({ projectId: PID, op: 'list', view: 'requested' })).toEqual({ view: 'requested' })
    expect(approvalCommandData({ projectId: PID, op: 'admin_list' })).toEqual({})
    expect(APPROVAL_CLI_ACTION.cancel).toBe('approval_cancel')
  })
})

describe('delegate e users: asAdmin', () => {
  it('só como true, nas duas operações, e nunca vai ao comando do Agente', () => {
    const d = parseApprovalRequest({ projectId: PID, op: 'delegate', taskId: TASK, to: '30', asAdmin: true })
    expect(d).toMatchObject({ ok: true, req: { op: 'delegate', asAdmin: true } })
    if (d.ok) expect(approvalCommandData(d.req)).toEqual({ taskId: TASK, to: '30' })
    const u = parseApprovalRequest({ projectId: PID, op: 'users', asAdmin: true })
    expect(u).toMatchObject({ ok: true, req: { op: 'users', asAdmin: true } })
    if (u.ok) expect(approvalCommandData(u.req)).toEqual({})
    const no = parseApprovalRequest({ projectId: PID, op: 'users', asAdmin: 'sim' })
    if (no.ok) expect(no.req.asAdmin).toBeUndefined()
    const other = parseApprovalRequest({ projectId: PID, op: 'list', asAdmin: true })
    if (other.ok) expect(other.req.asAdmin).toBeUndefined()
  })
})

describe('cancel: asRequester', () => {
  it('só vale no cancelamento e só como true; nunca vai ao comando do Agente', () => {
    const ok = parseApprovalRequest({ projectId: PID, op: 'cancel', taskId: TASK, asRequester: true })
    expect(ok).toMatchObject({ ok: true, req: { op: 'cancel', asRequester: true } })
    if (ok.ok) expect(approvalCommandData(ok.req)).toEqual({ taskId: TASK })
    const no = parseApprovalRequest({ projectId: PID, op: 'cancel', taskId: TASK, asRequester: 'sim' })
    if (no.ok) expect(no.req.asRequester).toBeUndefined()
  })
})

describe('approvalActor', () => {
  it('usuário final: id, nome, e-mail e os perfis (limpos); anônimo não tem identidade', () => {
    expect(approvalActor({ kind: 'end_user', session: { sub: '20', name: 'Gil', email: 'g@x.com' } }, ['Gerente', '', 'Vendas'])).toEqual({ id: '20', name: 'Gil', email: 'g@x.com', roles: ['Gerente', 'Vendas'] })
    expect(approvalActor({ kind: 'end_user', session: { sub: 'anon:1.2.3.4' } }, ['Gerente'])).toBeNull()
  })
  it('membro entra com id prefixado, que nunca coincide com o de um usuário do app, e sem perfis', () => {
    expect(approvalActor({ kind: 'member', userId: 'u1' }, ['Gerente'])).toEqual({ id: 'member:u1', name: 'Administrador do projeto' })
  })
})

describe('relay: as ações de aprovação só o servidor envia', () => {
  it('nem o navegador (usuário final) nem um membro pelo relay as enviam', () => {
    for (const a of APPROVAL_ACTIONS) {
      expect(actionAllowed('end_user', a).ok).toBe(false)
      expect(actionAllowed('member', a).ok).toBe(false)
    }
    expect([...APPROVAL_ACTIONS].sort()).toEqual(['approval_admin_list', 'approval_cancel', 'approval_decide', 'approval_delegate', 'approval_history', 'approval_list', 'approval_locks', 'approval_overview', 'approval_users'])
  })
  it('ator e perfis forjados no corpo do relay são descartados; só valem os que o servidor põe', () => {
    const req = { projectId: PID, event: 'sql_query', payload: { queryId: 'q', action: 'select', actor: { id: '1', roles: ['Gerente'] } } }
    const cmd: any = buildCommand(req, 'segredo', undefined, { id: '20', roles: ['Vendas'] })
    expect(JSON.stringify(cmd)).not.toContain('"Gerente"')
    expect(JSON.stringify(cmd)).toContain('"Vendas"')
  })
})

describe('travas da tabela (approval_locks)', () => {
  const project = '11111111-1111-4111-8111-111111111111'
  it('valida a tabela, a chave é opcional e vira o comando do Agente', () => {
    const all = parseApprovalRequest({ projectId: project, op: 'locks', table: 'pedidos' })
    expect(all.ok).toBe(true)
    if (all.ok) {
      expect(APPROVAL_CLI_ACTION[all.req.op]).toBe('approval_locks')
      expect(approvalCommandData(all.req)).toEqual({ table: 'pedidos' })
    }
    const one = parseApprovalRequest({ projectId: project, op: 'locks', table: 'pedidos', pk: 9 })
    expect(one.ok && approvalCommandData(one.req)).toEqual({ table: 'pedidos', pk: '9' })
  })
  it('recusa tabela inválida (injeção) e chave inválida', () => {
    expect(parseApprovalRequest({ projectId: project, op: 'locks', table: 'pedidos; drop table x' })).toMatchObject({ ok: false })
    expect(parseApprovalRequest({ projectId: project, op: 'locks', table: 'pedidos', pk: "1'; --" })).toMatchObject({ ok: false })
    expect(parseApprovalRequest({ projectId: project, op: 'locks' })).toMatchObject({ ok: false })
  })
})

describe('painel de processos em andamento (overview)', () => {
  const project = '11111111-1111-4111-8111-111111111111'
  it('vira o comando approval_overview, com ou sem o contador', () => {
    const all = parseApprovalRequest({ projectId: project, op: 'overview' })
    expect(all.ok && APPROVAL_CLI_ACTION[all.req.op]).toBe('approval_overview')
    expect(all.ok && approvalCommandData(all.req)).toEqual({})
    const count = parseApprovalRequest({ projectId: project, op: 'overview', countOnly: true })
    expect(count.ok && approvalCommandData(count.req)).toEqual({ countOnly: true })
  })
  it('não é uma operação "só do membro": quem vê é decidido pela permissão do perfil, no servidor', () => {
    expect(MEMBER_ONLY_OPS).not.toContain('overview')
  })
})

describe('delegação (delegate e users)', () => {
  const project = '11111111-1111-4111-8111-111111111111'
  it('delegate vira approval_delegate com tarefa, pessoa e comentário limpos', () => {
    const r = parseApprovalRequest({ projectId: project, op: 'delegate', taskId: 'abcdef12-task', to: ' 30 ', comment: '  viagem  ' })
    expect(r.ok && APPROVAL_CLI_ACTION[r.req.op]).toBe('approval_delegate')
    expect(r.ok && approvalCommandData(r.req)).toEqual({ taskId: 'abcdef12-task', to: '30', comment: 'viagem' })
  })
  it('delegate exige tarefa válida e a pessoa', () => {
    expect(parseApprovalRequest({ projectId: project, op: 'delegate', taskId: 'x', to: '30' }).ok).toBe(false)
    expect(parseApprovalRequest({ projectId: project, op: 'delegate', taskId: 'abcdef12-task', to: '  ' }).ok).toBe(false)
    expect(parseApprovalRequest({ projectId: project, op: 'delegate', taskId: 'abcdef12-task' }).ok).toBe(false)
  })
  it('users vira approval_users sem dados; nenhuma das duas é só do membro', () => {
    const r = parseApprovalRequest({ projectId: project, op: 'users' })
    expect(r.ok && APPROVAL_CLI_ACTION[r.req.op]).toBe('approval_users')
    expect(r.ok && approvalCommandData(r.req)).toEqual({})
    expect(MEMBER_ONLY_OPS).not.toContain('delegate')
    expect(MEMBER_ONLY_OPS).not.toContain('users')
  })
})

describe('indicadores (overview com metrics)', () => {
  const project = '11111111-1111-4111-8111-111111111111'
  it('metrics vira approval_overview com { metrics: true } e vale mais que countOnly', () => {
    const r = parseApprovalRequest({ projectId: project, op: 'overview', metrics: true })
    expect(r.ok && APPROVAL_CLI_ACTION[r.req.op]).toBe('approval_overview')
    expect(r.ok && approvalCommandData(r.req)).toEqual({ metrics: true })
    const both = parseApprovalRequest({ projectId: project, op: 'overview', metrics: true, countOnly: true })
    expect(both.ok && approvalCommandData(both.req)).toEqual({ metrics: true })
  })
  it('sem metrics continua igual (lista ou contador)', () => {
    const r = parseApprovalRequest({ projectId: project, op: 'overview', metrics: 'sim' })
    expect(r.ok && approvalCommandData(r.req)).toEqual({})
  })
})
