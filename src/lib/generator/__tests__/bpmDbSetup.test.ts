import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { bpmTableDdl, BPM_TABLES } from '../layers/bpm'
import { setupScriptSource } from '../emitter/access-admin'

// App SÓ com automações (sem gestão de acesso): o mesmo npm run db:setup cria as tabelas mb_bpm_* a partir de db/automacoes.json.
// Roda o script gerado de verdade, com um "pg" de mentira que registra os comandos.
const FAKE_PG = [
  'class Client {',
  '  constructor(o) { this.o = o }',
  '  async connect() {}',
  '  async end() {}',
  '  async query(s) {',
  "    if (/COUNT[(][*][)]/.test(s)) {",
  "      if (process.env.FAKE_TABLES !== '1') throw new Error('relação não existe')",
  "      return { rows: [{ count: '3' }] }",
  '    }',
  "    console.log('SQL: ' + s.split(String.fromCharCode(10))[0].slice(0, 70))",
  '    return { rows: [] }',
  '  }',
  '}',
  'module.exports = { Client }',
].join('\n')

describe('scripts/setup-access.mjs em app só com automações', () => {
  let dir = ''
  const run = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, ['scripts/setup-access.mjs', ...args], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, DATABASE_URL: 'postgres://crm:x@localhost:5432/crm', FAKE_TABLES: '1', ...env },
    })
    if (r.status !== 0) throw new Error('status ' + r.status + ' | ' + r.stderr + ' | ' + r.stdout)
    return r.stdout
  }

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'mb-setup-bpm-'))
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    mkdirSync(join(dir, 'db'), { recursive: true })
    writeFileSync(join(dir, 'scripts', 'setup-access.mjs'), setupScriptSource('postgres'))
    // só o plano das automações: NÃO existe db/access-control.json
    writeFileSync(join(dir, 'db', 'automacoes.json'), JSON.stringify({ statements: bpmTableDdl('postgres'), tables: BPM_TABLES }))
    mkdirSync(join(dir, 'node_modules', 'pg'), { recursive: true })
    writeFileSync(join(dir, 'node_modules', 'pg', 'index.js'), FAKE_PG)
    writeFileSync(join(dir, 'package.json'), '{"type":"commonjs"}')
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('cria mb_bpm_runs e mb_bpm_locks (sem o plano de acesso)', () => {
    const out = run([])
    expect(out).toContain('SQL: CREATE TABLE IF NOT EXISTS mb_bpm_runs')
    expect(out).toContain('SQL: CREATE TABLE IF NOT EXISTS mb_bpm_locks')
    expect(out).toContain('Tabelas prontas (PostgreSQL): mb_bpm_runs, mb_bpm_locks.')
  })

  it('--check confere as tabelas das automações sem alterar nada', () => {
    const ok = run(['--check'])
    expect(ok).toContain('MB_ACCESS_CHECK exists 3')
    expect(ok).not.toContain('SQL:')
    expect(run(['--check'], { FAKE_TABLES: '0' })).toContain('MB_ACCESS_CHECK missing')
  })

  it('com um administrador (DB_SETUP_URL), dá acesso ao usuário do app nas duas tabelas', () => {
    const out = run([], { DB_SETUP_URL: 'postgres://admin:x@localhost:5432/crm' })
    expect(out).toContain('Acesso concedido ao usuário do app: crm.')
  })
})
