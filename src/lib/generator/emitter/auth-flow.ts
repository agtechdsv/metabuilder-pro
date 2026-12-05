import { generateDownloadsLayer } from '../layers/downloads'
import { AppAST } from '../ast'
import { T } from '../layers/design-tokens'
import { getGeneratorDictionary } from '../i18n'
import { getAccessDictionary } from '../accessI18n'
import { LDAP_LIB_SOURCE } from './ldap-auth'
import { rlsAttrColumns } from '../../bi/access'
import { modelPolicyAttrColumns } from '../layers/access'
import { bpmPublicPaths } from '../layers/bpm'

/**
 * lib/auth-user.ts do app exportado: busca o usuário (com a senha) para o login. Fica FORA de app/actions de propósito: arquivos "use server"
 * viram endpoints que o navegador pode chamar, e a senha/hash da tabela de login não pode sair por eles.
 */
/**
 * Coluna que diz se o usuário está ativo, procurada na tabela de login pelo nome (ativo, active, inativo, bloqueado...).
 * Devolve o trecho que vai dentro da rota de login: só bloqueia valor explicitamente "desligado" (false, 0, N, inativo...); vazio (null) segue como ativo.
 */
export function inactiveUserCheck(fields: Array<{ dbColumn: string }>): string {
  const names = fields.map(f => String(f.dbColumn))
  const find = (cands: string[]) => names.find(n => cands.includes(n.toLowerCase()))
  const positive = find(['ativo', 'is_active', 'active', 'habilitado', 'enabled', 'situacao_ativa'])
  const negative = find(['inativo', 'is_inactive', 'inactive', 'bloqueado', 'is_blocked', 'blocked', 'desativado', 'disabled'])
  if (!positive && !negative) return ''
  const col = (positive || negative)!
  const camel = col.replace(/_([a-z0-9])/g, (_m, c) => c.toUpperCase())
  const read = `user?.['${col}'] ?? user?.['${col.toLowerCase()}'] ?? user?.['${col.toUpperCase()}'] ?? user?.['${camel}']`
  return `
    // usuário desativado no cadastro não entra (só depois de conferir a senha, para não revelar quais e-mails existem)
    const statusValue: any = ${read}
    const statusText = String(statusValue ?? '').trim().toLowerCase()
    const isOff = statusValue === false || ['0', 'false', 'f', 'n', 'não', 'nao', 'no', 'inativo', 'inactive'].includes(statusText)
    const isOn = statusValue === true || ['1', 'true', 't', 's', 'sim', 'y', 'yes', 'ativo', 'active'].includes(statusText)
    ${positive ? 'if (isOff) {' : 'if (isOn) {'}
      return NextResponse.redirect(new URL('/login?error=inactive', request.url))
    }
`
}

function authUserLibSource(ast: AppAST, authModel: { dbTable: string; name: string; fields: Array<{ dbColumn: string }> }, emailCol: string): string {
  const col = authModel.fields.find(f => String(f.dbColumn).toLowerCase() === emailCol.toLowerCase())?.dbColumn || emailCol
  const table = authModel.dbTable || authModel.name
  const head = '// ARQUIVO GERADO pelo MetaBuilder — só roda no servidor (rota de login). NÃO mover para app/actions: lá o navegador poderia chamar.\n'
  // frontend do app Java: a senha é conferida no backend (o hash nunca sai da API); o cadastro vem pelo e-mail exato
  if (ast.restBackend) return JAVA_AUTH_USER_SOURCE
  switch (ast.dbStack) {
    case 'supabase':
      return head + `import { createClient } from '@/app/actions/db'

export async function findAuthUsers(email: string): Promise<any[]> {
  const supabase = await createClient()
  const { data, error } = await supabase.from('${table}').select('*').eq('${col}', email)
  if (error) throw new Error(error.message)
  return data || []
}
`
    case 'oracle':
      return head + `import { query } from '@/app/actions/db'

export async function findAuthUsers(email: string): Promise<any[]> {
  return await query('SELECT * FROM "${table}" WHERE "${col}" = :val', { val: email })
}
`
    case 'mysql':
      return head + `import { query } from '@/app/actions/db'

export async function findAuthUsers(email: string): Promise<any[]> {
  return await query('SELECT * FROM \\\`${table}\\\` WHERE \\\`${col}\\\` = ?', [email])
}
`
    case 'sqlserver':
      return head + `import { getPool } from '@/app/actions/db'

export async function findAuthUsers(email: string): Promise<any[]> {
  const pool = await getPool()
  const result = await pool.request().input('val', email).query('SELECT * FROM [${table}] WHERE [${col}] = @val')
  return result.recordset
}
`
    default: {
      const ref = table.includes('.') ? table.split('.').map(x => '"' + x + '"').join('.') : '"' + table + '"'
      return head + `import { query } from '@/app/actions/db'

export async function findAuthUsers(email: string): Promise<any[]> {
  const res = await query('SELECT * FROM ${ref} WHERE "${col}" = $1', [email])
  return res.rows
}
`
    }
  }
}

function toCamel(str: string): string {
  return str
    .replace(/[^a-zA-Z0-9]+(.)/g, (_m, c) => c.toUpperCase())
    .replace(/^[A-Z]/, (m) => m.toLowerCase())
}

