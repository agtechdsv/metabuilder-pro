import { describe, it, expect } from 'vitest'
import { applyConflictChoice, captureSession, dirtyCount, mergeSessionWithDisk, sessionChars, sessionKey } from '../ideSession'

const base = {
  openFiles: ['p/a.ts', 'p/b.ts', 'p/c.ts'],
  activeFile: 'p/b.ts',
  expanded: ['p/src'],
  fileContents: { 'p/a.ts': 'A1', 'p/b.ts': 'B-editado', 'p/c.ts': 'C1' } as Record<string, string>,
  originalFileContents: { 'p/a.ts': 'A1', 'p/b.ts': 'B1', 'p/c.ts': 'C1' } as Record<string, string>,
}

describe('sessão por projeto na IDE Local', () => {
  it('a chave junta tipo, id e pasta (duas pastas do mesmo projeto são abas diferentes)', () => {
    expect(sessionKey({ type: 'project', id: '1', slug: 'vendas' })).toBe('project:1:vendas')
    expect(sessionKey({ type: 'project', id: '1', slug: 'vendas', folderKey: 'vendas-java' })).toBe('project:1:vendas-java')
  })

  it('guarda abas e pastas, e o texto só dos arquivos alterados', () => {
    const s = captureSession(base)
    expect(s.openFiles).toEqual(['p/a.ts', 'p/b.ts', 'p/c.ts'])
    expect(s.activeFile).toBe('p/b.ts')
    expect(Object.keys(s.dirty)).toEqual(['p/b.ts'])
    expect(s.dirty['p/b.ts']).toEqual({ content: 'B-editado', original: 'B1' })
    expect(dirtyCount(s)).toBe(1)
    expect(dirtyCount(null)).toBe(0)
    expect(sessionChars(s)).toBe('B-editado'.length + 'B1'.length)
  })

  it('ao voltar: aba sem alteração vem do disco; alterada com o disco igual mantém a alteração', () => {
    const s = captureSession(base)
    const m = mergeSessionWithDisk(s, { 'p/a.ts': 'A-do-disco', 'p/b.ts': 'B1', 'p/c.ts': 'C1' })
    expect(m.contents).toEqual({ 'p/a.ts': 'A-do-disco', 'p/b.ts': 'B-editado', 'p/c.ts': 'C1' })
    expect(m.originals['p/b.ts']).toBe('B1')
    expect(m.conflicts).toEqual([])
    expect(m.activeFile).toBe('p/b.ts')
  })

  it('o disco mudou num arquivo alterado: conflito (mostra o disco até o dev escolher)', () => {
    const s = captureSession(base)
    const m = mergeSessionWithDisk(s, { 'p/a.ts': 'A1', 'p/b.ts': 'B-reescrito-pela-sincronizacao', 'p/c.ts': 'C1' })
    expect(m.conflicts).toEqual(['p/b.ts'])
    expect(m.contents['p/b.ts']).toBe('B-reescrito-pela-sincronizacao')
    // escolhe manter as alterações: o texto do dev volta, comparado com o disco de agora (continua "não salvo")
    const mine = applyConflictChoice(m, s, true)
    expect(mine.contents['p/b.ts']).toBe('B-editado')
    expect(mine.originals['p/b.ts']).toBe('B-reescrito-pela-sincronizacao')
    // escolhe o disco: nada muda
    expect(applyConflictChoice(m, s, false)).toBe(m)
  })

  it('o disco já tem o texto do dev (salvou e a cópia ficou para trás): sem alteração e sem conflito', () => {
    const s = captureSession(base)
    const m = mergeSessionWithDisk(s, { 'p/a.ts': 'A1', 'p/b.ts': 'B-editado', 'p/c.ts': 'C1' })
    expect(m.conflicts).toEqual([])
    expect(m.contents['p/b.ts']).toBe('B-editado')
    expect(m.originals['p/b.ts']).toBe('B-editado')
  })

  it('guarda o selo de merge pendente só quando há', () => {
    expect(captureSession({ ...base, mergePending: true }).mergePending).toBe(true)
    expect('mergePending' in captureSession(base)).toBe(false)
  })

  it('arquivo que sumiu sai das abas, a não ser que tenha alteração do dev (o texto dele não se perde)', () => {
    const s = captureSession(base)
    const m = mergeSessionWithDisk(s, { 'p/a.ts': null, 'p/b.ts': null, 'p/c.ts': 'C1' })
    expect(m.missing).toEqual(['p/a.ts'])
    expect(m.openFiles).toEqual(['p/b.ts', 'p/c.ts'])
    expect(m.contents['p/b.ts']).toBe('B-editado')
    expect(m.originals['p/b.ts']).toBe('') // continua "alterado": salvar recria o arquivo
  })

  it('a aba ativa que sumiu passa para a última aberta', () => {
    const s = { ...captureSession(base), activeFile: 'p/a.ts' }
    const m = mergeSessionWithDisk(s, { 'p/a.ts': null, 'p/b.ts': 'B1', 'p/c.ts': 'C1' })
    expect(m.activeFile).toBe('p/c.ts')
  })

  it('sem abas, sem aba ativa', () => {
    const s = captureSession({ ...base, openFiles: [], activeFile: null })
    expect(mergeSessionWithDisk(s, {}).activeFile).toBeNull()
  })
})
