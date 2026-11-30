import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Automação em Oracle (onda 1 do plano de evolução): o Agente CLI liga o motor também em Oracle, devolve a linha completa em
 * UPDATE/DELETE, e as tabelas mb_help_feedback e mb_logs passam a existir nos dois bancos. Sem Oracle real aqui: estes testes
 * conferem o SQL e o fluxo com bancos de mentira. A validação final é o roteiro no Oracle do dono.
 */
const req = createRequire(import.meta.url)
const adapter = req('../../../../cli/dbAdapter.js') as any
const hf = req('../../../../cli/helpFeedback.js') as any
const { cliDbLogger } = req('../../../../cli/cliDbLogger.js') as any
const { BpmCore } = req('../../../../cli/bpmCore.js') as any
const { resolveSystemRecipientEmails } = req('../../../../cli/recipients.js') as any

/** Banco de mentira no formato do adaptador. `handler` devolve as linhas (ou lança) para cada SQL. */
function fakeOracle(handler: (sql: string, params: any[]) => any[] | undefined = () => []) {
  const calls: { sql: string; params: any[] }[] = []
  return {
    dialect: 'oracle',
    calls,
    async query(sql: string, params: any[] = []) {
      calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params })
      return { rows: handler(sql, params) || [], rowCount: 1 }
    },
  }
}
const oraErr = (num: number, msg = '') => Object.assign(new Error(`ORA-${String(num).padStart(5, '0')}: ${msg}`), { errorNum: num })

describe('dbAdapter', () => {
  it('Oracle: devolve as chaves em minúsculas, confirma sozinho e pede objetos', async () => {
    const seen: any[] = []
    const conn = { execute: async (sql: string, params: any[], opts: any) => { seen.push({ sql, params, opts }); return { rows: [{ ID: 1, NOME_X: 'a' }], rowsAffected: 1 } } }
    const db = adapter.oracleAdapter(conn, { OUT_FORMAT_OBJECT: 4002 })
    const r = await db.query('SELECT * FROM T WHERE ID = :1', [1])
    expect(db.dialect).toBe('oracle')
    expect(r.rows).toEqual([{ id: 1, nome_x: 'a' }])
    expect(seen[0].opts).toEqual({ autoCommit: true, outFormat: 4002 })
    expect(adapter.oracleAdapter(conn, { OUT_FORMAT_OBJECT: 4002 })).toBe(db) // mesmo adaptador por conexão
  })

  it('PostgreSQL: repassa ao pool e mantém um adaptador por pool', async () => {
    const pool = { query: async (_s: string, _p: any[]) => ({ rows: [{ a: 1 }], rowCount: 1 }) }
    const db = adapter.pgAdapter(pool)
    expect(db.dialect).toBe('postgres')
    expect((await db.query('SELECT 1')).rows).toEqual([{ a: 1 }])
    expect(adapter.pgAdapter(pool)).toBe(db)
    expect(adapter.pgAdapter(db)).toBe(db) // já é adaptador
    expect(adapter.pgAdapter(null)).toBeNull()
  })

  it('reconhece "tabela não existe", "coluna não existe" e "já existe" nos dois bancos', () => {
    expect(adapter.isMissingTable({ code: '42P01' })).toBe(true)
    expect(adapter.isMissingTable(oraErr(942))).toBe(true)
    expect(adapter.isMissingTable(new Error('outro'))).toBe(false)
    expect(adapter.isMissingColumn({ code: '42703' })).toBe(true)
    expect(adapter.isMissingColumn(oraErr(904))).toBe(true)
    expect(adapter.isAlreadyExists(oraErr(955))).toBe(true)
    expect(adapter.isAlreadyExists(oraErr(1408))).toBe(true)
    expect(adapter.isAlreadyExists(oraErr(942))).toBe(false)
  })

  it('readRowById: Oracle usa tabela e coluna em MAIÚSCULAS e :1; PostgreSQL usa $1; erro vira null', async () => {
    const ora = fakeOracle(() => [{ id: 7, status: 'x' }])
    expect(await adapter.readRowById(ora, 'pedidos', 'id', 7)).toEqual({ id: 7, status: 'x' })
    expect(ora.calls[0]).toEqual({ sql: 'SELECT * FROM "PEDIDOS" WHERE "ID" = :1', params: [7] })

    const pgCalls: string[] = []
    const pg = { dialect: 'postgres', query: async (sql: string) => { pgCalls.push(sql); return { rows: [{ id: 1 }] } } }
    await adapter.readRowById(pg, 'pedidos', 'id', 1)
    expect(pgCalls[0]).toBe('SELECT * FROM "pedidos" WHERE "id" = $1')

    const broken = { dialect: 'oracle', query: async () => { throw oraErr(942) } }
    expect(await adapter.readRowById(broken, 'pedidos', 'id', 1)).toBeNull()
    expect(await adapter.readRowById(ora, 'pedidos', 'id', undefined)).toBeNull()
    // nome com caracteres estranhos é limpo (nada de injeção por tabela ou coluna)
    await adapter.readRowById(ora, 'ped"idos;--', 'i"d', 1)
    expect(ora.calls[1].sql).toBe('SELECT * FROM "PEDIDOS" WHERE "ID" = :1')
  })
})