/** Código de lib/session.ts do app exportado: sessão assinada com HMAC-SHA256 (Web Crypto, serve o proxy e o servidor). */
export const SESSION_LIB_SOURCE = `// ARQUIVO GERADO pelo MetaBuilder — sessão assinada (HMAC-SHA256).
// O cookie "mb_session" guarda os dados do usuário e uma assinatura feita com MB_SESSION_SECRET: sem o segredo não dá
// para forjar nem alterar a sessão (antes o cookie era só o e-mail em base64, que qualquer pessoa podia montar).

export const SESSION_COOKIE = 'mb_session'
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7

export interface SessionUser {
  email: string
  name?: string
  /** colunas do cadastro do usuário que as regras de acesso do BI consultam */
  attrs?: Record<string, string>
  /** gestão de acesso: telas bloqueadas (no), só de leitura (ro), tabelas em que o grupo não grava (wt) e nomes dos grupos do usuário (gr) */
  acc?: { no: string[]; ro: string[]; wt: string[]; gr?: string[] }
  /** expira em (segundos desde 1970) */
  exp: number
}

const enc = new TextEncoder()

function toB64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '')
}

function fromB64Url(str: string): ArrayBuffer {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : ''
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out.buffer as ArrayBuffer
}

async function hmacKey(usage: 'sign' | 'verify'): Promise<CryptoKey> {
  const secret = process.env.MB_SESSION_SECRET
  if (!secret || secret.length < 16) {
    throw new Error('MB_SESSION_SECRET não configurado (mínimo 16 caracteres). Defina a variável de ambiente do app.')
  }
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage])
}

export async function signSession(user: Omit<SessionUser, 'exp'>, ttlSeconds = SESSION_TTL_SECONDS): Promise<string> {
  const payload: SessionUser = { ...user, exp: Math.floor(Date.now() / 1000) + ttlSeconds }
  const body = toB64Url(enc.encode(JSON.stringify(payload)))
  const sig = await crypto.subtle.sign('HMAC', await hmacKey('sign'), enc.encode(body))
  return body + '.' + toB64Url(sig)
}

/** Devolve o usuário se a assinatura confere e a sessão não expirou; senão null. */
export async function verifySession(token: string | undefined | null): Promise<SessionUser | null> {
  if (!token) return null
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null
  try {
    // crypto.subtle.verify compara a assinatura em tempo constante
    const ok = await crypto.subtle.verify('HMAC', await hmacKey('verify'), fromB64Url(parts[1]), enc.encode(parts[0]))
    if (!ok) return null
    const payload = JSON.parse(new TextDecoder().decode(fromB64Url(parts[0]))) as SessionUser
    if (!payload || typeof payload.email !== 'string' || typeof payload.exp !== 'number') return null
    if (payload.exp < Date.now() / 1000) return null
    return payload
  } catch {
    return null
  }
}
`

/** Código de lib/session-server.ts: lê a sessão verificada do cookie da requisição (ações de servidor e rotas). */
export const SESSION_SERVER_SOURCE = `// ARQUIVO GERADO pelo MetaBuilder — usuário da sessão assinada, para uso em ações de servidor e rotas.
import { cookies } from 'next/headers'
import { SESSION_COOKIE, verifySession, type SessionUser } from './session'

export async function getSessionUser(): Promise<SessionUser | null> {
  const store = await cookies()
  return verifySession(store.get(SESSION_COOKIE)?.value)
}
`

