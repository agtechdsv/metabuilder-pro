# Automação em Oracle: mapa do que falta (29/11/2026)

Primeiro passo da **onda 1** de `docs/bpm-plano-evolucao.md` (item 3.1). Escopo: o **Agente CLI** (app publicado no MetaBuilder). A exportação do código (app Node e Java) é tratada nas ondas 2 e 3.

**Legenda:** ☑ implementado e coberto por teste com banco de mentira · ☐ não feito · ⚠ implementado, mas só vale depois do **roteiro no seu Oracle real** (não há Oracle aqui para rodar).

**Roteiro no Oracle real (30/11/2026): **TODOS os passos (1 a 10) aprovados: a onda 1 está concluída**. Em 30/11 também foi criado o script scripts/copiar-ajuda-pg-para-ora.sql (ajuda textual e interativa do PostgreSQL para o Oracle; simulação conferida). Achados do teste, corrigidos na sequência: variáveis `{{TABELA.CAMPO}}` por maiúsculas (1.0.23); combo "Usar enum" vazio para usuário final e SQL `CAST ... AS text` dos membros do grupo (ORA-00902).**

**Situação em 29/11/2026:** itens A, B e C implementados (☑), com 21 testes novos em `src/lib/bpm/__tests__/oracleParity.test.ts`. **Nada foi executado contra um Oracle de verdade**: o critério de pronto da onda continua sendo o roteiro de Aprovação e o de gatilhos passando no projeto Oracle do dono.

## Resumo

O núcleo (`cli/bpmCore.js`, `cli/bpmEngine.js`, `cli/recipients.js`, `cli/sqlPolicy.js`, `cli/export_handler.js`) já falava os dois dialetos. O que faltava estava quase todo em `cli/index.js`: a trava que desliga o motor em Oracle e pontos em que o caminho Oracle devolvia menos dados ao motor do que o PostgreSQL. Foi criado o `cli/dbAdapter.js` (mesma interface `db.query(sql, params)` para os dois bancos) e o resto passou a usá-lo.

## A. Bloqueios (sem isso nenhum fluxo roda em Oracle)

| ✔ | # | Onde | O que acontecia | O que foi feito |
|---|---|---|---|---|
| ☑ ⚠ | A1 | `cli/index.js` (criação do motor) | `if (dbType === 'postgres')`: em Oracle o motor **nem nascia** | O motor nasce para `postgres` **e** `oracle` (`dbAdapter && (...)`); o teste de guarda impede a volta da trava |
| ☑ | A2 | `cli/index.js` (aprovações) | Sem motor, a aprovação respondia "exigem PostgreSQL" | Mensagem corrigida (o motivo agora é só "sem conexão com o banco do projeto") |

## B. Eventos que, com o motor ligado, ainda **não disparariam** em Oracle

| ✔ | # | Onde | Problema | O que foi feito |
|---|---|---|---|---|
| ☑ ⚠ | B1 | UPDATE | Oracle fazia `rows: []` e o gatilho "Ao atualizar" nunca disparava | Depois do UPDATE a linha é relida (`readRowById`) e entregue ao fluxo |
| ☑ ⚠ | B2 | DELETE | "Ao excluir" recebia só `{ id }` | Reaproveita a linha já lida para o "Antes de excluir" (chaves em minúsculas) |
| ☑ ⚠ | B3 | INSERT/UPDATE (resposta do fluxo) | Releitura do registro só em PostgreSQL | Releitura nos dois bancos; o INSERT Oracle passa o registro com chaves em minúsculas ao motor |
| ☑ ⚠ | B4 | Botão (ação personalizada) | A releitura do Oracle usava tabela e coluna em minúsculas entre aspas e **não achava a linha** | Usa `readRowById` (tabela e coluna em MAIÚSCULAS) |

**Achados extras, também corrigidos (não estavam no mapa original):**

