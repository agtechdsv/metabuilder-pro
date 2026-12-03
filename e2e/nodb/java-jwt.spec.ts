import { test, expect } from '@playwright/test'
import { createHmac } from 'node:crypto'
import { NODB } from '../playwright.nodb.config'

/**
 * Segurança do backend Java Spring (JWT), SEM banco: o backend sobe com o banco apontado para uma porta morta e o teste confere
 * o que o filtro de JWT aceita e recusa. O token é montado como o frontend monta (jose: HS256, subject, iat e exp, mesmo segredo),
 * então estes testes também provam que o jjwt do backend lê o token que o frontend assina.
 * A prova de que o token é aceito usa /api/auth/me, que não consulta o banco (uma rota de dados, sem banco, falha com erro do Spring que o filtro de erro mascara como 403).
 */
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
const now = () => Math.floor(Date.now() / 1000)
function jwt(over: { secret?: string; alg?: 'HS256' | 'HS384' | 'HS512'; sub?: string; exp?: number; payload?: object } = {}) {
  const alg = over.alg ?? 'HS256'
  const head = b64(JSON.stringify({ alg }))
  const body = b64(JSON.stringify(over.payload ?? { sub: over.sub ?? 'mb-frontend', iat: now(), exp: over.exp ?? now() + 3600 }))
  const hash = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' }[alg]
  return `${head}.${body}.${b64(createHmac(hash, over.secret ?? NODB.jwtSecret).update(`${head}.${body}`).digest())}`
}
const bearer = (t: string) => ({ Authorization: 'Bearer ' + t })
const barrado = (s: number) => s === 401 || s === 403

test.describe('JWT do backend Java: o que passa e o que é barrado', () => {
  test('a API recusa chamada sem token, com lixo no lugar do token e com cabeçalho fora do padrão', async ({ request }) => {
    expect(barrado((await request.get('/api/clientes')).status())).toBe(true)
    expect(barrado((await request.get('/api/clientes', { headers: bearer('lixo') })).status())).toBe(true)
    expect(barrado((await request.get('/api/clientes', { headers: bearer('a.b.c') })).status())).toBe(true)
    expect(barrado((await request.get('/api/clientes', { headers: { Authorization: 'Basic dXNlcjpwYXNz' } })).status())).toBe(true)
  })

  test('token assinado como o frontend assina é aceito: /api/auth/me devolve o usuário (sem consultar o banco)', async ({ request }) => {
    const r = await request.get('/api/auth/me', { headers: bearer(jwt({ sub: 'ana@e2e.test' })) })
    expect(r.status()).toBe(200)
    const corpo = await r.json()
    expect(corpo.authenticated).toBe(true)
    expect(corpo.principal).toBe('ana@e2e.test')
  })

  test('o mesmo token com o segredo errado, vencido ou adulterado não é aceito em /api/auth/me', async ({ request }) => {
    for (const t of [jwt({ secret: 'outro-segredo-jwt-de-outro-app-32-caracteres' }), jwt({ exp: now() - 60 }), jwt().slice(0, -3) + 'abc']) {
      expect(barrado((await request.get('/api/auth/me', { headers: bearer(t) })).status())).toBe(true)
    }
  })

  test('token de outro segredo, vencido, sem assinatura (alg none) e com outro algoritmo são barrados', async ({ request }) => {
    const casos: Record<string, string> = {
      'segredo de outro app': jwt({ secret: 'outro-segredo-jwt-de-outro-app-32-caracteres' }),
      'vencido': jwt({ exp: now() - 60 }),
      'alg none (sem assinatura)': b64(JSON.stringify({ alg: 'none' })) + '.' + b64(JSON.stringify({ sub: 'mb-frontend', exp: now() + 3600 })) + '.',
      'alg none com assinatura vazia e lixo': b64(JSON.stringify({ alg: 'none', typ: 'JWT' })) + '.' + b64(JSON.stringify({ sub: 'x', exp: now() + 3600 })) + '.xyz',
      'HS512 com chave curta demais para o algoritmo': jwt({ alg: 'HS512' }),
      'assinatura adulterada': jwt().split('.').slice(0, 2).join('.') + '.' + b64('falsa'),
    }
    for (const [nome, t] of Object.entries(casos)) {
      const r = await request.get('/api/clientes', { headers: bearer(t) })
      expect(barrado(r.status()), `${nome}: status ${r.status()}`).toBe(true)
    }
  })

  test('payload trocado com a assinatura de outro token é barrado', async ({ request }) => {
    const [h, , s] = jwt().split('.')
    const forjado = `${h}.${b64(JSON.stringify({ sub: 'admin', iat: now(), exp: now() + 99999 }))}.${s}`
    expect(barrado((await request.get('/api/clientes', { headers: bearer(forjado) })).status())).toBe(true)
  })

  test('o login por esta API continua desativado (501) e /api/auth/me exige token', async ({ request }) => {
    const login = await request.post('/api/auth/login', { data: { email: 'a@a.com', password: 'x' } })
    expect(login.status()).toBe(501)
    expect(barrado((await request.get('/api/auth/me')).status())).toBe(true)
  })

  test('escrita sem token é barrada (criar, editar e excluir)', async ({ request }) => {
    expect(barrado((await request.post('/api/clientes', { data: { nome_empresa: 'X' } })).status())).toBe(true)
    expect(barrado((await request.put('/api/clientes/1', { data: { nome_empresa: 'X' } })).status())).toBe(true)
    expect(barrado((await request.delete('/api/clientes/1')).status())).toBe(true)
  })
})

test.describe('documentação da API (springdoc 2.8) quando ligada', () => {
  test('/api-docs responde e lista as rotas do projeto', async ({ request }) => {
    const r = await request.get('/api-docs')
    expect(r.status()).toBe(200)
    const doc = await r.json()
    expect(doc.openapi).toMatch(/^3\./)
    expect(Object.keys(doc.paths).some(p => p.startsWith('/api/clientes'))).toBe(true)
  })
})
