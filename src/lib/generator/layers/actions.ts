import { AppAST, ModelNode, FieldNode } from '../ast'
import { toPascalCase } from './routes/helpers'
import { applyWriteGuard } from '../emitter/access-admin'
import { applyBpmHooks } from './bpm'
import { documentSaveEnabled, childLockLinks } from './components/document-batch'
import { approvalsEnabledFor } from './approvals'
import { applyTableGuard } from './tableGuard'


/**
 * Permissões da tabela (Dados & Schemas) nos bancos em que as actions não consultam a configuração em tempo de execução
 * (MySQL, SQL Server e Supabase): como são fixas, a action de uma operação desligada já nasce recusando.
 * No PostgreSQL e no Oracle a conferência é feita por app/actions/access (junto com as regras por linha).
 */
function applyStaticTableFlags(content: string, model: ModelNode): string {
  const messages: Record<string, string> = {
    create: 'Esta tabela não permite criar registros.',
    update: 'Esta tabela não permite editar registros.',
    delete: 'Esta tabela não permite excluir registros.',
  }
  const off: Array<'create' | 'update' | 'delete'> = []
  if (model.canCreate === false) off.push('create')
  if (model.canUpdate === false) off.push('update')
  if (model.canDelete === false) off.push('delete')
  let out = content
  for (const kind of off) {
    const start = out.indexOf(`export async function ${kind}${model.name}(`)
    if (start < 0) continue
    const open = out.indexOf('{\n', start)
    if (open < 0) continue
    out = out.slice(0, open + 2) + `  throw new Error(${JSON.stringify(messages[kind])})\n` + out.slice(open + 2)
  }
  return out
}

export function generateActions(ast: AppAST, files: Map<string, string>) {
  // Configuração global de banco baseada na stack escolhida
  const dbConfigContent = ast.dbStack === 'supabase' 
    ? generateSupabaseClient()
    : ast.dbStack === 'oracle'
      ? generateOracleClient()
      : ast.dbStack === 'mysql'
        ? generateMysqlClient()
        : ast.dbStack === 'sqlserver'
          ? generateSqlServerClient()
          : generatePgClient(ast)

  files.set('app/actions/db.ts', dbConfigContent)

  // Gerar ações de CRUD para cada modelo
  for (const model of ast.models) {
    // tabela de login: a coluna da senha nunca sai nas leituras (o login usa lib/auth-user.ts, que só roda no servidor)
    const secretCols = credentialColumns(ast, model)
    const appSecretCols = ast.models.flatMap(m => credentialColumns(ast, m))
    const comp = cascadeLinksFor(ast, model)
    let actionContent = ast.dbStack === 'supabase'
      ? generateSupabaseActions(model, ast.models, secretCols)
      : ast.dbStack === 'oracle'
        ? generateOracleActions(model, ast.models, secretCols, documentSaveEnabled(ast), comp)
        : ast.dbStack === 'mysql'
          ? generateMysqlActions(model, ast.models, secretCols, comp)
          : ast.dbStack === 'sqlserver'
            ? generateSqlServerActions(model, ast.models, secretCols, comp)
            : generatePgActions(model, ast.models, secretCols, appSecretCols, comp)

    // automações (BPM): só as tabelas que algum fluxo escuta ganham os ganchos (antes da gestão de acesso: a conferência de acesso vai por fora)
    actionContent = applyBpmHooks(actionContent, model, ast.bpm)
    // itens de um registro com aprovação: enquanto o pai aguarda (trava ligada), criar/editar/excluir o item direto pela ação também é recusado
    const lockLink = approvalsEnabledFor(ast) && ast.backendStack !== 'java-spring' ? childLockLinks(ast)[String(model.dbTable || '').split('.').pop()!.toLowerCase()] : undefined
    if (lockLink) actionContent = applyParentLock(actionContent, model, lockLink)
    // apagar em massa por filtro só serve ao vínculo usuário-grupo da gestão de acesso; nas demais tabelas seria uma porta sem o "Antes de excluir"
    if (!isAccessLinkModel(ast, model)) actionContent = removeDeleteWhere(actionContent, model)
    // sessão e tabela: gravar só nas tabelas das telas, ler nada das internas, editar nunca troca a senha
    actionContent = applyTableGuard(actionContent, model, secretCols)
    if (ast.dbStack !== 'postgres' && ast.dbStack !== 'oracle') actionContent = applyStaticTableFlags(actionContent, model)
    // gestão de acesso: quem só tem leitura nas telas da tabela não grava (qualquer banco)
    if (ast.accessAdmin) actionContent = applyWriteGuard(actionContent, model)

    // Exportar aliases de funções para variações de nomenclatura (ex: ItensPedido vs Itens_pedido, CLIENTES vs Clientes)
    const aliases = new Set<string>()
    const candidates = [
      model.dbTable ? (model.dbTable.charAt(0).toUpperCase() + model.dbTable.slice(1).toLowerCase()) : null,
      model.dbTable ? toPascalCase(model.dbTable) : null,
      model.dbTable ? toPascalCase(model.dbTable.toLowerCase()) : null,
      model.name ? toPascalCase(model.name) : null,
      model.name ? toPascalCase(model.name.toLowerCase()) : null,
      model.dbTable ? model.dbTable.toUpperCase() : null,
      model.dbTable ? model.dbTable.toLowerCase() : null,
      model.name ? model.name.toUpperCase() : null,
      model.name ? model.name.toLowerCase() : null,
    ]
    for (const cand of candidates) {
      if (cand && cand !== model.name && /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(cand)) {
        aliases.add(cand)
      }
    }

    if (aliases.size > 0) {
      let aliasCode = '\n// Compatibility aliases\n'
      for (const alias of aliases) {
        aliasCode += `export async function get${alias}List(opts?: any) { return get${model.name}List(opts) }\n`
        aliasCode += `export async function get${alias}ById(id: string) { return get${model.name}ById(id) }\n`
        aliasCode += `export async function get${alias}ByField(field: string, value: any) { return get${model.name}ByField(field, value) }\n`
        aliasCode += `export async function create${alias}(formData: any) { return create${model.name}(formData) }\n`
        aliasCode += `export async function update${alias}(id: string, formData: any) { return update${model.name}(id, formData) }\n`
        aliasCode += `export async function delete${alias}(id: string) { return delete${model.name}(id) }\n`
      }
      actionContent += aliasCode
    }

    // Salvar o arquivo de action sob todas as convenções possíveis de caminho/nome de arquivo
    const fileKeys = new Set<string>()
    if (model.name) {
      fileKeys.add(model.name.toLowerCase().trim())
      fileKeys.add(model.name.toLowerCase().replace(/[^a-zA-Z0-9_]/g, ''))
    }
    if (model.dbTable) {
      fileKeys.add(model.dbTable.toLowerCase().trim())
      fileKeys.add(model.dbTable.toLowerCase().replace(/[^a-zA-Z0-9_]/g, ''))
    }
    if (model.id) {
      fileKeys.add(model.id.toLowerCase().trim())
    }

    for (const key of fileKeys) {
      if (key) {
        files.set(`app/actions/${key}.ts`, actionContent)
      }
    }
  }

  // Varredura de segurança: garante que qualquer módulo de action importado em qualquer página exista
  const actionImportRegex = /from\s+['"]@\/app\/actions\/([^'"]+)['"]/g
  const neededActions = new Set<string>()

  for (const [filePath, content] of files.entries()) {
    if (filePath.startsWith('app/')) {
      let match: RegExpExecArray | null
      actionImportRegex.lastIndex = 0
      while ((match = actionImportRegex.exec(content)) !== null) {
        const actionModuleName = match[1]
        if (actionModuleName && actionModuleName !== 'db') {
          neededActions.add(actionModuleName)
        }
      }
    }
  }

  for (const actionName of neededActions) {
    const actionPath = `app/actions/${actionName}.ts`
    if (!files.has(actionPath)) {
      // Tenta associar com modelo do AST
      const clean = actionName.toLowerCase().replace(/[^a-zA-Z0-9_]/g, '')
      const foundModel = ast.models.find(m =>
        (m.dbTable && m.dbTable.toLowerCase().replace(/[^a-zA-Z0-9_]/g, '') === clean) ||
        (m.name && m.name.toLowerCase().replace(/[^a-zA-Z0-9_]/g, '') === clean) ||
        (m.id && m.id.toLowerCase() === actionName.toLowerCase())
      )

      if (foundModel) {
        const existingContent =
          files.get(`app/actions/${(foundModel.dbTable || '').toLowerCase()}.ts`) ||
          files.get(`app/actions/${(foundModel.name || '').toLowerCase()}.ts`)
        if (existingContent) {
          files.set(actionPath, existingContent)
          continue
        }
      }

      // Fallback seguro caso seja tabela/relação externa não modelada no AST
      const pascalName = toPascalCase(actionName) || 'Record'
      files.set(actionPath, `'use server'

export async function get${pascalName}List(opts?: any) {
  return []
}

export async function get${pascalName}ById(id: string) {
  return null
}

export async function get${pascalName}ByField(field: string, value: any) {
  return []
}

export async function create${pascalName}(formData: any) {
  return null
}

export async function update${pascalName}(id: string, formData: any) {
  return
}

export async function delete${pascalName}(id: string) {
  return
}
`)
    }
  }
}

function generateSupabaseClient() {
  return `import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { cookies } from 'next/headers'

export async function createClient() {
  const cookieStore = await cookies()

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return cookieStore.get(name)?.value
        },
        set(name: string, value: string, options: CookieOptions) {
          try {
            cookieStore.set({ name, value, ...options })
          } catch (error) {
            // ignored
          }
        },
        remove(name: string, options: CookieOptions) {
          try {
            cookieStore.set({ name, value: '', ...options })
          } catch (error) {
            // ignored
          }
        },
      },
    }
  )
}
`
}