describe('feedback da Ajuda em Oracle', () => {
  const vote = { vote: 'down', screen: 's1', field: 'f1', zone: 'grid', comment: 'não entendi', userRef: 'u1', language: 'pt' }

  it('sem a tabela: cria (tabela e índice), grava com :n e a coluna comment_text', async () => {
    let created = false
    const db = fakeOracle((sql) => {
      if (/^SELECT 1 FROM mb_help_feedback WHERE 1 = 0/.test(sql.trim())) { if (!created) throw oraErr(942); return [] }
      if (/^CREATE TABLE/.test(sql.trim())) created = true
      return []
    })
    const r = await hf.saveHelpFeedback(db, vote)
    expect(r).toEqual({ ok: true })
    expect(db.calls.some(c => /^CREATE TABLE mb_help_feedback/.test(c.sql))).toBe(true)
    expect(db.calls.some(c => /^CREATE INDEX idx_mb_help_fb_target/.test(c.sql))).toBe(true)
    const ins = db.calls.find(c => /^INSERT INTO mb_help_feedback/.test(c.sql))!
    expect(ins.sql).toContain('comment_text')
    expect(ins.sql).toContain(':7')
    expect(ins.sql).not.toContain('$1')
    expect(ins.params).toEqual(['s1', 'f1', 'grid', -1, 'não entendi', 'u1', 'pt'])
  })

  it('tabela criada pelo DBA: grava sem tentar criar nada (mesmo que o CREATE fosse recusado)', async () => {
    const db = fakeOracle((sql) => (/^(CREATE|ALTER)/.test(sql.trim()) ? (() => { throw oraErr(1031) })() : []))
    expect((await hf.saveHelpFeedback(db, vote)).ok).toBe(true)
    expect(db.calls.some(c => /^CREATE/.test(c.sql))).toBe(false)
  })

  it('ORA-00955 ao criar (outra instância criou ao mesmo tempo) é inofensivo', async () => {
    let first = true
    const db = fakeOracle((sql) => {
      if (/WHERE 1 = 0/.test(sql)) throw oraErr(942)
      if (/^CREATE TABLE/.test(sql.trim()) && first) { first = false; throw oraErr(955) }
      return []
    })
    expect((await hf.saveHelpFeedback(db, vote)).ok).toBe(true)
  })

  it('sem tabela e sem permissão: NO_TABLE com o script ORACLE para o DBA', async () => {
    const db = fakeOracle((sql) => { if (/WHERE 1 = 0/.test(sql)) throw oraErr(942); if (/^CREATE/.test(sql.trim())) throw oraErr(1031, 'insufficient privileges'); return [] })
    const r = await hf.saveHelpFeedback(db, vote)
    expect(r).toMatchObject({ ok: false, code: 'NO_TABLE' })
    expect(r.script).toBe(hf.CREATE_TABLE_SQL_ORACLE)
    expect(r.script).toMatch(/GENERATED BY DEFAULT AS IDENTITY/)
  })

  it('leitura: resumo sem DISTINCT ON (ROW_NUMBER) e comentários; tabela inexistente devolve vazio', async () => {
    const db = fakeOracle((sql) => (/ROW_NUMBER/.test(sql) ? [{ screen_id: 's1', field_id: 'f1', zone: 'grid', up: 1, down: 2 }] : [{ comment: 'x' }]))
    const out = await hf.readHelpFeedback(db)
    expect(out.summary).toHaveLength(1)
    expect(out.comments).toEqual([{ comment: 'x' }])
    expect(db.calls[0].sql).toContain('ROW_NUMBER() OVER (PARTITION BY')
    expect(db.calls[0].sql).not.toContain('DISTINCT ON')
    expect(db.calls[0].sql).toContain('FETCH FIRST 400 ROWS ONLY')
    expect(db.calls[1].sql).toContain('comment_text AS "COMMENT"')

    const missing = fakeOracle(() => { throw oraErr(942) })
    expect(await hf.readHelpFeedback(missing)).toEqual({ summary: [], comments: [] })
  })

  it('PostgreSQL continua igual (pool antigo ou adaptador)', async () => {
    const log: string[] = []
    const pool = { query: async (sql: string) => { log.push(sql.trim().split('\n')[0]); return { rows: /information_schema/.test(sql) ? [{ x: 1 }] : [], rowCount: 1 } } }
    expect((await hf.saveHelpFeedback(pool, { vote: 'up', screen: 's', zone: 'form' })).ok).toBe(true)
    expect(log.some(l => /^INSERT INTO mb_help_feedback \(screen_id, field_id, zone, vote, comment, user_ref, language\)/.test(l))).toBe(true)
  })
})

