/**
 * MetaBuilderPRO - Gravação de DOCUMENTO em uma transação (comando `save_document` do Agente).
 *
 * Um documento é um registro mestre com seus detalhes e subdetalhes (ex.: pedido + itens). Antes, o app gravava o mestre e depois cada
 * detalhe em comandos separados, cada um confirmado sozinho: se um item falhava, o pedido já estava no banco. Aqui o app manda TODAS as
 * operações de uma vez e o Agente as executa em UMA transação (PostgreSQL ou Oracle): ou grava tudo, ou não grava nada.
 *
 * Operação (`ops[i]`), na ordem em que devem rodar:
 *   { ref, action: 'insert' | 'update' | 'delete', table, data, idColumn, idValue, pk, fk }
 *   - ref: nome curto e único da operação (ex.: "m0", "d1");
 *   - data: coluna -> valor (insert e update);
 *   - idColumn/idValue: o registro (update e delete);
 *   - pk: nome da chave primária (insert); o valor gerado pelo banco serve de FK para os filhos;
 *   - fk: { column, parentRef } — em um insert filho, a coluna que recebe a chave GERADA da operação `parentRef` (que vem antes).
 *
 * Segurança: para usuário final, CADA operação passa por `enforceWrite` (permissão da tabela, regra por linha, auditoria) dentro da
 * mesma transação, e a primeira recusa desfaz tudo.
 */
'use strict';

const { friendlyDbError, classifyDbError } = require('./dbErrorMessage');

const MAX_OPS = 500;
const IDENT = /^[A-Za-z0-9_]{1,128}$/;
const REF = /^[A-Za-z0-9_]{1,40}$/;
const TS_LIKE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}.*)?Z?$/;

class DocumentError extends Error {
  constructor(message) { super(message); this.name = 'DocumentError'; }
}

/** Valor de uma chave sem depender do caso (o Oracle devolve MAIÚSCULAS). */
function readKey(row, name) {
  if (!row || !name) return undefined;
  if (Object.prototype.hasOwnProperty.call(row, name)) return row[name];
  const wanted = String(name).toLowerCase();
  const key = Object.keys(row).find((k) => k.toLowerCase() === wanted);
  return key === undefined ? undefined : row[key];
}

/** Confere o pedido. Devolve { ok:true, ops } (limpas) ou { ok:false, error }. Nada aqui toca o banco. */
function validateOps(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, error: 'Documento sem operações.' };
  if (raw.length > MAX_OPS) return { ok: false, error: `Documento grande demais (máximo ${MAX_OPS} operações).` };
  const seen = new Map();
  const ops = [];
  for (let i = 0; i < raw.length; i++) {
    const o = raw[i];
    const at = `Operação ${i + 1}`;
    if (!o || typeof o !== 'object') return { ok: false, error: `${at}: inválida.` };
    if (typeof o.ref !== 'string' || !REF.test(o.ref) || seen.has(o.ref)) return { ok: false, error: `${at}: identificador (ref) inválido ou repetido.` };
    if (!['insert', 'update', 'delete'].includes(o.action)) return { ok: false, error: `${at}: ação inválida.` };
    if (typeof o.table !== 'string' || !IDENT.test(o.table)) return { ok: false, error: `${at}: tabela inválida.` };
    const op = { ref: o.ref, action: o.action, table: o.table };

    if (o.action !== 'delete') {
      if (!o.data || typeof o.data !== 'object' || Array.isArray(o.data)) return { ok: false, error: `${at}: dados inválidos.` };
      const data = {};
      for (const [k, v] of Object.entries(o.data)) {
        if (!IDENT.test(k)) return { ok: false, error: `${at}: nome de coluna inválido.` };
        if (v !== null && typeof v === 'object') continue; // objetos aninhados nunca vão ao SQL (como no insert simples)
        data[k] = v;
      }
      op.data = data;
    }
    if (o.action === 'update' || o.action === 'delete') {
      if (typeof o.idColumn !== 'string' || !IDENT.test(o.idColumn)) return { ok: false, error: `${at}: coluna do identificador inválida.` };
      if (o.idValue === undefined || o.idValue === null || o.idValue === '' || typeof o.idValue === 'object') return { ok: false, error: `${at}: identificador do registro ausente.` };
      op.idColumn = o.idColumn;
      op.idValue = o.idValue;
    }
    if (o.action === 'insert') {
      op.pk = typeof o.pk === 'string' && IDENT.test(o.pk) ? o.pk : 'id';
      if (o.fk !== undefined && o.fk !== null) {
        if (typeof o.fk !== 'object' || typeof o.fk.column !== 'string' || !IDENT.test(o.fk.column) || typeof o.fk.parentRef !== 'string') return { ok: false, error: `${at}: vínculo (fk) inválido.` };
        const parent = seen.get(o.fk.parentRef);
        if (!parent || parent.action !== 'insert') return { ok: false, error: `${at}: o pai (${o.fk.parentRef}) precisa ser um insert que vem ANTES.` };
        op.fk = { column: o.fk.column, parentRef: o.fk.parentRef };
      }
    }
    seen.set(op.ref, op);
    ops.push(op);
  }
  return { ok: true, ops };
}