function generatePgClient(ast: AppAST) {
  // As tabelas ficam em schemas próprios (ex.: "crm"). As consultas usam nomes sem prefixo, então o schema entra no
  // search_path da conexão; assim funciona com qualquer usuário do banco, não só com o que tem o mesmo nome do schema.
  const schemas = Array.from(new Set(ast.models.map(m => (m.dbSchema || '').replace(/[^A-Za-z0-9_]/g, '')).filter(Boolean)))
  if (!schemas.includes('public')) schemas.push('public')
  const searchPath = schemas.length > 1 ? `
  options: '-c search_path=${schemas.join(',')}',` : ''
  return `import { Pool, PoolClient } from 'pg'
import { AsyncLocalStorage } from 'node:async_hooks'

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,${searchPath}
})

// Transação do documento (mestre + itens + subitens): dentro de runInTransaction toda consulta do mesmo fluxo usa a MESMA conexão
const txStore = new AsyncLocalStorage<{ client: PoolClient; active: boolean; after: Array<() => void> }>()

/**
 * Roda fn DEPOIS do commit da transação em curso (as automações "Depois de..." do documento); se a transação for desfeita, não roda.
 * Fora de transação, roda já.
 */
export function afterCommit(fn: () => void): void {
  const tx = txStore.getStore()
  if (tx && tx.active) tx.after.push(fn)
  else fn()
}

function runAfter(list: Array<() => void>) {
  for (const fn of list) {
    try { fn() } catch (e: any) { console.error('[afterCommit]', e?.message) }
  }
}

export async function query(text: string, params?: any[]) {
  const start = Date.now()
  const tx = txStore.getStore()
  const res = tx && tx.active ? await tx.client.query(text, params) : await pool.query(text, params)
  const duration = Date.now() - start
  // log do SQL só quando pedido (DB_LOG_SQL=1) ou quando a consulta demora: o texto pode ter dados do negócio
  if (process.env.DB_LOG_SQL === '1') console.log('Executed query', { text, duration, rows: res.rowCount })
  else if (duration > 2000) console.warn('Consulta lenta (' + duration + ' ms)', text.slice(0, 200))
  return res
}

/** Roda fn sem deixar a falha derrubar a transação em curso (SAVEPOINT); fora de transação, só registra o aviso. Usado nas limpezas de dependências. */
export async function tolerate(fn: () => Promise<any>, warning: string) {
  const tx = txStore.getStore()
  const inTx = !!(tx && tx.active)
  try {
    if (inTx) await tx!.client.query('SAVEPOINT mb_tolerate')
    await fn()
    if (inTx) await tx!.client.query('RELEASE SAVEPOINT mb_tolerate')
  } catch (e: any) {
    if (inTx) { try { await tx!.client.query('ROLLBACK TO SAVEPOINT mb_tolerate') } catch { /* a conexão já caiu */ } }
    console.warn(warning, e?.message)
  }
}

/** Executa fn numa transação (BEGIN ... COMMIT; qualquer erro desfaz tudo). Dentro de outra transação, apenas continua nela. */
export async function runInTransaction<T>(fn: () => Promise<T>): Promise<T> {
  const current = txStore.getStore()
  if (current && current.active) return fn()
  const client = await pool.connect()
  const store = { client, active: true, after: [] as Array<() => void> }
  try {
    await client.query('BEGIN')
    const result = await txStore.run(store, fn)
    await client.query('COMMIT')
    store.active = false
    runAfter(store.after)
    return result
  } catch (err) {
    try { await client.query('ROLLBACK') } catch { /* a conexão já caiu */ }
    throw err
  } finally {
    // quem ficou rodando depois (ex.: automações sem await) volta a usar o pool, nunca a conexão devolvida
    store.active = false
    client.release()
  }
}
`
}

function generateOracleClient() {
  return `import oracledb from 'oracledb'
import { AsyncLocalStorage } from 'node:async_hooks'

// Compatibilidade do driver Oracle (modo Thin) com o Node 24: ao reaproveitar buffers de socket ele pode chamar
// ArrayBuffer.prototype.transfer() num buffer do pool interno e receber "ArrayBuffer is not detachable".
// Só no Node 24 ou mais novo (a imagem Docker do app usa o 22, onde nada disto é aplicado), uma vez por processo,
// e SÓ esse erro é tolerado: qualquer outra exceção não tratada encerra o processo, como o Node faz por padrão.
const g = globalThis as any
const nodeMajor = Number(String(process.versions?.node || '0').split('.')[0])
if (nodeMajor >= 24 && !g.__mbOracleNode24Fix && typeof (ArrayBuffer.prototype as any).transfer === 'function') {
  g.__mbOracleNode24Fix = true
  const originalTransfer = (ArrayBuffer.prototype as any).transfer;
  (ArrayBuffer.prototype as any).transfer = function (newByteLength?: number) {
    try {
      return originalTransfer.call(this, newByteLength);
    } catch (e: any) {
      if (!String(e?.message || e).includes('not detachable')) throw e
      const len = newByteLength !== undefined ? newByteLength : this.byteLength;
      const copy = new ArrayBuffer(len);
      new Uint8Array(copy).set(new Uint8Array(this, 0, Math.min(this.byteLength, len)));
      return copy;
    }
  };
  process.on('uncaughtException', (err: any) => {
    if (String(err?.message || err).includes('ArrayBuffer is not detachable')) return
    console.error('Uncaught Exception:', err)
    process.exit(1)
  });
}

// Configurações padrão de NLS no ambiente para o cliente Oracle Thin/Thick
if (!process.env.NLS_DATE_FORMAT) process.env.NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS';
if (!process.env.NLS_TIMESTAMP_FORMAT) process.env.NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"';

oracledb.fetchAsString = [oracledb.CLOB];
oracledb.fetchAsBuffer = [oracledb.BLOB];
oracledb.autoCommit = true;

function getOracleConfig() {
  const rawConn = (process.env.DB_CONNECTION_STRING || process.env.DATABASE_URL || '').trim()
  let connectionString = rawConn
  let user = process.env.DB_USER || ''
  let password = process.env.DB_PASSWORD || ''

  if (connectionString.startsWith('oracle://') || connectionString.startsWith('oracledb://')) {
    connectionString = connectionString.replace(/^oracle(db)?:\\/\\//, '')
  }

  if (connectionString.includes('@')) {
    const [authPart, hostPart] = connectionString.split('@')
    connectionString = hostPart
    if (authPart.includes(':')) {
      const [u, ...pParts] = authPart.split(':')
      if (!user) user = decodeURIComponent(u)
      if (!password) password = decodeURIComponent(pParts.join(':'))
    } else if (!user) {
      user = decodeURIComponent(authPart)
    }
  }

  return {
    user: user || process.env.DB_USER,
    password: password || process.env.DB_PASSWORD,
    connectionString: connectionString || process.env.DB_CONNECTION_STRING
  }
}

function normalizeOracleParams(params: any): any {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return params;
  }
  // colunas de texto (a ação de gravar informa quais): "2024-01-01" num VARCHAR2 continua texto, não vira data
  const textCols = new Set<string>(Array.isArray(params.__mbTextCols) ? params.__mbTextCols.map((c: any) => String(c).toLowerCase()) : []);
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(params)) {
    if (k === '__mbTextCols') continue;
    if (typeof v === 'string' && textCols.has(k.toLowerCase())) { clean[k] = v; continue; }
    if (typeof v === 'string') {
      const trimmed = v.trim();
      if (/^\\d{4}-\\d{2}-\\d{2}$/.test(trimmed)) {
        const [y, m, d] = trimmed.split('-').map(Number);
        clean[k] = new Date(y, m - 1, d, 12, 0, 0);
      } else if (/^\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,6})?)?(Z|[+-]\\d{2}:?\\d{2})?$/.test(trimmed)) {
        const parsed = new Date(trimmed);
        clean[k] = isNaN(parsed.getTime()) ? trimmed : parsed;
      } else if (/^(\\d{2})\\/(\\d{2})\\/(\\d{4})$/.test(trimmed)) {
        const match = trimmed.match(/^(\\d{2})\\/(\\d{2})\\/(\\d{4})$/);
        if (match) {
          clean[k] = new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]), 12, 0, 0);
        } else {
          clean[k] = trimmed;
        }
      } else if (/^(\\d{2})\\/(\\d{2})\\/(\\d{4}) (\\d{2}):(\\d{2})(?::(\\d{2}))?$/.test(trimmed)) {
        const match = trimmed.match(/^(\\d{2})\\/(\\d{2})\\/(\\d{4}) (\\d{2}):(\\d{2})(?::(\\d{2}))?/);
        if (match) {
          clean[k] = new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]), Number(match[4]), Number(match[5]), Number(match[6] || 0));
        } else {
          clean[k] = trimmed;
        }
      } else {
        clean[k] = trimmed;
      }
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

// Cache do pool para evitar reconexões pesadas ou erros de pool duplo no Next.js (Fast Refresh)
const globalForOracle = globalThis as unknown as {
  oraclePool?: oracledb.Pool
  oraclePoolPromise?: Promise<oracledb.Pool>
}

async function getPool(): Promise<oracledb.Pool> {
  if (globalForOracle.oraclePool) {
    return globalForOracle.oraclePool
  }

  try {
    const existing = oracledb.getPool()
    if (existing) {
      globalForOracle.oraclePool = existing
      return existing
    }
  } catch (_) {}

  if (!globalForOracle.oraclePoolPromise) {
    const config = getOracleConfig()
    globalForOracle.oraclePoolPromise = oracledb.createPool({
      ...config,
      poolMin: 0,
      poolMax: 10,
      poolIncrement: 1,
      poolTimeout: 60,
      queueMax: 500,
      queueTimeout: 60000,
    }).then(p => {
      globalForOracle.oraclePool = p
      return p
    }).catch(err => {
      globalForOracle.oraclePoolPromise = undefined
      console.error('Erro ao inicializar Oracle Connection Pool:', err)
      throw err
    })
  }

  return globalForOracle.oraclePoolPromise
}

// Transação do documento (mestre + itens + subitens): dentro de runInTransaction toda consulta do mesmo fluxo usa a MESMA conexão, sem autoCommit
const txStore = new AsyncLocalStorage<{ connection: oracledb.Connection; active: boolean; after: Array<() => void> }>()

/**
 * Roda fn DEPOIS do commit da transação em curso (as automações "Depois de..." do documento); se a transação for desfeita, não roda.
 * Fora de transação, roda já.
 */
export function afterCommit(fn: () => void): void {
  const tx = txStore.getStore()
  if (tx && tx.active) tx.after.push(fn)
  else fn()
}

function runAfter(list: Array<() => void>) {
  for (const fn of list) {
    try { fn() } catch (e: any) { console.error('[afterCommit]', e?.message) }
  }
}

/** Executa fn numa transação (COMMIT no fim; qualquer erro desfaz tudo). Dentro de outra transação, apenas continua nela. */
export async function runInTransaction<T>(fn: () => Promise<T>): Promise<T> {
  const current = txStore.getStore()
  if (current && current.active) return fn()
  const pool = await getPool()
  const connection = await pool.getConnection()
  const store = { connection, active: true, after: [] as Array<() => void> }
  try {
    const result = await txStore.run(store, fn)
    await connection.commit()
    store.active = false
    runAfter(store.after)
    return result
  } catch (err) {
    try { await connection.rollback() } catch { /* a conexão já caiu */ }
    throw err
  } finally {
    // quem ficou rodando depois (ex.: automações sem await) volta a usar o pool, nunca a conexão devolvida
    store.active = false
    try { await connection.close() } catch { /* já fechada */ }
  }
}

export async function query(text: string, params: any = {}) {
  const tx = txStore.getStore()
  const inTx = !!(tx && tx.active)
  let connection: oracledb.Connection | undefined
  try {
    if (inTx) {
      connection = tx!.connection
    } else {
      const pool = await getPool()
      connection = await pool.getConnection()
    }

    const safeParams: any = normalizeOracleParams(params)
    // INSERT ... RETURNING "chave" INTO :__rid devolve a chave gerada pelo banco (o Oracle não tem RETURNING de linha como o PostgreSQL)
    const returning = typeof text === 'string' && !Array.isArray(safeParams) && text.includes(' INTO :__rid')
    if (returning) safeParams.__rid = { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: 200 }

    const startTime = Date.now()
    const result = await connection.execute(text, safeParams, {
      outFormat: oracledb.OUT_FORMAT_OBJECT,
      autoCommit: !inTx
    })
    const duration = Date.now() - startTime
    // log do SQL só quando pedido (DB_LOG_SQL=1) ou quando a consulta demora: o texto pode ter dados do negócio
    if (process.env.DB_LOG_SQL === '1') console.log('Executed query', { text, duration, rows: result.rows?.length || 0 })
    else if (duration > 2000) console.warn('Consulta lenta (' + duration + ' ms)', String(text).slice(0, 200))

    let rawRows = (result.rows || []) as any[]
    if (returning) {
      const out: any = (result.outBinds as any)?.__rid
      const id = Array.isArray(out) ? out[0] : out
      rawRows = id === undefined || id === null ? [] : [{ __rid: id }]
    }
    const rows = rawRows.map((row: any) => {
      if (!row || typeof row !== 'object') return row
      const normalized: Record<string, any> = {}
      for (const [k, v] of Object.entries(row)) {
        let val = v
        if (Buffer.isBuffer(v)) {
          val = v.toString('utf-8')
        }
        // a chave como o Oracle devolve (MAIÚSCULA) e em minúsculas (as telas leem item.id); só duas grafias por coluna
        normalized[k] = val
        const lower = k.toLowerCase()
        if (lower !== k) normalized[lower] = val
      }
      return normalized
    })
    return rows
  } catch (err) {
    console.error('Database query error', err)
    throw err
  } finally {
    if (connection && !inTx) {
      try {
        await connection.close()
      } catch (err) {
        console.error('Error closing connection', err)
      }
    }
  }
}
`
}

