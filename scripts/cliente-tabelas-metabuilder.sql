-- ============================================================================
-- MetaBuilder PRO: tabelas que o Agente CLI usa no BANCO DO CLIENTE
-- ============================================================================
--
-- PARA QUEM É: o administrador do banco (DBA) do cliente. Rode UMA vez, com um usuário que tenha
-- permissão de criar tabelas (o dono do banco). Rode no BANCO DO CLIENTE, o mesmo que o Agente
-- acessa, e NÃO no banco da plataforma MetaBuilder.
--
-- QUANDO PRECISA: o Agente costuma criar estas tabelas sozinho. Este script só é necessário quando o
-- usuário do banco usado pelo Agente NÃO tem permissão de criar tabelas (o recomendado: um usuário
-- só com SELECT/INSERT/UPDATE/DELETE). Sem as tabelas, o Agente avisa no console e a função
-- correspondente não funciona.
--
-- O QUE CADA TABELA FAZ
--   1. mb_approval_tasks e mb_approval_history  (OBRIGATÓRIAS se os fluxos usam "Aguardar aprovação")
--      Tarefas de aprovação e o histórico de quem pediu, aprovou ou rejeitou. PostgreSQL e Oracle.
--   2. mb_help_feedback                          (opcional: votos da Ajuda contextual)
--      Votos "ajudou / não ajudou" e comentários dos usuários. PostgreSQL e Oracle (no Oracle a coluna do comentário é comment_text).
--   3. mb_logs                                    (opcional: log de banco do túnel)
--      Registro das operações do Agente, se o log de banco estiver ligado no projeto. PostgreSQL e Oracle.
--
-- Depois de criar as tabelas, rode o bloco de PERMISSÕES (final) trocando o nome do usuário do Agente.
-- Não é preciso reiniciar o Agente: ele passa a usar as tabelas na próxima vez que precisar.
--
-- OBSERVAÇÃO: TABELAS DO APP EXPORTADO (não são do Agente; ver o fim deste arquivo)
--   Se o cliente também usa um APP EXPORTADO (Node.js ou Java) que aponta para este mesmo banco, o app traz as próprias
--   tabelas mb_: mb_role_permissions (e, conforme o projeto, mb_roles e mb_user_roles) da gestão de acesso, e mb_bpm_runs e
--   mb_bpm_locks das automações. Elas NÃO são criadas pelo Agente e este script não as cria (as de acesso levam dados do projeto).
--   Quem as cria é o próprio app exportado: veja a seção "APP EXPORTADO" no fim deste arquivo.
-- ============================================================================


-- ############################################################################
-- #  POSTGRESQL                                                              #
-- ############################################################################

