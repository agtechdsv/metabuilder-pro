import { describe, it, expect } from 'vitest'
import { visibleOptions } from '../visibleOptions'

const options = [
  { label: 'Pendente', value: 'Pendente' },
  { label: 'Aprovado', value: 'Aprovado' },
  { label: 'Aguardando Aprovação', value: 'Aguardando Aprovação', hidden: true },
]

describe('visibleOptions (valores de enum ocultos nos formulários)', () => {
  it('não oferece o valor oculto', () => {
    expect(visibleOptions(options, 'Pendente').map((o) => o.value)).toEqual(['Pendente', 'Aprovado'])
  })

  it('registro que já tem o valor oculto continua mostrando-o (sem diferenciar maiúsculas)', () => {
    expect(visibleOptions(options, 'aguardando aprovação').map((o) => o.value)).toEqual(['Pendente', 'Aprovado', 'Aguardando Aprovação'])
  })

  it('checkbox com vários valores (lista ou texto separado por vírgula)', () => {
    expect(visibleOptions(options, ['Aguardando Aprovação', 'Pendente']).length).toBe(3)
    expect(visibleOptions(options, 'Pendente,Aguardando Aprovação').length).toBe(3)
  })

  it('sem valor ocultos devolve a mesma lista; sem lista devolve vazio', () => {
    const plain = [{ label: 'A', value: 'A' }]
    expect(visibleOptions(plain, undefined)).toBe(plain)
    expect(visibleOptions(undefined, 'x')).toEqual([])
  })
})