function generateMysqlClient() {
  return `import mysql from 'mysql2/promise'

const pool = mysql.createPool(process.env.DATABASE_URL as string)

export async function query(text: string, params?: any[]) {
  const [rows] = await pool.query(text, params)
  return rows as any[]
}
`
}

function generateSqlServerClient() {
  return `import sql from 'mssql'

const poolPromise = new sql.ConnectionPool(process.env.DATABASE_URL as string)
  .connect()
  .then(pool => {
    console.log('Connected to SQL Server')
    return pool
  })
  .catch(err => {
    console.error('Database Connection Failed! Bad Config: ', err)
    throw err
  })

export async function getPool() {
  return poolPromise
}
`
}

// -----------------------------------------------------------------------------
// CHILD RELATION CASCADE HELPERS
// -----------------------------------------------------------------------------

/** Colunas de auditoria (quem criou / quem alterou): referenciam o usuário, mas NÃO são dependentes dele. */
const AUDIT_REF_COLUMN = /^(criado_por|atualizado_por|created_by|updated_by|usuario_criacao|usuario_atualizacao|createdby|updatedby)$/i

/**
 * Tabelas que apontam para este modelo. `audit` = a coluna é de auditoria (criado_por/atualizado_por): ao excluir o usuário o registro que ele
 * criou deve ficar (com a referência anulada), nunca ser apagado junto. Antes, excluir um usuário apagava tudo o que ele criou ou alterou.
 */
/** Colunas de credencial (senha/hash) do modelo, quando ele é a tabela de login do banco; vazio nos demais. */
export function credentialColumns(ast: AppAST, model: ModelNode): string[] {
  const ac = ast.authConfig
  if (!ac || ac.authType !== 'database') return []
  const last = (x: string | undefined) => (x || '').toLowerCase().trim().replace(/^.*\./, '')
  const want = last(ac.tableName || 'usuarios')
  if (last(model.dbTable) !== want && last(model.name) !== want) return []
  const pc = (ac.passwordColumn || 'hash_senha').toLowerCase()
  return model.fields.filter(f => String(f.dbColumn).toLowerCase() === pc).map(f => f.dbColumn)
}

export function getReferencingFields(model: ModelNode, allModels: ModelNode[] = []): Array<{ table: string; column: string; audit: boolean }> {
  const refs: Array<{ table: string; column: string; audit: boolean }> = []
  const modelTable = (model.dbTable || model.name).toLowerCase()
  const modelName = model.name.toLowerCase()
  const singularTable = modelTable.endsWith('s') ? modelTable.slice(0, -1) : modelTable

  for (const other of allModels) {
    if (other === model) continue
    const otherTable = other.dbTable || other.name
    for (const f of other.fields) {
      const targetTable = (
        (f.relation as any)?.targetTable ||
        f.config?.relation?.targetTable ||
        (f.config as any)?.component?.rel_table ||
        (f.config as any)?.rel_table ||
        ''
      ).toLowerCase()

      const targetModel = (
        f.relation?.targetModel ||
        f.config?.relation?.targetModel ||
        ''
      ).toLowerCase()

      const colLower = f.dbColumn.toLowerCase()
      const isRefByTarget = targetTable === modelTable || (targetModel && targetModel === modelName)
      const isRefByColName = colLower === `${modelTable}_id` || colLower === `${singularTable}_id`

      if (isRefByTarget || isRefByColName) {
        if (!refs.some(r => r.table.toLowerCase() === otherTable.toLowerCase() && r.column.toLowerCase() === f.dbColumn.toLowerCase())) {
          const auditCols = [(other as any).audit?.columns?.createdBy, (other as any).audit?.columns?.updatedBy].filter(Boolean).map((c: string) => c.toLowerCase())
          refs.push({ table: otherTable, column: f.dbColumn, audit: AUDIT_REF_COLUMN.test(f.dbColumn) || auditCols.includes(f.dbColumn.toLowerCase()) })
        }
      }
    }
  }

  return refs
}

/**
 * Uma instrução da limpeza em cascata: apaga (ou, na coluna de auditoria, anula) as linhas de `table` que apontam para o registro excluído,
 * direta ou indiretamente (por `chain`: pedido -> itens -> subitens). `chain` lista as tabelas intermediárias, da mais próxima do registro
 * excluído até a mais próxima de `table`, cada uma com a própria chave e a coluna que aponta para a anterior.
 */
export interface CascadeStmt { table: string; column: string; audit: boolean; chain: Array<{ table: string; pk: string; column: string }>; /** sem "Em cascata": a tabela aponta para o registro e a exclusão é recusada enquanto houver linhas */ block?: boolean }

/**
 * Por onde a exclusão de `model` desce apagando, como na plataforma: o botão Excluir de uma tela da tabela com "Em cascata" marcado
 * apaga tudo o que aponta para o registro (devolve undefined = tudo). Sem a opção, só os vínculos da gestão de acesso (usuário-grupo,
 * permissões do grupo) saem junto; qualquer outra tabela com linhas apontando recusa a exclusão. Chave: "mae|filha|coluna", sem esquema, minúsculas.
 */
export function cascadeLinksFor(ast: AppAST, model: ModelNode): Set<string> | undefined {
  const bare = (t: unknown) => String(t || '').split('.').pop()!.toLowerCase()
  const table = bare(model.dbTable || model.name)
  const cascade = (ast.routes || []).some(r => bare(r.modelTable) === table && (r.buttons || []).some(b => b.actionType === 'delete' && b.cascadeDelete))
  if (cascade) return undefined
  const out = new Set<string>()
  const add = (parent: unknown, child: unknown, col: unknown) => { if (parent && child && col) out.add(bare(parent) + '|' + bare(child) + '|' + String(col).toLowerCase()) }
  const a = ast.accessAdmin
  if (a) {
    if (a.link.kind === 'table') { add(a.usersTable, a.link.table, a.link.userCol); add(a.groups.table, a.link.table, a.link.roleCol) }
    add(a.groups.table, a.perms.table, a.perms.roleCol)
  }
  return out
}

/**
 * Instruções na ordem certa para excluir (as mais fundas primeiro). Só desce por tabelas de chave simples, até 3 níveis, sem voltar a uma tabela já vista.
 * Com `composition` (ver cascadeLinksFor), só esses vínculos são apagados; qualquer outra tabela que aponte para o registro vira uma
 * conferência que recusa a exclusão enquanto houver linhas. Sem `composition`, tudo o que aponta é apagado.
 */
export function cascadeDeleteStatements(model: ModelNode, allModels: ModelNode[] = [], maxDepth = 3, composition?: Set<string>): CascadeStmt[] {
  const out: CascadeStmt[] = []
  const tableOf = (m: ModelNode) => (m.dbTable || m.name).toLowerCase()
  const bare = (t: string) => t.split('.').pop()!.toLowerCase()
  const walk = (m: ModelNode, chain: CascadeStmt['chain'], visited: Set<string>) => {
    for (const ref of getReferencingFields(m, allModels)) {
      const refTable = ref.table.toLowerCase()
      // abaixo do primeiro nível, uma tabela já vista (o próprio registro excluído, ou um ciclo) nunca é apagada por esse caminho
      if (chain.length > 0 && visited.has(refTable)) continue
      if (!ref.audit && composition && !composition.has(bare(tableOf(m)) + '|' + bare(ref.table) + '|' + ref.column.toLowerCase())) {
        out.push({ table: ref.table, column: ref.column, audit: false, chain, block: true })
        continue
      }
      if (!ref.audit && chain.length < maxDepth && !visited.has(refTable)) {
        const child = allModels.find(x => tableOf(x) === refTable)
        const pks = child ? child.fields.filter(f => f.isPrimary) : []
        if (child && pks.length === 1) {
          walk(child, [...chain, { table: ref.table, pk: pks[0].dbColumn, column: ref.column }], new Set([...visited, refTable]))
        }
      }
      out.push({ table: ref.table, column: ref.column, audit: ref.audit, chain })
    }
  }
  walk(model, [], new Set([tableOf(model)]))
  return out
}

/** O SQL de uma instrução da cascata; `idParam` é o marcador do id do registro excluído no dialeto (uma única vez no texto). */
export function cascadeSql(s: CascadeStmt, open: string, close: string, idParam: string): string {
  const q = (name: string) => name.split('.').map(p => open + p + close).join('.')
  let inner: string | null = null
  for (const c of s.chain) inner = `SELECT ${q(c.pk)} FROM ${q(c.table)} WHERE ${q(c.column)} ${inner === null ? '= ' + idParam : 'IN (' + inner + ')'}`
  const where = inner === null ? `${q(s.column)} = ${idParam}` : `${q(s.column)} IN (${inner})`
  if (s.block) return `SELECT 1 AS em_uso FROM ${q(s.table)} WHERE ${where}`
  return s.audit ? `UPDATE ${q(s.table)} SET ${q(s.column)} = NULL WHERE ${where}` : `DELETE FROM ${q(s.table)} WHERE ${where}`
}

/** Texto do erro quando a exclusão é recusada porque outra tabela usa o registro. */
export function inUseMessage(table: string): string {
  return 'Não é possível excluir este registro pois ele possui relacionamentos ativos com a tabela ' + table.split('.').pop() + '.'
}

/** Separa as conferências (vão primeiro, antes de apagar qualquer coisa) das limpezas. */
function splitCascade(stmts: CascadeStmt[]): CascadeStmt[] {
  return [...stmts.filter(s => s.block), ...stmts.filter(s => !s.block)]
}

interface SchemaRelationEdge {
  fromTable: string
  fromCol: string
  toTable: string
  toCol: string
}