/** Qual coluna o banco recusou (inexistente ou GENERATED)? Mesmo critério do insert/update simples do Agente. */
function badColumnOf(err, data) {
  const msg = (err && err.message) || '';
  const find = (name) => Object.keys(data).find((k) => k.toLowerCase() === String(name).toLowerCase()) || name;
  const ora = msg.match(/ORA-00904:\s*["“”]?([^:"“”\s]+)["“”]?/i);
  if (ora) return find(ora[1]);
  const quoted = msg.match(/["“”]([^"“”]+)["“”]/);
  if (msg.includes('DEFAULT') && quoted) return find(quoted[1]);
  if ((err && err.code === '42703') || /does not exist|não existe/i.test(msg)) {
    const m = msg.match(/(?:column|coluna)\s+["“”]([^"“”]+)["“”]/i);
    if (m) return find(m[1]);
  }
  return null;
}

const lowerKeys = (row) => (row ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v])) : row);

/**
 * Executa o documento. `tx` é a conexão da transação (veja createPgTx/createOracleTx); nos testes entra um falso.
 * Devolve { results: [{ ref, action, table, row, oldRow }] }. Qualquer erro desfaz TUDO e é relançado.
 *  - access/enforceWrite: usuário final (opcional);
 *  - wantOldRow(table): o motor de automação precisa do registro anterior nesta tabela? (opcional).
 */
async function executeDocument({ ops, tx, dbType, access, enforceWrite, wantOldRow, oracledb }) {
  const oracle = dbType === 'oracle';
  const results = new Map();
  const out = [];
  let currentTable = '';
  await tx.begin();
  try {
    for (const op of ops) {
      currentTable = op.table;
      let data = op.data ? { ...op.data } : undefined;
      if (data && oracle) data = Object.fromEntries(Object.entries(data).map(([k, v]) => [k.toUpperCase(), v]));

      // chave GERADA do pai entra como FK do filho (o pai já foi gravado nesta mesma transação)
      if (op.fk) {
        const parent = results.get(op.fk.parentRef);
        const generated = parent ? readKey(parent.row, parent.pk) : undefined;
        if (generated === undefined || generated === null || String(generated) === '') {
          throw new DocumentError(`Não foi possível obter o ID gerado de ${parent ? parent.table : op.fk.parentRef} para vincular ${op.table}. Nada foi salvo.`);
        }
        data[oracle ? op.fk.column.toUpperCase() : op.fk.column] = String(generated);
      }

      const table = oracle ? op.table.toUpperCase() : op.table;
      const idColumn = op.idColumn ? (oracle ? op.idColumn.toUpperCase() : op.idColumn) : undefined;

      // usuário final: permissão da tabela, valores e linhas atingidas dentro da regra (a primeira recusa desfaz o documento)
      if (access && enforceWrite) {
        const checked = await enforceWrite({
          access, action: op.action, table: op.table, data, idColumn: op.idColumn, idValue: op.idValue, dbType,
          query: (q) => tx.readRows(oracle ? q.replace(/"([a-zA-Z0-9_]+)"/g, (m, p1) => `"${p1.toUpperCase()}"`) : q),
        });
        if (op.action !== 'delete') data = checked;
      }

      let row = null;
      let oldRow = null;

      if (op.action === 'insert') {
        const r = await insertRow({ tx, oracle, table, data, oracledb });
        row = r;
        results.set(op.ref, { table: op.table, pk: op.pk, row });
      } else if (op.action === 'update') {
        if (wantOldRow && (await wantOldRow(op.table))) oldRow = await readById(tx, oracle, table, idColumn, op.idValue);
        row = await updateRow({ tx, oracle, table, idColumn, idValue: op.idValue, data, oracledb });
      } else {
        oldRow = await readById(tx, oracle, table, idColumn, op.idValue);
        const n = await deleteRow({ tx, oracle, table, idColumn, idValue: op.idValue });
        if (n === 0) throw new DocumentError(`Registro de ${op.table} não encontrado para excluir. Nada foi salvo.`);
        row = oldRow;
      }
      out.push({ ref: op.ref, action: op.action, table: op.table, row, oldRow });
    }
    await tx.commit();
  } catch (e) {
    try { await tx.rollback(); } catch (_) { /* a conexão pode já ter caído: o banco desfaz sozinho */ }
    // erro do banco conhecido vira mensagem em português; o texto original fica em `raw` (o log do Agente mostra esse)
    if (!(e instanceof DocumentError)) {
      const friendly = friendlyDbError(e, { table: currentTable });
      const classified = classifyDbError(e);
      if (friendly && classified) {
        const de = new DocumentError(`${friendly} Nada foi salvo.`); // português: reserva para quem não conhece o código
        de.raw = e.message;
        de.errorCode = classified.code;
        de.errorParams = { ...(classified.field ? { field: classified.field } : {}), ...(classified.max ? { max: classified.max } : {}) };
        throw de;
      }
    }
    throw e;
  }
  return { results: out };
}