describe('log de banco (mb_logs) em Oracle', () => {
  const cfg = { enabled: true, types: ['SQL_WRITE', 'SQL_ERROR'], retention_days: 7 }

  it('sem a tabela: cria tabela e índices; limpa com INTERVAL de Oracle; grava com :n e TO_TIMESTAMP_TZ', async () => {
    let created = false
    const db = fakeOracle((sql) => {
      if (/^SELECT 1 FROM mb_logs WHERE 1 = 0/.test(sql.trim())) { if (!created) throw oraErr(942); return [] }
      if (/^CREATE TABLE mb_logs/.test(sql.trim())) created = true
      return []
    })
    await cliDbLogger.init(db, 'crm', cfg)
    expect(cliDbLogger._ready).toBe(true)
    expect(db.calls.some(c => /^CREATE TABLE mb_logs/.test(c.sql) && /GENERATED BY DEFAULT AS IDENTITY/.test(c.sql))).toBe(true)
    expect(db.calls.filter(c => /^CREATE INDEX idx_mb_logs_/.test(c.sql))).toHaveLength(3)
    expect(db.calls.some(c => c.sql === "DELETE FROM mb_logs WHERE created_at < SYSTIMESTAMP - INTERVAL '7' DAY")).toBe(true)
    await new Promise(r => setTimeout(r, 5)) // o registro da sessão é "dispare e esqueça"
    const ins = db.calls.find(c => /^INSERT INTO mb_logs/.test(c.sql))!
    expect(ins.sql).toContain('TO_TIMESTAMP_TZ(:11')
    expect(ins.sql).not.toContain('$1')
    expect(ins.params).toHaveLength(11)
  })

  it('texto longo é cortado antes de ir ao Oracle (VARCHAR2/bind)', async () => {
    const db = fakeOracle()
    await cliDbLogger.init(db, 'crm', cfg)
    db.calls.length = 0
    cliDbLogger.logError('PEDIDOS', 'x'.repeat(50_000), 'm'.repeat(9_000), 12)
    await new Promise(r => setTimeout(r, 5))
    const ins = db.calls.find(c => /^INSERT INTO mb_logs/.test(c.sql))!
    expect(ins.params[5].length).toBe(4000) // message
    expect(ins.params[6].length).toBe(32000) // sql_text
  })

  it('leitura: paginação OFFSET/FETCH, parâmetros na ordem e busca sem ILIKE', async () => {
    const db = fakeOracle((sql) => (/COUNT\(\*\)/.test(sql) ? [{ total: 3 }] : [{ id: 1 }]))
    await cliDbLogger.init(db, 'crm', cfg)
    db.calls.length = 0
    const out = await cliDbLogger.readLogs({ type: 'SQL_ERROR', search: 'pedidos', limit: 20, offset: 40 })
    expect(out).toEqual({ rows: [{ id: 1 }], total: 3 })
    const data = db.calls.find(c => /OFFSET/.test(c.sql))!
    expect(data.sql).toContain('type = :1')
    expect(data.sql).toContain('UPPER(message) LIKE UPPER(:2)')
    expect(data.sql).toContain('OFFSET :5 ROWS FETCH NEXT :6 ROWS ONLY')
    expect(data.sql).not.toMatch(/ILIKE|LIMIT/)
    expect(data.params).toEqual(['SQL_ERROR', '%pedidos%', '%pedidos%', '%pedidos%', 40, 20])
  })
})

