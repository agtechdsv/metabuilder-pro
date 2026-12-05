import { describe, it, expect, vi } from 'vitest'
import { buildProjectSource } from '../projectSource'
import ts from 'typescript'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/** Gravação atômica do documento (H1, fatia 3) no app Node exportado: PostgreSQL liga; Oracle e Java seguem como antes. */
const f = (id: string, model: string, col: string, type: string, extra: Record<string, unknown> = {}) =>
  ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, ...extra })
function fakeSupabase(data: Record<string, any>) {
  return { from: (table: string) => { const rows = data[table]; const chain: any = {
    select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
    single: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
    maybeSingle: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
    then: (res: any) => res({ data: Array.isArray(rows) ? rows : rows ? [rows] : [], error: null }) }; return chain } } as any
}
const world = (dbType: string) => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: dbType },
  models: [{ id: 'mc', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', fields: [
    f('a', 'mc', 'id', 'integer', { is_primary_key: true, is_nullable: false }),
    f('b', 'mc', 'nome', 'varchar', { is_nullable: false }),
  ] }],
  ui_views: [{ id: 'v1', slug: 'clientes', name: 'Clientes', logic_type: 'pesquisa_cadastro', model_id: 'mc', layout_config: {}, ui_components: [] }],
  relations: [], project_enumerations: [], project_auth_config: { auth_type: 'none', ui_config: {} },
})
const syntaxErrors = (src: string, name: string) => (ts.transpileModule(src, { fileName: name, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext } }).diagnostics || []).map(d => String(d.messageText))
const gen = async (dbType: string, opts: Record<string, unknown> = {}) =>
  (await buildProjectSource(world(dbType), { projectId: 'p1', dbStack: dbType, dbConnectionString: 'postgresql://u:p@h:5432/d', ...opts } as any)).files

describe('gravação do documento em uma transação (app Node)', () => {
  it('PostgreSQL: liga, com transação no cliente do banco e ação que grava tudo ou nada', async () => {
    const files = await gen('postgres')
    expect(files.get('lib/document-batch.ts')).toContain('export const DOCUMENT_SAVE = true')
    const db = files.get('app/actions/db.ts')!
    expect(db).toContain('AsyncLocalStorage')
    expect(db).toContain('export async function runInTransaction')
    expect(db).toContain("'ROLLBACK'")
    const doc = files.get('app/actions/document.ts')!
    expect(doc).toContain('runInTransaction')
    expect(doc).toContain('__bpmError')
    expect(doc).toContain('"clientes"')
    expect(doc).toContain('HeldRef')
    for (const p of ['app/actions/document.ts', 'lib/document-batch.ts', 'app/actions/db.ts']) expect(syntaxErrors(files.get(p)!, p), p).toEqual([])
    for (const [p, c] of files) if (/RelationSection|DetailMasterForm/i.test(p) && p.endsWith('.tsx')) expect(syntaxErrors(c, p), p).toEqual([])
  })

  it('o formulário do mestre e as abas usam a fila quando o lote está aberto', async () => {
    const files = await gen('postgres')
    const mf = files.get('components/DetailMasterForm.tsx') ?? [...files.entries()].find(([k]) => /master-form|DetailMasterForm/i.test(k))?.[1]
    expect(mf).toBeTruthy()
    expect(mf).toContain('beginBatch(saveDocument)')
    expect(mf).toContain('endBatch(batch)')
    const rel = [...files.entries()].find(([k, v]) => /RelationSection/i.test(k) && v.includes('ownBatch'))?.[1]
    expect(rel).toBeTruthy()
    expect(rel).toContain('wrapCreate(relatedTable, createActionProp)')
  })

  it('o modal de um item grava item e subitens numa transação e troca os ids provisórios pelos reais', async () => {
    const files = await gen('postgres')
    const rel = [...files.entries()].find(([k, v]) => /RelationSection/i.test(k) && v.includes('ownBatch'))?.[1]!
    const modal = rel.slice(rel.indexOf('const handleFormSubmit'), rel.indexOf('const handleConfirmDelete'))
    expect(modal).toContain('beginBatch(saveDocument)')
    expect(modal).toContain('await ownBatch.flush()')
    expect(modal).toContain('realId(savedParentId)')
    expect(modal).toContain('endBatch(ownBatch)')
    expect(syntaxErrors(rel, 'RelationSection.tsx')).toEqual([])
  })

  it('excluir: PostgreSQL e Oracle conferem as dependências e excluem numa transação só', async () => {
    const pg = await gen('postgres')
    const pgAct = [...pg.entries()].find(([k]) => /app\/actions\/clientes/i.test(k))?.[1]!
    expect(pgAct).toContain('await runInTransaction(async () => {')
    // sem "Em cascata" a exclusão só confere quem usa o registro (sem limpeza): o import do que não se usa sai
    expect(pgAct).toMatch(/import \{ query, runInTransaction(, tolerate)? \} from '\.\/db'/)
    expect(pg.get('app/actions/db.ts')).toContain('SAVEPOINT mb_tolerate')
    expect(syntaxErrors(pgAct, 'clientes.ts')).toEqual([])
    const ora = await gen('oracle', { dbConnectionString: 'oracle://u:p@h:1521/svc' })
    const oraAct = [...ora.entries()].find(([k]) => /app\/actions\/clientes/i.test(k))?.[1]!
    expect(oraAct).toContain('await runInTransaction(async () => {')
    expect(syntaxErrors(oraAct, 'clientes.ts')).toEqual([])
  })

  it('Oracle: liga, com transação na conexão do pool e create que devolve a chave via RETURNING INTO', async () => {
    const files = await gen('oracle', { dbConnectionString: 'oracle://u:p@h:1521/svc' })
    expect(files.get('lib/document-batch.ts')).toContain('export const DOCUMENT_SAVE = true')
    const db = files.get('app/actions/db.ts')!
    expect(db).toContain('AsyncLocalStorage')
    expect(db).toContain('export async function runInTransaction')
    expect(db).toContain('connection.rollback()')
    expect(db).toContain('autoCommit: !inTx')
    expect(db).toContain('BIND_OUT')
    const doc = files.get('app/actions/document.ts')!
    expect(doc).toContain('runInTransaction')
    expect(doc).not.toContain('não disponível')
    const act = [...files.entries()].find(([k]) => /app\/actions\/clientes/i.test(k))?.[1] ?? ''
    expect(act).toContain('RETURNING "id" INTO :__rid')
    for (const p of ['app/actions/document.ts', 'lib/document-batch.ts', 'app/actions/db.ts']) expect(syntaxErrors(files.get(p)!, p), p).toEqual([])
    if (act) expect(syntaxErrors(act, 'clientes.ts')).toEqual([])
  })
})