| ✔ | Onde | Problema | O que foi feito |
|---|---|---|---|
| ☑ ⚠ | `cli/bpmCore.js` (3 releituras e a consulta de rótulo do agrupamento) | A coluna `"id"` estava hardcoded em minúsculas entre aspas: no Oracle (colunas em MAIÚSCULAS) dá ORA-00904 | No Oracle usa `id` sem aspas (`idCol()`); PostgreSQL inalterado |
| ☑ ⚠ | `cli/recipients.js` (destinatários "usuários e grupos do sistema") | Mesmo `"id"` e leitura de colunas com o caso exato: o Oracle devolve `ID`/`EMAIL`, então **nenhum destinatário por perfil era encontrado** | `id` sem aspas no Oracle e leitura de colunas sem depender do caso (`col()`) |

## C. Tabelas próprias do MetaBuilder no banco do cliente

| ✔ | Tabela | Situação em Oracle |
|---|---|---|
| ☑ ⚠ | `mb_approval_tasks`, `mb_approval_history` | Código e script já existiam; o fluxo de aprovação agora roda em Oracle. **Falta validar em Oracle real** |
| ☑ ⚠ | `mb_help_feedback` | Versão Oracle em `cli/helpFeedback.js` (`IDENTITY`, `VARCHAR2 ... CHAR`, coluna **`comment_text`** porque `comment` é reservada, resumo com `ROW_NUMBER()` no lugar de `DISTINCT ON`, `FETCH FIRST`). O Agente não recusa mais Oracle |
| ☑ ⚠ | `mb_logs` | Versão Oracle em `cli/cliDbLogger.js` (`IDENTITY`, `CLOB`, `TIMESTAMP WITH TIME ZONE`, retenção com `INTERVAL '7' DAY`, leitura com `OFFSET ... FETCH NEXT`, busca com `UPPER(...) LIKE`, textos cortados antes do bind) |
| ☑ | `scripts/cliente-tabelas-metabuilder.sql` | Bloco Oracle das duas tabelas, com `GRANT` ao usuário do Agente (e sinônimos comentados). O teste que impede o script de divergir do código passou a cobrir o Oracle (mesmo DDL, índices com até 30 caracteres) |
| ☐ | `mb_bpm_runs`, `mb_bpm_locks` | São do **app exportado**; ficam para a onda 2 |

## D. Riscos de comportamento (só aparecem com dados reais)

| ✔ | Risco | Situação |
|---|---|---|
| ⚠ | Texto vazio vira `NULL` em Oracle (colunas `NOT NULL` com `''` falham) | Os módulos novos gravam `NULL` explícito; as ações de gravar do núcleo precisam do roteiro real |
| ⚠ | Nomes de coluna em maiúsculas nas linhas lidas | Tratado nos pontos novos (`dbAdapter` devolve minúsculas; `recipients` não depende do caso); conferir o resto no roteiro |
| ⚠ | `CLOB` lido como texto | O Agente já define `oracledb.fetchAsString = [CLOB]`; as leituras do `mb_logs` cortam em 4000 caracteres |
| ☐ | **Uma única conexão** compartilhada (túnel + motor + varredor) | **Não implementado de propósito.** O driver enfileira as chamadas de uma conexão, então não há erro, só espera. Trocar por um pool mexe em todo `oracleConnection.execute` e na leitura de CLOB depois do fechamento da conexão: risco alto para fazer sem Oracle para testar. Reavaliar se o roteiro mostrar lentidão |
| ✔ | Limite de 30 caracteres em nomes de índice | Já havia teste; cobre também os índices novos |

## E. Já confirmado como pronto para os dois dialetos

`cli/bpmEngine.js` (consulta crua escolhe o dialeto), `cli/sqlPolicy.js` (apelido de subconsulta sem `AS`), `cli/export_handler.js` (execução e detalhes em Oracle) e o INSERT Oracle do `cli/index.js` (`RETURNING ROWID` e releitura da linha inteira).

## Ordem proposta e andamento

1. ☑ **A1 + A2:** ligar o motor em Oracle.
2. ☑ **B1 a B4:** devolver ao motor a linha completa em UPDATE, DELETE e nas releituras.
3. ☑ **Testes** nos dois dialetos. A releitura saiu do `index.js` para `readRowById` (`cli/dbAdapter.js`), testável sem o túnel.
4. ☑ **C:** `mb_help_feedback` e `mb_logs` em Oracle + bloco no script do cliente.
5. ☐ **Pool de conexão** (D): adiado, só se o roteiro mostrar lentidão.
6. ☑ **Roteiro no Oracle real do dono** (critério de pronto: Aprovação e gatilhos passam): **aprovado em 30/11/2026**. Onda 1 concluída.

