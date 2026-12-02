import { describe, it, expect } from 'vitest'
import { keysToClose, nextAfterClose } from '../ideTabSets'

const order = ['a', 'b', 'c', 'd']
const dirty = (k: string) => k === 'b' || k === 'd'

describe('menu de contexto das abas de projeto', () => {
  it('cada item fecha o conjunto certo', () => {
    expect(keysToClose('this', order, 'c', dirty)).toEqual(['c'])
    expect(keysToClose('all', order, 'c', dirty)).toEqual(['a', 'b', 'c', 'd'])
    expect(keysToClose('saved', order, 'c', dirty)).toEqual(['a', 'c'])
    expect(keysToClose('right', order, 'b', dirty)).toEqual(['c', 'd'])
    expect(keysToClose('left', order, 'c', dirty)).toEqual(['a', 'b'])
    expect(keysToClose('others', order, 'b', dirty)).toEqual(['a', 'c', 'd'])
  })

  it('nas pontas, direita e esquerda ficam vazias', () => {
    expect(keysToClose('right', order, 'd', dirty)).toEqual([])
    expect(keysToClose('left', order, 'a', dirty)).toEqual([])
  })

  it('aba desconhecida não fecha nada', () => {
    expect(keysToClose('all', order, 'zzz', dirty)).toEqual([])
  })

  it('ao fechar a ativa, vai para a vizinha que continua aberta: direita primeiro, depois esquerda', () => {
    expect(nextAfterClose(order, 'b', ['b'])).toBe('c')
    expect(nextAfterClose(order, 'd', ['d'])).toBe('c')
    expect(nextAfterClose(order, 'b', ['b', 'c', 'd'])).toBe('a')
    expect(nextAfterClose(order, 'a', ['a', 'b'])).toBe('c')
  })

  it('não sobra nenhuma: null (fecha a IDE)', () => {
    expect(nextAfterClose(order, 'b', ['a', 'b', 'c', 'd'])).toBeNull()
    expect(nextAfterClose(['a'], 'a', ['a'])).toBeNull()
  })
})