function buildSchemaRelations(allModels: ModelNode[]): SchemaRelationEdge[] {
  const edges: SchemaRelationEdge[] = []
  const edgeKey = (e: SchemaRelationEdge) => `${e.fromTable}.${e.fromCol}->${e.toTable}.${e.toCol}`
  const seen = new Set<string>()

  for (const m of allModels) {
    const fromTable = (m.dbTable || m.name).toLowerCase()
    for (const f of m.fields) {
      let toTable = ''
      let toCol = 'id'

      const rel = f.relation as any
      const cfgRel = f.config?.relation
      const compRel = (f.config as any)?.component

      if (rel?.targetTable) {
        toTable = String(rel.targetTable).toLowerCase()
        toCol = rel.targetCol || 'id'
      } else if (cfgRel?.targetTable) {
        toTable = String(cfgRel.targetTable).toLowerCase()
        toCol = cfgRel.valueColumn || 'id'
      } else if (compRel?.rel_table) {
        toTable = String(compRel.rel_table).toLowerCase()
        toCol = compRel.rel_value || 'id'
      } else if ((f.config as any)?.rel_table) {
        toTable = String((f.config as any).rel_table).toLowerCase()
        toCol = (f.config as any).rel_value || 'id'
      } else if (rel?.targetModel || cfgRel?.targetModel) {
        const targetModelName = String(rel?.targetModel || cfgRel?.targetModel).toLowerCase()
        const targetModel = allModels.find(om => om.name.toLowerCase() === targetModelName || (om.dbTable && om.dbTable.toLowerCase() === targetModelName))
        if (targetModel) {
          toTable = (targetModel.dbTable || targetModel.name).toLowerCase()
          toCol = targetModel.fields.find(x => x.isPrimary)?.dbColumn || 'id'
        }
      } else if (f.dbColumn.endsWith('_id') && !f.isPrimary) {
        const base = f.dbColumn.slice(0, -3).toLowerCase()
        const targetModel = allModels.find(om => {
          const t = (om.dbTable || om.name).toLowerCase()
          return t === base || t === base + 's' || t.replace(/s$/, '') === base
        })
        if (targetModel) {
          toTable = (targetModel.dbTable || targetModel.name).toLowerCase()
          toCol = targetModel.fields.find(x => x.isPrimary)?.dbColumn || 'id'
        }
      }

      if (toTable && toTable !== fromTable && !toTable.includes('-')) {
        const edge: SchemaRelationEdge = {
          fromTable,
          fromCol: f.dbColumn,
          toTable,
          toCol,
        }
        const k = edgeKey(edge)
        if (!seen.has(k)) {
          seen.add(k)
          edges.push(edge)
        }
      }
    }
  }

  return edges
}

// -----------------------------------------------------------------------------
// ACTIONS GENERATORS
// -----------------------------------------------------------------------------

/** Colunas de credencial (senha/hash) da tabela de login: nunca saem nas leituras das actions nem entram em filtros. */
function secretSet(secretCols: string[]): Set<string> { return new Set(secretCols.map(c => c.toLowerCase())) }
function readableFields(model: ModelNode, secretCols: string[]) {
  const sec = secretSet(secretCols)
  return model.fields.filter(f => !sec.has(String(f.dbColumn).toLowerCase()))
}

function generateParsePayloadCode(model: ModelNode, dbStack: string = 'postgres', secretCols: string[] = []): string {
  const hasSecrets = secretCols.length > 0
  // allowedColumns = o que pode ser LIDO/filtrado (sem a senha); writableColumns = o que pode ser gravado (todas)
  const allowedColsCode = JSON.stringify(readableFields(model, secretCols).map(f => f.dbColumn))
  const writeSet = hasSecrets ? 'writableColumns' : 'allowedColumns'
  const writableDecl = hasSecrets
    ? `const writableColumns = new Set(${JSON.stringify(model.fields.map(f => f.dbColumn))})\nconst secretColumns = new Set(${JSON.stringify(secretCols)})\n`
    : ''
  const colTypesCode = JSON.stringify(
    Object.fromEntries(model.fields.map(f => [f.dbColumn, (f.dataType || f.type || '').toLowerCase()]))
  )
  const isOracle = dbStack === 'oracle'

  const columnResolution = isOracle
    ? `let k = rawKey
    if (!${writeSet}.has(k)) {
      const found = Array.from(${writeSet}).find(c => c.toLowerCase() === rawKey.toLowerCase())
      if (found) {
        k = found
      } else {
        continue
      }
    }`
    : `const k = rawKey
    if (!${writeSet}.has(k)) continue`

  const dateBlock = isOracle
    ? `} else if (isDate && !isText) {
        // Data/Hora exclusiva para Oracle: converte para Date nativo para evitar erro de NLS_DATE_FORMAT no banco (ex: ORA-01843)
        if (/^\\d{4}-\\d{2}-\\d{2}$/.test(trimmed)) {
          const [y, m, d] = trimmed.split('-').map(Number)
          clean[k] = new Date(y, m - 1, d, 12, 0, 0)
        } else if (/^\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,6})?)?(Z|[+-]\\d{2}:?\\d{2})?$/.test(trimmed)) {
          const parsed = new Date(trimmed)
          clean[k] = isNaN(parsed.getTime()) ? trimmed : parsed
        } else if (/^(\\d{2})\\/(\\d{2})\\/(\\d{4})$/.test(trimmed)) {
          const match = trimmed.match(/^(\\d{2})\\/(\\d{2})\\/(\\d{4})$/)
          if (match) {
            clean[k] = new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]), 12, 0, 0)
          } else {
            clean[k] = trimmed
          }
        } else if (/^(\\d{2})\\/(\\d{2})\\/(\\d{4}) (\\d{2}):(\\d{2})(?::(\\d{2}))?$/.test(trimmed)) {
          const match = trimmed.match(/^(\\d{2})\\/(\\d{2})\\/(\\d{4}) (\\d{2}):(\\d{2})(?::(\\d{2}))?/)
          if (match) {
            clean[k] = new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]), Number(match[4]), Number(match[5]), Number(match[6] || 0))
          } else {
            clean[k] = trimmed
          }
        } else {
          clean[k] = trimmed
        }`
    : ''

  return `const allowedColumns = new Set(${allowedColsCode})
${writableDecl}const columnTypes: Record<string, string> = ${colTypesCode}

/** Nome de coluna vindo do navegador: só vale se for uma coluna desta tabela (nunca vai direto para o SQL). */
function safeColumn(name: unknown): string {
  const wanted = String(name ?? '')
  const found = Array.from(allowedColumns).find(c => c === wanted || c.toLowerCase() === wanted.toLowerCase())
  if (!found) throw new Error('Coluna inválida: ' + wanted.replace(/[^A-Za-z0-9_]/g, ''))
  return found
}

/** Limite de linhas vindo do navegador: inteiro positivo (nunca vai direto para o SQL). */
function safeLimit(n: unknown): number | null {
  const v = Number(n)
  return Number.isInteger(v) && v > 0 ? Math.min(v, 100000) : null
}

function parsePayload(formData: FormData | Record<string, any>): Record<string, any> {
  const rawData: Record<string, any> = (formData && typeof (formData as any).entries === 'function')
    ? Object.fromEntries((formData as FormData).entries())
    : (formData && typeof formData === 'object' ? { ...formData } : {})

  const clean: Record<string, any> = {}
  for (const [rawKey, v] of Object.entries(rawData)) {
    if (rawKey.startsWith('$') || rawKey.startsWith('__rsc') || rawKey.startsWith('_next')) continue
    ${columnResolution}
${hasSecrets ? "    if (secretColumns.has(k) && (v === '' || v === null || v === undefined)) continue // senha em branco: mantém a atual\n" : ''}    if (v === '' || v === undefined) {
      clean[k] = null
    } else if (typeof v === 'string') {
      const trimmed = v.trim()
      // tipo da coluna sem tamanho/precisão (numeric(10,2) -> numeric): só coluna numérica vira número; texto fica texto ("1.000", "3,5" num varchar)
      const colType = (columnTypes[k] || '').toLowerCase().replace(/\\(.*\\)/, '').trim()
      const isInteger = colType === 'integer' || colType === 'int' || colType === 'int2' || colType === 'int4' || colType === 'int8' || colType === 'bigint' || colType === 'smallint' || colType === 'serial' || colType === 'bigserial'
      const isNumeric = isInteger || colType === 'number' || colType === 'numeric' || colType === 'decimal' || colType === 'float' || colType === 'float4' || colType === 'float8' || colType === 'real' || colType === 'double' || colType === 'double precision' || colType === 'money'${isOracle ? `\n      const isDate = colType.includes('date') || colType.includes('time') || /(_at|_em|data|date|criado|created|atualizado|updated)$/i.test(k)\n      const isText = colType.includes('char') || colType.includes('text') || colType.includes('string')` : ''}

      if (isInteger) {
        // Inteiro: remove pontos de milhar, trata vírgulas caso tenha sido digitado decimal
        const cleanInt = trimmed.replace(/\\./g, '').replace(/,/g, '.')
        const parsed = parseInt(cleanInt, 10)
        clean[k] = isNaN(parsed) ? null : parsed
      } else if (isNumeric) {
        // Numérico/decimal: com vírgula é pt-BR ("1.234,56"); sem vírgula o ponto é o decimal ("-23.550" é uma latitude, não -23550),
        // a não ser que haja mais de um ponto ("1.234.567" só pode ser milhar)
        const cleanNum = trimmed.includes(',')
          ? trimmed.replace(/\\./g, '').replace(',', '.')
          : ((trimmed.match(/\\./g) || []).length > 1 ? trimmed.replace(/\\./g, '') : trimmed)
        const parsed = Number(cleanNum)
        clean[k] = isNaN(parsed) ? trimmed : parsed
      ${dateBlock}} else {
        clean[k] = trimmed
      }
    } else {
      clean[k] = v
    }
  }
  return clean
}`
}