Release da IDE (CLI) primeiro; o servidor já aceita. Esta onda mexe só no Agente CLI (e no motor compartilhado, que também vai ao app Node exportado pelo `npm run gen:bpm`).

## Roteiro para o Oracle real (sugestão)

Pré-requisito: Oracle 12c ou superior (as colunas `IDENTITY`), projeto Oracle com as mesmas tabelas e usuários de teste do PostgreSQL, e o Agente novo (`node index.js` em `cli/`, ou o `.exe` depois de `npm run build`).

1. ☑ **Conectar** o Agente ao Oracle (testado em 30/11/2026: motor carregou nos projetos Oracle): o console deve mostrar o motor de automação carregando os fluxos (antes dizia nada).
2. ☑ **Gatilho ao inserir** (testado em 30/11/2026 no Oracle 26ai Free: pedido criado, `[BPM] Disparando fluxo`, e-mail ao funcionário do pedido recebido). *Revelou e corrigiu um defeito: as variáveis `{{PEDIDOS.CAMPO}}` não eram substituídas por causa de maiúsculas/minúsculas (release 1.0.23).*
3. ☑ **Gatilho ao atualizar** (B1; testado em 30/11/2026, inclusive com campo restrito De/Para: e-mail "Pedido enviado" recebido; e o gatilho **Antes de salvar (novo)** e **Antes de editar** bloqueando com mensagem, "Um novo pedido não pode começar como Cancelado" e "não pode ser editado pois foi entregue").
4. ☑ **Gatilho ao excluir** (B2; testado em 30/11/2026: e-mail "Exclusão" com o id do pedido e o nome de quem excluiu; e o gatilho **Antes de excluir** bloqueando com mensagem, "João, pedido enviado não pode ser excluído"). Também aprovado: o gatilho **Ao carregar o formulário** (status Pendente de um pedido novo).
5. ☑ **Botão** (aprovado em 30/11/2026 no Oracle 26ai Free: o clique dispara o fluxo (`Executar trigger_bpm`, `Disparando fluxo customizado`), o modal de Produtos abre filtrado pelos itens do pedido e aparece a mensagem do bloco Resposta ("Edição de produtos - Teste"). O teste achou 4 defeitos, todos corrigidos: ligação botão→fluxo gravada pelo navegador (agora pelo servidor, op link_action); ORA-22848 no DISTINCT com CLOB; comando trigger_bpm sem queryId recusado pelo relay; bloco Resposta ignorado em fluxos sem validação)
6. ☑ **Aprovação** (itens 6 e 7 do roteiro aprovados pelo dono em 30/11/2026; primeiros resultados em 30/11/2026 no Oracle 26ai Free, **sem rodar o script**: as tabelas `MB_APPROVAL_TASKS` e `MB_APPROVAL_HISTORY` foram criadas sozinhas; e-mail ao gerente no modelo novo; bolinha vermelha, "A decidir" (1), detalhe e histórico; **aprovar** com "Decidido por" no "Meus pedidos" do solicitante. demais fluxos da aprovação aprovados em seguida) (`docs/automacao-aprovacao-roteiro-teste.md`, Partes 1 e 2): pedido, aprovar, rejeitar, cancelar, "Minhas tarefas". As tabelas `mb_approval_*` precisam existir (rodar o bloco Oracle do script, ou dar permissão de criar).
7. ☑ **E-mail por perfil** (aprovado pelo dono em 30/11/2026) ("usuários e grupos do sistema", com um grupo marcado "Enviar para todos"): o `recipients.js` precisa achar os membros.
8. ☑ **Ajuda contextual** (aprovado pelo dono em 30/11/2026): votar "Isto ajudou?" e abrir o painel de feedback no Studio.
9. ☑ **Log de banco** (aprovado pelo dono em 30/11/2026): ligar o log no projeto, fazer algumas operações e ler no Studio (tela de logs).
10. ☑ **Anotar** (feito: todos os erros do roteiro foram enviados e corrigidos) qualquer erro `ORA-` do console do Agente e me enviar.
