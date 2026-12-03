#!/usr/bin/env node

// Polyfill para resolver erro do "latin1" no TextDecoder compilado via pkg (usado pelo fast-png / jspdf)
const originalTextDecoder = global.TextDecoder;
global.TextDecoder = class TextDecoder extends originalTextDecoder {
  constructor(encoding = 'utf-8', options) {
    if (encoding === 'latin1' || encoding === 'iso-8859-1') {
      super('utf-8', options); // Inicializa com utf-8 para evitar o erro do V8 base
      this.isLatin1 = true;
    } else {
      super(encoding, options);
    }
  }
  decode(input, options) {
    if (this.isLatin1 && input) {
      return Buffer.from(input).toString('latin1');
    }
    return super.decode(input, options);
  }
};

require('dotenv').config({ path: '../.env.local' }); // Para facilitar os testes locais
const { Client, Pool } = require('pg');
const inquirer = require('inquirer');
const chalk = require('chalk');
const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const ldap = require('ldapjs');
const oracledb = require('oracledb');
oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
oracledb.fetchAsString = [ oracledb.CLOB ];
const { BpmEngine } = require('./bpmEngine');
const { makeAdapter, readRowById, lowerKeys } = require('./dbAdapter');
const { validateOps, executeDocument, createPgTx, createOracleTx } = require('./documentSave');
const logger = require('./logger');
const { cliDbLogger } = require('./cliDbLogger');
const { saveHelpFeedback, readHelpFeedback } = require('./helpFeedback');
const { t, setLanguage, detectLanguage, getLanguage } = require('./i18n');


// Configurações do Supabase lidas do ambiente ou perguntadas depois
let SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
let SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

function formatAxiosError(error) {
  let errorMsg = error.message;
  if (error.code === 'ECONNREFUSED') {
    return `Conexão recusada em ${error.config?.url || 'localhost:3000'}. O servidor MetaBuilderPRO está rodando?`;
  }
  if (error.response) {
    if (typeof error.response.data === 'string') {
      errorMsg = error.response.data;
    } else if (error.response.data && error.response.data.error) {
      errorMsg = error.response.data.error;
    } else {
      errorMsg = JSON.stringify(error.response.data);
    }
  }
  return errorMsg || error.code || 'Erro de conexão desconhecido';
}

