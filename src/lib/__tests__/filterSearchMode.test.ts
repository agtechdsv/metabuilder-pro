import { describe, it, expect } from 'vitest'
import { changedKeys, fieldSearchTrigger, filtersDiffer, needsSearchButton, normalizeSearchMode, shouldApplyNow } from '../filterSearchMode'

const f = (col: string, trigger?: string) => ({ db_column_name: col, config: { filter_config: { content: trigger ? { search_trigger: trigger } : {} } } })
const fields = [f('cliente_id'), f('nome', 'manual'), f('criado_em', 'change')]

describe('modo da pesquisa dos filtros', () => {
  it('só "manual" é manual; qualquer outra coisa é automático (padrão)', () => {
    expect(normalizeSearchMode('manual')).toBe('manual')
    expect(normalizeSearchMode('auto')).toBe('auto')
    expect(normalizeSearchMode(undefined)).toBe('auto')
    expect(normalizeSearchMode('xyz')).toBe('auto')
  })

  it('o gatilho do filtro vence o modo da tela; sem gatilho segue a tela', () => {
    expect(fieldSearchTrigger(fields[0], 'auto')).toBe('change')
    expect(fieldSearchTrigger(fields[0], 'manual')).toBe('manual')
    expect(fieldSearchTrigger(fields[1], 'auto')).toBe('manual')
    expect(fieldSearchTrigger(fields[2], 'manual')).toBe('change')
    expect(fieldSearchTrigger({ db_column_name: 'x' }, 'auto')).toBe('change')
  })

  it('changedKeys ignora vazio x ausente e vê chaves removidas', () => {
    expect(changedKeys({ a: '1', b: '' }, { a: '1' })).toEqual([])
    expect(changedKeys({ a: '1' }, { a: '2' })).toEqual(['a'])
    expect(changedKeys({ a: '1' }, {})).toEqual(['a'])
    expect(changedKeys({}, { a: 'x' })).toEqual(['a'])
  })

  it('modo automático: toda alteração pesquisa na hora, exceto filtro marcado como "só ao pesquisar"', () => {
    expect(shouldApplyNow(['cliente_id'], fields, 'auto')).toBe(true)
    expect(shouldApplyNow(['nome'], fields, 'auto')).toBe(false)
  })

  it('modo manual: nada pesquisa na hora, exceto filtro marcado como "pesquisar ao alterar"', () => {
    expect(shouldApplyNow(['cliente_id'], fields, 'manual')).toBe(false)
    expect(shouldApplyNow(['nome'], fields, 'manual')).toBe(false)
    expect(shouldApplyNow(['criado_em'], fields, 'manual')).toBe(true)
  })

  it('intervalo (_start / _end) segue o filtro dono; chave de fora vale na hora', () => {
    expect(shouldApplyNow(['criado_em_start'], fields, 'manual')).toBe(true)
    expect(shouldApplyNow(['nome_end'], fields, 'auto')).toBe(false)
    expect(shouldApplyNow(['vindo_de_fora'], fields, 'manual')).toBe(true)
  })

  it('uma alteração que mistura filtros: pesquisa se algum deles pesquisa ao alterar', () => {
    expect(shouldApplyNow(['nome', 'criado_em'], fields, 'manual')).toBe(true)
    expect(shouldApplyNow(['nome', 'cliente_id'], fields, 'manual')).toBe(false)
  })

  it('"pendente" = rascunho diferente do aplicado', () => {
    expect(filtersDiffer({ a: '1' }, { a: '1' })).toBe(false)
    expect(filtersDiffer({ a: '2' }, { a: '1' })).toBe(true)
    expect(filtersDiffer({ a: '' }, {})).toBe(false)
  })

  it('o botão Pesquisar é necessário quando algum filtro só pesquisa ao clicar', () => {
    expect(needsSearchButton([f('a')], 'auto')).toBe(false)
    expect(needsSearchButton([f('a')], 'manual')).toBe(true)
    expect(needsSearchButton([f('a'), f('b', 'manual')], 'auto')).toBe(true)
    expect(needsSearchButton([f('a', 'change')], 'manual')).toBe(false)
  })
})
