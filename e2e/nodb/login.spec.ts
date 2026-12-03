import { test, expect, type APIRequestContext } from '@playwright/test'
import { createHmac, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { NODB } from '../playwright.nodb.config'

/**
 * Login e Central de Downloads do app Node exportado, SEM banco (o banco do app aponta para uma porta morta).
 * A sessão é o cookie "mb_session" = base64url(JSON) + "." + base64url(HMAC-SHA256 com MB_SESSION_SECRET): o teste monta sessões
 * válidas e inválidas com o mesmo formato do app e confere o que o proxy, as páginas e a API deixam passar.
 */
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
const sign = (payload: object, secret = NODB.sessionSecret) => { const body = b64(JSON.stringify(payload)); return body + '.' + b64(createHmac('sha256', secret).update(body).digest()) }
const now = () => Math.floor(Date.now() / 1000)
const session = (email: string, over: { exp?: number; secret?: string } = {}) => sign({ email, name: email.split('@')[0], exp: over.exp ?? now() + 3600 }, over.secret)

const ANA = 'ana@e2e.test'
const BIA = 'bia@e2e.test'
const dir = NODB.exportDir

type Seed = { id: string; fileName: string; owner: string; content: string }
function seed(owner: string, name: string, content: string): Seed {
  const id = randomUUID()
  const fileName = `${name}-20261203-120000-ab12.csv`
  fs.writeFileSync(path.join(dir, fileName), content)
  fs.writeFileSync(path.join(dir, fileName + '.meta.json'), JSON.stringify({
    id, fileName, fileType: 'csv', recordCount: 2, fileSize: content.length, screen: name, screenTitle: 'Automação: ' + name, owner, createdAt: new Date().toISOString(),
  }))
  return { id, fileName, owner, content }
}

let ana: Seed, bia: Seed

test.beforeAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  ana = seed(ANA, 'relatorioana', 'Empresa\nAcme\nBeta\n')
  bia = seed(BIA, 'relatoriobia', 'Empresa\nGama\nDelta\n')
})

const get = (request: APIRequestContext, url: string, cookie?: string) =>
  request.get(url, { maxRedirects: 0, headers: cookie ? { cookie: 'mb_session=' + cookie } : {} })
const goesToLogin = (status: number, location: string | undefined) => status >= 300 && status < 400 && (location || '').includes('/login')

test.describe('sessão assinada: quem entra e quem é barrado', () => {
  test('sem sessão: páginas e API redirecionam ao login, guardando a página pedida', async ({ request }) => {
    const r = await get(request, '/clientes')
    expect(goesToLogin(r.status(), r.headers()['location'])).toBe(true)
    expect(r.headers()['location']).toContain('redirect=%2Fclientes')
    const api = await get(request, `/api/downloads/${ana.id}`)
    expect(goesToLogin(api.status(), api.headers()['location'])).toBe(true)
  })

  test('a tela de login abre com e-mail e senha', async ({ page }) => {
    await page.goto('/login')
    await expect(page.locator('input[type="email"], input[name="email"]').first()).toBeVisible()
    await expect(page.locator('input[type="password"]').first()).toBeVisible()
  })

  test('cookie inventado, com assinatura errada, de outro segredo, adulterado ou vencido: todos recusados', async ({ request }) => {
    const valido = session(ANA)
    const [corpo, assinatura] = valido.split('.')
    const adulterado = b64(JSON.stringify({ email: BIA, exp: now() + 3600 })) + '.' + assinatura // payload trocado, assinatura da Ana
    const casos: Record<string, string> = {
      'texto qualquer': 'abc.def',
      'só o e-mail em base64 (formato antigo)': Buffer.from(ANA).toString('base64'),
      'assinatura trocada': corpo + '.' + b64('assinatura-falsa'),
      'segredo de outro app': session(ANA, { secret: 'outro-segredo-de-outro-app-32-chars!!' }),
      'payload adulterado (outro e-mail)': adulterado,
      'sessão vencida': session(ANA, { exp: now() - 60 }),
    }
    for (const [nome, cookie] of Object.entries(casos)) {
      const r = await get(request, '/clientes', cookie)
      expect(goesToLogin(r.status(), r.headers()['location']), nome).toBe(true)
    }
  })

  test('sessão válida passa pelo proxy (não vai ao login)', async ({ request }) => {
    const r = await get(request, '/downloads', session(ANA))
    expect(r.status()).toBe(200)
  })

  test('login sem e-mail e senha não cria sessão', async ({ request }) => {
    const r = await request.post('/api/login', { maxRedirects: 0, form: { email: '', password: '' } })
    expect(r.status()).toBeGreaterThanOrEqual(300)
    expect(r.status()).toBeLessThan(400)
    expect(r.headers()['location']).toContain('/login?error=')
    expect(r.headers()['set-cookie'] || '').not.toContain('mb_session=ey')
  })

  test('login com o banco fora do ar falha de forma segura: volta ao login e não abre sessão', async ({ request }) => {
    const r = await request.post('/api/login', { maxRedirects: 0, form: { email: ANA, password: 'senha-qualquer' } })
    expect(r.status()).toBeGreaterThanOrEqual(300)
    expect(r.status()).toBeLessThan(400)
    expect(r.headers()['location']).toContain('/login?error=')
    const cookie = r.headers()['set-cookie'] || ''
    expect(/mb_session=[^;]+\./.test(cookie) && !/mb_session=;|Max-Age=0|expires=Thu, 01 Jan 1970/i.test(cookie)).toBe(false)
  })
})

