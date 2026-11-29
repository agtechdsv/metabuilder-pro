/**
 * MetaBuilderPRO - Adaptador de banco do Agente CLI (PostgreSQL e Oracle com a MESMA interface).
 *
 * Os módulos que gravam tabelas próprias do MetaBuilder no banco do cliente (mb_help_feedback, mb_logs) e o index.js
 * (releitura de registros para o motor de automação) falam com `db.query(sql, params)` e recebem `{ rows }`.
 *  - PostgreSQL: parâmetros `$1`, linhas como o driver devolve.
 *  - Oracle: parâmetros `:1`, linhas com as chaves em MINÚSCULAS (o Oracle devolve MAIÚSCULAS), confirmação automática.
 * O SQL de cada dialeto continua escrito por quem chama (`db.dialect` diz qual é).
 */
'use strict';

const adapters = new WeakMap();

function lowerKeys(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const k of Object.keys(row)) out[k.toLowerCase()] = row[k];
  return out;
}

/** Adaptador de um Pool/Client do `pg`. O mesmo pool devolve sempre o mesmo adaptador (estado por conexão). */
function pgAdapter(pool) {
  if (!pool) return null;
  if (pool.dialect) return pool; // já é um adaptador
  let a = adapters.get(pool);
  if (!a) {
    a = {
      dialect: 'postgres',
      async query(sql, params = []) {
        const r = await pool.query(sql, params);
        return { rows: r.rows || [], rowCount: r.rowCount };
      },
    };
    adapters.set(pool, a);
  }
  return a;
}

/** Adaptador de uma conexão do `oracledb`. `oracledb` vem de fora para o módulo poder ser testado sem o driver. */
function oracleAdapter(connection, oracledb) {
  if (!connection) return null;
  if (connection.dialect) return connection;
  let a = adapters.get(connection);
  if (!a) {
    a = {
      dialect: 'oracle',
      async query(sql, params = []) {
        const r = await connection.execute(sql, params, { autoCommit: true, outFormat: oracledb.OUT_FORMAT_OBJECT });
        const rows = (r.rows || []).map(lowerKeys);
        return { rows, rowCount: typeof r.rowsAffected === 'number' ? r.rowsAffected : rows.length };
      },
    };
    adapters.set(connection, a);
  }
  return a;
}

/** O adaptador certo para o banco do projeto (ou null se ainda não há conexão). */
function makeAdapter({ dbType, pgClient, oracleConnection, oracledb }) {
  return dbType === 'oracle' ? oracleAdapter(oracleConnection, oracledb) : pgAdapter(pgClient);
}

/** Erro "tabela não existe" nos dois bancos (PostgreSQL 42P01, Oracle ORA-00942). */
function isMissingTable(err) {
  if (!err) return false;
  return err.code === '42P01' || err.errorNum === 942 || /ORA-00942/.test(String(err.message || ''));
}

/** Erro "coluna não existe" nos dois bancos (PostgreSQL 42703, Oracle ORA-00904). */
function isMissingColumn(err) {
  if (!err) return false;
  return err.code === '42703' || err.errorNum === 904 || /ORA-00904/.test(String(err.message || ''));
}

/** Erro "objeto já existe" do Oracle (ORA-00955 tabela/índice, ORA-01408 índice já indexa a coluna): inofensivo ao criar. */
function isAlreadyExists(err) {
  if (!err) return false;
  return err.errorNum === 955 || err.errorNum === 1408 || /ORA-00955|ORA-01408/.test(String(err.message || ''));
}

const IDENT = /[^a-zA-Z0-9_]/g;

/**
 * Lê UM registro pelo identificador, nos dois bancos. Oracle: tabela e coluna em MAIÚSCULAS (nomes sem aspas são guardados assim)
 * e chaves devolvidas em minúsculas. Devolve null se não achar ou se a releitura falhar (quem chama segue com o que já tem).
 */
async function readRowById(db, table, idCol, id) {
  if (!db || id === undefined || id === null) return null;
  const t = String(table || '').replace(IDENT, '');
  const c = String(idCol || 'id').replace(IDENT, '');
  if (!t || !c) return null;
  try {
    if (db.dialect === 'oracle') {
      const r = await db.query(`SELECT * FROM "${t.toUpperCase()}" WHERE "${c.toUpperCase()}" = :1`, [id]);
      return r.rows[0] || null;
    }
    const r = await db.query(`SELECT * FROM "${t}" WHERE "${c}" = $1`, [id]);
    return r.rows[0] || null;
  } catch (e) {
    return null;
  }
}

module.exports = { pgAdapter, oracleAdapter, makeAdapter, lowerKeys, isMissingTable, isMissingColumn, isAlreadyExists, readRowById };
