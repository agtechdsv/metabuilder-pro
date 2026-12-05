import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sessionRefreshSource } from '../emitter/auth-flow'

/**
 * Releitura do cadastro da sessão (lib/session-refresh.ts do app exportado). Achado no primeiro login do vendas-pg-node em 05/12/2026:
 * montar as permissões (loadAccess) lê grupos e vínculos pelas ações, que aplicam as regras por linha e pedem o usuário da sessão de novo
 * (secureSelect -> currentAccess -> getSessionUser -> refreshSessionUser). Sem a trava, cada volta relia "usuarios", sem fim.
 */
describe('releitura da sessão não entra em ciclo', () => {
  const dir = join(__dirname, '.tmp-session-refresh')
  let mod: any
  const calls = { find: 0 }

  beforeAll(async () => {
    mkdirSync(dir, { recursive: true })
    const src = sessionRefreshSource([{ dbColumn: 'ativo' }], 'email', true)
      .replace("from '@/lib/auth-user'", "from './auth-user.mjs'")
      .replace("from '@/lib/access-control'", "from './access-control.mjs'")
      .replace("from '@/lib/table-guard'", "from './table-guard.mjs'")
      .replace("import type { SessionUser } from './session'\n", 'type SessionUser = any\n')
    writeFileSync(join(dir, 'session-refresh.ts'), src)
    writeFileSync(join(dir, 'table-guard.mjs'), 'export const asSystem = (fn) => fn()\n')
    writeFileSync(join(dir, 'auth-user.mjs'),
      "export const calls = globalThis.__testCalls\nexport async function findAuthUsers(email) { calls.find++; await new Promise(r => setTimeout(r, 5)); return [{ email, ativo: true }] }\n")
    // como as ações reais: montar as permissões pede o usuário da sessão de novo (regras por linha)
    writeFileSync(join(dir, 'access-control.mjs'),
      "export async function loadAccess(row) { const m = await import('./session-refresh.ts'); const again = await m.refreshSessionUser({ email: row.email }); return { no: [], ro: [], wt: [], gr: again ? ['ok'] : [] } }\n")
    ;(globalThis as any).__testCalls = calls
    delete (globalThis as any).__mbSessionRefresh
    delete (globalThis as any).__mbSessionRefreshInflight
    mod = await import(/* @vite-ignore */ pathToFileURL(join(dir, 'session-refresh.ts')).href)
  })
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); delete (globalThis as any).__testCalls })

  it('lê o cadastro uma vez, mesmo com a montagem das permissões pedindo a sessão de novo', async () => {
    const u = await mod.refreshSessionUser({ email: 'ana@x.com' })
    expect(u).toMatchObject({ email: 'ana@x.com', acc: { gr: ['ok'] } })
    expect(calls.find).toBe(1)
  })

  it('pedidos simultâneos de outro usuário esperam a mesma releitura; dentro do minuto, nada é relido', async () => {
    calls.find = 0
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => mod.refreshSessionUser({ email: 'bia@x.com' })))
    expect(all.every((u: any) => u && u.email === 'bia@x.com')).toBe(true)
    expect(calls.find).toBe(1)
    await mod.refreshSessionUser({ email: 'bia@x.com' })
    expect(calls.find).toBe(1)
  })
})