function generateSupabaseActions(model: ModelNode, allModels: ModelNode[] = [], secretCols: string[] = []) {
  const pk = model.fields.find((f: FieldNode) => f.isPrimary)?.dbColumn || 'id'
  const childRefs = getReferencingFields(model, allModels)
  const childCleanups = childRefs.map(ref => {
    if (ref.audit) return `    await supabase.from('${ref.table}').update({ '${ref.column}': null }).eq('${ref.column}', id).catch(() => {})`
    return `    await supabase.from('${ref.table}').delete().eq('${ref.column}', id).catch(() => {})`
  }).join('\n')

  const selCols = secretCols.length > 0 ? readableFields(model, secretCols).map(f => f.dbColumn).join(',') : '*'

  return `'use server'
import { createClient } from './db'
import { revalidatePath } from 'next/cache'

${generateParsePayloadCode(model, 'postgres', secretCols)}

export async function get${model.name}List(opts?: { dateField?: string; startDate?: string; endDate?: string; limit?: number; filters?: Record<string, any> }) {
  const supabase = await createClient()
  let q = supabase.from('${model.dbTable}').select('${selCols}').order('${pk}', { ascending: false })
  if (opts?.dateField && opts.startDate) q = q.gte(opts.dateField, opts.startDate)
  if (opts?.dateField && opts.endDate) q = q.lte(opts.dateField, opts.endDate + 'T23:59:59')
  if (opts?.filters && typeof opts.filters === 'object') {
    const ignoredKeys = new Set(['sort_by', 'sort_order', 'page', 'limit', 'embedded', 'view_mode', 'tab', 'layout', 'search', 'mode', 'preview', 'return_to', 'parent_id', 'id'])
    for (const [rawKey, rawVal] of Object.entries(opts.filters)) {
      if (rawVal === undefined || rawVal === null || rawVal === '') continue
      const key = rawKey.trim()
      if (ignoredKeys.has(key.toLowerCase())) continue
      if (key.includes('.')) {
        const [targetTable, targetCol] = key.split('.')
        const tTable = targetTable.toLowerCase()
        if ((tTable === '${model.dbTable.toLowerCase()}' || tTable.replace(/s$/, '') === '${model.dbTable.toLowerCase()}'.replace(/s$/, '')) && allowedColumns.has(targetCol)) {
          q = q.eq(targetCol, rawVal)
        } else {
          const singular = tTable.endsWith('s') ? tTable.slice(0, -1) : tTable
          const candidateFk = [tTable + '_id', singular + '_id', 'id_' + tTable, 'id_' + singular].find(c => allowedColumns.has(c))
          if (candidateFk) {
            q = q.eq(candidateFk, rawVal)
          }
        }
      } else if (allowedColumns.has(key)) {
        q = q.eq(key, rawVal)
      } else if (key.endsWith('_filter')) {
        const col = key.slice(0, -7)
        if (allowedColumns.has(col)) q = q.ilike(col, '%' + rawVal + '%')
      }
    }
  }
  if (opts?.limit) q = q.limit(opts.limit)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return data
}

export async function get${model.name}ById(id: string) {
  const supabase = await createClient()
  const { data, error } = await supabase.from('${model.dbTable}').select('${selCols}').eq('${pk}', id).single()
  if (error) throw new Error(error.message)
  return data
}

export async function get${model.name}ByField(field: string, value: any) {
  const supabase = await createClient()
  const { data, error } = await supabase.from('${model.dbTable}').select('${selCols}').eq(field, value)
  if (error) throw new Error(error.message)
  return data
}

export async function create${model.name}(formData: FormData | Record<string, any>) {
  const supabase = await createClient()
  const clean = parsePayload(formData)
  const { data, error } = await supabase.from('${model.dbTable}').insert([clean]).select('${pk}').single()
  if (error) throw new Error(error.message)
  revalidatePath('/${model.name.toLowerCase()}')
  return data
}

export async function update${model.name}(id: string, formData: FormData | Record<string, any>) {
  const supabase = await createClient()
  const clean = parsePayload(formData)
  if (Object.keys(clean).length === 0) {
    revalidatePath('/${model.name.toLowerCase()}')
    return
  }
  const { error } = await supabase.from('${model.dbTable}').update(clean).eq('${pk}', id)
  if (error) throw new Error(error.message)
  revalidatePath('/${model.name.toLowerCase()}')
}

export async function delete${model.name}(id: string) {
  try {
    const supabase = await createClient()
${childCleanups ? `${childCleanups}\n` : ''}    const { error } = await supabase.from('${model.dbTable}').delete().eq('${pk}', id)
    if (error) throw new Error(error.message)
    revalidatePath('/${model.name.toLowerCase()}')
    return { success: true }
  } catch (err: any) {
    console.error('Erro ao excluir em ${model.name}:', err)
    return { success: false, error: err?.message || 'Erro ao excluir registro.' }
  }
}

/** Exclui só as linhas que casam com TODAS as colunas informadas (ex.: o vínculo usuário + grupo numa tabela de ligação, sem apagar os dos outros). */
export async function delete${model.name}Where(filters: Record<string, any>) {
  try {
    const cols = Object.keys(filters || {})
    if (cols.length === 0 || cols.some(c => !allowedColumns.has(c))) throw new Error('Filtro inválido.')
    const supabase = await createClient()
    let q: any = supabase.from('${model.dbTable}').delete()
    for (const c of cols) q = q.eq(c, filters[c])
    const { error } = await q
    if (error) throw new Error(error.message)
    revalidatePath('/${model.name.toLowerCase()}')
    return { success: true }
  } catch (err: any) {
    console.error('Erro ao excluir em ${model.name}:', err)
    return { success: false, error: err?.message || 'Erro ao excluir registro.' }
  }
}
`
}

function generatePgActions(model: ModelNode, allModels: ModelNode[] = [], secretCols: string[] = [], denyCols: string[] = [], composition?: Set<string>) {
  const pk = model.fields.find((f: FieldNode) => f.isPrimary)?.dbColumn || 'id'
  const tableRef = model.dbTable.includes('.')
    ? model.dbTable.split('.').map((p: string) => `"${p}"`).join('.')
    : `"${model.dbTable}"`
  const modelTableLower = (model.dbTable || model.name).toLowerCase()
  const accessTable = (model.dbTable || model.name).split('.').pop() as string
  const selCols = secretCols.length > 0 ? readableFields(model, secretCols).map(f => `"${f.dbColumn}"`).join(', ') : '*'

  const childCleanups = splitCascade(cascadeDeleteStatements(model, allModels, 3, composition)).map(s => {
    const sql = cascadeSql(s, '"', '"', '$1')
    if (s.block) return `      if (((await query('${sql} LIMIT 1', [id])).rows || []).length > 0) throw new Error(${JSON.stringify(inUseMessage(s.table))})`
    return `      await tolerate(() => query('${sql}', [id]), 'Aviso ao limpar ${s.audit ? 'referências' : 'dependências'} em ${s.table}:')`
  }).join('\n')

  const schemaRelations = buildSchemaRelations(allModels)

  return `'use server'
import { query, runInTransaction, tolerate } from './db'
import { revalidatePath } from 'next/cache'
import { secureSelect, secureWrite, secureCustom } from './access'

${generateParsePayloadCode(model, 'postgres', secretCols)}

const deniedFilterColumns = new Set<string>(${JSON.stringify(denyCols.map(c => c.toLowerCase()))})
const schemaRelations: Array<{ fromTable: string; fromCol: string; toTable: string; toCol: string }> = ${JSON.stringify(schemaRelations)}

function findRelationPath(startTable: string, targetTable: string): Array<{ table: string; on: string }> | null {
  if (startTable === targetTable || startTable.replace(/s$/, '') === targetTable.replace(/s$/, '')) return []
  const queue: Array<{ current: string; path: Array<{ table: string; on: string }> }> = [
    { current: startTable, path: [] }
  ]
  const visited = new Set<string>([startTable])

  while (queue.length > 0) {
    const item = queue.shift()
    if (!item) break
    const { current, path } = item
    if (current === targetTable || current.replace(/s$/, '') === targetTable.replace(/s$/, '')) return path

    for (const edge of schemaRelations) {
      if (edge.fromTable === current && !visited.has(edge.toTable)) {
        visited.add(edge.toTable)
        queue.push({
          current: edge.toTable,
          path: [...path, { table: edge.toTable, on: \`"\${edge.toTable}"."\${edge.toCol}" = "\${edge.fromTable}"."\${edge.fromCol}"\` }]
        })
      } else if (edge.toTable === current && !visited.has(edge.fromTable)) {
        visited.add(edge.fromTable)
        queue.push({
          current: edge.fromTable,
          path: [...path, { table: edge.fromTable, on: \`"\${edge.fromTable}"."\${edge.fromCol}" = "\${edge.toTable}"."\${edge.toCol}"\` }]
        })
      }
    }
  }
  return null
}

export async function get${model.name}List(opts?: { dateField?: string; startDate?: string; endDate?: string; limit?: number; filters?: Record<string, any>; sortBy?: string; sortOrder?: string; offset?: number; withTotal?: boolean }) {
  const conditions: string[] = []
  const params: any[] = []
  if (opts?.dateField && opts.startDate) {
    params.push(opts.startDate)
    conditions.push(\`"\${safeColumn(opts.dateField)}" >= $\${params.length}\`)
  }
  if (opts?.dateField && opts.endDate) {
    params.push(opts.endDate + 'T23:59:59')
    conditions.push(\`"\${safeColumn(opts.dateField)}" <= $\${params.length}\`)
  }
  if (opts?.filters && typeof opts.filters === 'object') {
    const ignoredKeys = new Set(['sort_by', 'sort_order', 'page', 'limit', 'embedded', 'view_mode', 'tab', 'layout', 'search', 'mode', 'preview', 'return_to', 'parent_id', 'id'])
    for (const [rawKey, rawVal] of Object.entries(opts.filters)) {
      if (rawVal === undefined || rawVal === null || rawVal === '') continue
      const key = rawKey.trim()
      if (ignoredKeys.has(key.toLowerCase())) continue

      if (key.includes('.')) {
        const [targetTable, targetCol] = key.split('.')
        const tTable = String(targetTable || '').toLowerCase()
        const tCol = String(targetCol || '').toLowerCase()
        // nomes que vão para o SQL: só letras, números e _
        if (!/^[a-z0-9_]+$/.test(tTable) || !/^[a-z0-9_]+$/.test(tCol)) continue
        // a coluna da senha nunca serve de filtro, nem pela tabela relacionada; na própria tabela a coluna precisa existir
        if (deniedFilterColumns.has(tCol)) continue
        if (tTable === '${modelTableLower}' || tTable.replace(/s$/, '') === '${modelTableLower}'.replace(/s$/, '')) {
          params.push(rawVal)
          conditions.push(\`"\${tCol}"::text = $\${params.length}::text\`)
        } else {
          const path = findRelationPath('${modelTableLower}', tTable)
          if (path && path.length > 0) {
            params.push(rawVal)
            const fromClause = \`"\${path[0].table}"\`
            const joinClauses = path.slice(1).map(p => \`JOIN "\${p.table}" ON \${p.on}\`).join(' ')
            const whereOn = path[0].on
            const actualTargetTable = path[path.length - 1].table
            const whereTarget = \`"\${actualTargetTable}"."\${tCol}"::text = $\${params.length}::text\`
            conditions.push(\`EXISTS (SELECT 1 FROM \${fromClause}\${joinClauses ? ' ' + joinClauses : ''} WHERE \${whereOn} AND \${whereTarget})\`)
          }
        }
      } else if (key.endsWith('_filter')) {
        const col = key.slice(0, -7)
        if (!allowedColumns.has(col)) continue
        params.push('%' + rawVal + '%')
        conditions.push(\`"\${col}"::text ILIKE $\${params.length}\`)
      } else if (allowedColumns.has(key)) {
        params.push(rawVal)
        conditions.push(\`"\${key}"::text = $\${params.length}::text\`)
      }
    }
  }
  const where = conditions.length > 0 ? \` WHERE \${conditions.join(' AND ')}\` : ''
  const lim = safeLimit(opts?.limit)
  const limitClause = lim ? \` LIMIT \${lim}\` : ''
  const off = Number.isInteger(Number(opts?.offset)) && Number(opts?.offset) > 0 ? Math.min(Number(opts?.offset), 10000000) : 0
  const offsetClause = off ? \` OFFSET \${off}\` : ''
  // ordenação pedida pela tela (só coluna da tabela) ou a padrão: mais recentes primeiro (coluna de criação, senão a chave)
  const sortCol = opts?.sortBy && allowedColumns.has(opts.sortBy) ? opts.sortBy : null
  const orderBy = sortCol ? \`"\${sortCol}" \${opts?.sortOrder === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, "${pk}"\` : '${defaultOrderSql(model, '"')}'
  const totalCol = opts?.withTotal ? ', COUNT(*) OVER() AS "__mb_total"' : ''
  const res = await query(await secureSelect(\`SELECT ${selCols}\${totalCol} FROM ${tableRef}\${where} ORDER BY \${orderBy}\${limitClause}\${offsetClause}\`), params)
  return res.rows
}

/** Uma página da lista, ordenada e filtrada no banco, com o total de linhas (a tela não carrega a tabela inteira). */
export async function get${model.name}Page(opts: { filters?: Record<string, any>; sortBy?: string; sortOrder?: string; page?: number; limit?: number }) {
  const limit = Math.min(Math.max(Number(opts?.limit) || 25, 1), 500)
  const page = Math.max(Number(opts?.page) || 1, 1)
  const rows: any[] = await get${model.name}List({ filters: opts?.filters, sortBy: opts?.sortBy, sortOrder: opts?.sortOrder, limit, offset: (page - 1) * limit, withTotal: true })
  const total = rows.length > 0 ? Number(rows[0].__mb_total) || 0 : 0
  return { rows: rows.map(({ __mb_total, ...r }: any) => r), total }
}

export async function get${model.name}ById(id: string) {
  const res = await query(await secureSelect('SELECT ${selCols} FROM ${tableRef} WHERE "${pk}" = $1'), [id])
  return res.rows[0] || null
}

export async function get${model.name}ByField(field: string, value: any) {
  const res = await query(await secureSelect(\`SELECT ${selCols} FROM ${tableRef} WHERE \"\${safeColumn(field)}\" = $1 ORDER BY \"${pk}\" DESC\`), [value])
  return res.rows
}

export async function create${model.name}(formData: FormData | Record<string, any>) {
  // permissão da tabela e valores gravados dentro da regra de acesso (ver app/actions/access)
  const clean = (await secureWrite({ action: 'insert', table: ${JSON.stringify(accessTable)}, data: parsePayload(formData), query: async (q) => (await query(q)).rows })) || {}
  const keys = Object.keys(clean)
  if (keys.length === 0) return null
  const values = Object.values(clean)
  const placeholders = keys.map((_, i) => \`$\${i + 1}\`).join(', ')
  const columns = keys.map(k => \`"\${k}"\`).join(', ')
  
  const res = await query(\`INSERT INTO ${tableRef} (\${columns}) VALUES (\${placeholders}) RETURNING "${pk}"\`, values)
  revalidatePath('/${model.name.toLowerCase()}')
  return res.rows[0] || null
}

export async function update${model.name}(id: string, formData: FormData | Record<string, any>) {
  const parsed = parsePayload(formData)
  if (Object.keys(parsed).length === 0) {
    revalidatePath('/${model.name.toLowerCase()}')
    return
  }
  // permissão da tabela, valores gravados e linha atingida dentro da regra de acesso (ver app/actions/access)
  const clean = (await secureWrite({ action: 'update', table: ${JSON.stringify(accessTable)}, data: parsed, idColumn: ${JSON.stringify(pk)}, idValue: id, query: async (q) => (await query(q)).rows })) || {}
  const keys = Object.keys(clean)
  const values = Object.values(clean)
  const setString = keys.map((k, i) => \`"\${k}" = $\${i + 1}\`).join(', ')
  
  await query(\`UPDATE ${tableRef} SET \${setString} WHERE "${pk}" = $\${keys.length + 1}\`, [...values, id])
  revalidatePath('/${model.name.toLowerCase()}')
}

export async function delete${model.name}(id: string) {
  try {
    // tudo ou nada: se a exclusão final falhar (ex.: chave estrangeira de outra tabela), as dependências limpas voltam
    await runInTransaction(async () => {
      // permissão da tabela e linha dentro da regra de acesso, ANTES de limpar as dependências (ver app/actions/access)
      await secureWrite({ action: 'delete', table: ${JSON.stringify(accessTable)}, idColumn: ${JSON.stringify(pk)}, idValue: id, query: async (q) => (await query(q)).rows })
${childCleanups ? `${childCleanups}\n` : ''}      await query('DELETE FROM ${tableRef} WHERE "${pk}" = $1', [id])
    })
    revalidatePath('/${model.name.toLowerCase()}')
    return { success: true }
  } catch (err: any) {
    console.error('Erro ao excluir em ${model.name}:', err)
    const msg = err?.detail || err?.message || 'Erro ao excluir registro devido a restrições de chave estrangeira.'
    return { success: false, error: msg }
  }
}

/** Exclui só as linhas que casam com TODAS as colunas informadas (ex.: o vínculo usuário + grupo numa tabela de ligação, sem apagar os dos outros). */
export async function delete${model.name}Where(filters: Record<string, any>) {
  try {
    const cols = Object.keys(filters || {})
    if (cols.length === 0 || cols.some(c => !allowedColumns.has(c))) throw new Error('Filtro inválido.')
    const where = cols.map((c, i) => \`"\${c}" = $\${i + 1}\`).join(' AND ')
    // permissão da tabela e regra por linha no WHERE (ver app/actions/access)
    const sql = await secureCustom(\`DELETE FROM ${tableRef} WHERE \${where}\`)
    await query(sql, cols.map(c => filters[c]))
    revalidatePath('/${model.name.toLowerCase()}')
    return { success: true }
  } catch (err: any) {
    console.error('Erro ao excluir em ${model.name}:', err)
    return { success: false, error: err?.detail || err?.message || 'Erro ao excluir registro.' }
  }
}
`
}

