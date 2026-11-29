# Automação em Oracle: mapa do que falta (29/11/2026)

Primeiro passo da **onda 1** de `docs/bpm-plano-evolucao.md` (item 3.1). Só leitura do código do Agente CLI (`cli/`): nada foi alterado nem executado contra um Oracle real. Escopo: o **Agente CLI** (app publicado no MetaBuilder). A exportação do código (app Node e Java) é tratada nas ondas 2 e 3.

## Resumo

O núcleo (`cli/bpmCore.js`, `cli/bpmEngine.js`, `cli/recipients.js`, `cli/sqlPolicy.js`, `cli/export_handler.js`) **já fala os dois dialetos**. O que falta está quase todo em `cli/index.js`: a trava que desliga o motor em Oracle e quatro pontos em que o caminho Oracle devolve menos dados ao motor do que o PostgreSQL.

## A. Bloqueios (sem isso nenhum fluxo roda em Oracle)

| # | Onde | O que acontece hoje | O que fazer |
|---|---|---|---|
| A1 | `cli/index.js:302` | `if (dbType === 'postgres')` cria o `BpmEngine`. Em Oracle o motor **nem nasce**: nenhum gatilho, agendamento, webhook, botão ou aprovação | Criar o motor também para `oracle` (o construtor já recebe `oracleConnection` e escolhe o dialeto) |
| A2 | `cli/index.js:1587` | Sem motor, a aprovação responde "as aprovações exigem PostgreSQL" | Some junto com A1; ajustar o texto |

## B. Eventos que, com o motor ligado, **ainda não disparariam** em Oracle

| # | Onde | Problema | O que fazer |
|---|---|---|---|
| B1 | `cli/index.js` ~1347-1355 (UPDATE) | No Oracle o UPDATE faz `updateResult = { rows: [] }` e o gatilho só roda se `result.rows.length > 0`. **Todo gatilho "Ao atualizar registro" ficaria mudo em Oracle** | Reler a linha depois do UPDATE (`SELECT ... WHERE id = :1`) e usar como `rows[0]`, como o INSERT Oracle já faz com o ROWID |
| B2 | `cli/index.js` ~1457-1470 (DELETE) | No Oracle `deletedRowData` fica só com `{ id }` (o PostgreSQL usa `RETURNING *`). O fluxo "Ao excluir" recebe um registro quase vazio | Reaproveitar `currentRow`, que o código já lê antes do DELETE para o gatilho "Antes de excluir" |
| B3 | `cli/index.js` ~1254 e ~1358 | Depois do fluxo, o servidor relê a linha (`bpm_workflow_completed`) **só em PostgreSQL**. Em Oracle a tela recebe o registro de antes das alterações do fluxo | Fazer a releitura também em Oracle (`:1`, nome da tabela em maiúsculas) |
| B4 | `cli/index.js` ~1512 e ~1544 | Botão (ação personalizada) e eventos síncronos: releituras do registro com `pgClient` | Mesma releitura, com ramo Oracle |

O INSERT em Oracle **já funciona**: usa `RETURNING ROWID` e relê a linha inteira.

## C. Tabelas próprias do MetaBuilder no banco do cliente

| Tabela | Situação em Oracle |
|---|---|
| `mb_approval_tasks`, `mb_approval_history` | Código e script (`scripts/cliente-tabelas-metabuilder.sql`, bloco Oracle) **existem**; nunca validados em Oracle real |
| `mb_help_feedback` | **Só PostgreSQL.** `cli/index.js:1572` e `1582` recusam em Oracle; `cli/helpFeedback.js` usa `pgClient` |
| `mb_logs` | **Só PostgreSQL.** `cli/index.js:286` e `1612` só iniciam `cliDbLogger` com `pgClient`; `cli/cliDbLogger.js` usa `BIGSERIAL`, `JSONB`, `TIMESTAMPTZ` |
| `mb_bpm_runs`, `mb_bpm_locks` | São do **app exportado**; ficam para a onda 2 |

Decidido: `mb_help_feedback` e `mb_logs` ganham versão Oracle nesta onda (DDL com `IDENTITY`, `CLOB`/`VARCHAR2`, `TIMESTAMP`, "confere antes de criar"), e o script do cliente ganha o bloco Oracle dessas duas.

## D. Riscos de comportamento (só aparecem com dados reais)

- Texto vazio vira `NULL` em Oracle: colunas `NOT NULL` com `''` falham.
- Nomes de coluna em maiúsculas nas linhas lidas: o núcleo tem `normRow`/`normRowKeepCase`, mas é preciso conferir **todos** os caminhos, em especial os registros que vêm de `cli/index.js` (B1 a B4).
- `CLOB` lido como texto; datas e fusos (as datas ISO viram `TO_TIMESTAMP` no INSERT/UPDATE).
- **Uma única conexão** (`oracleConnection`) é compartilhada pelo túnel e pelo motor. O varredor de lembretes e várias ações ao mesmo tempo podem se atropelar: avaliar um pool (`oracledb.createPool`).
- Limite de 30 caracteres em nomes de índice (já há teste).

## E. Já confirmado como pronto para os dois dialetos

`cli/bpmEngine.js` (consulta crua escolhe o dialeto), `cli/recipients.js` (`:n` e `FETCH FIRST`), `cli/sqlPolicy.js` (apelido de subconsulta sem `AS`), `cli/export_handler.js` (execução e detalhes em Oracle) e o INSERT Oracle do `cli/index.js`.

## Ordem proposta

1. **A1 + A2:** ligar o motor em Oracle.
2. **B1 a B4:** devolver ao motor a linha completa em UPDATE, DELETE e nas releituras.
3. **Testes** nos dois dialetos (ampliar `bpmCore.test.ts` e `bpmApproval.test.ts`; o `cli/index.js` não tem teste de unidade hoje, então B1 a B4 pedem extrair a releitura para uma função testável).
4. **C:** `mb_help_feedback` e `mb_logs` em Oracle + bloco no script do cliente.
5. **Pool de conexão** (D), se o roteiro mostrar atropelo.
6. **Roteiro no Oracle real do dono** (critério de pronto: Aprovação e gatilhos passam).

Release da IDE (CLI) primeiro; o servidor já aceita.