-- ---------------------------------------------------------------------------
-- 1) Aprovações
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mb_approval_tasks (
  id TEXT PRIMARY KEY,
  workflow_id TEXT,
  workflow_name TEXT,
  node_id TEXT,
  table_name TEXT,
  record_pk TEXT,
  record_snapshot TEXT,
  ctx TEXT,
  assignees TEXT,
  status TEXT NOT NULL,
  title TEXT,
  allow_self SMALLINT NOT NULL DEFAULT 0,
  requested_by TEXT,
  requested_by_name TEXT,
  created_at TEXT NOT NULL,
  decided_by TEXT,
  decided_by_name TEXT,
  decided_at TEXT,
  decision_comment TEXT,
  due_at TEXT,
  reminded_at TEXT,
  reminder_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_mb_apr_tasks_st ON mb_approval_tasks (status, created_at);

CREATE TABLE IF NOT EXISTS mb_approval_history (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  table_name TEXT,
  record_pk TEXT,
  event TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT,
  comment_text TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mb_apr_hist_rec ON mb_approval_history (table_name, record_pk, created_at);

-- ---------------------------------------------------------------------------
-- 2) Feedback da Ajuda contextual (opcional)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mb_help_feedback (
  id          BIGSERIAL   PRIMARY KEY,
  screen_id   TEXT,
  field_id    TEXT,
  zone        TEXT,
  vote        SMALLINT    NOT NULL CHECK (vote IN (-1, 1)),
  comment     TEXT,
  user_ref    TEXT,
  language    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mb_help_feedback_target ON mb_help_feedback (screen_id, field_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 3) Log de banco do túnel (opcional)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mb_logs (
  id          BIGSERIAL    PRIMARY KEY,
  session_id  UUID,
  type        TEXT         NOT NULL,
  action      TEXT,
  table_name  TEXT,
  schema_name TEXT,
  message     TEXT,
  sql_text    TEXT,
  duration_ms INTEGER,
  row_count   INTEGER,
  metadata    JSONB,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mb_logs_type  ON mb_logs (type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mb_logs_date  ON mb_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mb_logs_table ON mb_logs (table_name, created_at DESC);

-- ---------------------------------------------------------------------------
-- PERMISSÕES do usuário do Agente (PostgreSQL)
-- Troque mb_agent pelo nome do usuário que o Agente usa (o do metabuilder.config.json).
-- Se você já usa o script "Usuário do banco com privilégio mínimo" do Studio, o usuário dele (mb_agent)
-- já recebe permissão nas tabelas criadas depois por quem rodou aquele script; mesmo assim, o bloco
-- abaixo é inofensivo e garante o acesso.
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON mb_approval_tasks   TO mb_agent;   -- sem DELETE
GRANT SELECT, INSERT         ON mb_approval_history TO mb_agent;   -- o histórico só recebe inclusões
GRANT SELECT, INSERT         ON mb_help_feedback    TO mb_agent;
GRANT USAGE, SELECT ON SEQUENCE mb_help_feedback_id_seq TO mb_agent;
GRANT SELECT, INSERT, UPDATE, DELETE ON mb_logs     TO mb_agent;   -- o Agente apaga logs antigos (retenção)
GRANT USAGE, SELECT ON SEQUENCE mb_logs_id_seq          TO mb_agent;

-- Conferência (deve listar as 5 tabelas):
-- SELECT table_name FROM information_schema.tables
--  WHERE table_schema = current_schema() AND table_name IN
--        ('mb_approval_tasks','mb_approval_history','mb_help_feedback','mb_logs');


-- ############################################################################
-- #  ORACLE  (aprovações, feedback da Ajuda e log de banco; Oracle 12c ou mais)  #
-- #                                                                           #
-- ############################################################################
-- Oracle não tem IF NOT EXISTS: se a tabela já existir, o erro ORA-00955 é inofensivo.
-- Datas e ids são texto (ISO-8601).

CREATE TABLE mb_approval_tasks (
  id VARCHAR2(64) PRIMARY KEY,
  workflow_id VARCHAR2(64),
  workflow_name VARCHAR2(300),
  node_id VARCHAR2(100),
  table_name VARCHAR2(200),
  record_pk VARCHAR2(200),
  record_snapshot CLOB,
  ctx CLOB,
  assignees CLOB,
  status VARCHAR2(20) NOT NULL,
  title VARCHAR2(500),
  allow_self NUMBER(1) DEFAULT 0 NOT NULL,
  requested_by VARCHAR2(200),
  requested_by_name VARCHAR2(200),
  created_at VARCHAR2(30) NOT NULL,
  decided_by VARCHAR2(200),
  decided_by_name VARCHAR2(200),
  decided_at VARCHAR2(30),
  decision_comment VARCHAR2(2000),
  due_at VARCHAR2(30),
  reminded_at VARCHAR2(60),
  reminder_count NUMBER(10) DEFAULT 0 NOT NULL
);

CREATE INDEX idx_mb_apr_tasks_st ON mb_approval_tasks (status, created_at);

CREATE TABLE mb_approval_history (
  id VARCHAR2(64) PRIMARY KEY,
  task_id VARCHAR2(64) NOT NULL,
  table_name VARCHAR2(200),
  record_pk VARCHAR2(200),
  event VARCHAR2(30) NOT NULL,
  actor_id VARCHAR2(200),
  actor_name VARCHAR2(200),
  comment_text VARCHAR2(2000),
  created_at VARCHAR2(30) NOT NULL
);

CREATE INDEX idx_mb_apr_hist_rec ON mb_approval_history (table_name, record_pk, created_at);

-- mb_help_feedback (Ajuda contextual): comment é palavra reservada no Oracle, por isso a coluna se chama comment_text.
CREATE TABLE mb_help_feedback (
  id            NUMBER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  screen_id     VARCHAR2(400 CHAR),
  field_id      VARCHAR2(400 CHAR),
  zone          VARCHAR2(40 CHAR),
  vote          NUMBER(1) NOT NULL CHECK (vote IN (-1, 1)),
  comment_text  VARCHAR2(600 CHAR),
  user_ref      VARCHAR2(240 CHAR),
  language      VARCHAR2(40 CHAR),
  created_at    TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL
);

CREATE INDEX idx_mb_help_fb_target ON mb_help_feedback (screen_id, field_id, created_at);

-- mb_logs (log de banco do túnel)
CREATE TABLE mb_logs (
      id          NUMBER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      session_id  VARCHAR2(40),
      type        VARCHAR2(30) NOT NULL,
      action      VARCHAR2(100),
      table_name  VARCHAR2(200),
      schema_name VARCHAR2(200),
      message     CLOB,
      sql_text    CLOB,
      duration_ms NUMBER(10),
      row_count   NUMBER(10),
      metadata    CLOB,
      created_at  TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
    );

CREATE INDEX idx_mb_logs_type  ON mb_logs (type, created_at);

CREATE INDEX idx_mb_logs_date  ON mb_logs (created_at);

CREATE INDEX idx_mb_logs_table ON mb_logs (table_name, created_at);

-- PERMISSÕES do usuário do Agente (Oracle): troque MB_AGENT pelo usuário do Agente. Se ele acessa as
-- tabelas por sinônimo (como no script de privilégio mínimo do Studio), crie também os sinônimos.
GRANT SELECT, INSERT, UPDATE ON mb_approval_tasks   TO MB_AGENT;
GRANT SELECT, INSERT         ON mb_approval_history TO MB_AGENT;
GRANT SELECT, INSERT         ON mb_help_feedback    TO MB_AGENT;
GRANT SELECT, INSERT, DELETE ON mb_logs             TO MB_AGENT;
-- CREATE OR REPLACE SYNONYM MB_AGENT.mb_approval_tasks   FOR mb_approval_tasks;
-- CREATE OR REPLACE SYNONYM MB_AGENT.mb_approval_history FOR mb_approval_history;
-- CREATE OR REPLACE SYNONYM MB_AGENT.mb_help_feedback    FOR mb_help_feedback;
-- CREATE OR REPLACE SYNONYM MB_AGENT.mb_logs             FOR mb_logs;


-- ############################################################################
-- #  APP EXPORTADO (Node.js ou Java)  -  NÃO são do Agente                    #
-- ############################################################################
-- Só interessa se o cliente roda um app exportado pelo MetaBuilder neste banco.
--
-- A) Gestão de acesso: mb_role_permissions (+ mb_roles e mb_user_roles, se o projeto não usa os perfis do banco do cliente)
--    O que faz: guarda quais telas cada perfil enxerga (nenhuma, leitura ou escrita). Leva DADOS do projeto (perfis e permissões
--    do momento da exportação), por isso NÃO está neste script: use o arquivo gerado junto com o app.
--    Como criar:
--      - na pasta do app (Node):  npm run db:setup          (usa a conexão do .env.local)
--      - se o usuário do app não pode criar tabelas, com um administrador:
--          PowerShell:  $env:DB_SETUP_URL="postgres://admin:SENHA@localhost:5432/banco"; npm run db:setup
--      - ou rode o arquivo  db/access-control.sql  do app no banco (Node e Java).
--      - no app Java, o backend cria as tabelas ao subir, se o usuário puder.
--    Conferir sem alterar nada (Node):  npm run db:setup -- --check
--
-- B) Automações do app exportado (só Node.js): mb_bpm_runs e mb_bpm_locks
--    O que faz: mb_bpm_runs é o histórico das execuções dos fluxos; mb_bpm_locks evita que duas cópias do app disparem o mesmo
--    agendamento. O app as cria SOZINHO na primeira execução (CREATE TABLE IF NOT EXISTS), então só é preciso rodar abaixo
--    se o usuário do app NÃO puder criar tabelas. Sem elas, os fluxos AGENDADOS do app exportado não disparam.
--    Rode com o dono do banco e dê ao usuário do app SELECT, INSERT e DELETE nelas (o app apaga execuções antigas).

-- PostgreSQL (descomente só se precisar)
-- CREATE TABLE IF NOT EXISTS mb_bpm_runs (id bigserial PRIMARY KEY, workflow_id text, workflow_name text, status text, trigger_source text, started_at timestamptz, finished_at timestamptz, duration_ms integer, error_message text, details jsonb);
-- CREATE TABLE IF NOT EXISTS mb_bpm_locks (name text PRIMARY KEY, created_at timestamptz DEFAULT now());
-- GRANT SELECT, INSERT, DELETE ON mb_bpm_runs  TO usuario_do_app;
-- GRANT USAGE, SELECT ON SEQUENCE mb_bpm_runs_id_seq TO usuario_do_app;
-- GRANT SELECT, INSERT, DELETE ON mb_bpm_locks TO usuario_do_app;

-- Oracle (se a tabela já existir, o erro ORA-00955 é inofensivo)
-- CREATE TABLE mb_bpm_runs (id NUMBER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, workflow_id VARCHAR2(100), workflow_name VARCHAR2(300), status VARCHAR2(20), trigger_source VARCHAR2(200), started_at TIMESTAMP, finished_at TIMESTAMP, duration_ms NUMBER, error_message VARCHAR2(2000), details CLOB);
-- CREATE TABLE mb_bpm_locks (name VARCHAR2(300) PRIMARY KEY, created_at TIMESTAMP DEFAULT SYSTIMESTAMP);
-- GRANT SELECT, INSERT, DELETE ON mb_bpm_runs  TO USUARIO_DO_APP;
-- GRANT SELECT, INSERT, DELETE ON mb_bpm_locks TO USUARIO_DO_APP;
