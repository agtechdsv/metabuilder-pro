import { describe, it, expect } from 'vitest'
import { formatRecordValue, initials, isOverdue, prettyKey, relativeTime } from '../approvalsView'

const NOW = new Date('2026-11-28T15:00:00Z')
const ago = (secs: number) => new Date(NOW.getTime() - secs * 1000).toISOString()

describe('Minhas tarefas: formatadores', () => {
  it('prettyKey: nomes de coluna viram rótulos legíveis', () => {
    expect(prettyKey('data_pedido')).toBe('Data pedido')
    expect(prettyKey('clienteId')).toBe('Cliente Id')
    expect(prettyKey('status')).toBe('Status')
    expect(prettyKey('itens_pedido.preco')).toBe('Itens pedido preco')
    expect(prettyKey('')).toBe('')
  })

  it('initials: iniciais para o avatar, inclusive e-mail e nome único', () => {
    expect(initials('Maria Silva')).toBe('MS')
    expect(initials('Ana Paula Souza')).toBe('AS')
    expect(initials('joao@gmail.com')).toBe('J')
    expect(initials('maria.silva@x.com')).toBe('MS')
    expect(initials('')).toBe('?')
    expect(initials('  ')).toBe('?')
  })

  it('relativeTime: no idioma da tela, de "agora" a anos', () => {
    expect(relativeTime(ago(20), 'pt', NOW)).toMatch(/agora|0 segundos/)
    expect(relativeTime(ago(2 * 3600), 'pt', NOW)).toBe('há 2 horas')
    expect(relativeTime(ago(2 * 3600), 'en', NOW)).toBe('2 hours ago')
    expect(relativeTime(ago(2 * 3600), 'es', NOW)).toBe('hace 2 horas')
    expect(relativeTime(ago(26 * 3600), 'pt', NOW)).toBe('ontem')
    expect(relativeTime(ago(3 * 24 * 3600), 'pt', NOW)).toBe('há 3 dias')
    // futuro (prazo)
    expect(relativeTime(new Date(NOW.getTime() + 5 * 3600 * 1000).toISOString(), 'pt', NOW)).toBe('em 5 horas')
    expect(relativeTime('lixo', 'pt', NOW)).toBe('')
    expect(relativeTime(null, 'pt', NOW)).toBe('')
  })

  it('formatRecordValue: datas no idioma, sim/não, números, ids discretos e vazio', () => {
    expect(formatRecordValue('2026-11-28', 'pt')).toEqual({ text: '28/11/2026', kind: 'date' })
    expect(formatRecordValue('2026-11-28', 'en').text).toBe('11/28/2026')
    expect(formatRecordValue(true, 'pt', 'Sim', 'Não')).toEqual({ text: 'Sim', kind: 'bool' })
    expect(formatRecordValue(false, 'en', 'Yes', 'No')).toEqual({ text: 'No', kind: 'bool' })
    expect(formatRecordValue(1234.5, 'pt')).toEqual({ text: '1.234,5', kind: 'number' })
    expect(formatRecordValue('f7f6afe3-3f1b-4776-b917-9927dddf4e5f', 'pt').kind).toBe('id')
    expect(formatRecordValue(null, 'pt').kind).toBe('empty')
    expect(formatRecordValue('', 'pt').kind).toBe('empty')
    expect(formatRecordValue('Pendente', 'pt')).toEqual({ text: 'Pendente', kind: 'text' })
    expect(formatRecordValue({ a: 1 }, 'pt').text).toBe('{"a":1}')
    expect(formatRecordValue('2026-11-28T03:20:23.847Z', 'pt').kind).toBe('date')
  })

  it('isOverdue: só com prazo válido e já passado', () => {
    expect(isOverdue(ago(60), NOW)).toBe(true)
    expect(isOverdue(new Date(NOW.getTime() + 60000).toISOString(), NOW)).toBe(false)
    expect(isOverdue(null, NOW)).toBe(false)
    expect(isOverdue('lixo', NOW)).toBe(false)
  })
})

import { dotState, pageReportsCount, shouldCheckNow, MIN_RECHECK_MS } from '../approvalsView'
import { APPROVALS_COUNT_EVENT, APPROVALS_RECHECK_EVENT, announceApprovalsCount, requestApprovalsRecheck } from '../approvalsClient'
import fs from 'node:fs'
import path from 'node:path'
import { vi, afterEach } from 'vitest'

describe('Minhas tarefas: bolinha do botão', () => {
  it('dotState: cinza se não sabe, verde sem pendência, vermelha com pendência', () => {
    expect(dotState(null)).toBe('unknown')
    expect(dotState(undefined)).toBe('unknown')
    expect(dotState(NaN)).toBe('unknown')
    expect(dotState(-1)).toBe('unknown')
    expect(dotState(0)).toBe('none')
    expect(dotState(1)).toBe('some')
    expect(dotState(42)).toBe('some')
  })

  it('shouldCheckNow: não repete a consulta dentro do intervalo mínimo (voltar para a aba dispara dois eventos)', () => {
    expect(shouldCheckNow(0, 1_000_000)).toBe(true)
    expect(shouldCheckNow(1_000_000, 1_000_000 + MIN_RECHECK_MS - 1)).toBe(false)
    expect(shouldCheckNow(1_000_000, 1_000_000 + MIN_RECHECK_MS)).toBe(true)
  })

  it('pageReportsCount: a tela Minhas tarefas informa a contagem sozinha (o cabeçalho não consulta nela)', () => {
    expect(pageReportsCount('/kika/vendas/approvals')).toBe(true)
    expect(pageReportsCount('/approvals/')).toBe(true)
    expect(pageReportsCount('/kika/vendas/pedidos')).toBe(false)
    expect(pageReportsCount('/kika/vendas/approvals-extra')).toBe(false)
    expect(pageReportsCount(null)).toBe(false)
  })

  it('a tela avisa o cabeçalho pela janela, sem consulta: contagem e pedido de nova conferência', () => {
    const target = new EventTarget()
    vi.stubGlobal('window', target)
    const got: any[] = []
    target.addEventListener(APPROVALS_COUNT_EVENT, e => got.push((e as CustomEvent).detail.count))
    let rechecks = 0
    target.addEventListener(APPROVALS_RECHECK_EVENT, () => { rechecks++ })
    announceApprovalsCount(3)
    announceApprovalsCount(0)
    requestApprovalsRecheck()
    expect(got).toEqual([3, 0])
    expect(rechecks).toBe(1)
  })

  it('o cabeçalho NÃO tem mais relógio: nada de setInterval (a contagem só é pedida nos momentos combinados)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../components/runtime/RuntimeHeaderActions.tsx'), 'utf8')
    expect(src).not.toContain('setInterval')
    expect(src).toContain('visibilitychange')
    expect(src).toContain('usePathname')
  })

  afterEach(() => { vi.unstubAllGlobals() })
})