// ── SQL de cada operação ─────────────────────────────────────────────────────────────────────────────────────

async function readById(tx, oracle, table, idColumn, idValue) {
  const rows = await tx.readRows(oracle
    ? `SELECT * FROM "${table}" WHERE "${idColumn}" = ${literal(idValue)}`
    : `SELECT * FROM "${table}" WHERE "${idColumn}" = ${literal(idValue)}`);
  return rows[0] || null;
}

/** Valor do identificador como literal seguro (vem validado: número ou texto sem objetos). */
function literal(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}

function oracleBinds(data) {
  const keys = Object.keys(data);
  const values = Object.values(data);
  const marks = values.map((val, i) => {
    if (typeof val === 'string' && TS_LIKE.test(val)) {
      values[i] = val.substring(0, 19).replace('T', ' ');
      return `TO_TIMESTAMP(:${i + 1}, 'YYYY-MM-DD HH24:MI:SS')`;
    }
    return `:${i + 1}`;
  });
  return { keys, values, marks };
}

/** Repete sem a coluna que o banco recusar (inexistente ou GENERATED), como o insert/update simples do Agente. */
async function withBadColumnRetry(tx, data, run) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    await tx.savepoint('mb_doc_op');
    try {
      return await run(data);
    } catch (err) {
      await tx.rollbackTo('mb_doc_op');
      const bad = badColumnOf(err, data);
      if (!bad) throw err;
      delete data[bad];
    }
  }
  throw new DocumentError('Não foi possível gravar após várias tentativas.');
}

async function insertRow({ tx, oracle, table, data, oracledb }) {
  return withBadColumnRetry(tx, data, async (d) => {
    const keys = Object.keys(d);
    if (keys.length === 0) throw new DocumentError(`Nenhuma coluna para gravar em ${table}.`);
    if (oracle) {
      const { values, marks } = oracleBinds(d);
      const sql = `INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${marks.join(', ')}) RETURNING ROWID INTO :${values.length + 1}`;
      const res = await tx.execute(sql, [...values, { type: oracledb.STRING, dir: oracledb.BIND_OUT }]);
      const out = Array.isArray(res.outBinds) ? res.outBinds[0] : null;
      const rid = Array.isArray(out) ? out[0] : out;
      const rows = rid ? await tx.executeRows(`SELECT * FROM "${table}" WHERE ROWID = :1`, [rid]) : [];
      return rows[0] || null;
    }
    const sql = `INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`;
    const res = await tx.execute(sql, Object.values(d));
    return (res.rows && res.rows[0]) || null;
  });
}

