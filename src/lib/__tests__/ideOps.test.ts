import { describe, it, expect } from 'vitest'
import { addOp, anyRunning, isOpRunning, operationOwnsScreen, opsOf, outcomeLeavesMerge, removeOp, syncOutcome, withProject } from '../ideOps'

describe('operações em segundo plano da IDE Local', () => {
  it('cada projeto tem as suas operações; os outros ficam livres', () => {
    let r = addOp({}, 'project:1:a', 'sync')
    r = addOp(r, 'project:2:b', 'push')
    expect(isOpRunning(r, 'project:1:a', 'sync')).toBe(true)
    expect(isOpRunning(r, 'project:1:a', 'push')).toBe(false)
    expect(isOpRunning(r, 'project:2:b', 'sync')).toBe(false)
    expect(opsOf(r, 'project:3:c')).toEqual([])
  })

  it('a mesma operação não é registrada duas vezes e terminar uma não apaga a outra', () => {
    let r = addOp({}, 'k', 'sync')
    expect(addOp(r, 'k', 'sync')).toBe(r)
    r = addOp(r, 'k', 'pull')
    r = removeOp(r, 'k', 'sync')
    expect(opsOf(r, 'k')).toEqual(['pull'])
    r = removeOp(r, 'k', 'pull')
    expect(r).toEqual({})
    expect(removeOp(r, 'k', 'pull')).toBe(r)
  })

  it('chave vazia não registra nada', () => {
    expect(addOp({}, '', 'sync')).toEqual({})
  })

  it('fechar um projeto com operação em andamento é detectado', () => {
    const r = addOp(addOp({}, 'a', 'sync'), 'b', 'push')
    expect(anyRunning(r, ['a'])).toBe(true)
    expect(anyRunning(r, ['c', 'd'])).toBe(false)
    expect(anyRunning({}, ['a'])).toBe(false)
  })

  it('o resultado só mexe na tela se o projeto da operação ainda é o ativo', () => {
    expect(operationOwnsScreen('project:1:a', 'project:1:a')).toBe(true)
    expect(operationOwnsScreen('project:1:a', 'project:2:b')).toBe(false)
    expect(operationOwnsScreen('', '')).toBe(false)
  })

  it('resultado da sincronização: sem diferença, merge limpo ou conflitos; só os dois últimos deixam merge pendente', () => {
    expect(syncOutcome(0, 'abc')).toBe('no_changes')
    expect(syncOutcome(3, 'abc')).toBe('clean')
    expect(syncOutcome(3, null)).toBe('conflicts')
    expect(outcomeLeavesMerge('no_changes')).toBe(false)
    expect(outcomeLeavesMerge('clean')).toBe(true)
    expect(outcomeLeavesMerge('conflicts')).toBe(true)
  })

  it('a mensagem leva o nome do projeto só quando ele não está na tela', () => {
    expect(withProject('Merge limpo!', 'Vendas PG', true)).toBe('Merge limpo!')
    expect(withProject('Merge limpo!', 'Vendas PG', false)).toBe('Vendas PG: Merge limpo!')
  })
})
