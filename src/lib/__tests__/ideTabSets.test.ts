import { describe, it, expect } from 'vitest'
import { keysToClose, moveStep, nextAfterClose, reorderKeys } from '../ideTabSets'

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

  it('arrastar uma aba para antes ou depois de outra', () => {
    expect(reorderKeys(order, 'd', 'a', 'before')).toEqual(['d', 'a', 'b', 'c'])
    expect(reorderKeys(order, 'a', 'c', 'after')).toEqual(['b', 'c', 'a', 'd'])
    expect(reorderKeys(order, 'a', 'd', 'after')).toEqual(['b', 'c', 'd', 'a'])
    expect(reorderKeys(order, 'c', 'b', 'before')).toEqual(['a', 'c', 'b', 'd'])
  })

  it('reordenar sem mudança devolve a mesma lista (mesma aba, aba desconhecida ou já na posição)', () => {
    expect(reorderKeys(order, 'b', 'b', 'before')).toBe(order)
    expect(reorderKeys(order, 'zzz', 'b', 'before')).toBe(order)
    expect(reorderKeys(order, 'b', 'zzz', 'after')).toBe(order)
    expect(reorderKeys(order, 'b', 'a', 'after')).toBe(order) // b já está logo depois de a
    expect(reorderKeys(order, 'a', 'b', 'before')).toBe(order) // a já está logo antes de b
  })

  it('mover um passo para a esquerda ou a direita; nas pontas não faz nada', () => {
    expect(moveStep(order, 'c', -1)).toEqual(['a', 'c', 'b', 'd'])
    expect(moveStep(order, 'b', 1)).toEqual(['a', 'c', 'b', 'd'])
    expect(moveStep(order, 'a', -1)).toBe(order)
    expect(moveStep(order, 'd', 1)).toBe(order)
    expect(moveStep(order, 'zzz', 1)).toBe(order)
  })

  it('não sobra nenhuma: null (fecha a IDE)', () => {
    expect(nextAfterClose(order, 'b', ['a', 'b', 'c', 'd'])).toBeNull()
    expect(nextAfterClose(['a'], 'a', ['a'])).toBeNull()
  })
})