export function generateLoginPage(ast: AppAST, files: Map<string, string>, opts: { extraAttrColumns?: string[] } = {}) {
  const d = getGeneratorDictionary(ast.targetLanguage)
  // colunas do cadastro do usuário que as regras de acesso do BI pedem: o login as grava na sessão assinada
  const attrColumns = [...new Set([
    ...ast.routes.flatMap(r => rlsAttrColumns(r.analyticsConfig?.rls)),
    // e as colunas que as regras de acesso por linha das TABELAS pedem
    ...modelPolicyAttrColumns(ast),
    ...(opts.extraAttrColumns || []),
  ])]
  // gestão de acesso: o login calcula o nível de cada tela do grupo do usuário e o grava na sessão assinada
  const hasAccess = !!ast.accessAdmin
  files.set('lib/session.ts', SESSION_LIB_SOURCE)
  files.set('lib/session-server.ts', SESSION_SERVER_SOURCE)

  // trecho do login que assina a sessão; sem o segredo configurado, o login responde "config" em vez de quebrar
  const signBlock = (nameExpr: string, attrsExpr: string, withAcc = false) => `${withAcc && hasAccess ? '    const acc = await loadAccess(user)\n' : ''}    let sessionToken: string
    try {
      sessionToken = await signSession({ email, name: ${nameExpr}, attrs: ${attrsExpr}${withAcc && hasAccess ? ', acc' : ''} })
    } catch (e) {
      console.error('Sessão: ', e)
      return NextResponse.redirect(new URL('/login?error=config', request.url))
    }
`
  const ATTRS_DB_BLOCK = `    // colunas do cadastro que as regras de acesso do BI consultam (sem diferenciar maiúsculas no nome da coluna)
    const attrs: Record<string, string> = {}
    for (const col of ${JSON.stringify(attrColumns)} as string[]) {
      const key = Object.keys(user).find(k => k.toLowerCase() === col.toLowerCase())
      const val = key ? (user as any)[key] : undefined
      if (val !== undefined && val !== null && String(val) !== '') attrs[col] = String(val)
    }
` + signBlock('userName', 'attrs', true)
  const ATTRS_MANAGED_BLOCK = `    const meta: Record<string, any> = (data?.user?.user_metadata as Record<string, any>) || {}
    const attrs: Record<string, string> = {}
    for (const col of ${JSON.stringify(attrColumns)} as string[]) {
      const key = Object.keys(meta).find(k => k.toLowerCase() === col.toLowerCase())
      const val = key ? meta[key] : undefined
      if (val !== undefined && val !== null && String(val) !== '') attrs[col] = String(val)
    }
` + signBlock('undefined', 'attrs')
  const iconFallback = ast.projectName.charAt(0).toUpperCase()
  const projectIconSvg = ast.projectIcon && ast.projectIcon.startsWith('<svg') 
    ? ast.projectIcon 
    : `<span className="text-xl font-bold text-white">${iconFallback}</span>`

  files.set('app/(auth)/login/page.tsx', `import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: '${d.login.title} — ${ast.projectName}',
}

export default async function LoginPage({ searchParams }: { searchParams?: Promise<{ error?: string }> }) {
  const resolvedSearchParams = await searchParams
  const error = resolvedSearchParams?.error
  const errorMessage = error === 'invalid'
    ? '${d.login.err_invalid}'
    : error === 'inactive'
    ? '${d.login.err_inactive}'
    : error === 'locked'
    ? '${d.login.err_locked}'
    : error === 'credentials'
    ? '${d.login.err_credentials}'
    : error === 'server'
    ? '${d.login.err_server}'
    : error === 'config'
    ? '${d.login.err_config}'
${hasAccess ? `    : error === 'setup'
    ? '${getAccessDictionary(ast.targetLanguage).err_setup}'
` : ''}    : null

  return (
    <main className="${T.LOGIN_PAGE}">
      <div className="w-full max-w-[380px] relative z-10">
        {/* Card */}
        <div className="${T.LOGIN_CARD}">
          {/* Logo */}
          <div className="${T.LOGIN_LOGO}">
            ${projectIconSvg}
          </div>

          <h1 className="${T.LOGIN_TITLE}">${d.login.welcome_back}</h1>
          <p className="${T.LOGIN_SUBTITLE}">${d.login.subtitle}</p>

          {errorMessage && (
            <div className="mb-6 p-3.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs font-semibold text-center leading-relaxed">
              {errorMessage}
            </div>
          )}

          {/* Form */}
          <form action="/api/login" method="post" className="space-y-5">
            <div className="space-y-2">
              <label htmlFor="email" className="${T.LOGIN_LABEL}">${d.login.email}</label>
              <input
                id="email"
                name="email"
                type="email"
                required
                placeholder="exemplo@empresa.com"
                className="${T.LOGIN_INPUT}"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="password" className="${T.LOGIN_LABEL}">${d.login.password}</label>
                <a href="#" className="text-[10px] text-indigo-600 dark:text-[#4f46e5] hover:text-indigo-700 dark:hover:text-[#6366f1] transition-colors font-bold uppercase tracking-wide">${d.login.forgot_password}</a>
              </div>
              <div className="relative">
                <input
                  id="password"
                  name="password"
                  type="password"
                  required
                  placeholder="Sua senha secreta"
                  className="${T.LOGIN_INPUT}"
                />
              </div>
            </div>

            <button
              type="submit"
              className="${T.LOGIN_BTN}"
            >
              ${d.login.enter_system}
            </button>
          </form>

          <div className="mt-8 text-center">
            <Link href="/" className="${T.LOGIN_BACK_LINK}">
              ${d.login.back_to_home}
            </Link>
          </div>

          <div className="mt-10 flex items-center justify-center gap-3">
             <div className="h-[1px] w-12 bg-slate-200 dark:bg-[#27272a]/50 transition-colors duration-300"></div>
             <p className="text-center text-[9px] text-slate-400 dark:text-[#52525b] tracking-[0.2em] uppercase font-bold transition-colors duration-300">{${JSON.stringify(String(ast.projectName || ''))}}</p>
             <div className="h-[1px] w-12 bg-slate-200 dark:bg-[#27272a]/50 transition-colors duration-300"></div>
          </div>
        </div>
      </div>
    </main>
  )
}
`)



  // app/api/login/route.ts — define o cookie de sessão
  let loginApiContent = `import { NextResponse } from 'next/server'\nimport { signSession } from '@/lib/session'\n`
  if (hasAccess && ast.authConfig?.authType === 'database') loginApiContent += `import { loadAccess } from '@/lib/access-control'\n`
  // menu e botões do navegador leem este cookie (só para exibir: quem decide é a sessão assinada, no servidor)
  const accCookie = hasAccess && ast.authConfig?.authType === 'database'
    ? `    response.cookies.set('mb_acc', JSON.stringify({ no: acc.no, ro: acc.ro }), {
      httpOnly: false,
      secure: isHttps(request),
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
      path: '/',
    })
`
    : ''
  
  if (ast.authConfig?.authType === 'database') {
    const table = ast.authConfig.tableName || 'usuarios'
    const emailCol = ast.authConfig.emailColumn || 'email'
    const passCol = ast.authConfig.passwordColumn || 'hash_senha'
    const hashFormat = ast.authConfig.hashFormat || 'bcrypt'
    
    const cleanTable = (table || '').toLowerCase().trim().replace(/^.*\./, '')
    const targetTable = (table || '').toLowerCase().trim()
    
    // Procura estritamente o model da tabela de auth pelo nome exato da tabela
    const authModel = 
      ast.models.find(m => (m.dbTable || '').toLowerCase().trim() === targetTable) ||
      ast.models.find(m => (m.name || '').toLowerCase().trim() === targetTable) ||
      ast.models.find(m => (m.dbTable || '').toLowerCase().trim() === cleanTable) ||
      ast.models.find(m => (m.name || '').toLowerCase().trim() === cleanTable)
    
    if (authModel) {
      const restLogin = !!ast.restBackend
      loginApiContent += restLogin ? `import { verifyLogin } from '@/lib/auth-user'\n` : `import { findAuthUsers } from '@/lib/auth-user'\n`
      files.set('lib/auth-user.ts', authUserLibSource(ast, authModel, emailCol))
      // o servidor relê o cadastro (ativo e grupo) a cada minuto: desativar ou mudar o grupo vale sem esperar o fim da sessão de 7 dias
      files.set('lib/session-server.ts', SESSION_SERVER_REFRESH_SOURCE)
      files.set('lib/session-refresh.ts', sessionRefreshSource(authModel.fields, emailCol, hasAccess))
      if (restLogin) {
        // app Java: quem confere a senha é o backend
      } else if (hashFormat === 'bcrypt') {
        // hash bcrypt de uma senha aleatória (custo 10, o mesmo do cadastro): só serve para gastar o mesmo tempo quando o e-mail não existe
        loginApiContent += `import bcrypt from 'bcryptjs'\nconst DUMMY_HASH = '$2b$10$eWyk8hpSQFu.UgpnQa5Xgu5Jq/lgfhhRcXJQkMGmk8INIGOXHeNle'\n`
      } else if (hashFormat === 'md5' || hashFormat === 'sha256') {
        loginApiContent += `import crypto from 'crypto'\n`
      }
      
      loginApiContent += `
export async function POST(request: Request) {
  const formData = await request.formData()
  const email = (formData.get('email') as string || '').trim()
  const password = formData.get('password') as string || ''
  const redirect = safeRedirect(new URL(request.url).searchParams.get('redirect'))

  if (!email || !password) {
    return NextResponse.redirect(new URL('/login?error=credentials', request.url))
  }

  try {
${restLogin ? "    // app Java: o backend confere a senha e devolve o cadastro (sem o hash); null = e-mail ou senha não conferem\n    const user: any = await verifyLogin(email, password)\n    if (!user) {\n      return NextResponse.redirect(new URL('/login?error=invalid', request.url))\n    }\n" : `    const rawRes: any = await findAuthUsers(email)
    const rows = Array.isArray(rawRes) ? rawRes : (rawRes?.content ?? (rawRes ? [rawRes] : []))
    if (!rows || rows.length === 0 || !rows[0]) {
${hashFormat === 'bcrypt' ? '      await bcrypt.compare(password, DUMMY_HASH).catch(() => false) // o mesmo tempo de quem existe: a resposta não revela quais e-mails estão cadastrados\n' : ''}      return NextResponse.redirect(new URL('/login?error=invalid', request.url))
    }
    
    // Procura o usuário exato pelo e-mail caso a API tenha retornado uma lista de registros
    const cleanTargetEmail = email.toLowerCase().trim()
    const user = rows.find((r: any) => {
      const e = String(
        r?.['${emailCol}'] ?? 
        r?.['${emailCol.toLowerCase()}'] ?? 
        r?.['${toCamel(emailCol)}'] ?? 
        r?.email ?? 
        r?.EMAIL ?? 
        ''
      ).toLowerCase().trim()
      return e === cleanTargetEmail
    }) || rows[0]

    if (!user) {
      return NextResponse.redirect(new URL('/login?error=invalid', request.url))
    }

    const foundEmail = String(
      user?.['${emailCol}'] ?? 
      user?.['${emailCol.toLowerCase()}'] ?? 
      user?.['${toCamel(emailCol)}'] ?? 
      user?.email ?? 
      user?.EMAIL ?? 
      ''
    ).toLowerCase().trim()

    if (foundEmail && foundEmail !== cleanTargetEmail) {
      return NextResponse.redirect(new URL('/login?error=invalid', request.url))
    }

    const passCamel = '${toCamel(passCol)}'
    const dbHash = String(
      user['${passCol}'] ?? 
      user[passCamel] ?? 
      user['${passCol.toLowerCase()}'] ?? 
      user['${passCol.toUpperCase()}'] ?? 
      user?.hash_senha ?? 
      user?.hashSenha ?? 
      user?.senha ?? 
      user?.password ?? 
      ''
    )

    let isValid = false
    ${
      hashFormat === 'bcrypt'
        ? `try {
      isValid = await bcrypt.compare(password, dbHash)
    } catch {
      isValid = false // valor que não é um hash bcrypt válido: nunca compara a senha em texto puro
    }`
        : hashFormat === 'sha256'
        ? `const hash = crypto.createHash('sha256').update(password).digest('hex')\n    isValid = (hash.toLowerCase() === dbHash.toLowerCase())`
        : hashFormat === 'md5'
        ? `const hash = crypto.createHash('md5').update(password).digest('hex')\n    isValid = (hash.toLowerCase() === dbHash.toLowerCase())`
        : `isValid = (password === dbHash)`
    }

    if (!isValid) {
      return NextResponse.redirect(new URL('/login?error=invalid', request.url))
    }
`}${inactiveUserCheck(authModel.fields)}
    const userName = String(
      user['nome'] || 
      user['nome_completo'] || 
      user['nomeCompleto'] || 
      user['name'] || 
      user['NOME'] || 
      email.split('@')[0] || 
      ''
    )


${ATTRS_DB_BLOCK}    const response = NextResponse.redirect(new URL(redirect, request.url))
    response.cookies.set('mb_session', sessionToken, {
      httpOnly: true,
      secure: isHttps(request),
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
      path: '/',
    })
    response.cookies.set('mb_user', JSON.stringify({ email, name: userName }), {
      httpOnly: false,
      secure: isHttps(request),
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
      path: '/',
    })
${accCookie}    return response

  } catch (err) {
    console.error('Login DB Error:', err)
${hasAccess ? `    // as tabelas de acesso (mb_*) ainda não foram criadas no banco: diz o que fazer em vez de um erro genérico
    const dbCode = (err as any)?.code
    if (dbCode === '42P01' || dbCode === 'ER_NO_SUCH_TABLE' || /mb_(role_permissions|roles|user_roles)/i.test(String((err as any)?.message || ''))) {
      return NextResponse.redirect(new URL('/login?error=setup', request.url))
    }
` : ''}    return NextResponse.redirect(new URL('/login?error=server', request.url))
  }
}
`
    } else {
      loginApiContent += `
export async function POST(request: Request) {
  console.error('Tabela de autenticação "${table}" não encontrada nos modelos do projeto.')
  return NextResponse.redirect(new URL('/login?error=config', request.url))
}
`
    }
  } else if (ast.authConfig?.authType === 'ldap') {
    // LDAP / Active Directory: o servidor procura o usuário com a conta de serviço e confere a senha autenticando como ele
    files.set('lib/ldap.ts', LDAP_LIB_SOURCE)
    loginApiContent += `import { authenticateLdap, LdapConfigError } from '@/lib/ldap'

export async function POST(request: Request) {
  const formData = await request.formData()
  const username = (formData.get('email') as string || '').trim()
  const password = formData.get('password') as string || ''
  const redirect = safeRedirect(new URL(request.url).searchParams.get('redirect'))

  if (!username || !password) {
    return NextResponse.redirect(new URL('/login?error=credentials', request.url))
  }

  try {
    const user = await authenticateLdap(username, password)
    if (!user) {
      return NextResponse.redirect(new URL('/login?error=invalid', request.url))
    }
    const email = user.email
    const userName = user.name

    let sessionToken: string
    try {
      sessionToken = await signSession({ email, name: userName })
    } catch (e) {
      console.error('Sessão: ', e)
      return NextResponse.redirect(new URL('/login?error=config', request.url))
    }
    const response = NextResponse.redirect(new URL(redirect, request.url))
    response.cookies.set('mb_session', sessionToken, {
      httpOnly: true,
      secure: isHttps(request),
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
      path: '/',
    })
    response.cookies.set('mb_user', JSON.stringify({ email, name: userName }), {
      httpOnly: false,
      secure: isHttps(request),
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
      path: '/',
    })
    return response
  } catch (err) {
    console.error('Login LDAP Error:', err)
    if (err instanceof LdapConfigError) {
      return NextResponse.redirect(new URL('/login?error=config', request.url))
    }
    return NextResponse.redirect(new URL('/login?error=server', request.url))
  }
}
`
  } else if (ast.authConfig?.authType === 'managed' && ast.dbStack === 'supabase') {
    loginApiContent += `import { createClient } from '@/app/actions/db'\n
export async function POST(request: Request) {
  const formData = await request.formData()
  const email = (formData.get('email') as string || '').trim()
  const password = formData.get('password') as string || ''
  const redirect = safeRedirect(new URL(request.url).searchParams.get('redirect'))

  if (!email || !password) {
    return NextResponse.redirect(new URL('/login?error=credentials', request.url))
  }

  try {
    const supabase = await createClient()
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) {
      return NextResponse.redirect(new URL('/login?error=invalid', request.url))
    }


${ATTRS_MANAGED_BLOCK}    const response = NextResponse.redirect(new URL(redirect, request.url))
    response.cookies.set('mb_session', sessionToken, {
      httpOnly: true,
      secure: isHttps(request),
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
      path: '/',
    })
    response.cookies.set('mb_user', JSON.stringify({ email }), {
      httpOnly: false,
      secure: isHttps(request),
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
      path: '/',
    })
    return response
  } catch (err) {
    console.error('Login Supabase Error:', err)
    return NextResponse.redirect(new URL('/login?error=server', request.url))
  }
}
`
  } else {
    loginApiContent += `
export async function POST(request: Request) {
  const formData = await request.formData()
  const email = (formData.get('email') as string || '').trim() || 'user@example.com'
  const redirect = safeRedirect(new URL(request.url).searchParams.get('redirect'))

  // Autenticação desativada ou mock
  let sessionToken: string
  try {
    sessionToken = await signSession({ email, name: email.split('@')[0] })
  } catch (e) {
    console.error('Sessão: ', e)
    return NextResponse.redirect(new URL('/login?error=config', request.url))
  }
  const response = NextResponse.redirect(new URL(redirect, request.url))
  response.cookies.set('mb_session', sessionToken, {
    httpOnly: true,
    secure: isHttps(request),
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 7,
    path: '/',
  })
  response.cookies.set('mb_user', JSON.stringify({ email, name: email.split('@')[0] }), {
    httpOnly: false,
    secure: isHttps(request),
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 7,
    path: '/',
  })
  return response
}
`
  }

  loginApiContent += `
/** Só volta para um caminho DESTE app (pedidos, por exemplo); endereço de outro site, "//" e barra invertida viram a raiz (evita mandar o usuário logado para um site falso). */
function safeRedirect(value: string | null): string {
  const v = (value || '').trim()
  return v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\\\') ? v : '/'
}

/** Cookie Secure só em HTTPS (atrás de proxy/Caddy o protocolo vem em x-forwarded-proto); em http local o navegador descartaria o cookie. */
function isHttps(request: Request): boolean {
  const proto = request.headers.get('x-forwarded-proto') || new URL(request.url).protocol.replace(':', '')
  return proto.split(',')[0].trim() === 'https'
}
`
  // o login lê o cadastro do usuário e as permissões ANTES de existir a sessão: roda como o próprio servidor (as ações exigem sessão)
  if (loginApiContent.includes('export async function POST(request: Request) {')) {
    loginApiContent = "import { asSystem } from '@/lib/table-guard'\nimport { clientKey, loginBlocked, loginFailed, loginSucceeded } from '@/lib/login-limit'\n" +
      loginApiContent.replace('export async function POST(request: Request) {', 'async function handleLogin(request: Request) {') + LOGIN_POST_WRAPPER
    files.set('lib/login-limit.ts', LOGIN_LIMIT_SOURCE)
  }
  files.set('app/api/login/route.ts', loginApiContent)

  // app/api/logout/route.ts â€” limpa o cookie de sessão
  files.set('app/api/logout/route.ts', `import { NextResponse } from 'next/server'

// Sair é POST (o formulário do menu): um link ou imagem de outro site não consegue deslogar ninguém. GET só volta ao início.
export async function GET(request: Request) {
  return NextResponse.redirect(new URL('/', request.url))
}

export async function POST(request: Request) {
  const response = NextResponse.redirect(new URL('/login', request.url), 303)
  response.cookies.delete('mb_session')
  response.cookies.delete('mb_user')
  response.cookies.delete('mb_acc')
  return response
}
`)

  // gestão de acesso: telas bloqueadas redirecionam para o início; telas só de leitura não abrem o formulário de novo registro
  const accessRoutes = hasAccess
    ? (ast.accessAdmin!.views.filter(v => v.path && v.path !== '/').map(v => ({ path: v.path, slug: v.slug })).sort((a, b) => b.path.length - a.path.length))
    : []
  const accessCheck = hasAccess
    ? `
  // permissões por tela (nenhum / leitura / escrita), do grupo do usuário gravado na sessão assinada
  const acc = user.acc
  if (acc) {
    const hit = ACCESS_ROUTES.find(r => pathname === r.path || pathname.startsWith(r.path + '/'))
    if (hit) {
      if (acc.no.includes(hit.slug)) return NextResponse.redirect(new URL('/', request.url))
      if (acc.ro.includes(hit.slug) && pathname === hit.path + '/new') return NextResponse.redirect(new URL(hit.path, request.url))
    }
  }
`
    : ''

  // proxy.ts (antigo middleware.ts) — intercepta toda requisição e redireciona para /login se não autenticado
  files.set('proxy.ts', `import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { verifySession } from '@/lib/session'

const PUBLIC_PATHS = ${JSON.stringify(['/login', '/api/login', '/api/health', ...bpmPublicPaths(ast)]).replace(/"/g, "'").replace(/,/g, ', ')}
${hasAccess ? `// telas do app (mais longas primeiro: "/clientes-geospatial" antes de "/clientes")\nconst ACCESS_ROUTES: Array<{ path: string; slug: string }> = ${JSON.stringify(accessRoutes)}\n` : ''}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  if (
    PUBLIC_PATHS.some(p => pathname.startsWith(p)) ||
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon')
  ) {
    return NextResponse.next()
  }

  // só passa quem tem uma sessão assinada válida (um cookie montado à mão é recusado)
  const user = await verifySession(request.cookies.get('mb_session')?.value)
  if (!user) {
    const loginUrl = new URL('/login', request.url)
    loginUrl.searchParams.set('redirect', pathname)
    const res = NextResponse.redirect(loginUrl)
    if (request.cookies.get('mb_session')) res.cookies.delete('mb_session')
    return res
  }
${accessCheck}
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
`)
  // sem autenticação configurada: nada de proxy com sessão
  if (ast.authConfig?.authType === 'none') files.set('proxy.ts', NO_AUTH_PROXY_SOURCE)
}


/** "Sem autenticação": o app não exige login. O proxy deixa tudo passar e a rota /login volta para o início. */
export const NO_AUTH_PROXY_SOURCE = `import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

// ARQUIVO GERADO pelo MetaBuilder — app exportado sem autenticação: nenhuma tela exige login.
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  if (pathname === '/login') return NextResponse.redirect(new URL('/', request.url))
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
`

export function generateDownloadsPage(ast: AppAST, files: Map<string, string>) {
  generateDownloadsLayer(ast, files)
}

/**
 * Rota de login: limite de tentativas (por conta e por endereço) e o login rodando como o próprio servidor.
 * A contagem olha só o resultado (redirecionamento para /login?error=invalid|inactive é falha), então vale para banco, LDAP e login gerenciado.
 */
const LOGIN_POST_WRAPPER = `
export async function POST(request: Request) {
  // a conta tentada (o corpo é lido de uma cópia: a rota lê o original)
  let account = ''
  try { account = String((await request.clone().formData()).get('email') || '') } catch { /* corpo inválido: a rota responde */ }
  const key = clientKey(request)
  if (loginBlocked(key, account)) return NextResponse.redirect(new URL('/login?error=locked', request.url))
  const res = await asSystem(() => handleLogin(request))
  const location = res.headers.get('location') || ''
  if (location.includes('/login?error=invalid') || location.includes('/login?error=inactive')) loginFailed(key, account)
  else if (!location.includes('/login?')) loginSucceeded(key, account)
  return res
}
`

const LOGIN_LIMIT_SOURCE = `// ARQUIVO GERADO pelo MetaBuilder — limite de tentativas de login (na memória do servidor).
// 10 senhas erradas para a mesma conta, ou 30 vindas do mesmo endereço, em 15 minutos: o login fica bloqueado até o fim da janela.
// Com mais de uma instância do app, cada uma conta as suas (o limite continua valendo, multiplicado pelo número de instâncias).
const WINDOW_MS = 15 * 60 * 1000
const MAX_PER_ACCOUNT = 10
const MAX_PER_ADDRESS = 30

type Entry = { count: number; since: number }
const g = globalThis as any
const store: Map<string, Entry> = (g.__mbLoginLimit ||= new Map<string, Entry>())

/** Endereço de quem tenta (atrás do Caddy/proxy vem em x-forwarded-for; o primeiro é o do cliente). */
export function clientKey(request: Request): string {
  const fwd = request.headers.get('x-forwarded-for')
  return 'ip:' + ((fwd ? fwd.split(',')[0] : request.headers.get('x-real-ip')) || 'local').trim().slice(0, 64)
}

const accountKey = (account: string) => 'acct:' + String(account || '').trim().toLowerCase().slice(0, 200)

function current(key: string, now: number): Entry | null {
  const e = store.get(key)
  if (!e) return null
  if (now - e.since > WINDOW_MS) { store.delete(key); return null }
  return e
}

function bump(key: string, now: number) {
  const e = current(key, now)
  if (e) e.count++
  else store.set(key, { count: 1, since: now })
  // não deixa o mapa crescer sem fim (muitos endereços diferentes)
  if (store.size > 50000) for (const [k, v] of store) if (now - v.since > WINDOW_MS) store.delete(k)
}

export function loginBlocked(address: string, account: string): boolean {
  const now = Date.now()
  return (current(address, now)?.count ?? 0) >= MAX_PER_ADDRESS || (!!account && (current(accountKey(account), now)?.count ?? 0) >= MAX_PER_ACCOUNT)
}

export function loginFailed(address: string, account: string): void {
  const now = Date.now()
  bump(address, now)
  if (account) bump(accountKey(account), now)
}

/** Entrou: zera a contagem da conta (a do endereço segue valendo até o fim da janela). */
export function loginSucceeded(_address: string, account: string): void {
  if (account) store.delete(accountKey(account))
}
`

/** Função do app que diz se o cadastro do usuário está desligado (mesma leitura das colunas ativo/inativo do login). */
function inactiveFunction(fields: Array<{ dbColumn: string }>): string {
  const names = fields.map(f => String(f.dbColumn))
  const find = (cands: string[]) => names.find(n => cands.includes(n.toLowerCase()))
  const positive = find(['ativo', 'is_active', 'active', 'habilitado', 'enabled', 'situacao_ativa'])
  const negative = find(['inativo', 'is_inactive', 'inactive', 'bloqueado', 'is_blocked', 'blocked', 'desativado', 'disabled'])
  if (!positive && !negative) return 'function isOff(_user: any): boolean {\n  return false\n}\n'
  const col = (positive || negative)!
  const camel = col.replace(/_([a-z0-9])/g, (_m, c) => c.toUpperCase())
  return `function isOff(user: any): boolean {
  const v: any = user?.['${col}'] ?? user?.['${col.toLowerCase()}'] ?? user?.['${col.toUpperCase()}'] ?? user?.['${camel}']
  const t = String(v ?? '').trim().toLowerCase()
  ${positive
    ? "return v === false || ['0', 'false', 'f', 'n', 'não', 'nao', 'no', 'inativo', 'inactive'].includes(t)"
    : "return v === true || ['1', 'true', 't', 's', 'sim', 'y', 'yes', 'ativo', 'active'].includes(t)"}
}
`
}

/** lib/session-server.ts com a revalidação do cadastro (login pelo banco): desativar o usuário ou mudar o grupo vale em até 1 minuto. */
const SESSION_SERVER_REFRESH_SOURCE = `// ARQUIVO GERADO pelo MetaBuilder — usuário da sessão assinada, para uso em ações de servidor e rotas.
// A sessão assinada vale 7 dias; por isso o servidor relê o cadastro a cada minuto: usuário desativado perde o acesso e as permissões
// do grupo (gestão de acesso) passam a valer sem precisar sair e entrar de novo.
import { cookies } from 'next/headers'
import { SESSION_COOKIE, verifySession, type SessionUser } from './session'

export async function getSessionUser(): Promise<SessionUser | null> {
  const store = await cookies()
  const user = await verifySession(store.get(SESSION_COOKIE)?.value)
  if (!user) return null
  // import na hora: o cadastro é lido pelas ações do app, que também usam esta função (sem ciclo de módulos ao carregar)
  const { refreshSessionUser } = await import('./session-refresh')
  return refreshSessionUser(user)
}
`

export function sessionRefreshSource(fields: Array<{ dbColumn: string }>, emailCol: string, hasAccess: boolean): string {
  return `// ARQUIVO GERADO pelo MetaBuilder — relê o cadastro do usuário da sessão (no máximo uma vez por minuto por usuário).
import type { SessionUser } from './session'
import { findAuthUsers } from '@/lib/auth-user'
${hasAccess ? "import { loadAccess } from '@/lib/access-control'\n" : ''}import { asSystem } from '@/lib/table-guard'
import { AsyncLocalStorage } from 'node:async_hooks'

const TTL_MS = 60 * 1000
type Entry = { at: number; active: boolean; acc?: SessionUser['acc'] }
const g = globalThis as any
const cache: Map<string, Entry> = (g.__mbSessionRefresh ||= new Map<string, Entry>())
// uma releitura por usuário de cada vez: os pedidos que chegam juntos esperam a mesma
const inflight: Map<string, Promise<Entry>> = (g.__mbSessionRefreshInflight ||= new Map<string, Promise<Entry>>())
// durante a releitura, as ações que montam as permissões pedem o usuário da sessão de novo (regras por linha): ali vale a sessão
// assinada como está; sem isto, cada pedido relia o cadastro outra vez, sem fim
const refreshing: AsyncLocalStorage<boolean> = (g.__mbSessionRefreshing ||= new AsyncLocalStorage<boolean>())

${inactiveFunction(fields)}
const emailOf = (row: any) => String(row?.['${emailCol}'] ?? row?.['${emailCol.toLowerCase()}'] ?? row?.['${emailCol.toUpperCase()}'] ?? row?.email ?? '').trim().toLowerCase()

export async function refreshSessionUser(user: SessionUser): Promise<SessionUser | null> {
  if (refreshing.getStore()) return user
  const key = String(user.email || '').trim().toLowerCase()
  const now = Date.now()
  let e = cache.get(key)
  if (!e || now - e.at > TTL_MS) {
    try {
      let p = inflight.get(key)
      if (!p) {
        p = refreshing.run(true, () => asSystem(async (): Promise<Entry> => {
          const rows: any[] = await findAuthUsers(user.email)
          const row = (rows || []).find(r => emailOf(r) === key)
          if (!row || isOff(row)) return { at: now, active: false }
          return { at: now, active: true${hasAccess ? ', acc: await loadAccess(row)' : ''} }
        }))
        inflight.set(key, p)
        p.then(v => { cache.set(key, v) }, () => {}).finally(() => inflight.delete(key))
      }
      e = await p
      if (cache.size > 10000) for (const [k, v] of cache) if (now - v.at > TTL_MS) cache.delete(k)
    } catch {
      // banco fora do ar: segue com a sessão assinada (as próprias ações falham ao consultar o banco)
      return user
    }
  }
  if (!e!.active) return null
  return e!.acc ? { ...user, acc: e!.acc } : user
}
`
}

/** lib/auth-user.ts do frontend Java. */
const JAVA_AUTH_USER_SOURCE = "// ARQUIVO GERADO — só roda no servidor (rota de login e releitura da sessão). NÃO mover para app/actions: lá o navegador poderia chamar.\n// A senha é conferida no backend (POST /api/system/login): o hash nunca sai da API.\nimport { apiGet, apiPost } from '@/lib/api-client'\n\n/** O cadastro pelo e-mail exato (para reler ativo e grupo); vazio se não existe. */\nexport async function findAuthUsers(email: string): Promise<any[]> {\n  const res: any = await apiGet('/api/system/login-user', { email })\n  return res && res.user ? [res.user] : []\n}\n\n/** O usuário (sem o hash) se a senha confere; null se não confere ou não existe. */\nexport async function verifyLogin(email: string, password: string): Promise<any | null> {\n  const res: any = await apiPost('/api/system/login', { email, password })\n  return res && res.valid === true && res.user ? res.user : null\n}\n"
