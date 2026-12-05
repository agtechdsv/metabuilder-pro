import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import git from 'isomorphic-git'
import { filesToRemove, executablePaths } from '../syncPlan'

/**
 * O que a sincronização da IDE espera do isomorphic-git (a mesma biblioteca e os mesmos passos de localSyncManager, aqui com o disco do Node):
 * tirar do upstream o que deixou de ser gerado faz o arquivo sair do ramo do dev quando ele não mexeu; se mexeu, a mesclagem acusa conflito;
 * e o mvnw entra no Git com o bit de execução.
 */
const author = { name: 'Teste', email: 't@exemplo.com' }
let dir = ''
const write = (p: string, c: string) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), c) }
const exists = (p: string) => fs.existsSync(path.join(dir, p))

async function commitFiles(files: Record<string, string>, remove: string[] = [], message = 'x') {
  for (const [p, c] of Object.entries(files)) { write(p, c); await git.add({ fs, dir, filepath: p }) }
  for (const p of remove) { await git.remove({ fs, dir, filepath: p }); fs.rmSync(path.join(dir, p), { force: true }) }
  return git.commit({ fs, dir, author, message })
}

describe('sincronização com Git de verdade (isomorphic-git)', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-sync-'))
    await git.init({ fs, dir, defaultBranch: 'local' })
    await commitFiles({ '.gitignore': 'node_modules\n', '.metabuilder': 'x' }, [], 'inicio')
    await git.branch({ fs, dir, ref: 'upstream' })
    // 1ª geração: dois arquivos de ações, um deles com nome de UUID
    await git.checkout({ fs, dir, ref: 'upstream', force: true })
    await commitFiles({ 'app/actions/clientes.ts': 'v1', 'app/actions/1ad7cf75.ts': 'copia', 'app/page.tsx': 'p1' }, [], 'gerado 1')
    // o dev incorpora
    await git.checkout({ fs, dir, ref: 'local', force: true })
    await git.merge({ fs, dir, ours: 'local', theirs: 'upstream', author, fastForward: true })
    await git.checkout({ fs, dir, ref: 'local', force: true })
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  async function regenerateWithout(removedFiles: string[]) {
    await git.checkout({ fs, dir, ref: 'upstream', force: true })
    const remove = filesToRemove(['app/actions/clientes.ts', 'app/actions/1ad7cf75.ts', 'app/page.tsx'], ['app/actions/clientes.ts', 'app/page.tsx'])
    expect(remove).toEqual(removedFiles)
    await commitFiles({ 'app/actions/clientes.ts': 'v2' }, remove, 'gerado 2')
    await git.checkout({ fs, dir, ref: 'local', force: true })
  }

  it('arquivo que o dev não editou sai do ramo dele (e do disco) na mesclagem', async () => {
    await regenerateWithout(['app/actions/1ad7cf75.ts'])
    await git.branch({ fs, dir, ref: 'sync-sandbox', force: true })
    await git.checkout({ fs, dir, ref: 'sync-sandbox' })
    await git.merge({ fs, dir, ours: 'sync-sandbox', theirs: 'upstream', author, abortOnConflict: false })
    await git.checkout({ fs, dir, ref: 'sync-sandbox', force: true })
    const files = await git.listFiles({ fs, dir, ref: 'sync-sandbox' })
    expect(files).not.toContain('app/actions/1ad7cf75.ts')
    expect(files).toContain('app/actions/clientes.ts')
    expect(exists('app/actions/1ad7cf75.ts')).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'app/actions/clientes.ts'), 'utf8')).toBe('v2')
  })

  it('arquivo que o dev editou não some em silêncio: a mesclagem acusa conflito', async () => {
    await commitFiles({ 'app/actions/1ad7cf75.ts': 'editado pelo dev' }, [], 'edicao do dev')
    await regenerateWithout(['app/actions/1ad7cf75.ts'])
    await git.branch({ fs, dir, ref: 'sync-sandbox', force: true })
    await git.checkout({ fs, dir, ref: 'sync-sandbox' })
    let conflict = false
    try {
      await git.merge({ fs, dir, ours: 'sync-sandbox', theirs: 'upstream', author, abortOnConflict: false })
    } catch (e: any) {
      conflict = /conflict/i.test(String(e?.code || e?.message))
    }
    const files = await git.listFiles({ fs, dir, ref: 'sync-sandbox' })
    // ou a mesclagem para com conflito, ou o arquivo editado continua no ramo do dev: nunca some sem aviso
    expect(conflict || files.includes('app/actions/1ad7cf75.ts')).toBe(true)
  })

  it('arquivo criado pelo dev nunca é tocado', async () => {
    await commitFiles({ 'NOTAS.md': 'meu arquivo' }, [], 'do dev')
    await regenerateWithout(['app/actions/1ad7cf75.ts'])
    await git.branch({ fs, dir, ref: 'sync-sandbox', force: true })
    await git.checkout({ fs, dir, ref: 'sync-sandbox' })
    await git.merge({ fs, dir, ours: 'sync-sandbox', theirs: 'upstream', author, abortOnConflict: false })
    await git.checkout({ fs, dir, ref: 'sync-sandbox', force: true })
    expect(await git.listFiles({ fs, dir, ref: 'sync-sandbox' })).toContain('NOTAS.md')
    expect(exists('NOTAS.md')).toBe(true)
  })

  it('mvnw entra no Git com o bit de execução (100755), mesmo sem o bit no disco', async () => {
    await git.checkout({ fs, dir, ref: 'upstream', force: true })
    write('backend/mvnw', '#!/bin/sh\necho ok\n')
    await git.add({ fs, dir, filepath: 'backend/mvnw' })
    for (const filepath of executablePaths(['backend/mvnw', 'app/page.tsx'])) {
      const oid = await git.writeBlob({ fs, dir, blob: new TextEncoder().encode('#!/bin/sh\necho ok\n') })
      await git.updateIndex({ fs, dir, filepath, oid, mode: 0o100755, add: true })
    }
    const head = await git.commit({ fs, dir, author, message: 'mvnw' })
    const tree = await git.readTree({ fs, dir, oid: head, filepath: 'backend' })
    expect(tree.tree.find(e => e.path === 'mvnw')?.mode).toBe('100755')
  })
})

describe('package-lock.json depois do npm install (commitLockfiles)', () => {
  it('os estados que a IDE usa: novo = *added, versionado = unmodified, mudou = *modified, ausente = absent', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-lock-'))
    try {
      await git.init({ fs, dir: d, defaultBranch: 'local' })
      expect(await git.status({ fs, dir: d, filepath: 'package-lock.json' })).toBe('absent')
      fs.writeFileSync(path.join(d, 'package-lock.json'), '{"v":1}')
      expect(await git.status({ fs, dir: d, filepath: 'package-lock.json' })).toBe('*added')
      await git.add({ fs, dir: d, filepath: 'package-lock.json' })
      await git.commit({ fs, dir: d, author, message: 'lock' })
      expect(await git.status({ fs, dir: d, filepath: 'package-lock.json' })).toBe('unmodified')
      // tamanho diferente: o isomorphic-git compara pelo tamanho e pela data, e na mesma fração de segundo só o tamanho denuncia a mudança
      fs.writeFileSync(path.join(d, 'package-lock.json'), '{"v":2,"x":true}')
      expect(await git.status({ fs, dir: d, filepath: 'package-lock.json' })).toBe('*modified')
    } finally { fs.rmSync(d, { recursive: true, force: true }) }
  })
})