async function updateRow({ tx, oracle, table, idColumn, idValue, data, oracledb }) {
  if (!data || Object.keys(data).length === 0) return readById(tx, oracle, table, idColumn, idValue); // nada mudou: não há o que gravar
  return withBadColumnRetry(tx, data, async (d) => {
    const keys = Object.keys(d);
    if (keys.length === 0) return readById(tx, oracle, table, idColumn, idValue);
    if (oracle) {
      const { values, marks } = oracleBinds(d);
      const set = keys.map((k, i) => `"${k}" = ${marks[i]}`).join(', ');
      const res = await tx.execute(`UPDATE "${table}" SET ${set} WHERE "${idColumn}" = :${values.length + 1}`, [...values, idValue]);
      if (!res.rowsAffected) throw new DocumentError(`Registro de ${table} não encontrado para atualizar. Nada foi salvo.`);
      return readById(tx, oracle, table, idColumn, idValue);
    }
    const set = keys.map((k, i) => `"${k}" = $${i + 1}`).join(', ');
    const res = await tx.execute(`UPDATE "${table}" SET ${set} WHERE "${idColumn}" = $${keys.length + 1} RETURNING *`, [...Object.values(d), idValue]);
    if (!res.rows || res.rows.length === 0) throw new DocumentError(`Registro de ${table} não encontrado para atualizar. Nada foi salvo.`);
    return res.rows[0];
  });
}

async function deleteRow({ tx, oracle, table, idColumn, idValue }) {
  const res = await tx.execute(oracle ? `DELETE FROM "${table}" WHERE "${idColumn}" = :1` : `DELETE FROM "${table}" WHERE "${idColumn}" = $1`, [idValue]);
  return oracle ? (res.rowsAffected || 0) : (res.rowCount || 0);
}

// ── Conexões de transação (reais) ────────────────────────────────────────────────────────────────────────────

/** PostgreSQL: um cliente do pool só deste documento (BEGIN/COMMIT/ROLLBACK, com SAVEPOINT por operação). */
function createPgTx(pool) {
  let client = null;
  return {
    async begin() { client = await pool.connect(); await client.query('BEGIN'); },
    async commit() { await client.query('COMMIT'); client.release(); client = null; },
    async rollback() { if (client) { try { await client.query('ROLLBACK'); } finally { client.release(); client = null; } } },
    async savepoint(name) { await client.query(`SAVEPOINT ${name}`); },
    async rollbackTo(name) { await client.query(`ROLLBACK TO SAVEPOINT ${name}`); },
    async execute(sql, params) { return client.query(sql, params); },
    async executeRows(sql, params) { return (await client.query(sql, params)).rows; },
    async readRows(sql) { return (await client.query(sql)).rows; },
  };
}

/**
 * Oracle: uma conexão EXCLUSIVA deste documento (a conexão do túnel é compartilhada e confirma sozinha cada comando: usá-la desfaria a
 * transação). Fecha ao terminar. `getConnection()` abre a conexão (oracledb.getConnection com a mesma configuração do túnel).
 */
function createOracleTx(getConnection, oracledb) {
  let conn = null;
  const opts = { autoCommit: false, outFormat: oracledb.OUT_FORMAT_OBJECT };
  const close = async () => { if (conn) { const c = conn; conn = null; try { await c.close(); } catch (_) { /* já caiu */ } } };
  return {
    async begin() { conn = await getConnection(); },
    async commit() { await conn.commit(); await close(); },
    async rollback() { if (conn) { try { await conn.rollback(); } finally { await close(); } } },
    async savepoint() { /* Oracle desfaz só o comando que falhou: não precisa */ },
    async rollbackTo() { /* idem */ },
    async execute(sql, params) { return conn.execute(sql, params || [], opts); },
    async executeRows(sql, params) { return (await conn.execute(sql, params || [], opts)).rows || []; },
    async readRows(sql) { return (await conn.execute(sql, [], opts)).rows || []; },
  };
}

module.exports = { MAX_OPS, DocumentError, validateOps, executeDocument, createPgTx, createOracleTx, badColumnOf, readKey, lowerKeys };