describe('núcleo do motor em Oracle', () => {
  it('coluna id: PostgreSQL entre aspas; Oracle sem aspas (o Oracle guarda em MAIÚSCULAS)', () => {
    expect(BpmCore.prototype.idCol.call({ dbType: 'oracle' })).toBe('id')
    expect(BpmCore.prototype.idCol.call({ dbType: 'postgres' })).toBe('"id"')
  })

  it('destinatários por perfil no Oracle: id sem aspas, :n e linhas com ID em maiúsculas', async () => {
    const calls: string[] = []
    const query = async (sql: string, params: any[]) => {
      calls.push(sql)
      if (/FROM "perfis" WHERE/.test(sql)) return [{ ID: 'p1' }]
      if (/^SELECT id FROM "usuarios"/.test(sql)) return [{ ID: 'u1' }, { ID: 'u2' }]
      if (/FROM "usuarios" WHERE id IN/.test(sql)) return params.map((id: string) => ({ email: id + '@x.com' }))
      return []
    }
    const config = { auth: { db_table_name: 'usuarios', db_email_column: 'email', sync_legacy_groups: true, groups_table: 'perfis', groups_name_column: 'nome', user_groups_type: '1_to_n', user_role_column: 'perfil_id' }, roles: [], userRoles: [] }
    const out = await resolveSystemRecipientEmails({ data: { emailGroupsUsers: { Gerente: 'all' } }, config, query, dialect: 'oracle' })
    expect(out).toBe('u1@x.com,u2@x.com')
    expect(calls.some(c => /WHERE id IN \(:1,:2\)/.test(c))).toBe(true)
    expect(calls.some(c => /\$\d/.test(c))).toBe(false)
  })
})