function generateOracleActions(model: ModelNode, allModels: ModelNode[] = [], secretCols: string[] = [], returnKey = false, composition?: Set<string>) {
  const pk = model.fields.find(f => f.isPrimary)?.dbColumn || 'id'
  const allColumns = readableFields(model, secretCols).map(f => f.dbColumn).join(', ')
  const allowedColsCode = JSON.stringify(readableFields(model, secretCols).map(f => f.dbColumn))
  const accessTable = (model.dbTable || model.name).split('.').pop() as string
  const childCleanups = splitCascade(cascadeDeleteStatements(model, allModels, 3, composition)).map(s => {
    const sql = cascadeSql(s, '"', '"', ':id')
    if (s.block) return `    { const emUso: any = await query('${sql} FETCH FIRST 1 ROWS ONLY', { id }); if ((Array.isArray(emUso) ? emUso : emUso?.rows || []).length > 0) throw new Error(${JSON.stringify(inUseMessage(s.table))}) }`
    return `    await query('${sql}', { id }).catch((e) => console.warn('Aviso ao limpar ${s.audit ? 'referências' : 'dependências'} em ${s.table}:', e?.message))`
  }).join('\n')

  return `'use server'
import { query, runInTransaction } from './db'
import { revalidatePath } from 'next/cache'
import { secureSelect, secureWrite, secureCustom } from './access'

${generateParsePayloadCode(model, 'oracle', secretCols)}

// colunas de texto da tabela: o cliente do banco não as converte em data (ver normalizeOracleParams em ./db)
const TEXT_COLS: string[] = ${JSON.stringify(model.fields.filter(f => !f.dbColumn.includes('.') && /char|text|clob|string/i.test(String(f.dataType || ''))).map(f => f.dbColumn))}

export async function get${model.name}List(opts?: { dateField?: string; startDate?: string; endDate?: string; limit?: number; filters?: Record<string, any>; sortBy?: string; sortOrder?: string; offset?: number; withTotal?: boolean }) {
  const conditions: string[] = []
  const params: Record<string, any> = {}
  if (opts?.dateField && opts.startDate) {
    params['p_startDate'] = opts.startDate
    conditions.push(\`"\${safeColumn(opts.dateField)}" >= :p_startDate\`)
  }
  if (opts?.dateField && opts.endDate) {
    params['p_endDate'] = opts.endDate + 'T23:59:59'
    conditions.push(\`"\${safeColumn(opts.dateField)}" <= :p_endDate\`)
  }
  if (opts?.filters && typeof opts.filters === 'object') {
    const ignoredKeys = new Set(['sort_by', 'sort_order', 'page', 'limit', 'embedded', 'view_mode', 'tab', 'layout', 'search', 'mode', 'preview', 'return_to', 'parent_id', 'id'])
    const allowedMap = new Map<string, string>()
    for (const c of ${allowedColsCode}) {
      allowedMap.set(c.toLowerCase(), c)
    }
    let pIdx = 0
    for (const [rawKey, rawVal] of Object.entries(opts.filters)) {
      if (rawVal === undefined || rawVal === null || rawVal === '') continue
      const key = rawKey.trim()
      if (ignoredKeys.has(key.toLowerCase())) continue
      // coluna_filter: parte do texto, sem diferenciar maiúsculas (a busca do Autocomplete filtra no banco, não lê a tabela inteira)
      const likeCol = key.toLowerCase().endsWith('_filter') ? allowedMap.get(key.toLowerCase().slice(0, -7)) : undefined
      if (likeCol) {
        pIdx++
        params['f_' + pIdx] = '%' + String(rawVal) + '%'
        conditions.push(\`UPPER(TO_CHAR("\${likeCol}")) LIKE UPPER(:f_\${pIdx})\`)
        continue
      }
      const matchedCol = allowedMap.get(key.toLowerCase())
      if (matchedCol) {
        pIdx++
        params['f_' + pIdx] = rawVal
        conditions.push(\`"\${matchedCol}" = :f_\${pIdx}\`)
      }
    }
  }
  const where = conditions.length > 0 ? \` WHERE \${conditions.join(' AND ')}\` : ''
  const lim = safeLimit(opts?.limit)
  const off = Number.isInteger(Number(opts?.offset)) && Number(opts?.offset) > 0 ? Math.min(Number(opts?.offset), 10000000) : 0
  const fetchFirst = (off ? \` OFFSET \${off} ROWS\` : '') + (lim ? \` FETCH \${off ? 'NEXT' : 'FIRST'} \${lim} ROWS ONLY\` : '')
  // ordenação pedida pela tela (só coluna da tabela) ou a padrão: mais recentes primeiro (coluna de criação, senão a chave)
  const sortCol = opts?.sortBy ? (${allowedColsCode} as string[]).find(c => c.toLowerCase() === String(opts.sortBy).toLowerCase()) : undefined
  const orderBy = sortCol ? \`"\${sortCol}" \${opts?.sortOrder === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, "${pk}"\` : '${defaultOrderSql(model, '"')}'
  const totalCol = opts?.withTotal ? ', COUNT(*) OVER () AS "__mb_total"' : ''
  const rows = await query(await secureSelect(\`SELECT ${allColumns}\${totalCol} FROM \"${model.dbTable}\"\${where} ORDER BY \${orderBy}\${fetchFirst}\`), params)
  return rows
}

/** Uma página da lista, ordenada e filtrada no banco, com o total de linhas (a tela não carrega a tabela inteira). */
export async function get${model.name}Page(opts: { filters?: Record<string, any>; sortBy?: string; sortOrder?: string; page?: number; limit?: number }) {
  const limit = Math.min(Math.max(Number(opts?.limit) || 25, 1), 500)
  const page = Math.max(Number(opts?.page) || 1, 1)
  const rows: any[] = await get${model.name}List({ filters: opts?.filters, sortBy: opts?.sortBy, sortOrder: opts?.sortOrder, limit, offset: (page - 1) * limit, withTotal: true })
  const total = rows.length > 0 ? Number(rows[0].__mb_total ?? rows[0].__MB_TOTAL) || 0 : 0
  return { rows: rows.map(({ __mb_total, __MB_TOTAL, ...r }: any) => r), total }
}

export async function get${model.name}ById(id: string) {
  const rows = await query(await secureSelect('SELECT ${allColumns} FROM "${model.dbTable}" WHERE "${pk}" = :id'), { id })
  return rows[0] || null
}

export async function get${model.name}ByField(field: string, value: any) {
  const rows = await query(await secureSelect(\`SELECT ${allColumns} FROM \"${model.dbTable}\" WHERE \"\${safeColumn(field)}\" = :val ORDER BY \"${pk}\" DESC\`), { val: value })
  return rows
}

export async function create${model.name}(formData: FormData | Record<string, any>) {
  // permissão da tabela e valores gravados dentro da regra de acesso (ver app/actions/access)
  const clean = (await secureWrite({ action: 'insert', table: ${JSON.stringify(accessTable)}, data: parsePayload(formData), query: async (q) => query(q) })) || {}
  const keys = Object.keys(clean)
  if (keys.length === 0) return
  const placeholders = keys.map(k => \`:\${k}\`).join(', ')
  const columns = keys.map(k => \`"\${k}"\`).join(', ')
  
  ${returnKey && model.fields.some(f => f.isPrimary) ? `// a chave gerada volta para a gravação do documento (mestre + itens) ligar os itens ao pai
  const created = await query(\`INSERT INTO "${model.dbTable}" (\${columns}) VALUES (\${placeholders}) RETURNING "${pk}" INTO :__rid\`, { ...clean, __mbTextCols: TEXT_COLS })
  revalidatePath('/${model.name.toLowerCase()}')
  return created[0] ? { "${pk}": created[0].__rid } : undefined` : `await query(\`INSERT INTO "${model.dbTable}" (\${columns}) VALUES (\${placeholders})\`, { ...clean, __mbTextCols: TEXT_COLS })
  revalidatePath('/${model.name.toLowerCase()}')`}
}