test.describe('Central de Downloads: cada pessoa vê só os arquivos dela', () => {
  test('a Ana vê o arquivo dela e não o da Bia', async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'mb_session', value: session(ANA), url: baseURL! }])
    await page.goto('/downloads')
    await expect(page.getByText(ana.fileName)).toBeVisible()
    await expect(page.getByText(bia.fileName)).toHaveCount(0)
  })

  test('a Bia vê o arquivo dela e não o da Ana', async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'mb_session', value: session(BIA), url: baseURL! }])
    await page.goto('/downloads')
    await expect(page.getByText(bia.fileName)).toBeVisible()
    await expect(page.getByText(ana.fileName)).toHaveCount(0)
  })

  test('baixar: o dono recebe o arquivo com o tipo certo; o outro usuário recebe 404; sem sessão vai ao login', async ({ request }) => {
    const dono = await get(request, `/api/downloads/${ana.id}`, session(ANA))
    expect(dono.status()).toBe(200)
    expect(dono.headers()['content-type']).toContain('text/csv')
    expect(dono.headers()['content-disposition']).toContain(ana.fileName)
    expect(await dono.text()).toBe(ana.content)
    const outro = await get(request, `/api/downloads/${ana.id}`, session(BIA))
    expect(outro.status()).toBe(404)
    const anonimo = await get(request, `/api/downloads/${ana.id}`)
    expect(goesToLogin(anonimo.status(), anonimo.headers()['location'])).toBe(true)
  })

  test('id fora do formato nunca devolve arquivo de outra pasta', async ({ request }) => {
    for (const id of ['..%2F..%2F.env.local', '%2e%2e%2fpackage.json', 'x'.repeat(300)]) {
      const r = await get(request, `/api/downloads/${id}`, session(ANA))
      expect([400, 404, 308]).toContain(r.status())
      expect(await r.text()).not.toContain('DATABASE_URL')
    }
  })

  test('excluir: só o dono exclui; o arquivo some do disco', async ({ request }) => {
    const alheio = await request.delete(`/api/downloads/${bia.id}`, { maxRedirects: 0, headers: { cookie: 'mb_session=' + session(ANA) } })
    expect(alheio.status()).toBe(404)
    expect(fs.existsSync(path.join(dir, bia.fileName))).toBe(true)
    const proprio = await request.delete(`/api/downloads/${ana.id}`, { maxRedirects: 0, headers: { cookie: 'mb_session=' + session(ANA) } })
    expect(proprio.status()).toBe(200)
    expect(fs.existsSync(path.join(dir, ana.fileName))).toBe(false)
    const depois = await get(request, `/api/downloads/${ana.id}`, session(ANA))
    expect(depois.status()).toBe(404)
  })
})
