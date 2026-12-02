import { describe, it, expect } from 'vitest'
import { BACKUP_MAX_FILE_CHARS, backupToSession, parseBackup, pickBackupFiles, serializeBackup } from '../sessionBackup'

const dirty = { 'p/a.ts': { content: 'A2', original: 'A1' }, 'p/b.ts': { content: 'B2', original: 'B1' } }

describe('cópia de segurança do texto não salvo', () => {
  it('serializa só quando há arquivo alterado (null manda apagar a cópia antiga)', () => {
    expect(serializeBackup({})).toBeNull()
    const raw = serializeBackup(dirty, new Date('2026-12-02T10:00:00Z'))!
    expect(JSON.parse(raw)).toEqual({ version: 1, savedAt: '2026-12-02T10:00:00.000Z', files: dirty })
  })

  it('arquivo grande demais fica de fora; se só sobrou ele, não há o que guardar', () => {
    const big = 'x'.repeat(BACKUP_MAX_FILE_CHARS + 1)
    const { files, skipped } = pickBackupFiles({ ...dirty, 'p/grande.sql': { content: big, original: '' } })
    expect(Object.keys(files)).toEqual(['p/a.ts', 'p/b.ts'])
    expect(skipped).toEqual(['p/grande.sql'])
    expect(serializeBackup({ 'p/grande.sql': { content: big, original: '' } })).toBeNull()
  })

  it('lê a cópia que gravou', () => {
    const raw = serializeBackup(dirty, new Date('2026-12-02T10:00:00Z'))!
    const b = parseBackup(raw)!
    expect(b.files).toEqual(dirty)
    expect(b.savedAt).toBe('2026-12-02T10:00:00.000Z')
  })

  it('lê com tolerância: lixo, versão desconhecida e arquivo mal formado viram null ou são descartados', () => {
    expect(parseBackup(null)).toBeNull()
    expect(parseBackup('')).toBeNull()
    expect(parseBackup('{quebrado')).toBeNull()
    expect(parseBackup(JSON.stringify({ version: 99, files: dirty }))).toBeNull()
    expect(parseBackup(JSON.stringify({ version: 1, files: null }))).toBeNull()
    expect(parseBackup(JSON.stringify({ version: 1, files: { 'p/a.ts': { content: 1 } } }))).toBeNull()
    const mixed = parseBackup(JSON.stringify({ version: 1, files: { 'p/a.ts': dirty['p/a.ts'], 'p/ruim.ts': { content: 'só o texto' } } }))!
    expect(Object.keys(mixed.files)).toEqual(['p/a.ts'])
  })

  it('vira uma sessão que abre as abas dos arquivos alterados', () => {
    const s = backupToSession(parseBackup(serializeBackup(dirty)!)!)
    expect(s.openFiles).toEqual(['p/a.ts', 'p/b.ts'])
    expect(s.activeFile).toBe('p/a.ts')
    expect(s.dirty).toEqual(dirty)
    expect(s.expanded).toEqual([])
  })
})