// ── app Java: endpoint transacional no backend + ponte no frontend; compila com o Maven offline (pula onde não houver) ──
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const genJava = async (dbType = 'postgres') =>
  (await buildProjectSource(world(dbType), { projectId: 'p1', backendStack: 'java-spring', javaGroupId: 'com.vendas', dbStack: dbType, dbConnectionString: 'postgresql://u:p@h:5432/d', jwtEnabled: false, generateServiceTests: false, generateControllerTests: false } as any)).files

describe('gravação do documento em uma transação (app Java)', () => {
  it('backend: POST /api/documents usa os controladores das tabelas dentro de uma transação', async () => {
    const files = await genJava()
    const c = files.get('backend/src/main/java/com/vendas/controllers/DocumentController.java')!
    expect(c).toContain('@RequestMapping("/api/documents")')
    expect(c).toContain('TransactionTemplate')
    expect(c).toContain('clientesCtl.create(e)')
    expect(c).toContain('clientesCtl.update(key, data)')
    expect(c).toContain('code == 202')
  })

  it('retido: o backend conta o que foi gravado e o modal recarrega a lista quando só parte ficou retida', async () => {
    const files = await genJava()
    const c = files.get('backend/src/main/java/com/vendas/controllers/DocumentController.java')!
    expect(c).toContain('saved++;')
    expect(c).toContain('out.put("saved", saved)')
    expect(files.get('frontend/app/actions/document.ts')).toContain('saved: Number(res.saved ?? 0)')
    expect(files.get('frontend/lib/document-batch.ts')).toContain('saved: res.saved')
    expect(JSON.stringify([...files.entries()].filter(([k]) => k.startsWith('frontend/') && k.endsWith('.tsx')).map(([, v]) => v))).toContain('flushed.saved')
    const node = await gen('postgres')
    expect(node.get('app/actions/document.ts')).toContain('saved: savedCount')
  })

  it('frontend: liga a fila e a ponte chama o endpoint, convertendo números como a ação da tabela', async () => {
    const files = await genJava('oracle')
    expect(files.get('frontend/lib/document-batch.ts')).toContain('export const DOCUMENT_SAVE = true')
    const a = files.get('frontend/app/actions/document.ts')!
    expect(a).toContain("apiPost('/api/documents'")
    expect(a).toContain('"clientes"')
    expect(syntaxErrors(a, 'document.ts')).toEqual([])
  })
})

const exe = process.platform === 'win32' ? '.exe' : ''
const jdk = [process.env.JAVA_HOME, join(homedir(), '.metabuilder', 'jdk21')].filter(Boolean).find(p => existsSync(join(p as string, 'bin', 'javac' + exe))) as string | undefined
function findMvn(): string | null {
  const root = join(homedir(), '.m2', 'wrapper', 'dists', 'apache-maven-3.9.16')
  if (!existsSync(root)) return null
  for (const d of readdirSync(root)) {
    const bin = join(root, d, 'bin', process.platform === 'win32' ? 'mvn.cmd' : 'mvn')
    if (existsSync(bin)) return bin
  }
  return null
}
const mvn = findMvn()
describe.skipIf(!jdk || !mvn)('backend Java com o endpoint do documento: compila (Maven offline, JDK real)', () => {
  it('compila', async () => {
    const files = await genJava()
    const dir = mkdtempSync(join(tmpdir(), 'mb-java-doc-'))
    try {
      for (const [p, c] of files) {
        if (!p.startsWith('backend/')) continue
        const target = join(dir, p.slice('backend/'.length))
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, c, 'utf8')
      }
      const run = spawnSync(mvn!, ['-o', '-q', 'compile'], { cwd: dir, encoding: 'utf8', env: { ...process.env, JAVA_HOME: jdk }, shell: process.platform === 'win32' })
      const out = (run.stdout || '') + (run.stderr || '')
      expect(out.split(/\r?\n/).filter(l => /ERROR|FAIL/.test(l)).join('\n'), 'saída do Maven').toBe('')
      expect(run.status).toBe(0)
      expect(existsSync(join(dir, 'target/classes/com/vendas/controllers/DocumentController.class'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 600000)
})