// Função 1: Introspecção
async function introspectPostgres(connectionString) {
  const client = new Client({ connectionString });
  try {
    console.log(chalk.blue(`\n${t('connecting_db')}`));
    await client.connect();
    console.log(chalk.green(`${t('conn_established')}\n`));

    console.log(chalk.gray(t('reading_tables')));
    const tablesResult = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`);
    const tables = tablesResult.rows.map(row => row.table_name);

    console.log(chalk.gray(t('reading_columns')));
    const columnsResult = await client.query(`SELECT table_name, column_name, data_type, is_nullable, character_maximum_length, column_default FROM information_schema.columns WHERE table_schema = 'public'`);

    console.log(chalk.gray(t('reading_pks')));
    const pkResult = await client.query(`
      SELECT kcu.table_name, kcu.column_name 
      FROM information_schema.table_constraints tco
      JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tco.constraint_name AND kcu.constraint_schema = tco.constraint_schema
      WHERE tco.constraint_type = 'PRIMARY KEY' AND kcu.table_schema='public'
    `);
    const primaryKeys = pkResult.rows;

    console.log(chalk.gray(t('reading_fks')));
    const fkResult = await client.query(`
      SELECT tc.table_name AS foreign_table_name, kcu.column_name AS foreign_column_name, ccu.table_name AS primary_table_name, ccu.column_name AS primary_column_name
      FROM information_schema.table_constraints AS tc 
      JOIN information_schema.key_column_usage AS kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage AS ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema='public'
    `);
    const foreignKeys = fkResult.rows;

    const schemaDefinition = tables.map(tableName => {
      const tableColumns = columnsResult.rows.filter(col => col.table_name === tableName);
      const tablePKs = primaryKeys.filter(pk => pk.table_name === tableName).map(pk => pk.column_name);
      const tableFKs = foreignKeys.filter(fk => fk.foreign_table_name === tableName);

      return {
        name: tableName,
        columns: tableColumns.map(col => ({
          name: col.column_name,
          type: col.data_type,
          isNullable: col.is_nullable === 'YES',
          defaultValue: col.column_default,
          isPrimary: tablePKs.includes(col.column_name)
        })),
        relations: tableFKs.map(fk => ({
          foreignColumn: fk.foreign_column_name,
          referencedTable: fk.primary_table_name,
          referencedColumn: fk.primary_column_name
        }))
      };
    });

    console.log(chalk.green(t('metadata_read_tables', { count: schemaDefinition.length })));
    return schemaDefinition;
  } finally {
    await client.end();
  }
}

// Função 1.5: Introspecção Oracle
async function introspectOracle(connectionString) {
  let connection;
  try {
    console.log(chalk.blue(`\n${t('connecting_db_oracle')}`));

    let user, password, connectString = connectionString;
    if (connectionString.startsWith('oracle://')) {
      try {
        const url = new URL(connectionString);
        user = decodeURIComponent(url.username);
        password = decodeURIComponent(url.password);
        connectString = `${url.hostname}${url.port ? ':' + url.port : ''}${url.pathname}`;
      } catch (err) {
        console.warn(chalk.yellow('Aviso: Não foi possível fazer o parse da string de conexão Oracle como URL.'));
      }
    }

    const connectConfig = { connectString };
    if (user) connectConfig.user = user;
    if (password) connectConfig.password = password;

    connection = await oracledb.getConnection(connectConfig);
    console.log(chalk.green(`${t('conn_oracle_established')}\n`));

    console.log(chalk.gray(t('reading_tables')));
    const tablesResult = await connection.execute(`SELECT TABLE_NAME FROM USER_TABLES`);
    const tables = tablesResult.rows.map(row => row.TABLE_NAME);

    console.log(chalk.gray(t('reading_columns')));
    const columnsResult = await connection.execute(`
      SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, NULLABLE, DATA_DEFAULT 
      FROM USER_TAB_COLUMNS
    `);

    console.log(chalk.gray(t('reading_pks')));
    const pkResult = await connection.execute(`
      SELECT cols.TABLE_NAME, cols.COLUMN_NAME 
      FROM USER_CONSTRAINTS cons 
      INNER JOIN USER_CONS_COLUMNS cols ON cons.CONSTRAINT_NAME = cols.CONSTRAINT_NAME 
      WHERE cons.CONSTRAINT_TYPE = 'P'
    `);
    const primaryKeys = pkResult.rows;

    console.log(chalk.gray(t('reading_fks')));
    const fkResult = await connection.execute(`
      SELECT a.TABLE_NAME as FOREIGN_TABLE_NAME, a.COLUMN_NAME as FOREIGN_COLUMN_NAME, 
             c_pk.TABLE_NAME as PRIMARY_TABLE_NAME, b.COLUMN_NAME as PRIMARY_COLUMN_NAME
      FROM USER_CONS_COLUMNS a
      JOIN USER_CONSTRAINTS c ON a.CONSTRAINT_NAME = c.CONSTRAINT_NAME
      JOIN USER_CONSTRAINTS c_pk ON c.R_CONSTRAINT_NAME = c_pk.CONSTRAINT_NAME
      JOIN USER_CONS_COLUMNS b ON c_pk.CONSTRAINT_NAME = b.CONSTRAINT_NAME AND a.POSITION = b.POSITION
      WHERE c.CONSTRAINT_TYPE = 'R'
    `);
    const foreignKeys = fkResult.rows;

    const schemaDefinition = tables.map(tableName => {
      const tableColumns = columnsResult.rows.filter(col => col.TABLE_NAME === tableName);
      const tablePKs = primaryKeys.filter(pk => pk.TABLE_NAME === tableName).map(pk => pk.COLUMN_NAME);
      const tableFKs = foreignKeys.filter(fk => fk.FOREIGN_TABLE_NAME === tableName);

      return {
        name: tableName,
        columns: tableColumns.map(col => ({
          name: col.COLUMN_NAME,
          type: col.DATA_TYPE,
          isNullable: col.NULLABLE === 'Y',
          defaultValue: col.DATA_DEFAULT ? String(col.DATA_DEFAULT) : null,
          isPrimary: tablePKs.includes(col.COLUMN_NAME)
        })),
        relations: tableFKs.map(fk => ({
          foreignColumn: fk.FOREIGN_COLUMN_NAME,
          referencedTable: fk.PRIMARY_TABLE_NAME,
          referencedColumn: fk.PRIMARY_COLUMN_NAME
        }))
      };
    });

    console.log(chalk.green(t('metadata_read_tables', { count: schemaDefinition.length })));
    return schemaDefinition;
  } catch (err) {
    console.error(chalk.red('Erro na introspecção Oracle: '), err);
    throw err;
  } finally {
    if (connection) {
      try { await connection.close(); } catch (err) { console.error(err); }
    }
  }
}

// Função 2: Iniciar Túnel Seguro (Modo Agente Escuta)
async function startTunnel(projectId, secretToken, connectionName, connectionString, configSupabaseUrl, configSupabaseKey, configLdap, dbType = 'postgres', configData = {}, totalConnsForProject = 1) {
  // Aceita "postgresql"/"pg" como sinônimos de "postgres": sem isso o túnel conectava, mas o motor BPM
  // e o log de banco (que só ligam para dbType === 'postgres') ficavam desligados em silêncio.
  if (['postgresql', 'pg'].includes(String(dbType || '').toLowerCase())) dbType = 'postgres';

  // Pega do ambiente (.env.local) ou do arquivo metabuilder.config.json
  const finalSupabaseUrl = SUPABASE_URL || configSupabaseUrl;
  const finalSupabaseKey = SUPABASE_KEY || configSupabaseKey;

  if (!finalSupabaseUrl || !finalSupabaseKey) {
    console.log(chalk.red('URL ou Chave do Supabase não encontradas. Adicione no metabuilder.config.json.'));
    process.exit(1);
  }

  const ws = require('ws');
  const { wrapChannelWithChunking } = require('./chunkedChannel');
  const { authorizeCommand, NonceCache, DEFAULT_TOLERANCE_SECONDS, commandTopic } = require('./security');
  const { fanIn } = require('./commandChannel');
  const { checkDbPrivileges, describePrivileges } = require('./dbPrivileges');
  const { ReplyRouter } = require('./replies');
  const { applyToSelect, guardCustom, enforceWrite } = require('./sqlPolicy');
const supabase = createClient(finalSupabaseUrl, finalSupabaseKey, {
    auth: { persistSession: false },
    realtime: {
      transport: ws
    }
  });

  let pgClient = null;
  let oracleConnection = null;
  let oracleConnectConfig = null; // a mesma configuração, para abrir uma conexão EXCLUSIVA por documento (transação)
  let isDbConnected = false;
  console.log(chalk.blue('\n' + t('tunnel_connecting_db', { dbType })));

  try {
    if (dbType === 'oracle') {
      let user, password, connectStr = connectionString;
      if (connectionString.startsWith('oracle://')) {
        try {
          const url = new URL(connectionString);
          user = decodeURIComponent(url.username);
          password = decodeURIComponent(url.password);
          connectStr = `${url.hostname}${url.port ? ':' + url.port : ''}${url.pathname}`;
        } catch (err) {}
      }
      const connectConfig = { connectString: connectStr };
      if (user) connectConfig.user = user;
      if (password) connectConfig.password = password;
      oracleConnectConfig = connectConfig;
      
      oracleConnection = await oracledb.getConnection(connectConfig);
      isDbConnected = true;
    } else {
      pgClient = new Pool({ connectionString, max: 20 });
      await pgClient.query('SELECT 1'); // Testa a conexão
      isDbConnected = true;
    }
    
    console.log(chalk.green(t('tunnel_conn_established', { name: connectionName || 'public' })));

    // quanto poder o usuário do banco tem? (só avisa; o ideal é um usuário com privilégio mínimo)
    const readQuery = async (q) => dbType === 'oracle'
      ? ((await oracleConnection.execute(q, [], { outFormat: oracledb.OUT_FORMAT_OBJECT })).rows || [])
      : (await pgClient.query(q)).rows;
    const privWarning = describePrivileges(await checkDbPrivileges({ dbType, query: readQuery }));
    if (privWarning) console.log(chalk.yellow(privWarning));
  } catch (connErr) {
    console.error(chalk.red.bold(t('tunnel_conn_failed', { name: connectionName || 'public', dbType })), connErr.message);
    console.log(chalk.yellow(t('tunnel_conn_warning')));
  }

  // Adaptador de banco (mesma interface nos dois dialetos): logger, feedback da Ajuda e releitura de registros do motor
  const dbAdapter = makeAdapter({ dbType, pgClient, oracleConnection, oracledb });

  // Inicializa o logger de banco (lê log_config do Supabase)
  if (dbAdapter) {
    try {
      const { data: projData } = await supabase
        .from('projects')
        .select('log_config')
        .eq('id', projectId)
        .single();
      const logConfig = projData?.log_config || { enabled: false, types: ['SQL_ERROR'], retention_days: 7 };
      await cliDbLogger.init(dbAdapter, connectionName || 'public', logConfig);
    } catch (lcErr) {
      console.error(chalk.yellow('[MBLog] Nao foi possivel ler log_config do projeto:'), lcErr.message);
    }
  }

  let bpmEngine = null;
  try {
    if (dbAdapter && (dbType === 'postgres' || dbType === 'oracle')) {
      const baseApiUrl = configData.apiUrl ? configData.apiUrl.replace('/api/metadata/sync', '') : 'http://localhost:3000';
      bpmEngine = new BpmEngine(supabase, pgClient, oracleConnection, dbType, { id: projectId, secret_token: secretToken }, baseApiUrl, { downloadPath: configData.downloadPath });
      await bpmEngine.init();
    }
  } catch (err) {
    console.error(chalk.red('[ Motor BPM ] Falha ao inicializar motor de automações:'), err.message);
  }

  // "Aguardar aprovação" nível 2 (retenção): aprovar grava a proposta guardada na tarefa, em UMA transação (a mesma do save_document)
  if (bpmEngine) {
    bpmEngine.setWriter({
      needsOps: true,
      apply: async ({ ops }) => {
        const checked = validateOps(ops);
        if (!checked.ok) throw new Error(checked.error);
        if (dbType === 'oracle' && !oracleConnectConfig) throw new Error('Conexão Oracle indisponível para a transação.');
        const tx = dbType === 'oracle' ? createOracleTx(() => oracledb.getConnection(oracleConnectConfig), oracledb) : createPgTx(pgClient);
        const doc = await executeDocument({ ops: checked.ops, tx, dbType, oracledb, wantOldRow: (tbl) => bpmEngine.needsOldRow(tbl) });
        const lower = (row) => (row && dbType === 'oracle' ? lowerKeys(row) : row);
        return { results: doc.results.map((r) => ({ action: r.action, table: r.table, row: lower(r.row), oldRow: lower(r.oldRow) })) };
      },
    });
  }

  const channelName = `tunnel:${projectId}`;
  const publicChannel = wrapChannelWithChunking(supabase.channel(channelName));
  // Comandos chegam ao tópico PRIVADO (nome derivado do token: só o servidor e este Agente o conhecem). O canal público
  // segue ouvido apenas para um servidor ainda não atualizado; um servidor atualizado não publica mais nele.
  const commandChannel = wrapChannelWithChunking(supabase.channel(commandTopic(projectId, secretToken)));
  const channel = fanIn([commandChannel, publicChannel], publicChannel);

  // Segurança dos comandos: o servidor ASSINA cada comando (o token não trafega no canal público) e o Agente só
  // executa comandos com assinatura válida. O formato antigo (token dentro do comando) é sempre recusado.
  const toleranceSeconds = Number(configData?.signatureToleranceSeconds) > 0 ? Number(configData.signatureToleranceSeconds) : DEFAULT_TOLERANCE_SECONDS;
  const nonces = new NonceCache(toleranceSeconds * 2000);
  const security = { projectId, secretToken, toleranceSeconds, nonces };
  // Respostas: no tópico privado que o comando indicar (`replyTo`); sem ele, no canal de sempre
  const router = new ReplyRouter({
    projectId,
    supabaseUrl: finalSupabaseUrl,
    apiKey: finalSupabaseKey,
    baseChannel: channel,
    log: (m) => console.error(chalk.yellow(`[ RESPOSTA ] ${m}`)),
  });

  console.log(chalk.cyan('\n' + t('tunnel_agent_listening', { channel: channelName })));
  console.log(chalk.gray(t('tunnel_press_ctrl_c')));

  channel
    .on('broadcast', { event: 'sql_query' }, async (payload) => {
      // Recebeu um comando do painel MetaBuilderPRO
      const { queryId, table, action, schemaName } = payload.payload;

      // Segurança: o comando precisa vir assinado (ou, no formato antigo, com o token correto do projeto)
      const auth = authorizeCommand('sql_query', payload.payload, security);
      if (!auth.ok) {
        console.log(chalk.red(`[ BLOQUEADO ] Comando recusado (${auth.reason}) para o projeto ${projectId}.`));
        return;
      }
      // resposta só no tópico privado de quem perguntou (ou no canal de sempre, se o comando não trouxe um)
      const replyTo = router.accept(payload.payload.replyTo);
      const reply = (event, body) => router.reply(replyTo, event, body);
      // Comando de USUÁRIO FINAL: o servidor o assinou (v2) com as permissões das tabelas e as regras de acesso por linha
      // (`access`), que valem para qualquer SQL abaixo. Comando sem `access` é de membro do projeto (desenvolvedor).
      const access = payload.payload.access;
      // quem agiu: o servidor o põe DENTRO do comando assinado (a partir da sessão do usuário final); alimenta {{usuario.*}} do BPM
      const bpmActor = (() => {
        const a = payload.payload.actor;
        if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !a.id) return null;
        const clip = (v) => (typeof v === 'string' && v ? v.slice(0, 200) : undefined);
        // perfis (nomes de grupo) que o servidor assinou: servem ao "Aguardar aprovação" por perfil
        const roles = Array.isArray(a.roles) ? a.roles.filter(r => typeof r === 'string' && r).slice(0, 50).map(r => r.slice(0, 200)) : undefined;
        return { id: a.id.slice(0, 200), email: clip(a.email), name: clip(a.name), ...(roles && roles.length ? { roles } : {}) };
      })();
      const endUser = access !== undefined;
      
      // Isolamento: Se o comando for para outro schema, este túnel o ignora silenciosamente
      // Ações META não são queries de dados e ignoram o filtro de schema
      const META_ACTIONS = ['sync_bpm', 'sync_log_config', 'read_logs', 'clear_logs', 'get_log_stats', 'raw_sql'];
      const expectedSchema = (connectionName || 'public').toLowerCase();
      const incomingSchema = (schemaName || 'public').toLowerCase();
      const isSingleConn = totalConnsForProject <= 1;
      const isSchemaMatch = isSingleConn ||
        incomingSchema === expectedSchema ||
        (action === 'validate_login' && (incomingSchema === 'public' || incomingSchema === '')) ||
        (payload.payload.slug && incomingSchema === payload.payload.slug.toLowerCase());

      if (!isSchemaMatch && !META_ACTIONS.includes(action)) {
        console.log(chalk.yellow(`[ IGNORADO ] Comando destinado ao schema '${schemaName || 'public'}', mas este agente atende '${connectionName || 'public'}'.`));
        return; // Ignora o broadcast, outro agente responderá
      }

      let actionDesc = `Executar ${action}`;
      if (action === 'validate_login') actionDesc = 'Validar Login';
      else if (action === 'sync_bpm') actionDesc = 'Sincronizar BPM';
      else if (action === 'read_logs') actionDesc = 'Ler Logs';
      else if (action === 'get_log_stats') actionDesc = 'Buscar Estatísticas de Logs';
      else if (action === 'clear_logs') actionDesc = 'Limpar Logs';
      else if (action === 'sync_log_config') actionDesc = 'Sincronizar Configuração de Logs';
      else if (action === 'raw_sql') actionDesc = 'Comando SQL Nativo (RAW)';
      else if (action === 'save_document') actionDesc = 'Gravar documento (transação)';
      else if (action === 'select' || action === 'insert' || action === 'update' || action === 'delete') {
        actionDesc = `${action.toUpperCase()} na tabela '${table || 'desconhecida'}'`;
      }

      let actionColor = chalk.yellow;
      if (action === 'select' || action === 'get_users' || action === 'read_logs') actionColor = chalk.cyan;
      else if (action === 'insert') actionColor = chalk.green;
      else if (action === 'update') actionColor = chalk.magenta;
      else if (action === 'delete') actionColor = chalk.red;

      console.log(`${actionColor('[ EXEC ]')} Comando Recebido no schema '${expectedSchema}': ${actionDesc}`);

      let sql = '';
      let params = [];
      try {
        if (!isDbConnected || (dbType === 'oracle' && !oracleConnection) || (dbType !== 'oracle' && !pgClient)) {
          throw new Error(`Banco de dados local '${expectedSchema}' (${dbType}) está desconectado ou inacessível no momento.`);
        }
        const safeTable = table ? table.replace(/[^a-zA-Z0-9_]/g, '') : '';
        let result;

        if (endUser) {
          if (!access || typeof access !== 'object' || !Array.isArray(access.policies)) throw new Error('Comando de usuário final sem regras de acesso válidas.');
          if (action === 'insert' || action === 'update' || action === 'delete') {
            // permissão da tabela, valores gravados e linhas atingidas dentro da regra (ver sqlPolicy.js)
            const runReadQuery = async (q) => {
              if (dbType === 'oracle') {
                const text = q.replace(/"([a-zA-Z0-9_]+)"/g, (m, p1) => `"${p1.toUpperCase()}"`);
                const r = await oracleConnection.execute(text, [], { outFormat: oracledb.OUT_FORMAT_OBJECT });
                return r.rows || [];
              }
              return (await pgClient.query(q)).rows;
            };
            const checked = await enforceWrite({
              access, action, table: safeTable, data: payload.payload.data,
              idColumn: payload.payload.idColumn, idValue: payload.payload.idValue, dbType, query: runReadQuery,
            });
            if (action !== 'delete') payload.payload.data = checked;
          }
        }

        // "Aguardar aprovação" nível 2: a gravação que segue um pedido de retenção NÃO é executada, vira a proposta da tarefa
        const heldWrite = bpmEngine && (action === 'insert' || action === 'update')
          ? await bpmEngine.interceptWrite({ table: safeTable, action: action === 'insert' ? 'create' : 'update', pk: payload.payload.idValue, data: payload.payload.data }, bpmActor)
          : null;
        if (heldWrite) {
          result = { rows: [{ _bpmHeld: heldWrite.taskId, _bpmMessage: heldWrite.message }] };
          console.log(chalk.green(`[ OK ] ${action.toUpperCase()} retido para aprovação (tarefa ${heldWrite.taskId}).`));
        } else if (action === 'select') {
          const filters = payload.payload.filters;
          const advancedFilters = payload.payload.advancedFilters || [];
          const joins = payload.payload.joins || [];
          let whereClause = '';
          const rawQueryStr = (payload.payload.query || '').toLowerCase();
          
          let i = 1;
          const conditions = [];

          let advancedConditionsSql = '';
          if (advancedFilters && advancedFilters.length > 0) {
            let advClauses = [];
            for (let j = 0; j < advancedFilters.length; j++) {
              const f = advancedFilters[j];
              let tablePart = safeTable;
              let columnPart = f.field;
              if (columnPart && columnPart.includes('.')) {
                const parts = columnPart.split('.');
                tablePart = parts[0].replace(/[^a-zA-Z0-9_]/g, '');
                columnPart = parts[1].replace(/[^a-zA-Z0-9_]/g, '');
              } else if (columnPart) {
                columnPart = columnPart.replace(/[^a-zA-Z0-9_]/g, '');
              } else {
                continue;
              }

              const isJoinedStr = rawQueryStr.includes(`join "${tablePart.toLowerCase()}"`) || rawQueryStr.includes(`join ${tablePart.toLowerCase()}`);
              const isJoinedCli = (joins || []).some((j) => {
                 return j.to === tablePart || j.from === tablePart || j.toTable === tablePart || j.table === tablePart;
              });

              if (tablePart === safeTable || isJoinedStr || isJoinedCli) {
                  let sqlTable = dbType === 'oracle' ? tablePart.toUpperCase() : tablePart;
                  let sqlColumn = dbType === 'oracle' ? columnPart.toUpperCase() : columnPart;
                const logicOp = advClauses.length > 0 ? (f.logic === 'OR' ? ' OR ' : ' AND ') : '';
                const op = f.operator || '=';
                
                if (op === 'between') {
                  advClauses.push(`${logicOp}("${sqlTable}"."${sqlColumn}" BETWEEN $${i} AND $${i+1})`);
                  params.push(f.value, f.value2);
                  i += 2;
                } else if (['=', '>', '<', '>=', '<='].includes(op)) {
                  advClauses.push(`${logicOp}("${sqlTable}"."${sqlColumn}" ${op} $${i})`);
                  params.push(f.value);
                  i++;
                }
              }
            }
            if (advClauses.length > 0) {
              advancedConditionsSql = `(${advClauses.join('')})`;
            }
          }

          if (filters && Object.keys(filters).length > 0) {
            for (const [key, value] of Object.entries(filters)) {
              if (value !== undefined && value !== '') {
                let tablePart = safeTable;
                let columnPart = key;
                if (key.includes('.')) {
                  const parts = key.split('.');
                  tablePart = parts[0].replace(/[^a-zA-Z0-9_]/g, '');
                  columnPart = parts[1].replace(/[^a-zA-Z0-9_]/g, '');
                } else {
                  columnPart = key.replace(/[^a-zA-Z0-9_]/g, '');
                }
                
                // Segurança: só adiciona o filtro se a tabela for a principal, ou se estiver explicitamente nos joins ou na query bruta
                const isJoinedStr = rawQueryStr.includes(`join "${tablePart.toLowerCase()}"`) || rawQueryStr.includes(`join ${tablePart.toLowerCase()}`);
                const isJoinedCli = (joins || []).some((j) => {
                   return j.to === tablePart || j.from === tablePart || j.toTable === tablePart || j.table === tablePart;
                });
                
                if (tablePart === safeTable || isJoinedStr || isJoinedCli) {
                  let sqlTable = dbType === 'oracle' ? tablePart.toUpperCase() : tablePart;
                  let sqlColumn = dbType === 'oracle' ? columnPart.toUpperCase() : columnPart;
                  if (columnPart === 'id' || columnPart.endsWith('_id') || columnPart.endsWith('ID') || columnPart.endsWith('Id')) {
                    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value));
                    const isNumeric = /^\d+$/.test(String(value));
                    if (Array.isArray(value)) {
                      const placeholders = value.map((_, idx) => `$${i + idx}`);
                      conditions.push(`"${sqlTable}"."${sqlColumn}" IN (${placeholders.join(', ')})`);
                      params.push(...value);
                      i += value.length;
                    } else if (isUUID || isNumeric) {
                      conditions.push(`"${sqlTable}"."${sqlColumn}" = '${value}'`);
                    } else {
                      conditions.push(`"${sqlTable}"."${sqlColumn}" = $${i}`);
                      params.push(value);
                      i++;
                    }
                  } else {
                    if (Array.isArray(value)) {
                      const placeholders = value.map((_, idx) => `$${i + idx}`);
                      if (dbType === 'oracle') {
                        conditions.push(`TO_CHAR("${sqlTable}"."${sqlColumn}") IN (${placeholders.join(', ')})`);
                      } else {
                        conditions.push(`CAST("${sqlTable}"."${sqlColumn}" AS text) IN (${placeholders.join(', ')})`);
                      }
                      params.push(...value);
                      i += value.length;
                    } else {
                      if (dbType === 'oracle') {
                        conditions.push(`UPPER(TO_CHAR("${sqlTable}"."${sqlColumn}")) LIKE UPPER(:${i})`);
                        params.push(`%${value}%`);
                      } else {
                        conditions.push(`CAST("${sqlTable}"."${sqlColumn}" AS text) ILIKE $${i}`);
                        params.push(`%${value}%`);
                      }
                      i++;
                    }
                  }
                } else {
                  console.log(chalk.yellow(`[ AVISO ] Filtro na tabela estrangeira '${tablePart}' ignorado pois ela não tem JOIN na query atual.`));
                }
              }
            }
          }

          if (conditions.length > 0 && advancedConditionsSql) {
            whereClause = ` WHERE ${advancedConditionsSql} AND (${conditions.join(' AND ')})`;
          } else if (conditions.length > 0) {
            whereClause = ` WHERE ${conditions.join(' AND ')}`;
          } else if (advancedConditionsSql) {
            whereClause = ` WHERE ${advancedConditionsSql}`;
          }

          const limit = payload.payload.limit ? parseInt(payload.payload.limit) : 100;
          const offset = payload.payload.offset ? parseInt(payload.payload.offset) : 0;
          
          // Se o frontend enviar uma query SQL bruta (que já tem joins e colunas resolvidas), usa ela
          if (payload.payload.query) {
            sql = payload.payload.query;
            if (whereClause) {
               // Se a query contiver o placeholder, injetamos exatamente lá (útil para subqueries paginadas)
               if (sql.includes('__WHERE_PLACEHOLDER__')) {
                 sql = sql.replace('__WHERE_PLACEHOLDER__', whereClause);
               } else {
                 sql += (sql.toLowerCase().includes(' where ') ? ' AND ' + conditions.join(' AND ') : whereClause);
               }
            } else {
               // Remove o placeholder caso não haja filtros
               sql = sql.replace('__WHERE_PLACEHOLDER__', '');
            }
            // Só acrescenta LIMIT/OFFSET se a query ainda não tiver (evita "LIMIT x LIMIT y")
            const sqlLower = sql.toLowerCase();
            const alreadyHasLimit = sqlLower.includes(' limit ') || sqlLower.includes(' fetch next ');
            if (!alreadyHasLimit) {
              if (dbType === 'oracle') {
                sql = `SELECT * FROM (${sql}) OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`;
              } else {
                sql += ` LIMIT ${limit} OFFSET ${offset}`;
              }
            }
          } else {
            let selectCols = `"${safeTable}".*`;
            let joinClause = '';
            if (joins && joins.length > 0) {
              const joinedTables = new Set([safeTable]);
              let pendingJoins = [...joins];
              let progress = true;

              while (pendingJoins.length > 0 && progress) {
                progress = false;
                const deferred = [];

                for (const j of pendingJoins) {
                  if (j.from && j.to && j.localKey && j.foreignKey) {
                    const safeFrom = j.from.replace(/[^a-zA-Z0-9_]/g, '');
                    const safeTo = j.to.replace(/[^a-zA-Z0-9_]/g, '');
                    const safeLocal = j.localKey.replace(/[^a-zA-Z0-9_]/g, '');
                    const safeForeign = j.foreignKey.replace(/[^a-zA-Z0-9_]/g, '');

                    if (joinedTables.has(safeTo) && joinedTables.has(safeFrom)) {
                      continue;
                    }

                    if (joinedTables.has(safeFrom)) {
                      if (dbType === 'oracle') {
                        // Oracle: use scalar subquery ONLY (no LEFT JOIN - it causes duplicate rows
                        // when child table has multiple records, and combined with JSON_OBJECT(*)
                        // triggers ORA-01427: single-row subquery returns more than one row)
                        // Use RETURNING CLOB to avoid ORA-40478 (output value too large, max 4000)
                        selectCols += `, (SELECT JSON_OBJECT(* RETURNING CLOB) FROM "${safeTo}" WHERE "${safeFrom}"."${safeLocal}" = "${safeTo}"."${safeForeign}" AND ROWNUM = 1) AS "${safeTo}"`;
                      } else {
                        selectCols += `, row_to_json("${safeTo}".*) AS "${safeTo}"`;
                        joinClause += ` LEFT JOIN "${safeTo}" ON "${safeFrom}"."${safeLocal}" = "${safeTo}"."${safeForeign}"`;
                      }
                      joinedTables.add(safeTo);
                      progress = true;
                    } else if (joinedTables.has(safeTo)) {
                      if (dbType === 'oracle') {
                        // Oracle: same - use scalar subquery ONLY, no LEFT JOIN
                        // Use RETURNING CLOB to avoid ORA-40478 (output value too large, max 4000)
                        selectCols += `, (SELECT JSON_OBJECT(* RETURNING CLOB) FROM "${safeFrom}" WHERE "${safeTo}"."${safeForeign}" = "${safeFrom}"."${safeLocal}" AND ROWNUM = 1) AS "${safeFrom}"`;
                      } else {
                        selectCols += `, row_to_json("${safeFrom}".*) AS "${safeFrom}"`;
                        joinClause += ` LEFT JOIN "${safeFrom}" ON "${safeTo}"."${safeForeign}" = "${safeFrom}"."${safeLocal}"`;
                      }
                      joinedTables.add(safeFrom);
                      progress = true;
                    } else {
                      deferred.push(j);
                    }
                  }
                }
                pendingJoins = deferred;
              }
            }
            if (dbType === 'oracle') {
              sql = `SELECT ${selectCols} FROM "${safeTable}"${joinClause}${whereClause} OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`;
            } else {
              sql = `SELECT ${selectCols} FROM "${safeTable}"${joinClause}${whereClause} LIMIT ${limit} OFFSET ${offset}`;
            }
          }
          
          // usuário final: cada tabela com regra vira uma subconsulta filtrada (antes das traduções para Oracle abaixo)
          if (endUser) sql = applyToSelect(sql, access, { dbType });

          if (dbType === 'oracle') {
            // Traduz a paginação do Postgres para Oracle 12c+
            sql = sql.replace(/LIMIT\s+(\d+)\s+OFFSET\s+(\d+)/gi, "OFFSET $2 ROWS FETCH NEXT $1 ROWS ONLY");
            sql = sql.replace(/LIMIT\s+(\d+)(?!\s+OFFSET)/gi, "FETCH FIRST $1 ROWS ONLY");
            sql = sql.replace(/\)\s+AS\s+"([a-zA-Z0-9_]+)"/gi, ') "$1"');
            
            sql = sql.replace(/\$(\d+)/g, ':$1');
            // Converte identificadores entre aspas para UPPERCASE, comportamento padrão do Oracle
            sql = sql.replace(/"([a-zA-Z0-9_]+)"/g, (m, p1) => `"${p1.toUpperCase()}"`);
          }

          // ── DIAGNOSTIC: log SQL + params + DBeaver-ready version ──────────────
          console.log(`[ SQL ] Executando: ${sql}`);
          console.log(`[ SQL ] Params: ${JSON.stringify(params)}`);
          if (dbType === 'oracle' && params && params.length > 0) {
            // Monta SQL pronto para colar no DBeaver/SQL*Plus (valores inline)
            let debugSql = sql;
            params.forEach((val, idx) => {
              const placeholder = `:${idx + 1}`;
              const inlineVal = typeof val === 'string' ? `'${val}'` : (val === null || val === undefined ? 'NULL' : String(val));
              debugSql = debugSql.replace(placeholder, inlineVal);
            });
            console.log(`[ DBeaver SQL ] Copie e cole no DBeaver: ${debugSql}`);
          }
          // ─────────────────────────────────────────────────────────────────────
          if (dbType === 'oracle') {
            const oraRes = await oracleConnection.execute(sql, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
            // Parse any string columns produced by JSON_OBJECT(* RETURNING CLOB) subqueries
            // so the front-end receives proper objects instead of raw JSON strings.
            const parsedRows = (oraRes.rows || []).map(row => {
              const normalizedRow = {};
              for (const [k, v] of Object.entries(row)) {
                const lowerK = k.toLowerCase();
                const upperK = k.toUpperCase();
                let finalVal = v;
                if (typeof v === 'string' && v.trimStart().startsWith('{') && v.trimEnd().endsWith('}')) {
                  try { finalVal = JSON.parse(v); } catch (_) { finalVal = v; }
                }
                normalizedRow[k] = finalVal;
                normalizedRow[lowerK] = finalVal;
                normalizedRow[upperK] = finalVal;
              }
              return normalizedRow;
            });
            result = { rows: parsedRows };
          } else {
            result = await pgClient.query(sql, params);
          }
          console.log(chalk.green(`[ OK ] SELECT: Retornou ${result.rows.length} linhas (Limit: ${limit}, Offset: ${offset}).`));
          cliDbLogger.logSelect(safeTable, sql, result.rows.length, null);
          if (result.rows.length === 0) {
             console.log(chalk.yellow(`[ DEBUG ] SQL: ${sql}`));
             console.log(chalk.yellow(`[ DEBUG ] PARAMS: ${JSON.stringify(params)}`));
          }
        } else if (action === 'count_records') {
          const filters = payload.payload.filters;
          const advancedFilters = payload.payload.advancedFilters || [];
          const joins = payload.payload.joins || [];
          let whereClause = '';
          const rawQueryStr = (payload.payload.query || '').toLowerCase();
          
          let i = 1;
          const conditions = [];

          let advancedConditionsSql = '';
          if (advancedFilters && advancedFilters.length > 0) {
            let advClauses = [];
            for (let j = 0; j < advancedFilters.length; j++) {
              const f = advancedFilters[j];
              let tablePart = safeTable;
              let columnPart = f.field;
              if (columnPart && columnPart.includes('.')) {
                const parts = columnPart.split('.');
                tablePart = parts[0].replace(/[^a-zA-Z0-9_]/g, '');
                columnPart = parts[1].replace(/[^a-zA-Z0-9_]/g, '');
              } else if (columnPart) {
                columnPart = columnPart.replace(/[^a-zA-Z0-9_]/g, '');
              } else {
                continue;
              }

              const isJoinedStr = rawQueryStr.includes(`join "${tablePart.toLowerCase()}"`) || rawQueryStr.includes(`join ${tablePart.toLowerCase()}`);
              const isJoinedCli = (joins || []).some((j) => {
                 return j.to === tablePart || j.from === tablePart || j.toTable === tablePart || j.table === tablePart;
              });

              if (tablePart === safeTable || isJoinedStr || isJoinedCli) {
                  let sqlTable = dbType === 'oracle' ? tablePart.toUpperCase() : tablePart;
                  let sqlColumn = dbType === 'oracle' ? columnPart.toUpperCase() : columnPart;
                const logicOp = advClauses.length > 0 ? (f.logic === 'OR' ? ' OR ' : ' AND ') : '';
                const op = f.operator || '=';
                
                if (op === 'between') {
                  advClauses.push(`${logicOp}("${sqlTable}"."${sqlColumn}" BETWEEN $${i} AND $${i+1})`);
                  params.push(f.value, f.value2);
                  i += 2;
                } else if (['=', '>', '<', '>=', '<='].includes(op)) {
                  advClauses.push(`${logicOp}("${sqlTable}"."${sqlColumn}" ${op} $${i})`);
                  params.push(f.value);
                  i++;
                }
              }
            }
            if (advClauses.length > 0) {
              advancedConditionsSql = `(${advClauses.join('')})`;
            }
          }

          if (filters && Object.keys(filters).length > 0) {
            for (const [key, value] of Object.entries(filters)) {
              if (value !== undefined && value !== '') {
                let tablePart = safeTable;
                let columnPart = key;
                if (key.includes('.')) {
                  const parts = key.split('.');
                  tablePart = parts[0].replace(/[^a-zA-Z0-9_]/g, '');
                  columnPart = parts[1].replace(/[^a-zA-Z0-9_]/g, '');
                } else {
                  columnPart = key.replace(/[^a-zA-Z0-9_]/g, '');
                }
                
                const isJoinedStr = rawQueryStr.includes(`join "${tablePart.toLowerCase()}"`) || rawQueryStr.includes(`join ${tablePart.toLowerCase()}`);
                const isJoinedCli = (joins || []).some((j) => {
                   return j.to === tablePart || j.from === tablePart || j.toTable === tablePart || j.table === tablePart;
                });
                
                if (tablePart === safeTable || isJoinedStr || isJoinedCli) {
                  let sqlTable = dbType === 'oracle' ? tablePart.toUpperCase() : tablePart;
                  let sqlColumn = dbType === 'oracle' ? columnPart.toUpperCase() : columnPart;
                  if (columnPart === 'id' || columnPart.endsWith('_id') || columnPart.endsWith('ID') || columnPart.endsWith('Id')) {
                    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
                    const isNumeric = /^\d+$/.test(value);
                    if (isUUID || isNumeric) {
                      conditions.push(`"${sqlTable}"."${sqlColumn}" = '${value}'`);
                    } else {
                      conditions.push(`"${sqlTable}"."${sqlColumn}" = $${i}`);
                      params.push(value);
                      i++;
                    }
                  } else {
                    if (dbType === 'oracle') {
                      conditions.push(`UPPER(TO_CHAR("${sqlTable}"."${sqlColumn}")) LIKE UPPER(:${i})`);
                    } else {
                      conditions.push(`CAST("${sqlTable}"."${sqlColumn}" AS text) ILIKE $${i}`);
                    }
                    params.push(`%${value}%`);
                    i++;
                  }
                }
              }
            }
          }

          if (conditions.length > 0 && advancedConditionsSql) {
            whereClause = ` WHERE ${advancedConditionsSql} AND (${conditions.join(' AND ')})`;
          } else if (conditions.length > 0) {
            whereClause = ` WHERE ${conditions.join(' AND ')}`;
          } else if (advancedConditionsSql) {
            whereClause = ` WHERE ${advancedConditionsSql}`;
          }

          if (payload.payload.query) {
            sql = payload.payload.query;
            if (whereClause) {
               if (sql.includes('__WHERE_PLACEHOLDER__')) {
                 sql = sql.replace('__WHERE_PLACEHOLDER__', whereClause);
               } else {
                 sql += (sql.toLowerCase().includes(' where ') ? ' AND ' + conditions.join(' AND ') : whereClause);
               }
            } else {
               sql = sql.replace('__WHERE_PLACEHOLDER__', '');
            }
          } else {
            sql = `SELECT COUNT(*) as total FROM "${safeTable}"`;
            if (whereClause) sql += whereClause;
          }

          if (endUser) sql = applyToSelect(sql, access, { dbType });

          if (dbType === 'oracle') {
            sql = sql.replace(/\$(\d+)/g, ':$1');
            sql = sql.replace(/"([a-zA-Z0-9_]+)"/g, (m, p1) => `"${p1.toUpperCase()}"`);
          }

          console.log(chalk.cyan(`[ SQL ] Executando COUNT: ${sql}`));
          
          if (dbType === 'oracle') {
            const oraRes = await oracleConnection.execute(sql, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
            // Parse any string columns produced by JSON_OBJECT(* RETURNING CLOB) subqueries
            // so the front-end receives proper objects instead of raw JSON strings.
            const parsedRows = (oraRes.rows || []).map(row => {
              const normalizedRow = {};
              for (const [k, v] of Object.entries(row)) {
                const lowerK = k.toLowerCase();
                if (typeof v === 'string' && v.trimStart().startsWith('{') && v.trimEnd().endsWith('}')) {
                  try { normalizedRow[lowerK] = JSON.parse(v); } catch (_) { normalizedRow[lowerK] = v; }
                } else {
                  normalizedRow[lowerK] = v;
                }
              }
              return normalizedRow;
            });
            result = { rows: parsedRows };
          } else {
            result = await pgClient.query(sql, params);
          }
          
          const totalRows = result.rows.length > 0 ? parseInt(result.rows[0].total || result.rows[0].TOTAL || result.rows[0].count || 0) : 0;
          console.log(chalk.green(`[ OK ] COUNT: Retornou total de ${totalRows} linhas.`));
          cliDbLogger.logCount(safeTable, sql, totalRows, null);
          
          result.totalRows = totalRows; // We will extract this at the end
        } else if (action === 'raw_sql') {
          sql = payload.payload.query;
          if (dbType === 'oracle') {
            sql = sql.replace(/\$(\d+)/g, ':$1');
            sql = sql.replace(/"([a-zA-Z0-9_]+)"/g, (m, p1) => `"${p1.toUpperCase()}"`);
          }
          console.log(chalk.cyan(`[ SQL ] Executando RAW SQL: ${sql}`));
          
          if (dbType === 'oracle') {
            const oraRes = await oracleConnection.execute(sql, [], { outFormat: oracledb.OUT_FORMAT_OBJECT, autoCommit: true });
            const parsedRows = (oraRes.rows || []).map(row => {
              const normalizedRow = {};
              for (const [k, v] of Object.entries(row)) {
                normalizedRow[k.toLowerCase()] = v;
              }
              return normalizedRow;
            });
            result = { rows: parsedRows, rowsAffected: oraRes.rowsAffected };
          } else {
            result = await pgClient.query(sql);
            if (result && !result.rows && Array.isArray(result)) {
               result = { rows: result };
            } else if (result && result.rowCount !== undefined) {
               result.rowsAffected = result.rowCount;
               if (!result.rows) result.rows = [];
            }
          }
          console.log(chalk.green(`[ OK ] RAW SQL: Sucesso.`));
          cliDbLogger.logSelect('raw_sql', sql, result.rows ? result.rows.length : 0, null);
        } else if (action === 'validate_login') {
          const { config, credentials } = payload.payload;
          if (!config) {
            throw new Error('Configuração de autenticação não encontrada para o projeto.');
          }
          const { db_table_name, db_email_column, db_password_column, db_password_hash_type, auth_type } = config;
          const { email, password } = credentials || {};

          if (auth_type === 'ldap') {
            if (!configLdap || !configLdap.enabled) {
              throw new Error('Integração LDAP não está ativada no metabuilder.config.json local do Agente CLI.');
            }

            console.log(chalk.gray(`[ LDAP ] Autenticando usuário: ${email}`));
            
            const authenticateLdap = () => new Promise((resolve, reject) => {
               const client = ldap.createClient({ url: configLdap.url });
               
               client.on('error', (err) => {
                 reject(new Error(`Erro de conexão com o LDAP: ${err.message}`));
               });

               client.bind(configLdap.bindDn, configLdap.bindPassword, (err) => {
                 if (err) return reject(new Error(`Falha no bind de serviço LDAP: ${err.message}`));
                 
                 const filter = configLdap.searchFilter.replace('{{username}}', email);
                 const opts = {
                   filter,
                   scope: 'sub',
                   attributes: ['dn', 'cn', 'mail', 'sAMAccountName']
                 };
                 
                 client.search(configLdap.baseDn, opts, (err, res) => {
                   if (err) return reject(new Error(`Falha na busca LDAP: ${err.message}`));
                   
                   let userDn = null;
                   let userData = null;

                   res.on('searchEntry', (entry) => {
                     userDn = entry.objectName || entry.dn;
                     userData = entry.object;
                   });

                   res.on('error', (err) => {
                     reject(new Error(`Erro na pesquisa LDAP: ${err.message}`));
                   });

                   res.on('end', (result) => {
                     if (result.status !== 0) return reject(new Error('Falha na conclusão da pesquisa LDAP'));
                     if (!userDn) return reject(new Error('Usuário não encontrado no servidor AD/LDAP corporativo.'));

                     // Bind como o usuário para checar a senha
                     const userClient = ldap.createClient({ url: configLdap.url });
                     userClient.on('error', () => {});
                     userClient.bind(userDn, password, (err) => {
                       if (err) {
                         userClient.unbind();
                         return reject(new Error('Senha incorreta'));
                       }
                       
                       userClient.unbind();
                       client.unbind();
                       resolve({
                         email: userData.mail || email,
                         name: userData.cn || userData.sAMAccountName || email,
                         external_id: userDn,
                         role: 'admin' // default para login LDAP, roles seriam geridas no studio
                       });
                     });
                   });
                 });
               });
            });

            const user = await authenticateLdap();
            result = { rows: [user] };
            console.log(chalk.green(`[ OK ] LOGIN LDAP: Usuário '${email}' autenticado com sucesso via rede corporativa.`));
          } else {
            if (!db_table_name || !db_email_column || !db_password_column) {
              throw new Error('Mapeamento do banco legado incompleto. Configure a tabela e colunas de e-mail/senha no Studio.');
            }

            const safeTable = db_table_name.replace(/[^a-zA-Z0-9_]/g, '');
            const safeEmailCol = db_email_column.replace(/[^a-zA-Z0-9_]/g, '');
            const safePasswordCol = db_password_column.replace(/[^a-zA-Z0-9_]/g, '');

            const sqlTable = dbType === 'oracle' ? safeTable.toUpperCase() : safeTable;
            const sqlEmailCol = dbType === 'oracle' ? safeEmailCol.toUpperCase() : safeEmailCol;

            sql = `SELECT * FROM "${sqlTable}" WHERE "${sqlEmailCol}" = $1`;
            params = [email];
            if (dbType === 'oracle') {
              sql = sql.replace(/\$(\d+)/g, ':$1');
              sql = sql.replace(/"([a-zA-Z0-9_]+)"/g, (m, p1) => `"${p1.toUpperCase()}"`);
            }
            
            console.log(chalk.gray(`[ SQL ] Buscando usuário: ${sql}`));
            let selectResult;
            if (dbType === 'oracle') {
              const oraRes = await oracleConnection.execute(sql, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
              selectResult = { rows: oraRes.rows || [] };
            } else {
              selectResult = await pgClient.query(sql, params);
            }
            
            if (selectResult.rows.length === 0) {
              throw new Error('Usuário não encontrado');
            }

            const userRow = selectResult.rows[0];
            const dbPassword = userRow[safePasswordCol] ?? userRow[safePasswordCol.toUpperCase()] ?? userRow[safePasswordCol.toLowerCase()];
            let isMatch = false;

            if (db_password_hash_type === 'plain') {
              isMatch = (password === dbPassword);
            } else if (db_password_hash_type === 'md5') {
              const hash = crypto.createHash('md5').update(password).digest('hex');
              isMatch = (hash === dbPassword);
            } else if (db_password_hash_type === 'sha256') {
              const hash = crypto.createHash('sha256').update(password).digest('hex');
              isMatch = (hash === dbPassword);
            } else if (db_password_hash_type === 'bcrypt') {
              isMatch = bcrypt.compareSync(password, dbPassword);
            } else {
              throw new Error(`Tipo de hash não suportado: ${db_password_hash_type}`);
            }

            if (!isMatch) {
              throw new Error('Senha incorreta');
            }

            const userObj = { ...userRow };
            delete userObj[safePasswordCol];
            delete userObj[safePasswordCol.toUpperCase()];
            delete userObj[safePasswordCol.toLowerCase()];

            // Adiciona aliases em minúsculo para bancos como Oracle cujos identificadores vêm todos em maiúsculo
            for (const [k, v] of Object.entries(userRow)) {
              const lowerKey = k.toLowerCase();
              if (!(lowerKey in userObj) && lowerKey !== safePasswordCol.toLowerCase()) {
                userObj[lowerKey] = v;
              }
            }
            
            // Se for N to N, precisamos buscar o papel na tabela de junção
            if (config.db_user_groups_type === 'n_to_n' && config.db_user_roles_table) {
              const safeUrTable = config.db_user_roles_table.replace(/[^a-zA-Z0-9_]/g, '');
              const safeUrUserCol = (config.db_user_roles_user_id_column || 'user_id').replace(/[^a-zA-Z0-9_]/g, '');
              const safeUrRoleCol = (config.db_user_roles_role_id_column || 'role_id').replace(/[^a-zA-Z0-9_]/g, '');
              const targetRoleKey = config.db_user_role_column || 'role_id'; // Chave esperada pelo frontend
              
              const sqlUrTable = dbType === 'oracle' ? safeUrTable.toUpperCase() : safeUrTable;
              const sqlUrUserCol = dbType === 'oracle' ? safeUrUserCol.toUpperCase() : safeUrUserCol;
              const sqlUrRoleCol = dbType === 'oracle' ? safeUrRoleCol.toUpperCase() : safeUrRoleCol;

              const pkCol = 'id'; // assumindo que id_local se mapeie primariamente via id ou similar. O ideal seria o frontend passar, mas 'id' atende a maioria.
              const userIdVal = userObj[pkCol] || userObj['ID'] || userObj['Id'] || userObj['id'];

              if (userIdVal) {
                const urSql = dbType === 'oracle' 
                  ? `SELECT "${sqlUrRoleCol}" FROM "${sqlUrTable}" WHERE "${sqlUrUserCol}" = :1` 
                  : `SELECT "${safeUrRoleCol}" FROM "${safeUrTable}" WHERE "${safeUrUserCol}" = $1`;
                
                try {
                  let urResult;
                  if (dbType === 'oracle') {
                    const oraUrRes = await oracleConnection.execute(urSql, [userIdVal], { outFormat: oracledb.OUT_FORMAT_OBJECT });
                    urResult = { rows: oraUrRes.rows || [] };
                  } else {
                    urResult = await pgClient.query(urSql, [userIdVal]);
                  }
                  
                  if (urResult.rows.length > 0) {
                    const foundRole = urResult.rows[0][sqlUrRoleCol] ?? urResult.rows[0][safeUrRoleCol] ?? urResult.rows[0][safeUrRoleCol.toUpperCase()] ?? urResult.rows[0][safeUrRoleCol.toLowerCase()];
                    userObj[targetRoleKey] = foundRole;
                    userObj[targetRoleKey.toLowerCase()] = foundRole;
                  }
                } catch (urErr) {
                  console.error(chalk.yellow(`[ AVISO ] Falha ao buscar papel N:N para o usuário '${email}': ${urErr.message}`));
                }
              }
            }
            
            result = { rows: [userObj] };
            console.log(chalk.green(`[ OK ] LOGIN: Usuário '${email}' autenticado com sucesso.`));
          }
        }
        else if (action === 'get_users') {
          const { config, limit = 100, offset = 0 } = payload.payload;
          if (!config) {
            throw new Error('Configuração de autenticação não encontrada para o projeto.');
          }
          const { db_table_name, db_email_column, db_password_column } = config;

          if (!db_table_name || !db_email_column) {
            throw new Error('Mapeamento do banco legado incompleto.');
          }

          const safeTable = db_table_name.replace(/[^a-zA-Z0-9_]/g, '');
          const safeEmailCol = db_email_column.replace(/[^a-zA-Z0-9_]/g, '');

          if (dbType === 'oracle') {
            sql = `SELECT * FROM "${safeTable}" ORDER BY "${safeEmailCol}" ASC OFFSET :1 ROWS FETCH NEXT :2 ROWS ONLY`;
            params = [offset, limit];
          } else {
            sql = `SELECT * FROM "${safeTable}" ORDER BY "${safeEmailCol}" ASC LIMIT $1 OFFSET $2`;
            params = [limit, offset];
          }
          
          console.log(chalk.gray(`[ SQL ] Buscando usuários: ${sql}`));
          let selectResult;
          if (dbType === 'oracle') {
            const oraRes = await oracleConnection.execute(sql, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
            selectResult = { rows: oraRes.rows };
          } else {
            selectResult = await pgClient.query(sql, params);
          }
          
          let safeRows = selectResult.rows;
          if (db_password_column) {
             const safePasswordCol = db_password_column.replace(/[^a-zA-Z0-9_]/g, '');
             safeRows = safeRows.map(row => {
               const userObj = { ...row };
               delete userObj[safePasswordCol];
               return userObj;
             });
          }

          result = { rows: safeRows };
          console.log(chalk.green(`[ OK ] GET_USERS: Retornou ${safeRows.length} usuários.`));
        }
        else if (action === 'insert') {
          let currentData = { ...(payload.payload.data || {}) }; // { coluna: "valor" }

          // Remove any nested objects/arrays from payload data before attempting SQL
          for (const [k, v] of Object.entries(currentData)) {
            if (v !== null && typeof v === 'object') {
              delete currentData[k];
            }
          }
          
          if (dbType === 'oracle') {
            const upperData = {};
            for (const [k, v] of Object.entries(currentData)) {
              upperData[k.toUpperCase()] = v;
            }
            currentData = upperData;
          }

          let insertResult = null;
          let insertAttempts = 0;
          const MAX_INSERT_RETRIES = 5;

          while (insertAttempts < MAX_INSERT_RETRIES) {
            insertAttempts++;
            const colNames = Object.keys(currentData);

            if (colNames.length === 0) {
              console.log(chalk.yellow(`[ AVISO ] Nenhuma coluna restante para INSERT em '${safeTable}'. INSERT ignorado.`));
              result = { rows: [] };
              break;
            }

            const keys = colNames.map(k => `"${k.replace(/[^a-zA-Z0-9_]/g, '')}"`);
            const values = Object.values(currentData);
            let placeholders;
            
            if (dbType === 'oracle') {
              placeholders = values.map((val, i) => {
                if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}.*)?Z?$/.test(val)) {
                  values[i] = val.substring(0, 19).replace('T', ' ');
                  return `TO_TIMESTAMP(:${i + 1}, 'YYYY-MM-DD HH24:MI:SS')`;
                }
                return `:${i + 1}`;
              });
              const sqlTable = safeTable.toUpperCase();
              sql = `INSERT INTO "${sqlTable}" (${keys.join(', ')}) VALUES (${placeholders.join(', ')})`;
            } else {
              placeholders = values.map((_, i) => `$${i + 1}`);
              sql = `INSERT INTO "${safeTable}" (${keys.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`;
            }
            
            params = values;
            
            console.log(chalk.gray(`[ SQL ] Executando: ${sql}`));
            console.log(chalk.gray(`[ SQL ] Params: ${JSON.stringify(params)}`));

            try {
              if (dbType === 'oracle') {
                // Pede o ROWID da linha inserida para devolver a linha completa — inclusive a PK gerada por DEFAULT no banco.
                // Sem isso o cliente não descobre o ID do registro novo (o Postgres já devolve via RETURNING *).
                let insertedRows = [];
                let insertedWithReturning = false;
                try {
                  const execRes = await oracleConnection.execute(
                    sql + ' RETURNING ROWID INTO :' + (params.length + 1),
                    [...params, { type: oracledb.STRING, dir: oracledb.BIND_OUT }],
                    { autoCommit: true }
                  );
                  insertedWithReturning = true;
                  const out = Array.isArray(execRes.outBinds) ? execRes.outBinds[0] : null;
                  const rid = Array.isArray(out) ? out[0] : out;
                  if (rid) {
                    try {
                      const sel = await oracleConnection.execute(
                        'SELECT * FROM "' + safeTable.toUpperCase() + '" WHERE ROWID = :1',
                        [rid],
                        { outFormat: oracledb.OUT_FORMAT_OBJECT }
                      );
                      insertedRows = sel.rows || [];
                    } catch (selErr) {
                      console.log(chalk.yellow('[ AVISO ] INSERT feito, mas não foi possível reler a linha inserida: ' + selErr.message));
                    }
                  }
                } catch (retErr) {
                  const m = retErr.message || '';
                  // Erros de coluna/DEFAULT são tratados pelo laço de tentativas abaixo (removem a coluna e repetem)
                  if (insertedWithReturning || /ORA-00904|DEFAULT/i.test(m)) throw retErr;
                  // Demais falhas do RETURNING (ex.: tabela sem ROWID): tenta o INSERT simples, como antes
                  await oracleConnection.execute(sql, params, { autoCommit: true });
                }
                insertResult = { rows: insertedRows };
              } else {
                insertResult = await pgClient.query(sql, params);
              }
              result = insertResult;
              break; // Sucesso — sai do loop
            } catch (insertErr) {
              const errMsg = insertErr.message || '';
              const oraInvalidColMatch = errMsg.match(/ORA-00904:\s*["\u201c\u201d]?([^:"\u201c\u201d\s]+)["\u201c\u201d]?/i);
              const genColMatch = errMsg.match(/["\u201c\u201d]([^"\u201c\u201d]+)["\u201c\u201d]/);
              const isGenColError = errMsg.includes('DEFAULT') && genColMatch;
              const pgColNotExistMatch = (insertErr.code === '42703' || /does not exist|não existe/i.test(errMsg)) && errMsg.match(/(?:column|coluna)\s+["\u201c\u201d]([^"\u201c\u201d]+)["\u201c\u201d]/i);
              const mysqlColMatch = errMsg.match(/Unknown column\s+'([^']+)'/i);

              let badCol = null;
              if (oraInvalidColMatch) {
                badCol = Object.keys(currentData).find(k => k.toLowerCase() === oraInvalidColMatch[1].toLowerCase()) || oraInvalidColMatch[1];
                console.log(chalk.yellow(`[ AVISO ] Coluna "${badCol}" é inválida no Oracle (ORA-00904) — removendo e repetindo INSERT (tentativa ${insertAttempts})...`));
              } else if (isGenColError) {
                badCol = Object.keys(currentData).find(k => k.toLowerCase() === genColMatch[1].toLowerCase()) || genColMatch[1];
                console.log(chalk.yellow(`[ AVISO ] Coluna "${badCol}" é GENERATED — removendo e repetindo INSERT (tentativa ${insertAttempts})...`));
              } else if (pgColNotExistMatch) {
                badCol = Object.keys(currentData).find(k => k.toLowerCase() === pgColNotExistMatch[1].toLowerCase()) || pgColNotExistMatch[1];
                console.log(chalk.yellow(`[ AVISO ] Coluna "${badCol}" não existe no Postgres (42703) — removendo e repetindo INSERT (tentativa ${insertAttempts})...`));
              } else if (mysqlColMatch) {
                badCol = Object.keys(currentData).find(k => k.toLowerCase() === mysqlColMatch[1].toLowerCase()) || mysqlColMatch[1];
                console.log(chalk.yellow(`[ AVISO ] Coluna "${badCol}" não existe no MySQL (1054) — removendo e repetindo INSERT (tentativa ${insertAttempts})...`));
              }

              if (badCol) {
                delete currentData[badCol];
              } else {
                throw insertErr;
              }
            }
          }

          if (!result) {
            throw new Error(`Não foi possível executar o INSERT após ${MAX_INSERT_RETRIES} tentativas.`);
          }

          if (bpmEngine && result.rows && result.rows.length > 0) {
            bpmEngine.processEvent(safeTable, 'INSERT', (dbType === 'oracle' ? lowerKeys(result.rows[0]) : result.rows[0]), null, bpmActor).then(async (bpmMessages) => {
              let finalData = result.rows[0];
              try {
                const insertedId = lowerKeys(result.rows[0]).id;
                if (insertedId !== undefined && insertedId !== null) {
                  const fresh = await readRowById(dbAdapter, safeTable, 'id', insertedId);
                  if (fresh) finalData = fresh;
                }
              } catch (e) {
                console.error('[BPM] Falha ao re-buscar dados inseridos:', e.message);
              }
              router.broadcast('bpm_workflow_completed', { table: safeTable, action: 'INSERT', data: finalData });
              if (replyTo && bpmMessages && bpmMessages.length) router.reply(replyTo, 'bpm_user_message', { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, messages: bpmMessages });
            }).catch(err => {
              console.error(chalk.red(`[BPM] Erro ao processar INSERT:`), err);
            });
          }
          console.log(chalk.green(`[ OK ] INSERT: 1 linha criada.`));
          cliDbLogger.logInsert(safeTable, sql, null);
        }
        else if (action === 'update') {
          const { idColumn, idValue, data } = payload.payload;
          const safeIdCol = dbType === 'oracle'
            ? idColumn.replace(/[^a-zA-Z0-9_]/g, '').toUpperCase()
            : idColumn.replace(/[^a-zA-Z0-9_]/g, '');

          // Detecta e remove colunas GENERATED ALWAYS AS ou colunas inválidas antes de executar o UPDATE.
          // Faz até 5 tentativas removendo automaticamente a coluna rejeitada pelo banco.
          let currentData = { ...data };

          // Remove any nested objects/arrays from payload data before attempting SQL
          for (const [k, v] of Object.entries(currentData)) {
            if (v !== null && typeof v === 'object') {
              delete currentData[k];
            }
          }

          if (dbType === 'oracle') {
            const upperData = {};
            for (const [k, v] of Object.entries(currentData)) {
              upperData[k.toUpperCase()] = v;
            }
            currentData = upperData;
          }
          // registro que aguarda aprovação (com a trava ligada) não é editado: vale na GRAVAÇÃO porque o "Antes de editar" é chamado pela tela
          if (bpmEngine) await bpmEngine.assertWriteAllowed(safeTable, data, idValue);
          // Gatilho "Restringir a um campo" (De/Para): precisa do registro como era ANTES da edição. Só lê quando algum fluxo pede.
          let bpmOldRow = null;
          try {
            if (bpmEngine && await bpmEngine.needsOldRow(safeTable)) {
              if (dbType === 'oracle') {
                const o = await oracleConnection.execute(`SELECT * FROM "${safeTable.toUpperCase()}" WHERE "${safeIdCol}" = :1`, [idValue], { outFormat: oracledb.OUT_FORMAT_OBJECT });
                bpmOldRow = (o.rows && o.rows[0]) || null;
              } else {
                const o = await pgClient.query(`SELECT * FROM "${safeTable}" WHERE "${safeIdCol}" = $1`, [idValue]);
                bpmOldRow = o.rows[0] || null;
              }
            }
          } catch (e) {
            console.error('[BPM] Falha ao ler o registro anterior à edição:', e.message);
          }
          let updateResult = null;
          let updateAttempts = 0;
          let oraUpdatedRow = null; // Oracle: a linha relida depois do UPDATE (não há RETURNING *)
          const MAX_UPDATE_RETRIES = 5;

          while (updateAttempts < MAX_UPDATE_RETRIES) {
            updateAttempts++;
            const colNames = Object.keys(currentData);

            if (colNames.length === 0) {
              console.log(chalk.yellow(`[ AVISO ] Nenhuma coluna atualizável restante para '${safeTable}'. UPDATE ignorado.`));
              result = { rows: [] };
              break;
            }

            const keys = colNames.map(k => `"${k.replace(/[^a-zA-Z0-9_]/g, '')}"`);
            const values = Object.values(currentData);
            let setClause;
            if (dbType === 'oracle') {
              setClause = keys.map((key, i) => {
                const val = values[i];
                if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}.*)?Z?$/.test(val)) {
                  values[i] = val.substring(0, 19).replace('T', ' ');
                  return `${key} = TO_TIMESTAMP(:${i + 1}, 'YYYY-MM-DD HH24:MI:SS')`;
                }
                return `${key} = :${i + 1}`;
              }).join(', ');
              const sqlTable = safeTable.toUpperCase();
              sql = `UPDATE "${sqlTable}" SET ${setClause} WHERE "${safeIdCol}" = :${values.length + 1}`;
            } else {
              setClause = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
              sql = `UPDATE "${safeTable}" SET ${setClause} WHERE "${safeIdCol}" = $${values.length + 1} RETURNING *`;
            }
            params = [...values, idValue];

            console.log(chalk.gray(`[ SQL ] Executando: ${sql}`));
            console.log(chalk.gray(`[ SQL ] Params: ${JSON.stringify(params)}`));

            try {
              if (dbType === 'oracle') {
                 await oracleConnection.execute(sql, params, { autoCommit: true });
                 updateResult = { rows: [] };
                 oraUpdatedRow = bpmEngine ? await readRowById(dbAdapter, safeTable, safeIdCol, idValue) : null;
              } else {
                 updateResult = await pgClient.query(sql, params);
              }
              result = updateResult;
              const updatedRow = oraUpdatedRow || (result.rows && result.rows[0]);
              if (bpmEngine && updatedRow) {
                bpmEngine.processEvent(safeTable, 'UPDATE', updatedRow, bpmOldRow, bpmActor).then(async (bpmMessages) => {
                  let finalData = updatedRow;
                  try {
                    const fresh = await readRowById(dbAdapter, safeTable, safeIdCol, idValue);
                    if (fresh) finalData = fresh;
                  } catch (e) {
                    console.error('[BPM] Falha ao re-buscar dados atualizados:', e.message);
                  }

                  router.broadcast('bpm_workflow_completed', { table: safeTable, action: 'UPDATE', data: finalData });
                  if (replyTo && bpmMessages && bpmMessages.length) router.reply(replyTo, 'bpm_user_message', { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, messages: bpmMessages });
                }).catch(err => {
                  console.error(chalk.red(`[BPM] Erro ao processar UPDATE:`), err);
                });
              }
              console.log(chalk.green(`[ OK ] UPDATE: 1 linha atualizada.`));
              cliDbLogger.logUpdate(safeTable, sql, null);
              break; // Sucesso — sai do loop
            } catch (updateErr) {
              const errMsg = updateErr.message || '';
              const oraInvalidColMatch = errMsg.match(/ORA-00904:\s*["\u201c\u201d]?([^:"\u201c\u201d\s]+)["\u201c\u201d]?/i);
              const genColMatch = errMsg.match(/["\u201c\u201d]([^"\u201c\u201d]+)["\u201c\u201d]/);
              const isGenColError = errMsg.includes('DEFAULT') && genColMatch;
              const pgColNotExistMatch = (updateErr.code === '42703' || /does not exist|não existe/i.test(errMsg)) && errMsg.match(/(?:column|coluna)\s+["\u201c\u201d]([^"\u201c\u201d]+)["\u201c\u201d]/i);
              const mysqlColMatch = errMsg.match(/Unknown column\s+'([^']+)'/i);

              let badCol = null;
              if (oraInvalidColMatch) {
                badCol = Object.keys(currentData).find(k => k.toLowerCase() === oraInvalidColMatch[1].toLowerCase()) || oraInvalidColMatch[1];
                console.log(chalk.yellow(`[ AVISO ] Coluna "${badCol}" é inválida no Oracle (ORA-00904) — removendo e repetindo UPDATE (tentativa ${updateAttempts})...`));
              } else if (isGenColError) {
                badCol = Object.keys(currentData).find(k => k.toLowerCase() === genColMatch[1].toLowerCase()) || genColMatch[1];
                console.log(chalk.yellow(`[ AVISO ] Coluna "${badCol}" é GENERATED — removendo e repetindo UPDATE (tentativa ${updateAttempts})...`));
              } else if (pgColNotExistMatch) {
                badCol = Object.keys(currentData).find(k => k.toLowerCase() === pgColNotExistMatch[1].toLowerCase()) || pgColNotExistMatch[1];
                console.log(chalk.yellow(`[ AVISO ] Coluna "${badCol}" não existe no Postgres (42703) — removendo e repetindo UPDATE (tentativa ${updateAttempts})...`));
              } else if (mysqlColMatch) {
                badCol = Object.keys(currentData).find(k => k.toLowerCase() === mysqlColMatch[1].toLowerCase()) || mysqlColMatch[1];
                console.log(chalk.yellow(`[ AVISO ] Coluna "${badCol}" não existe no MySQL (1054) — removendo e repetindo UPDATE (tentativa ${updateAttempts})...`));
              }

              if (badCol) {
                delete currentData[badCol];
                // Continua para a próxima tentativa
              } else {
                // Erro não relacionado a coluna — relança para o catch externo
                throw updateErr;
              }
            }
          }

          if (!result) {
            throw new Error(`Não foi possível executar o UPDATE após ${MAX_UPDATE_RETRIES} tentativas.`);
          }
        }
        else if (action === 'delete') {
          const { idColumn, idValue } = payload.payload;
          const safeIdCol = dbType === 'oracle'
            ? (idColumn || 'id').replace(/[^a-zA-Z0-9_]/g, '').toUpperCase()
            : (idColumn || 'id').replace(/[^a-zA-Z0-9_]/g, '');
          
          let deletedRowData = { [safeIdCol]: idValue };
          let preDeleteRow = null; // Oracle: a linha lida antes do DELETE (não há RETURNING *)
          let heldDelete = null; // "Aguardar aprovação" nível 2: a exclusão ficou retida na tarefa e NÃO é executada

          // Gatilho "Antes de Excluir": fluxo síncrono que pode bloquear a exclusão
          if (bpmEngine) {
            let currentRow = { [safeIdCol]: idValue };
            try {
              if (dbType === 'oracle') {
                const oraSel = await oracleConnection.execute(`SELECT * FROM "${safeTable.toUpperCase()}" WHERE "${safeIdCol}" = :1`, [idValue], { outFormat: oracledb.OUT_FORMAT_OBJECT });
                if (oraSel.rows && oraSel.rows[0]) {
                  currentRow = Object.fromEntries(Object.entries(oraSel.rows[0]).map(([k, v]) => [k.toLowerCase(), v]));
                  preDeleteRow = currentRow;
                }
              } else {
                const pgSel = await pgClient.query(`SELECT * FROM "${safeTable}" WHERE "${safeIdCol}" = $1`, [idValue]);
                if (pgSel.rows[0]) currentRow = pgSel.rows[0];
              }
            } catch (selErr) {
              console.error(chalk.yellow(`[BPM] Não foi possível ler o registro antes de excluir: ${selErr.message}`));
            }
            const syncResult = await bpmEngine.processSyncEvent(safeTable, 'BEFORE_DELETE', currentRow, null, bpmActor);
            if (!syncResult.success) {
              throw new Error(syncResult.error || 'Exclusão bloqueada pelo fluxo BPM.');
            }
            if (syncResult.held) heldDelete = { taskId: syncResult.held.taskId, message: syncResult.message };
          }

          if (heldDelete) {
            result = { rows: [{ _bpmHeld: heldDelete.taskId, _bpmMessage: heldDelete.message }] };
            console.log(chalk.green(`[ OK ] DELETE retido para aprovação (tarefa ${heldDelete.taskId}).`));
          } else {
            if (dbType === 'oracle') {
              const sqlTable = safeTable.toUpperCase();
              sql = `DELETE FROM "${sqlTable}" WHERE "${safeIdCol}" = :1`;
              params = [idValue];
              
              console.log(chalk.gray(`[ SQL ] Executando: ${sql}`));
              console.log(chalk.gray(`[ SQL ] Params: ${JSON.stringify(params)}`));

              await oracleConnection.execute(sql, params, { autoCommit: true });
              result = { rows: [] };
              if (preDeleteRow) deletedRowData = preDeleteRow;
            } else {
              sql = `DELETE FROM "${safeTable}" WHERE "${safeIdCol}" = $1 RETURNING *`;
              params = [idValue];
              
              console.log(chalk.gray(`[ SQL ] Executando: ${sql}`));
              console.log(chalk.gray(`[ SQL ] Params: ${JSON.stringify(params)}`));

              result = await pgClient.query(sql, params);
              if (result.rows.length > 0) {
                deletedRowData = result.rows[0];
              }
            }
            console.log(chalk.green(`[ OK ] DELETE: 1 linha removida.`));
            cliDbLogger.logDelete(safeTable, sql, null);

            if (bpmEngine) {
              bpmEngine.processEvent(safeTable, 'DELETE', deletedRowData, null, bpmActor).then((bpmMessages) => {
                if (replyTo && bpmMessages && bpmMessages.length) router.reply(replyTo, 'bpm_user_message', { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, messages: bpmMessages });
              }).catch(err => {
                console.error(chalk.red(`[BPM] Erro ao processar DELETE:`), err);
              });
            }
          }
        } else if (action === 'execute_custom') {
          sql = payload.payload.query || payload.payload.sql;
          params = payload.payload.params || [];
          
          if (!sql) {
            throw new Error('Query SQL não fornecida para a ação customizada.');
          }

          // usuário final: cada comando é conferido (permissões das tabelas) e recebe a regra de acesso por linha
          if (endUser) sql = guardCustom(sql, access, { dbType });

          if (dbType === 'oracle') {
            sql = sql.replace(/\$(\d+)/g, ':$1');
          }

          console.log(chalk.gray(`[ SQL ] Executando Custom Action: ${sql}`));
          let execResult;
          if (dbType === 'oracle') {
            const oraRes = await oracleConnection.execute(sql, params, { autoCommit: true, outFormat: oracledb.OUT_FORMAT_OBJECT });
            execResult = { rows: oraRes.rows || [] };
          } else {
            execResult = await pgClient.query(sql, params);
          }
          result = execResult;
          console.log(chalk.green(`[ OK ] CUSTOM ACTION executada.`));
          cliDbLogger.logCustom(safeTable, sql, null);
        } else if (action === 'trigger_bpm') {
          const { workflows, rowData, tableName } = payload.payload;
          const safeTable = (tableName || table || '').replace(/[^a-zA-Z0-9_]/g, '');
          let customBpmMessages = [];

          if (workflows && workflows.length > 0 && bpmEngine) {
             customBpmMessages = await bpmEngine.processCustomAction(workflows, safeTable, rowData, bpmActor);
          }
          
          let finalData = rowData;
          try {
             const pkValue = rowData.id || rowData.ID || rowData.Id;
             if (pkValue) {
               const fresh = await readRowById(dbAdapter, safeTable, 'id', pkValue);
               if (fresh) finalData = fresh;
             }
          } catch(e) {
             console.error('[BPM] Falha ao re-buscar dados atualizados:', e.message);
          }
          
          router.broadcast('bpm_workflow_completed', { table: safeTable, action: 'CUSTOM', data: finalData });
          { const bpmMessages = customBpmMessages; if (replyTo && bpmMessages && bpmMessages.length) router.reply(replyTo, 'bpm_user_message', { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, messages: bpmMessages }); }
          
          result = { rows: [] };
          console.log(chalk.green(`[ OK ] BPM TRIGGER ACTION executada para fluxos customizados.`));
        } else if (action === 'trigger_bpm_sync') {
          const { tableName, eventType, rowData } = payload.payload;
          const safeTable = (tableName || table || '').replace(/[^a-zA-Z0-9_]/g, '');
          
          if (!bpmEngine) {
            result = { rows: [rowData] }; // Fallback
          } else {
            // "Antes de editar" com restrição a um campo (De/Para): lê o registro como está hoje no banco para comparar com o que veio do formulário
            let syncOldRow = null;
            try {
              const pkValue = rowData && (rowData.id !== undefined ? rowData.id : (rowData.ID !== undefined ? rowData.ID : rowData.Id));
              if (String(eventType).toUpperCase() === 'BEFORE_UPDATE' && pkValue !== undefined && pkValue !== null && await bpmEngine.needsOldRow(safeTable)) {
                if (dbType === 'oracle') {
                  const o = await oracleConnection.execute(`SELECT * FROM "${safeTable.toUpperCase()}" WHERE "ID" = :1`, [pkValue], { outFormat: oracledb.OUT_FORMAT_OBJECT });
                  syncOldRow = (o.rows && o.rows[0]) || null;
                } else {
                  const o = await pgClient.query(`SELECT * FROM "${safeTable}" WHERE "id" = $1`, [pkValue]);
                  syncOldRow = o.rows[0] || null;
                }
              }
            } catch (e) {
              console.error('[BPM] Falha ao ler o registro anterior à edição:', e.message);
            }
            const syncResult = await bpmEngine.processSyncEvent(safeTable, eventType, rowData, syncOldRow, bpmActor);
            if (!syncResult.success) {
              // Bloqueio
              throw new Error(syncResult.error || 'Ação bloqueada pelo fluxo BPM.');
            }
            result = { rows: [syncResult.data] };
            if (syncResult.message) {
               result.rows[0]._bpmMessage = syncResult.message;
            }
            // retido (nível 2): a tela segue com a gravação normal, que o Agente captura e guarda na tarefa em vez de executar
            if (syncResult.held) result.rows[0]._bpmHeld = syncResult.held.taskId;
          }
          console.log(chalk.green(`[ OK ] BPM SYNC ACTION processada para evento ${eventType} em ${safeTable}.`));
        } else if (action === 'trigger_webhook') {
          // webhook de entrada: só o servidor (que conferiu o segredo do fluxo) envia isto; usuário final nunca
          if (endUser) throw new Error('Ação não permitida para usuário final.');
          if (!bpmEngine) throw new Error('Motor BPM indisponível neste agente.');
          await bpmEngine.processWebhook(payload.payload.workflowId, payload.payload.data);
          result = { rows: [{ ok: true }] };
          console.log(chalk.green(`[ OK ] Webhook processado para o fluxo ${payload.payload.workflowId}.`));
        } else if (action === 'help_feedback') {
          // voto "Isto ajudou?": só o servidor (que sabe quem é o usuário pela sessão) envia isto; nunca o navegador
          if (endUser) throw new Error('Ação não permitida para usuário final.');
          if (!dbAdapter) throw new Error('Sem conexão com o banco do projeto.');
          const saved = await saveHelpFeedback(dbAdapter, payload.payload.data || {});
          if (!saved.ok) {
            console.log(chalk.yellow(`[ AVISO ] Não foi possível criar a tabela mb_help_feedback (${saved.detail}). Peça ao DBA para executar:\n${saved.script}`));
            throw new Error('Não foi possível gravar o feedback: a tabela mb_help_feedback não existe e o usuário do banco não pode criá-la.');
          }
          result = { rows: [{ ok: true }] };
        } else if (action === 'read_help_feedback') {
          // leitura do feedback da ajuda: só membro do projeto (Studio), nunca usuário final
          if (endUser) throw new Error('Ação não permitida para usuário final.');
          if (!dbAdapter) throw new Error('Sem conexão com o banco do projeto.');
          result = { rows: [await readHelpFeedback(dbAdapter)] };
        } else if (['approval_list', 'approval_decide', 'approval_history', 'approval_admin_list', 'approval_cancel', 'approval_locks', 'approval_overview', 'approval_delegate', 'approval_users'].includes(action)) {
          // Aguardar aprovação: só o servidor envia (ele conferiu a sessão e assinou quem agiu e seus perfis); nunca o navegador
          if (endUser) throw new Error('Ação não permitida para usuário final.');
          if (!bpmEngine) throw new Error('O motor de automações não está ativo neste agente (sem conexão com o banco do projeto).');
          result = { rows: [await bpmEngine.approvalOp(action, payload.payload.data || {}, bpmActor)] };
          console.log(chalk.green(`[ OK ] ${action} processada.`));
        } else if (action === 'db_privileges') {
          // diagnóstico do poder do usuário do banco: só para membros do projeto (comando sem `access`)
          if (endUser) throw new Error('Ação não permitida para usuário final.');
          const readQuery = async (q) => dbType === 'oracle'
            ? ((await oracleConnection.execute(q, [], { outFormat: oracledb.OUT_FORMAT_OBJECT })).rows || [])
            : (await pgClient.query(q)).rows;
          result = { rows: [await checkDbPrivileges({ dbType, query: readQuery })] };
        } else if (action === 'sync_bpm') {
          if (bpmEngine) {
             console.log(chalk.yellow(`[BPM] Sincronização forçada dos fluxos recebida.`));
             await bpmEngine.syncWorkflows();
          }
          result = { rows: [] };
          console.log(chalk.green(`[ OK ] Fluxos BPM sincronizados com sucesso.`));
        } else if (action === 'sync_log_config') {
          try {
            const { data: projData } = await supabase
              .from('projects')
              .select('log_config')
              .eq('id', projectId)
              .single();
            const logConfig = projData?.log_config || { enabled: false, types: ['SQL_ERROR'], retention_days: 7 };
            await cliDbLogger.init(dbAdapter, connectionName || 'public', logConfig);
            logger.setFileLoggingEnabled(logConfig.log_to_file !== false);
            result = { rows: [] };
            console.log(chalk.green(`[ OK ] Configurações de Log sincronizadas dinamicamente.`));
          } catch (lcErr) {
            console.error(chalk.red(`[ ERRO ] Falha ao sincronizar configs de log:`), lcErr);
            throw lcErr;
          }
        } else if (action === 'raw_sql') {
          sql = payload.payload.query;
          params = [];
          if (!sql) {
            throw new Error('Query SQL não fornecida.');
          }

          console.log(chalk.cyan(`[ SQL STUDIO ] Executando Raw SQL: ${sql}`));
          let execResult;
          if (dbType === 'oracle') {
            const oraRes = await oracleConnection.execute(sql, params, { autoCommit: true, outFormat: oracledb.OUT_FORMAT_OBJECT });
            execResult = { rows: oraRes.rows || [], rowsAffected: oraRes.rowsAffected };
          } else {
            execResult = await pgClient.query(sql, params);
          }
          result = execResult;
          
          if (result.command) { // Para insert/update/delete no pgClient
             if (!result.rows) result.rows = [];
             result.rowsAffected = result.rowCount;
          }
          console.log(chalk.green(`[ OK ] RAW SQL executado com sucesso.`));
          try {
            cliDbLogger.logCustom(connectionName || 'public', sql, null);
          } catch(e) {}
        } else if (action === 'read_logs') {
          // Leitura de logs para o Studio (DB ou Arquivo Físico)
          const filters = payload.payload.filters || {};
          let rows = [];
          let total = 0;
          
          if (filters.source === 'file' && filters.date) {
            const fileResult = await logger.readFileLogs(filters.date, filters);
            rows = fileResult.rows;
            total = fileResult.total;
          } else {
            const logsResult = await cliDbLogger.readLogs(filters);
            rows = logsResult.rows;
            total = logsResult.total;
          }
          
          result = { rows, _total: total };
          console.log(chalk.gray(`[ LOG ] Retornou ${rows.length} entradas de log.`));
        } else if (action === 'clear_logs') {
          await cliDbLogger.clearLogs();
          result = { rows: [] };
          console.log(chalk.gray(`[ LOG ] Logs limpos com sucesso.`));
        } else if (action === 'get_log_stats') {
          const stats = await cliDbLogger.getStats();
          result = { rows: [stats] };
        } else if (action === 'save_document') {
          // Documento (mestre + detalhes + subdetalhes) em UMA transação: grava tudo ou nada (veja documentSave.js)
          const checkedOps = validateOps(payload.payload.ops);
          if (!checkedOps.ok) throw new Error(checkedOps.error);
          if (dbType === 'oracle' && !oracleConnectConfig) throw new Error('Conexão Oracle indisponível para a transação.');
          sql = 'save_document';
          // "Aguardar aprovação" nível 2: o documento que segue um pedido de retenção NÃO é gravado, vira a proposta da tarefa (permissões já conferidas)
          const holdDocument = async (ops) => {
            const master = ops[0];
            if (!master || master.action === 'delete') return null;
            // usuário final: o que ele propõe precisa caber nas permissões dele AGORA (quem aprova grava com o acesso do Agente)
            const check = endUser ? async () => {
              const read = async (q) => {
                if (dbType === 'oracle') return ((await oracleConnection.execute(q.replace(/"([a-zA-Z0-9_]+)"/g, (m, p1) => '"' + p1.toUpperCase() + '"'), [], { outFormat: oracledb.OUT_FORMAT_OBJECT })).rows) || [];
                return (await pgClient.query(q)).rows;
              };
              for (const op of ops) {
                const data = op.data && dbType === 'oracle' ? Object.fromEntries(Object.entries(op.data).map(([k, v]) => [k.toUpperCase(), v])) : op.data;
                await enforceWrite({ access, action: op.action, table: op.table, data, idColumn: op.idColumn, idValue: op.idValue, dbType, query: read });
              }
            } : undefined;
            return bpmEngine.interceptWrite({ table: master.table, action: master.action === 'insert' ? 'create' : 'update', pk: master.idValue, ops, check }, bpmActor);
          };
          const heldDoc = bpmEngine ? await holdDocument(checkedOps.ops) : null;
          if (heldDoc) {
            result = { rows: [{ _bpmHeld: heldDoc.taskId, _bpmMessage: heldDoc.message }] };
            console.log(chalk.green(`[ OK ] DOCUMENTO retido para aprovação (tarefa ${heldDoc.taskId}).`));
          } else {
          // registro que aguarda aprovação (com a trava ligada) não é editado nem excluído: confere ANTES de abrir a transação
          if (bpmEngine) {
            for (const op of checkedOps.ops) {
              if (op.action === 'update' || op.action === 'delete') await bpmEngine.assertWriteAllowed(op.table, op.action === 'update' ? op.data : {}, op.idValue);
            }
          }
          const tx = dbType === 'oracle'
            ? createOracleTx(() => oracledb.getConnection(oracleConnectConfig), oracledb)
            : createPgTx(pgClient);
          const doc = await executeDocument({
            ops: checkedOps.ops, tx, dbType, oracledb,
            access: endUser ? access : undefined,
            enforceWrite: endUser ? enforceWrite : undefined,
            wantOldRow: bpmEngine ? (tbl) => bpmEngine.needsOldRow(tbl) : undefined,
          });
          // só DEPOIS de confirmar: motor de automação (Ao criar/editar/excluir), log e resposta
          for (const r of doc.results) {
            const evt = r.action === 'insert' ? 'INSERT' : r.action === 'update' ? 'UPDATE' : 'DELETE';
            const eventRow = evt === 'DELETE' ? r.oldRow : r.row;
            if (evt === 'INSERT') cliDbLogger.logInsert(r.table, 'save_document', null);
            else if (evt === 'UPDATE') cliDbLogger.logUpdate(r.table, 'save_document', null);
            else cliDbLogger.logDelete(r.table, 'save_document', null);
            if (!bpmEngine || !eventRow) continue;
            const forEngine = dbType === 'oracle' ? lowerKeys(eventRow) : eventRow;
            const oldForEngine = r.oldRow && evt === 'UPDATE' ? (dbType === 'oracle' ? lowerKeys(r.oldRow) : r.oldRow) : null;
            bpmEngine.processEvent(r.table, evt, forEngine, oldForEngine, bpmActor).then((bpmMessages) => {
              router.broadcast('bpm_workflow_completed', { table: r.table, action: evt, data: eventRow });
              if (replyTo && bpmMessages && bpmMessages.length) router.reply(replyTo, 'bpm_user_message', { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, messages: bpmMessages });
            }).catch((err) => {
              console.error(chalk.red(`[BPM] Erro ao processar ${evt}:`), err);
            });
          }
          result = { rows: doc.results.map((r) => ({ ref: r.ref, action: r.action, table: r.table, row: r.row })) };
          console.log(chalk.green(`[ OK ] DOCUMENTO: ${doc.results.length} operação(ões) gravada(s) em uma transação.`));
          }
        } else {
          throw new Error('Ação não suportada');
        }

        // Função segura para remover referências circulares de LOBs e objetos complexos do Oracle
        const getSafeData = (data) => {
          if (!data) return data;
          const cache = new Set();
          return JSON.parse(JSON.stringify(data, (key, value) => {
            if (typeof value === 'object' && value !== null) {
              if (cache.has(value)) return '[Objeto Complexo/LOB]';
              cache.add(value);
            }
            return value;
          }));
        };

        // Envia o resultado de volta para o cliente (Next.js)
        const responsePayload = {
          queryId,
          success: true,
          action: action,
          data: getSafeData(result.rows),
          rowsAffected: result.rowsAffected
        };
        
        if (action === 'count_records') {
          responsePayload.total = result.totalRows;
        }

        // Evento Genérico (para o Dashboard BI)
        try {
          await reply('sql_result', responsePayload);
        } catch (sendErr) {
          console.error(chalk.yellow(`[ AVISO ] Falha ao enviar broadcast 'sql_result': ${sendErr.message}`));
        }

        // Evento Específico (para compatibilidade com a Grade/Grid)
        try {
          await reply(`query_result_${queryId}`, responsePayload);
        } catch (sendErr) {
          console.error(chalk.yellow(`[ AVISO ] Falha ao enviar broadcast 'query_result_${queryId}': ${sendErr.message}`));
        }

      } catch (err) {
        // erro traduzido (ex.: gravação de documento): o log do Agente mostra o texto ORIGINAL do banco; o usuário recebe o amigável
        console.error(chalk.red(`[ ERRO ] Falha na query: ${err.raw || err.message}`));
        if (typeof sql !== 'undefined' && sql) console.log(chalk.red(`[ SQL FAILED ] ${sql}`));
        try {
          cliDbLogger.logError(table || '', sql || '', err.raw || err.message, null);
        } catch (logErr) {
          console.error(chalk.yellow(`[ AVISO ] Falha ao registrar log de erro no banco local: ${logErr.message}`));
        }

        const errorPayload = {
          queryId,
          success: false,
          error: err.message,
          // código estável + parâmetros: o app traduz no idioma do usuário (o texto acima fica de reserva)
          ...(err.errorCode ? { errorCode: err.errorCode, errorParams: err.errorParams || {} } : {})
        };

        try {
          await reply('sql_result', errorPayload);
        } catch (sendErr) {
          console.error(chalk.yellow(`[ AVISO ] Falha ao enviar broadcast de erro 'sql_result': ${sendErr.message}`));
        }

        try {
          await reply(`query_result_${queryId}`, errorPayload);
        } catch (sendErr) {
          console.error(chalk.yellow(`[ AVISO ] Falha ao enviar broadcast de erro 'query_result_${queryId}': ${sendErr.message}`));
        }
      }
    });

    require('./export_handler').registerExportHandlers(channel, pgClient, oracleConnection, dbType, secretToken, projectId, configData, supabase, { security, router });

    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        console.log(chalk.green.bold(t('tunnel_ready')));
        console.log(chalk.gray(`[ SEGURANÇA ] Comandos assinados: obrigatórios | formato antigo (token no comando): RECUSADO | respostas em tópico privado: ativas | comandos em tópico privado: ativos | acesso por tabela do usuário final: ativo`));
      }
    });
}

const fs = require('fs');

/**
 * Resolve a configuração EFETIVA de cada projeto em cascata, bloco a bloco:
 *   projeto (connections[]) > workspace (workspaces[].defaults) > global (defaults) > legado (raiz do arquivo)
 * Blocos (herdados por inteiro, nunca campo a campo): connectionsString, downloadPath, ldap.
 * projectId e secretToken são sempre do próprio projeto.
 *
 * Compatibilidade: arquivos antigos (ldap/downloadPath na raiz, connectionString único na entrada) seguem válidos.
 * Retorna { connections, skipped }: "skipped" lista projetos sem nenhuma string de conexão em nenhum nível.
 */
function resolveEffectiveConnections(configData) {
  const defaults = configData.defaults || {};
  const workspaces = Array.isArray(configData.workspaces) ? configData.workspaces : [];
  const isStr = (v) => typeof v === 'string' && v.trim() !== '';
  const nonEmptyArr = (v) => Array.isArray(v) && v.length > 0;
  const connections = [];
  const skipped = [];

  for (const conn of configData.connections || []) {
    const ws = conn.workspaceId ? workspaces.find(w => w && w.workspaceId === conn.workspaceId) : null;
    const wsDef = (ws && ws.defaults) || {};

    // Strings de Conexão
    let connectionsString = null, connOrigin = null;
    if (nonEmptyArr(conn.connectionsString)) { connectionsString = conn.connectionsString; connOrigin = 'projeto'; }
    else if (isStr(conn.connectionString)) {
      connectionsString = [{ name: 'public', type: conn.type || 'postgres', connectionString: conn.connectionString }]; connOrigin = 'projeto';
    }
    else if (nonEmptyArr(wsDef.connectionsString)) { connectionsString = wsDef.connectionsString; connOrigin = 'workspace'; }
    else if (nonEmptyArr(defaults.connectionsString)) { connectionsString = defaults.connectionsString; connOrigin = 'global'; }

    // Pasta de Downloads
    let downloadPath, dlOrigin;
    if (isStr(conn.downloadPath)) { downloadPath = conn.downloadPath.trim(); dlOrigin = 'projeto'; }
    else if (isStr(wsDef.downloadPath)) { downloadPath = wsDef.downloadPath.trim(); dlOrigin = 'workspace'; }
    else if (isStr(defaults.downloadPath)) { downloadPath = defaults.downloadPath.trim(); dlOrigin = 'global'; }
    else if (isStr(configData.downloadPath)) { downloadPath = configData.downloadPath.trim(); dlOrigin = 'global'; }

    // LDAP (um bloco "ldap" presente, mesmo com enabled=false, encerra a busca naquele nível)
    const has = (v) => v !== undefined && v !== null;
    let ldap, ldapOrigin;
    if (has(conn.ldap)) { ldap = conn.ldap; ldapOrigin = 'projeto'; }
    else if (has(wsDef.ldap)) { ldap = wsDef.ldap; ldapOrigin = 'workspace'; }
    else if (has(defaults.ldap)) { ldap = defaults.ldap; ldapOrigin = 'global'; }
    else if (has(configData.ldap)) { ldap = configData.ldap; ldapOrigin = 'global'; }

    if (!connectionsString) { skipped.push(conn.projectId); continue; }

    const effective = { ...conn, connectionsString, downloadPath, ldap, _origin: { connections: connOrigin, downloadPath: dlOrigin || '-', ldap: ldapOrigin || '-' } };
    delete effective.connectionString;
    delete effective.type;
    connections.push(effective);
  }
  return { connections, skipped };
}

async function run() {
  const langArg = process.argv.find(arg => arg.startsWith('--lang='));
  if (langArg) {
    setLanguage(langArg.split('=')[1].trim().toLowerCase());
  } else {
    setLanguage(detectLanguage());
  }

  console.log(chalk.bold.cyan(`\n🚀 ${t('cli_title')}\n`));

  const configArg = process.argv.find(arg => arg.startsWith('--config='));
  const configPath = configArg ? configArg.split('=')[1] : './metabuilder.config.json';
  let configData = null;

  // 1. Tenta carregar as conexões do arquivo
  if (fs.existsSync(configPath)) {
    console.log(chalk.yellow(`📄 ${t('config_detected')}`));
    try {
      configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (err) {
      console.log(chalk.red(`❌ ${t('config_read_error')}`, err.message));
    }
  }

  let mode = configData?.mode;

  const actionArg = process.argv.find(arg => arg.startsWith('--action='));
  if (actionArg) {
    mode = actionArg.split('=')[1];
  }

  // 2. Se o "mode" não existir no JSON e nem via CLI, nós perguntamos na tela!
  if (!mode || mode === 'ask') {
    const initial = await inquirer.prompt([
      {
        type: 'list',
        name: 'mode',
        message: 'O que deseja fazer?',
        choices: [
          { name: '1. Iniciar Túnel Seguro de Dados (Escuta Contínua)', value: 'tunnel' },
          { name: '2. Sincronizar Estrutura do Banco (Introspecção)', value: 'sync' }
        ]
      }
    ]);
    mode = initial.mode;
  }

  // Inicializa o logger com o modo selecionado e o idioma ativo
  logger.init(mode, getLanguage());
  process.on('exit', () => logger.close());
  process.on('SIGINT', () => { logger.close(); process.exit(0); });

  // 2.1 Resolve a configuração efetiva de cada projeto (cascata projeto > workspace > global).
  // --projects=id1,id2 restringe a SINCRONIZAÇÃO a esses projetos (o túnel sempre sobe para todos).
  if (configData && Array.isArray(configData.connections) && configData.connections.length > 0) {
    const projectsArg = process.argv.find(arg => arg.startsWith('--projects='));
    const projectFilter = projectsArg
      ? new Set(projectsArg.substring('--projects='.length).split(',').map(s => s.trim()).filter(Boolean))
      : null;

    const { connections, skipped } = resolveEffectiveConnections(configData);
    skipped.forEach(id => console.log(chalk.yellow(`⚠️  Projeto ${id}: sem string de conexão (nem própria, nem do workspace, nem global) — ignorado.`)));

    let effective = connections;
    if (mode === 'sync' && projectFilter) {
      effective = connections.filter(c => projectFilter.has(c.projectId));
      console.log(chalk.gray(`🎯 Sincronização restrita a ${effective.length} projeto(s) do escopo selecionado.`));
    }
    effective.forEach(c => console.log(chalk.gray(`   • ${c.projectId} → conexão: ${c._origin.connections} | downloads: ${c._origin.downloadPath} | ldap: ${c._origin.ldap}`)));

    if (effective.length === 0) {
      console.log(chalk.yellow('⚠️  Nenhum projeto elegível para executar a ação. Verifique o metabuilder.config.json.'));
      logger.close();
      process.exit(mode === 'sync' ? 0 : 1);
    }
    configData.connections = effective;
  }

  // 3. Executa a Ação com base no ConfigFile (Gateway)
  if (configData && configData.connections && configData.connections.length > 0) {
    if (mode === 'tunnel') {
      console.log(chalk.gray(t('tunnel_starting_for', { count: configData.connections.length })));
      
      const SUPABASE_URL = configData.supabaseUrl || 'https://chmstvtepzmjhpyxjjam.supabase.co';
      const SUPABASE_ANON_KEY = configData.supabaseAnonKey || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNobXN0dnRlcHptamhweXhqamFtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgwMjk1ODgsImV4cCI6MjA5MzYwNTU4OH0.eMw33Jv7lco6uXWJnz0bdMSbHRAQFW0Ala7K6S_R8To';
      
      // LDAP e downloadPath são configurados POR PROJETO (dentro de cada item de "connections").
      // Os valores globais (raiz do arquivo) continuam valendo como padrão para projetos sem configuração própria.
      // - ldap: se o projeto define "ldap" (mesmo com enabled=false) ele prevalece; senão usa o global.
      // - downloadPath: projeto tem prioridade quando preenchido; senão usa o global.
      const resolveProjectLdap = (conn) => (conn.ldap !== undefined && conn.ldap !== null ? conn.ldap : configData.ldap);
      const resolveProjectConfigData = (conn) => ({
        ...configData,
        downloadPath: (typeof conn.downloadPath === 'string' && conn.downloadPath.trim()) ? conn.downloadPath.trim() : configData.downloadPath
      });

      const tunnelPromises = [];
      configData.connections.forEach(conn => {
        if (Array.isArray(conn.connectionsString)) {
          const totalConnsForProject = conn.connectionsString.length;
          conn.connectionsString.forEach(dbConfig => {
            const dbType = dbConfig.type || 'postgres';
            tunnelPromises.push(
              startTunnel(conn.projectId, conn.secretToken, dbConfig.name, dbConfig.connectionString, SUPABASE_URL, SUPABASE_ANON_KEY, resolveProjectLdap(conn), dbType, resolveProjectConfigData(conn), totalConnsForProject)
                .catch(err => {
                  console.error(chalk.red.bold(`❌ Falha ao iniciar túnel para '${dbConfig.name}' (${dbType}):`), err.message);
                })
            );
          });
        } else if (conn.connectionString) {
          const dbType = conn.type || 'postgres';
          tunnelPromises.push(
            startTunnel(conn.projectId, conn.secretToken, 'public', conn.connectionString, SUPABASE_URL, SUPABASE_ANON_KEY, resolveProjectLdap(conn), dbType, resolveProjectConfigData(conn), 1)
              .catch(err => {
                console.error(chalk.red.bold(`❌ Falha ao iniciar túnel para '${conn.projectId}':`), err.message);
              })
          );
        }
      });
      await Promise.allSettled(tunnelPromises);

      // Detecta se está rodando como daemon headless (spawn do Tauri)
      // vs. terminal interativo (execução manual pelo usuário)
      const isHeadless = !process.stdin.isTTY || process.argv.includes('--headless');

      if (isHeadless) {
        // MODO HEADLESS (daemon Tauri): NÃO usa readline.
        // O readline.question() dispara imediatamente quando stdin fecha (EOF),
        // chamando process.exit(0) e encerrando o túnel em segundos.
        // Em vez disso, mantemos o event loop vivo via setInterval como backup
        // (o WebSocket do Supabase Realtime também o mantém ativo durante operação normal).
        console.log(chalk.green.bold('\n' + t('tunnel_headless_daemon') + '\n'));
        const _keepAlive = setInterval(() => {}, 1000 * 60 * 60); // Heartbeat de 1h
        const _shutdownHeadless = (signal) => {
          console.log(chalk.gray('\n' + t('tunnel_shutdown', { signal }) + '\n'));
          clearInterval(_keepAlive);
          logger.close();
          process.exit(0);
        };
        process.on('SIGTERM', () => _shutdownHeadless('SIGTERM'));
        process.on('SIGBREAK', () => _shutdownHeadless('SIGBREAK')); // Windows Ctrl+Break
      } else {
        // MODO INTERATIVO: aguarda o usuário pressionar ENTER no terminal
        const rl = require('readline').createInterface({
          input: process.stdin,
          output: process.stdout
        });
        rl.question(chalk.gray('\n' + t('tunnel_press_enter') + '\n'), () => {
          logger.close();
          process.exit(0);
        });
      }
      return; 
    } 
    else if (mode === 'sync') {
      console.log(chalk.gray(t('sync_starting_for', { count: configData.connections.length })));
      
      const SUPABASE_URL = configData.supabaseUrl || 'https://chmstvtepzmjhpyxjjam.supabase.co';
      const SUPABASE_ANON_KEY = configData.supabaseAnonKey || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNobXN0dnRlcHptamhweXhqamFtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgwMjk1ODgsImV4cCI6MjA5MzYwNTU4OH0.eMw33Jv7lco6uXWJnz0bdMSbHRAQFW0Ala7K6S_R8To';
      const API_URL = configData.apiUrl || 'https://metabuilderpro.com/api/metadata/sync';
      
      for (const conn of configData.connections) {
        if (Array.isArray(conn.connectionsString)) {
          for (const dbConfig of conn.connectionsString) {
            const dbType = dbConfig.type || 'postgres';
            let schemaDefinition = null;
            try {
              schemaDefinition = dbType === 'oracle' 
                ? await introspectOracle(dbConfig.connectionString) 
                : await introspectPostgres(dbConfig.connectionString);
            } catch (err) {
              console.error(chalk.red.bold(`❌ [FALHA NA INTROSPECÇÃO] Banco '${dbConfig.name}' (${dbType}) inacessível:`), err.message);
              continue;
            }

            // --- INÍCIO DA HEURÍSTICA DE MIGRAÇÃO ---
            try {
              const infoUrl = API_URL.replace('/sync', '/info') + `?projectId=${conn.projectId}`;
              const infoResp = await axios.get(infoUrl, {
                headers: { 'Authorization': `Bearer ${conn.secretToken}` }
              });
              const cloudSchemas = infoResp.data.schemas || [];
              const isHeadless = process.argv.includes('--headless');

              if (cloudSchemas.length > 0 && !cloudSchemas.includes(dbConfig.name)) {
                 let shouldRename = false;
                 
                 if (!isHeadless) {
                   console.log(chalk.yellow(`\n⚠️  Detectamos que o schema atual ('${dbConfig.name}') não existe no projeto na nuvem.`));
                   console.log(chalk.gray(`Schemas existentes no projeto: ${cloudSchemas.join(', ')}`));
                   const promptRes = await inquirer.prompt([{
                      type: 'confirm',
                      name: 'shouldRename',
                      message: `Você renomeou um schema e deseja migrar os modelos existentes para '${dbConfig.name}'?`,
                      default: true
                   }]);
                   shouldRename = promptRes.shouldRename;
                 }

                 if (shouldRename && !isHeadless) {
                    const { oldSchema } = await inquirer.prompt([{
                       type: 'list',
                       name: 'oldSchema',
                       message: 'Qual schema antigo devemos migrar para o novo?',
                       choices: cloudSchemas
                    }]);
                    
                    console.log(chalk.blue(`Migrando schema '${oldSchema}' para '${dbConfig.name}'...`));
                    await axios.post(API_URL.replace('/sync', '/rename-schema'), {
                       projectId: conn.projectId,
                       oldSchema: oldSchema,
                       newSchema: dbConfig.name
                    }, { headers: { 'Authorization': `Bearer ${conn.secretToken}` } });
                    console.log(chalk.green('✓ Schema migrado com sucesso no servidor! Continuando sincronização...\n'));
                 } else if (isHeadless) {
                    console.log(chalk.gray(`\n[Headless] Schema '${dbConfig.name}' não existe na nuvem. Sincronizando como um novo schema.`));
                 }
              }
            } catch(e) {
               // Ignora silenciosamente e segue
            }
            // --- FIM DA HEURÍSTICA ---

            console.log(chalk.blue(`\n${t('sending_metadata_schema', { projectId: conn.projectId, schema: dbConfig.name })}`));
            try {
              const syncResp = await axios.post(API_URL, {
                projectId: conn.projectId,
                connectionName: dbConfig.name,
                dbType,
                metadata: schemaDefinition
              }, {
                headers: { 'Authorization': `Bearer ${conn.secretToken}`, 'Content-Type': 'application/json' }
              });
              const respData = syncResp.data || {};
              // Loga resumo do schema
              schemaDefinition.forEach(tbl => {
                logger.logSyncChange({ table: tbl.name, type: 'added', count: tbl.columns.length, detail: `Schema: ${dbConfig.name}` });
              });
              if (respData.draftCreated) {
                console.log(chalk.yellow.bold(t('sync_divergences_detected', { projectId: conn.projectId, schema: dbConfig.name })));
              } else {
                console.log(chalk.green.bold(t('sync_success_schema', { projectId: conn.projectId, schema: dbConfig.name })));
              }
            } catch (error) {
              const errorMsg = formatAxiosError(error);
              logger.logCriticalError(`Falha na sync do projeto ${conn.projectId} (${dbConfig.name})`, error);
              console.error(chalk.red.bold(t('sync_failure_schema', { projectId: conn.projectId, schema: dbConfig.name })), errorMsg);
            }
          }
        } else if (conn.connectionString) {
          const dbType = conn.type || 'postgres';
          let schemaDefinition = null;
          try {
            schemaDefinition = dbType === 'oracle' 
              ? await introspectOracle(conn.connectionString) 
              : await introspectPostgres(conn.connectionString);
          } catch (err) {
            console.error(chalk.red.bold(`❌ [FALHA NA INTROSPECÇÃO] Projeto ${conn.projectId} (${dbType}) inacessível:`), err.message);
            continue;
          }
          console.log(chalk.blue(`\n${t('sending_metadata', { projectId: conn.projectId })}`));
          try {
            const syncResp = await axios.post(API_URL, {
              projectId: conn.projectId,
              connectionName: 'public',
              dbType,
              metadata: schemaDefinition
            }, {
              headers: { 'Authorization': `Bearer ${conn.secretToken}`, 'Content-Type': 'application/json' }
            });
            const respData = syncResp.data || {};
            schemaDefinition.forEach(tbl => {
              logger.logSyncChange({ table: tbl.name, type: 'added', count: tbl.columns.length });
            });
            if (respData.draftCreated) {
              console.log(chalk.yellow.bold(t('sync_divergences_detected_no_schema', { projectId: conn.projectId })));
            } else {
              console.log(chalk.green.bold(t('sync_success', { projectId: conn.projectId })));
            }
          } catch (error) {
            const errorMsg = formatAxiosError(error);
            logger.logCriticalError(`Falha na sync do projeto ${conn.projectId}`, error);
            console.error(chalk.red.bold(t('sync_failure', { projectId: conn.projectId })), errorMsg);
          }
        }
      }
      console.log(chalk.yellow(`\n${t('sync_process_finished')}`));
      logger.close();
      process.exit(0);
    }
  } 
  // 4. Fallback: Se não tem config.json, pergunta as credenciais na mão
  else {
    console.log(chalk.yellow('⚠️ Nenhuma conexão encontrada no metabuilder.config.json. Iniciando modo manual...'));
    const answers = await inquirer.prompt([
      {
        type: 'input',
        name: 'projectId',
        message: 'Qual é o ID do Projeto no MetaBuilderPRO?',
        validate: input => input ? true : 'O ID do projeto é obrigatório.'
      },
      {
        type: 'password',
        name: 'secretToken',
        message: 'Insira o Token Secreto do Projeto (o mesmo exibido no painel do projeto):',
        validate: input => (input && input.trim() ? true : 'O Token Secreto é obrigatório.')
      },
      {
        type: 'list',
        name: 'dbType',
        message: 'Qual é o tipo de banco de dados local?',
        choices: [
          { name: 'PostgreSQL', value: 'postgres' },
          { name: 'Oracle', value: 'oracle' }
        ]
      },
      {
        type: 'input',
        name: 'connectionString',
        message: 'String de conexão (Postgres: postgresql://... ou Oracle: user/pass@host:port/service):',
        validate: input => input ? true : 'A string de conexão é obrigatória.'
      }
    ]);

    if (mode === 'sync') {
      const schemaDefinition = answers.dbType === 'oracle' 
        ? await introspectOracle(answers.connectionString) 
        : await introspectPostgres(answers.connectionString);
      console.log(chalk.blue('\nEnviando metadados para a plataforma MetaBuilderPRO...'));
      try {
        const syncResp = await axios.post('http://localhost:3000/api/metadata/sync', {
          projectId: answers.projectId,
          connectionName: 'public',
          dbType: answers.dbType || 'postgres',
          metadata: schemaDefinition
        }, {
          headers: { 'Authorization': `Bearer ${answers.secretToken}`, 'Content-Type': 'application/json' }
        });
        const respData = syncResp.data || {};
        schemaDefinition.forEach(tbl => {
          logger.logSyncChange({ table: tbl.name, type: 'added', item: `${tbl.columns.length} coluna(s) detectada(s)` });
        });
        if (respData.draftCreated) {
          console.log(chalk.yellow.bold('\n⚠️ Divergências detectadas — draft criado para revisão manual.'));
        } else {
          console.log(chalk.green.bold('\n✅ Sincronização concluída com sucesso!'));
        }
      } catch (error) {
        const errorMsg = formatAxiosError(error);
        logger.logCriticalError('Falha ao enviar dados para a API (modo manual)', error);
        console.error(chalk.red.bold('\n❌ Falha ao enviar dados para a API.'), errorMsg);
      }
      logger.close();
      process.exit(0);
    } else if (mode === 'tunnel') {
      await startTunnel(answers.projectId, answers.secretToken, 'public', answers.connectionString, null, null, null, answers.dbType);
      
      const rl = require('readline').createInterface({
        input: process.stdin,
        output: process.stdout
      });
      rl.question(chalk.gray(`\n[ TÚNEL ATIVO ] Pressione ENTER a qualquer momento para encerrar o túnel e fechar a janela...\n`), () => {
        logger.close();
        process.exit(0);
      });
    }
  }
}

// ── Proteção global contra falhas não tratadas ─────────────────────────────
// Impede que exceções ou promises rejeitadas encerrem silenciosamente o daemon
// do túnel. Erros são logados mas o processo continua vivo.
process.on('uncaughtException', (err) => {
  console.error(chalk.red('\n[ DAEMON ] Exceção não capturada (processo mantido vivo):'), err.message);
  console.error(err.stack);
});

process.on('unhandledRejection', (reason) => {
  console.error(chalk.red('\n[ DAEMON ] Promise rejeitada não tratada (processo mantido vivo):'));
  console.error(reason);
});

run().catch(err => {
  console.error(chalk.red('\n❌ Erro fatal:'), err);
  // Mantém aberto para visualização do erro
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  rl.question('\nPressione ENTER para fechar...', () => process.exit(1));
});