export async function update${model.name}(id: string, formData: FormData | Record<string, any>) {
  const parsed = parsePayload(formData)
  delete parsed['${pk}']
  delete parsed['${pk.toLowerCase()}']
  delete parsed['${pk.toUpperCase()}']
  if (Object.keys(parsed).length === 0) {
    revalidatePath('/${model.name.toLowerCase()}')
    return
  }
  // permissão da tabela, valores gravados (com a auditoria: atualizado_por/em) e linha atingida dentro da regra de acesso (ver app/actions/access)
  const clean = (await secureWrite({ action: 'update', table: ${JSON.stringify(accessTable)}, data: parsed, idColumn: ${JSON.stringify(pk)}, idValue: id, query: async (q) => query(q) })) || {}
  const keys = Object.keys(clean)
  const setString = keys.map(k => \`"\${k}" = :\${k}\`).join(', ')
  
  await query(\`UPDATE "${model.dbTable}" SET \${setString} WHERE "${pk}" = :id\`, { ...clean, id, __mbTextCols: TEXT_COLS })
  revalidatePath('/${model.name.toLowerCase()}')
}

export async function delete${model.name}(id: string) {
  try {
    // tudo ou nada: se a exclusão final falhar (ex.: chave estrangeira de outra tabela), as dependências limpas voltam
    await runInTransaction(async () => {
      // permissão da tabela e linha dentro da regra de acesso, ANTES de limpar as dependências (ver app/actions/access)
      await secureWrite({ action: 'delete', table: ${JSON.stringify(accessTable)}, idColumn: ${JSON.stringify(pk)}, idValue: id, query: async (q) => query(q) })
${childCleanups ? `${childCleanups}\n` : ''}      await query('DELETE FROM "${model.dbTable}" WHERE "${pk}" = :id', { id })
    })
    revalidatePath('/${model.name.toLowerCase()}')
    return { success: true }
  } catch (err: any) {
    console.error('Erro ao excluir em ${model.name}:', err)
    return { success: false, error: err?.message || 'Erro ao excluir registro.' }
  }
}

/** Exclui só as linhas que casam com TODAS as colunas informadas (ex.: o vínculo usuário + grupo numa tabela de ligação, sem apagar os dos outros). */
export async function delete${model.name}Where(filters: Record<string, any>) {
  try {
    const cols = Object.keys(filters || {})
    if (cols.length === 0 || cols.some(c => !allowedColumns.has(c))) throw new Error('Filtro inválido.')
    const where = cols.map((c, i) => \`"\${c}" = :c\${i}\`).join(' AND ')
    // permissão da tabela e regra por linha no WHERE (ver app/actions/access)
    const sql = await secureCustom(\`DELETE FROM "${model.dbTable}" WHERE \${where}\`)
    await query(sql, Object.fromEntries(cols.map((c, i) => ['c' + i, filters[c]])))
    revalidatePath('/${model.name.toLowerCase()}')
    return { success: true }
  } catch (err: any) {
    console.error('Erro ao excluir em ${model.name}:', err)
    return { success: false, error: err?.message || 'Erro ao excluir registro.' }
  }
}
`
}

function generateMysqlActions(model: ModelNode, allModels: ModelNode[] = [], secretCols: string[] = [], composition?: Set<string>) {
  const pk = model.fields.find(f => f.isPrimary)?.dbColumn || 'id'
  const allColumns = readableFields(model, secretCols).map(f => f.dbColumn).join(', ')
  const allowedColsCode = JSON.stringify(readableFields(model, secretCols).map(f => f.dbColumn))
  const childCleanups = splitCascade(cascadeDeleteStatements(model, allModels, 3, composition)).map(s => {
    const sql = cascadeSql(s, '\\`', '\\`', '?')
    if (s.block) return `    { const emUso: any = await query('${sql} LIMIT 1', [id]); if ((Array.isArray(emUso) ? emUso : emUso?.rows || []).length > 0) throw new Error(${JSON.stringify(inUseMessage(s.table))}) }`
    return `    await query('${sql}', [id]).catch((e) => console.warn('Aviso ao limpar ${s.audit ? 'referências' : 'dependências'} em ${s.table}:', e?.message))`
  }).join('\n')

  return `'use server'
import { query } from './db'
import { revalidatePath } from 'next/cache'

${generateParsePayloadCode(model, 'postgres', secretCols)}

export async function get${model.name}List(opts?: { dateField?: string; startDate?: string; endDate?: string; limit?: number; filters?: Record<string, any> }) {
  const conditions: string[] = []
  const params: any[] = []
  if (opts?.dateField && opts.startDate) {
    conditions.push('\`' + safeColumn(opts.dateField) + '\` >= ?')
    params.push(opts.startDate)
  }
  if (opts?.dateField && opts.endDate) {
    conditions.push('\`' + safeColumn(opts.dateField) + '\` <= ?')
    params.push(opts.endDate + 'T23:59:59')
  }
  const where = conditions.length > 0 ? ' WHERE ' + conditions.join(' AND ') : ''
  const lim = safeLimit(opts?.limit)
  const limitClause = lim ? ' LIMIT ' + lim : ''
  const rows = await query('SELECT ${allColumns} FROM \`${model.dbTable}\`' + where + ' ORDER BY \`${pk}\` DESC' + limitClause, params)
  return rows
}

export async function get${model.name}ById(id: string) {
  const rows = await query('SELECT ${allColumns} FROM \`${model.dbTable}\` WHERE \`${pk}\` = ?', [id])
  return rows[0] || null
}

export async function get${model.name}ByField(field: string, value: any) {
  const rows = await query(\`SELECT ${allColumns} FROM \\\`${model.dbTable}\\\` WHERE \\\`\${safeColumn(field)}\\\` = ? ORDER BY \\\`${pk}\\\` DESC\`, [value])
  return rows
}

export async function create${model.name}(formData: FormData | Record<string, any>) {
  const clean = parsePayload(formData)
  const keys = Object.keys(clean)
  if (keys.length === 0) return
  const values = Object.values(clean)
  const placeholders = keys.map(() => '?').join(', ')
  const columns = keys.map(k => \`\\\`\${k}\\\`\`).join(', ')
  
  await query(\`INSERT INTO \\\`${model.dbTable}\\\` (\${columns}) VALUES (\${placeholders})\`, values)
  revalidatePath('/${model.name.toLowerCase()}')
}

export async function update${model.name}(id: string, formData: FormData | Record<string, any>) {
  const clean = parsePayload(formData)
  const keys = Object.keys(clean)
  if (keys.length === 0) {
    revalidatePath('/${model.name.toLowerCase()}')
    return
  }
  const values = Object.values(clean)
  const setString = keys.map(k => \`\\\`\${k}\\\` = ?\`).join(', ')
  
  await query(\`UPDATE \\\`${model.dbTable}\\\` SET \${setString} WHERE \\\`${pk}\\\` = ?\`, [...values, id])
  revalidatePath('/${model.name.toLowerCase()}')
}

export async function delete${model.name}(id: string) {
  try {
${childCleanups ? `${childCleanups}\n` : ''}    await query('DELETE FROM \`${model.dbTable}\` WHERE \`${pk}\` = ?', [id])
    revalidatePath('/${model.name.toLowerCase()}')
    return { success: true }
  } catch (err: any) {
    console.error('Erro ao excluir em ${model.name}:', err)
    return { success: false, error: err?.message || 'Erro ao excluir registro.' }
  }
}

/** Exclui só as linhas que casam com TODAS as colunas informadas (ex.: o vínculo usuário + grupo numa tabela de ligação, sem apagar os dos outros). */
export async function delete${model.name}Where(filters: Record<string, any>) {
  try {
    const cols = Object.keys(filters || {})
    if (cols.length === 0 || cols.some(c => !allowedColumns.has(c))) throw new Error('Filtro inválido.')
    const where = cols.map(c => '\`' + c + '\` = ?').join(' AND ')
    await query('DELETE FROM \`${model.dbTable}\` WHERE ' + where, cols.map(c => filters[c]))
    revalidatePath('/${model.name.toLowerCase()}')
    return { success: true }
  } catch (err: any) {
    console.error('Erro ao excluir em ${model.name}:', err)
    return { success: false, error: err?.message || 'Erro ao excluir registro.' }
  }
}
`
}

function generateSqlServerActions(model: ModelNode, allModels: ModelNode[] = [], secretCols: string[] = [], composition?: Set<string>) {
  const pk = model.fields.find(f => f.isPrimary)?.dbColumn || 'id'
  const allColumns = readableFields(model, secretCols).map(f => f.dbColumn).join(', ')
  const allowedColsCode = JSON.stringify(readableFields(model, secretCols).map(f => f.dbColumn))
  const childCleanups = splitCascade(cascadeDeleteStatements(model, allModels, 3, composition)).map(s => {
    const sql = cascadeSql(s, '[', ']', '@cascade_id')
    if (s.block) return `    if (((await pool.request().input('cascade_id', id).query('${sql.replace('SELECT 1', 'SELECT TOP 1 1')}')).recordset || []).length > 0) throw new Error(${JSON.stringify(inUseMessage(s.table))})`
    return `    await pool.request().input('cascade_id', id).query('${sql}').catch((e) => console.warn('Aviso ao limpar ${s.audit ? 'referências' : 'dependências'} em ${s.table}:', e?.message))`
  }).join('\n')

  return `'use server'
import { getPool } from './db'
import { revalidatePath } from 'next/cache'

${generateParsePayloadCode(model, 'postgres', secretCols)}

export async function get${model.name}List(opts?: { dateField?: string; startDate?: string; endDate?: string; limit?: number; filters?: Record<string, any> }) {
  const pool = await getPool()
  const request = pool.request()
  const conditions: string[] = []
  if (opts?.dateField && opts.startDate) {
    request.input('startDate', opts.startDate)
    conditions.push(\`[\${safeColumn(opts.dateField)}] >= @startDate\`)
  }
  if (opts?.dateField && opts.endDate) {
    request.input('endDate', opts.endDate + 'T23:59:59')
    conditions.push(\`[\${safeColumn(opts.dateField)}] <= @endDate\`)
  }
  const where = conditions.length > 0 ? \` WHERE \${conditions.join(' AND ')}\` : ''
  const lim = safeLimit(opts?.limit)
  const topClause = lim ? \`TOP (\${lim}) \` : ''
  const result = await request.query(\`SELECT \${topClause}${allColumns} FROM [${model.dbTable}]\${where} ORDER BY [${pk}] DESC\`)
  return result.recordset
}

export async function get${model.name}ById(id: string) {
  const pool = await getPool()
  const result = await pool.request().input('id', id).query('SELECT ${allColumns} FROM [${model.dbTable}] WHERE [${pk}] = @id')
  return result.recordset[0] || null
}

export async function get${model.name}ByField(field: string, value: any) {
  const pool = await getPool()
  const result = await pool.request().input('val', value).query(\`SELECT ${allColumns} FROM [${model.dbTable}] WHERE [\${safeColumn(field)}] = @val ORDER BY [${pk}] DESC\`)
  return result.recordset
}

export async function create${model.name}(formData: FormData | Record<string, any>) {
  const clean = parsePayload(formData)
  const keys = Object.keys(clean)
  if (keys.length === 0) return
  const placeholders = keys.map(k => \`@\${k}\`).join(', ')
  const columns = keys.map(k => \`[\${k}]\`).join(', ')
  
  const pool = await getPool()
  const request = pool.request()
  keys.forEach(k => { request.input(k, clean[k] as string) })
  
  await request.query(\`INSERT INTO [${model.dbTable}] (\${columns}) VALUES (\${placeholders})\`)
  revalidatePath('/${model.name.toLowerCase()}')
}

export async function update${model.name}(id: string, formData: FormData | Record<string, any>) {
  const clean = parsePayload(formData)
  const keys = Object.keys(clean)
  if (keys.length === 0) {
    revalidatePath('/${model.name.toLowerCase()}')
    return
  }
  const setString = keys.map(k => \`[\${k}] = @\${k}\`).join(', ')
  
  const pool = await getPool()
  const request = pool.request()
  request.input('pk_id', id)
  keys.forEach(k => { request.input(k, clean[k] as string) })
  
  await request.query(\`UPDATE [${model.dbTable}] SET \${setString} WHERE [${pk}] = @pk_id\`)
  revalidatePath('/${model.name.toLowerCase()}')
}

export async function delete${model.name}(id: string) {
  try {
    const pool = await getPool()
${childCleanups ? `${childCleanups}\n` : ''}    await pool.request().input('id', id).query('DELETE FROM [${model.dbTable}] WHERE [${pk}] = @id')
    revalidatePath('/${model.name.toLowerCase()}')
    return { success: true }
  } catch (err: any) {
    console.error('Erro ao excluir em ${model.name}:', err)
    return { success: false, error: err?.message || 'Erro ao excluir registro.' }
  }
}

/** Exclui só as linhas que casam com TODAS as colunas informadas (ex.: o vínculo usuário + grupo numa tabela de ligação, sem apagar os dos outros). */
export async function delete${model.name}Where(filters: Record<string, any>) {
  try {
    const cols = Object.keys(filters || {})
    if (cols.length === 0 || cols.some(c => !allowedColumns.has(c))) throw new Error('Filtro inválido.')
    const pool = await getPool()
    const req = pool.request()
    cols.forEach((c, i) => req.input('c' + i, filters[c]))
    await req.query('DELETE FROM [${model.dbTable}] WHERE ' + cols.map((c, i) => '[' + c + '] = @c' + i).join(' AND '))
    revalidatePath('/${model.name.toLowerCase()}')
    return { success: true }
  } catch (err: any) {
    console.error('Erro ao excluir em ${model.name}:', err)
    return { success: false, error: err?.message || 'Erro ao excluir registro.' }
  }
}
`
}

/** Ação de reserva para uma tabela/relação que a tela importa mas o projeto não modela: lê vazio e não grava nada. */
export function missingActionStub(actionName: string): string {
  const pascalName = toPascalCase(actionName) || 'Record'
  return `'use server'
// ARQUIVO GERADO pelo MetaBuilder — a tela cita esta tabela, mas ela não está entre as tabelas do projeto: lê vazio e não grava.

export async function get${pascalName}List(opts?: any) {
  return []
}

export async function get${pascalName}ById(id: string) {
  return null
}

export async function get${pascalName}ByField(field: string, value: any) {
  return []
}

export async function create${pascalName}(formData: any) {
  return null
}

export async function update${pascalName}(id: string, formData: any) {
  return
}

export async function delete${pascalName}(id: string) {
  return
}
`
}

/** Toda ação importada por uma tela (sob `prefix`) existe: as que faltam ganham a ação de reserva (o build não quebra). */
export function ensureImportedActions(files: Map<string, string>, prefix: string): void {
  const re = /from\s+['"]@\/app\/actions\/([^'"]+)['"]/g
  const needed = new Set<string>()
  for (const [p, src] of files) {
    if (!p.startsWith(prefix + 'app/') && !p.startsWith(prefix + 'components/')) continue
    for (const m of src.matchAll(re)) if (m[1] && m[1] !== 'db') needed.add(m[1])
  }
  for (const name of needed) {
    const p = prefix + 'app/actions/' + name + '.ts'
    if (!files.has(p)) files.set(p, missingActionStub(name))
  }
}

/**
 * Ordem padrão das listas: os registros mais recentes primeiro pela coluna de criação (criado_em, created_at...);
 * sem ela, pela chave. Chave UUID sozinha não tem ordem útil, por isso a coluna de criação vem antes.
 */
export function defaultOrderSql(model: ModelNode, q: string): string {
  const pk = model.fields.find(f => f.isPrimary)?.dbColumn || 'id'
  const names = ['criado_em', 'created_at', 'data_criacao', 'dt_criacao', 'data_cadastro', 'createdat', 'inserted_at']
  const created = model.fields.find(f => !f.dbColumn.includes('.') && names.includes(f.dbColumn.toLowerCase()))
  return created ? `${q}${created.dbColumn}${q} DESC NULLS LAST, ${q}${pk}${q} DESC` : `${q}${pk}${q} DESC`
}

/** A tabela de vínculo usuário-grupo da gestão de acesso (a única que usa a exclusão por filtro). */
function isAccessLinkModel(ast: AppAST, model: ModelNode): boolean {
  const link = ast.accessAdmin?.link
  return !!link && link.kind === 'table' && (link.model === model.name || String(link.table).split('.').pop()!.toLowerCase() === String(model.dbTable).split('.').pop()!.toLowerCase())
}

/** Tira a ação delete<Modelo>Where (e o comentário dela) do arquivo de ações. */
export function removeDeleteWhere(content: string, model: ModelNode): string {
  const sig = 'export async function delete' + model.name + 'Where('
  const at = content.indexOf(sig)
  if (at < 0) return content
  const doc = content.lastIndexOf('/** Exclui só as linhas', at)
  const start = doc >= 0 && at - doc < 300 ? doc : at
  const end = content.indexOf('\n}\n', at)
  if (end < 0) return content
  return content.slice(0, start) + content.slice(end + 3)
}

/**
 * Trava do pai nas ações de um item (itens de um pedido que aguarda aprovação com a trava ligada): o documento já conferia; a ação do item,
 * que o navegador também chama direto, passa a conferir. Volta como resultado (__bpmError), como o bloqueio de um fluxo: em produção o navegador
 * não vê a mensagem de um erro lançado.
 */
export function applyParentLock(content: string, model: ModelNode, link: { table: string; pk: string; links: { fk: string; parent: string }[] }): string {
  const M = model.name
  const plain = "(formData instanceof FormData ? Object.fromEntries(formData.entries()) : (formData || {}))"
  const refuse = "if (lockMsg) return { success: false, error: lockMsg, __bpmError: lockMsg } as any"
  const checks: Record<string, string> = {
    create: '  if (!bpmApplyingApproved()) { const lockMsg = await bpmParentLock(PARENT_LOCK, ' + plain + ', undefined); ' + refuse + ' }\n',
    // o item pode trocar de pai: confere o pai novo (o que chegou) e o atual (o do banco)
    update: '  if (!bpmApplyingApproved()) { const lockMsg = (await bpmParentLock(PARENT_LOCK, ' + plain + ', id)) || (await bpmParentLock(PARENT_LOCK, {}, id)); ' + refuse + ' }\n',
    delete: '  if (!bpmApplyingApproved()) { const lockMsg = await bpmParentLock(PARENT_LOCK, {}, id); ' + refuse + ' }\n',
  }
  let out = content
  for (const kind of ['create', 'update', 'delete']) {
    const start = out.indexOf('export async function ' + kind + M + '(')
    if (start < 0) return content // forma inesperada: não mexe
    const open = out.indexOf('{\n', start)
    if (open < 0) return content
    out = out.slice(0, open + 2) + checks[kind] + out.slice(open + 2)
  }
  const header = "import { bpmParentLock, bpmApplyingApproved } from '@/lib/bpm/runtime'\n" +
    '// o pai deste item: enquanto ele aguarda aprovação com a trava ligada, o item não é gravado nem excluído\n' +
    'const PARENT_LOCK = ' + JSON.stringify(link) + '\n'
  const m = out.match(/^(['"]use server['"]\n)/)
  return m ? m[1] + header + out.slice(m[1].length) : header + out
}