describe('Agente CLI (index.js): o motor e as tabelas próprias valem nos dois bancos', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../../../cli/index.js'), 'utf8')

  it('o motor de automação é criado também para Oracle (antes só PostgreSQL)', () => {
    expect(src).toMatch(/if \(dbAdapter && \(dbType === 'postgres' \|\| dbType === 'oracle'\)\) \{\s*const baseApiUrl/)
    expect(src).not.toMatch(/exigem PostgreSQL/)
  })

  it('feedback da Ajuda e log de banco usam o adaptador (sem recusar Oracle)', () => {
    expect(src).not.toMatch(/só é gravado em PostgreSQL|só existe em PostgreSQL/)
    expect(src).toMatch(/saveHelpFeedback\(dbAdapter,/)
    expect(src).toMatch(/readHelpFeedback\(dbAdapter\)/)
    expect(src).not.toMatch(/cliDbLogger\.init\(pgClient/)
  })

  it('UPDATE e DELETE em Oracle entregam a linha completa ao fluxo (não há RETURNING *)', () => {
    expect(src).toMatch(/oraUpdatedRow = bpmEngine \? await readRowById\(dbAdapter, safeTable, safeIdCol, idValue\)/)
    expect(src).toMatch(/if \(preDeleteRow\) deletedRowData = preDeleteRow;/)
    // nenhuma releitura ficou presa só ao PostgreSQL
    expect(src).not.toMatch(/dbType === 'postgres' && (result\.rows\[0\]\.id|pkValue)/)
  })
})

describe('script do cliente: bloco Oracle do feedback e do log', () => {
  const script = fs.readFileSync(path.resolve(__dirname, '../../../../scripts/cliente-tabelas-metabuilder.sql'), 'utf8')
  const oraPart = script.split('-- #  ORACLE')[1].split('-- #  APP EXPORTADO')[0]
  const norm = (s: string) => s.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').replace(/\s*;\s*/g, ';').trim().toLowerCase()

  it('traz o MESMO DDL Oracle que o Agente usa (feedback e log)', () => {
    for (const stmt of hf.CREATE_TABLE_SQL_ORACLE.split(/;\s*\n/).map((s: string) => s.replace(/;\s*$/, '').trim()).filter(Boolean)) {
      expect(norm(oraPart)).toContain(norm(stmt) + ';')
    }
    const loggerSrc = fs.readFileSync(path.resolve(__dirname, '../../../../cli/cliDbLogger.js'), 'utf8')
    const block = /const ORACLE_CREATE_TABLE_STATEMENTS = \[([\s\S]*?)\n\];/.exec(loggerSrc)![1]
    const stmts = [...block.matchAll(/`([\s\S]*?)`|'([^']+)'/g)].map(m => (m[1] || m[2]).trim())
    expect(stmts.length).toBe(4)
    for (const stmt of stmts) expect(norm(oraPart)).toContain(norm(stmt) + ';')
  })

  it('dá permissão ao usuário do Agente nas duas tabelas (log com DELETE por causa da retenção)', () => {
    expect(oraPart).toMatch(/GRANT SELECT, INSERT\s+ON mb_help_feedback\s+TO MB_AGENT/)
    expect(oraPart).toMatch(/GRANT SELECT, INSERT, DELETE ON mb_logs\s+TO MB_AGENT/)
  })

  it('nomes de índice do Oracle têm até 30 caracteres', () => {
    for (const m of oraPart.matchAll(/CREATE INDEX (\w+)/g)) expect(m[1].length).toBeLessThanOrEqual(30)
  })
})

describe('Oracle: nomes de tabela e campo em MAIÚSCULAS no fluxo, linha do evento em outra caixa (caso real do roteiro, 30/11/2026)', () => {
  /** O fluxo do Studio num projeto Oracle: tabela PEDIDOS, filtro ID == {{PEDIDOS.FUNCIONARIO_ID}}, e-mail do campo EMAIL de FUNCIONARIOS. */
  async function runOracle(eventRow: Record<string, any>) {
    const queries: { sql: string; params: any[] }[] = []
    const mails: any[] = []
    const core = new BpmCore({
      db: {
        dialect: 'oracle',
        async query(sql: string, params: any[]) {
          queries.push({ sql, params })
          if (/FROM "FUNCIONARIOS" WHERE "ID" = :1/.test(sql)) return params[0] === 'f1' ? [{ ID: 'f1', EMAIL: 'agtech@x.com' }] : []
          return []
        },
      },
      models: { tableOf: async (id: string) => ({ m_ped: 'PEDIDOS', m_fun: 'FUNCIONARIOS' } as any)[id] || null, isKnownTable: async (n: string) => ['PEDIDOS', 'FUNCIONARIOS'].includes(n) },
      http: { async request() { return { status: 200 } } },
      mail: { async send(m: any) { mails.push(m) } },
      runs: { async report() {} },
      verbose: false,
    })
    core.setWorkflows([{
      id: 'f1', name: 'Pedido - Criação',
      flow_data: {
        nodes: [
          { id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'm_ped' } },
          { id: 'a', type: 'action', data: {
            actionType: 'email', emailRecipientType: 'table', actionModelId: 'm_fun', actionEmailField: 'EMAIL',
            actionFilters: [{ field: 'ID', operator: '==', value: '{{PEDIDOS.FUNCIONARIO_ID}}' }],
            actionSubject: 'Pedido {{PEDIDOS.ID}}', actionBody: 'Olá', emailTemplate: 'modern',
          } },
        ],
        edges: [{ source: 't', target: 'a' }],
      },
    } as any])
    await core.processEvent('PEDIDOS', 'INSERT', eventRow, null)
    return { queries, mails }
  }

  it('linha com chaves em minúsculas (como o Agente entrega): o filtro acha o funcionário e o e-mail sai', async () => {
    const { queries, mails } = await runOracle({ id: 'p1', funcionario_id: 'f1' })
    expect(queries[0]).toEqual({ sql: 'SELECT * FROM "FUNCIONARIOS" WHERE "ID" = :1', params: ['f1'] })
    expect(mails).toHaveLength(1)
    expect(mails[0].to).toBe('agtech@x.com')
    expect(mails[0].subject).toBe('Pedido p1')
  })

  it('linha com chaves em MAIÚSCULAS (como o Oracle devolve): o mesmo resultado', async () => {
    const { queries, mails } = await runOracle({ ID: 'p1', FUNCIONARIO_ID: 'f1' })
    expect(queries[0].params).toEqual(['f1'])
    expect(mails.map(m => m.to)).toEqual(['agtech@x.com'])
  })

  it('o parâmetro nunca vai ao banco como o texto {{...}} sem substituir', async () => {
    const { queries } = await runOracle({ id: 'p1', funcionario_id: 'f1' })
    expect(JSON.stringify(queries.map(q => q.params))).not.toContain('{{')
  })
})

describe('Studio de automações em Oracle e para usuário final (roteiro, 30/11/2026)', () => {
  const read = (p: string) => fs.readFileSync(path.resolve(__dirname, '../../../../', p), 'utf8')

  it('membros do grupo: o SQL do Studio usa TO_CHAR no Oracle (CAST AS text dava ORA-00902) e CAST no PostgreSQL', () => {
    const src = read('src/components/studio/bpm/hooks/useBpmEmailActions.ts')
    expect(src).toContain("project?.db_type === 'oracle' ? `TO_CHAR(${col})` : `CAST(${col} AS text)`")
    // nenhum CAST fixo sobrou na montagem do SQL dos usuários do grupo
    expect(src).not.toMatch(/sql = `[^`]*CAST\(/)
  })

  it('a página das automações entrega enums, relações, perfis e o dialeto pelo servidor (o navegador do usuário final não os enxerga)', () => {
    const page = read('src/app/[workspace_slug]/[project_slug]/automations/page.tsx')
    expect(page).toMatch(/project_enumerations/)
    expect(page).toMatch(/initialEnums=\{enumsRes\.data \|\| \[\]\}/)
    expect(page).toMatch(/initialRoles=\{rolesRes\.data \|\| \[\]\}/)
    expect(page).toMatch(/\(project as any\)\.db_type = projectDbType/)
  })

  it('a leitura do navegador não apaga o que o servidor entregou (lista vazia é ignorada)', () => {
    const hook = read('src/components/studio/bpm/hooks/useBpmMetadata.ts')
    expect(hook).toMatch(/if \(data && data\.length > 0\) setEnums\(data\)/)
    expect(hook).toMatch(/useState<any\[\]>\(initialEnums\)/)
  })
})
