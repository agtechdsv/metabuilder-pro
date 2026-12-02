import { describe, it, expect, vi, beforeEach } from 'vitest'
import { evaluateFormula } from '../formulaEvaluator'

// o avaliador imprime o contexto a cada conta: silencia para o teste
beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}) })

const tok = (type: string, value: string) => ({ id: `${type}-${value}`, type: type as any, value, label: value })
const lineTotal = [tok('field', 'itens_pedido.quantidade'), tok('operator', '*'), tok('field', 'itens_pedido.preco_unitario')]
const sumOfTotals = [tok('function', 'SOMA'), tok('operator', '('), tok('field', 'itens_pedido.total_item'), tok('operator', ')')]

describe('fórmulas dos itens e do mestre, com os nomes em maiúsculas do Oracle', () => {
  it('cada linha de itens usa os próprios valores, mesmo com a tabela em maiúsculas (ITENS_PEDIDO)', () => {
    // a linha-mestre (vinda do SELECT com junção) traz o alias da PRIMEIRA linha de itens: 11 x 1200
    const parent = { ID: 'p1', 'ITENS_PEDIDO.QUANTIDADE': 11, 'ITENS_PEDIDO.PRECO_UNITARIO': 1200 }
    const rows = [
      { MODEL_NAME: 'ITENS_PEDIDO', QUANTIDADE: 11, PRECO_UNITARIO: 1200 },
      { MODEL_NAME: 'ITENS_PEDIDO', QUANTIDADE: 9, PRECO_UNITARIO: 1200 },
      { MODEL_NAME: 'ITENS_PEDIDO', QUANTIDADE: 10, PRECO_UNITARIO: 350 },
    ]
    const totals = rows.map((row) => evaluateFormula(lineTotal, { ...parent, ...row }, {}, row, 'ITENS_PEDIDO'))
    expect(totals).toEqual([13200, 10800, 3500])
  })

  it('o mesmo no PostgreSQL (minúsculas) continua igual', () => {
    const row = { quantidade: 5, preco_unitario: 350 }
    expect(evaluateFormula(lineTotal, { ...row }, {}, row, 'itens_pedido')).toBe(1750)
  })

  it('a soma dos itens no mestre acha a lista de itens mesmo com a tabela em maiúsculas', () => {
    const details = { ITENS_PEDIDO: [{ TOTAL_ITEM: 13200 }, { TOTAL_ITEM: 10800 }, { TOTAL_ITEM: 3500 }] }
    expect(evaluateFormula(sumOfTotals, { ID: 'p1' }, details)).toBe(27500)
  })

  it('a soma dos itens com a tabela em minúsculas (PostgreSQL) continua igual', () => {
    const details = { itens_pedido: [{ total_item: 100 }, { total_item: 50 }] }
    expect(evaluateFormula(sumOfTotals, { id: 'p1' }, details)).toBe(150)
  })

  it('sem itens a soma é 0', () => {
    expect(evaluateFormula(sumOfTotals, { id: 'p1' }, {})).toBe(0)
  })
})
