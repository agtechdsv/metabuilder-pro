# Automação de processos (BPM): plano de evolução — para decidirmos juntos

Rascunho de 28/11/2026 (decisões do dono registradas na seção 6). **Andamento (30/11/2026): a onda 1 (Oracle, item 3.1) está CONCLUÍDA: implementada, testada com banco de mentira e aprovada no roteiro do Oracle real do dono. Próxima: onda 2 (aprovação no app Node exportado).** O mapa detalhado está em `docs/bpm-oracle-mapa.md`. O restante do plano **não está implementado**, além do que a seção 2 diz que já existe. Legenda de andamento: ☑ feito · ⚠ feito, a validar em Oracle real · ☐ não feito. Os esforços são **estimativas minhas**, em "sessões de trabalho" (uma sessão = uma rodada de implementação, testes e commit, como as que fizemos nesta semana), e servem para comparar itens entre si, não como prazo.

Legenda de esforço: **P** = 1 a 2 sessões · **M** = 3 a 5 · **G** = 6 a 10 · **XG** = mais de 10.

---

## 1. Compromissos já decididos ("Em breve")

O dono decidiu (28/11/2026):

1. **Automação em Oracle.** O dono tem a estrutura no Oracle e um projeto que usa o Oracle real.
2. **Aprovação no app exportado**, para **Node e Java**.

Os dois estão detalhados na seção 3. A seção 4 é o catálogo do que mais se pode fazer, para decidirmos o que entra e quando.

---

## 2. Onde estamos (fatos conferidos no código)

| Tema | Situação |
|---|---|
| Motor | `cli/bpmCore.js`: JavaScript puro, com "portas" (banco, modelos, HTTP, e-mail, destinatários, agendador, execuções, downloads, ids). É o **mesmo** código no Agente CLI e no app Node exportado (`npm run gen:bpm` copia para `src/lib/generator/bpmRuntimeFiles.generated.ts`) |
| Percurso do fluxo | Fila em memória (`traverseGraph`, no máximo `MAX_STEPS`). Não existe "estado de processo" persistido, **exceto** a tarefa de aprovação (pausa e retomada) |
| Tarefa humana | Bloco "Aguardar aprovação": pessoa ou perfil, comentário, lembretes por prazo, cancelamento, histórico, tela **Minhas tarefas** |
| Banco do cliente | O Agente conversa com o banco **somente pelo túnel assinado**. Tabelas próprias: `mb_approval_*`, `mb_help_feedback`, `mb_logs` (script único em `scripts/cliente-tabelas-metabuilder.sql`) |
| **Oracle no Agente** | ☑ **(29/11/2026: motor ligado em Oracle; 30/11/2026: roteiro de automação com aprovação aprovado no Oracle 26ai Free do dono, veja 3.1)** Antes, `cli/index.js` só ligava o motor com `if (dbType === 'postgres')`; hoje o motor roda em PostgreSQL e Oracle (placeholders `:n`, `FETCH FIRST`, `ORA-00955`, CLOB, DDL de aprovação em Oracle). **Ainda não validado em Oracle real:** os modos novos do H3 (gravar como pendente, só gravar após aprovar, trava de edição, "Antes de criar") e os apps exportados Node e Java |
| App Node exportado | Leva os **fluxos automáticos** (eventos, agendamento, webhook, botões, e-mail), em PostgreSQL e Oracle. **Não leva** a aprovação (a exportação avisa que o bloco não é suportado) |
| App Java exportado | **Não leva nenhum fluxo.** `docs/bpm-exportacao-desenho.md` previa um porte do motor para Java com as mesmas fixtures de conformidade (`src/lib/bpm/conformance/fixtures.json`); esse porte **não foi começado** |
| Arquitetura | Os fluxos rodam no Agente, dentro da rede do cliente. Isso é decisão de produto (o banco do cliente nunca fica exposto) e **não muda** |

---

## 3. Compromissos: escopo, dependências e riscos

### 3.1 Automação em Oracle  ·  esforço **M a G** (o feedback da Ajuda e o log de banco em Oracle somam um pouco)  ·  **andamento: ☑ CONCLUÍDA (30/11/2026): roteiro aprovado no Oracle real**

**Objetivo:** projetos Oracle passam a executar fluxos e aprovações pelo Agente, como os de PostgreSQL.

**O que fazer**
1. ☑ Tirar a trava `dbType === 'postgres'` de `cli/index.js` (e conferir o que mais pressupõe PostgreSQL em `cli/bpmEngine.js`). *Feito: o motor nasce para PostgreSQL e Oracle; `bpmEngine.js` já escolhia o dialeto.*
2. ☑⚠ Revisar o caminho Oracle de **toda** ação do núcleo (*feito pelo código; o UPDATE e o DELETE agora entregam a linha completa ao fluxo, a coluna `id` deixou de ser `"id"` minúsculo no Oracle e os destinatários por perfil não dependem mais do caso das colunas; validar em Oracle real*): gravar, atualizar, excluir, consultar dados, e-mail por tabela, download, aprovação (tarefas, histórico, lembretes, contador).
3. Pontos de atenção próprios do Oracle (já identificados):
   - texto vazio é `NULL` (colunas `NOT NULL` com `''` falham);
   - nomes de coluna em maiúsculas (a normalização `normRow` existe; conferir em todos os caminhos);
   - `CLOB` lido como texto; datas e fusos; limite de 30 caracteres em nomes de índice (já há teste);
   - uma única conexão (`oracleConnection`) usada pelo túnel e pelo motor: avaliar se o varredor de lembretes e as ações simultâneas precisam de um pool.
4. ☑ Testes nos dois dialetos (`src/lib/bpm/__tests__/oracleParity.test.ts`, 21 testes) · ☑ **roteiro de teste no projeto Oracle real do dono** (30/11/2026, Oracle 26ai Free; sugestão no fim de `docs/bpm-oracle-mapa.md`).
5. ☑⚠ **`mb_help_feedback` e `mb_logs` também em Oracle (decidido; implementado).** Hoje `cli/helpFeedback.js` e `cli/cliDbLogger.js` só falam com PostgreSQL (`pgClient`, `BIGSERIAL`, `JSONB`, `TIMESTAMPTZ`). Cada um precisa de uma versão Oracle (DDL com `IDENTITY`, `CLOB`/`VARCHAR2`, `TIMESTAMP`, o "confere antes de criar" sem `IF NOT EXISTS`) e de ser ligado ao projeto Oracle. O script do cliente (`scripts/cliente-tabelas-metabuilder.sql`) ganha o bloco Oracle dessas duas tabelas, e o teste que impede o script de divergir do código passa a cobrir os dois dialetos. *Feito (comentário no Oracle: coluna `comment_text`).*
6. ☐ **Pool de conexão Oracle: adiado.** O driver enfileira as chamadas de uma conexão (só espera, sem erro); trocar por pool exige mexer em todo `execute` e na leitura de CLOB, arriscado sem Oracle para testar. Reavaliar se o roteiro mostrar lentidão.

**Dependências:** nenhuma de código. **Precisa do projeto Oracle do dono** para validar (eu não tenho Oracle aqui).
**Ordem de release:** IDE (CLI) primeiro; o site já aceita.
**Riscos:** comportamentos do Oracle que só aparecem com dados reais; regressão no PostgreSQL (mitigada pelos testes nos dois dialetos).
**Pronto quando:** o roteiro de Aprovação e o de gatilhos passam no projeto Oracle do dono. ☑ *(roteiro aprovado no Oracle 26ai Free do dono em 30/11/2026)*

### 3.2 Aprovação no app exportado Node  ·  esforço **G**  ·  **andamento: ◐ CODADA (30/11/2026), falta o teste do dono num app exportado de verdade**

**O que foi feito (30/11/2026):**
- **Núcleo e portas:** `features.approvals`, `ids` e os destinatários (`cli/recipients.js` agora também vai no app, com as chaves próprias `users_pk_column` e `groups_pk_column`) ligados no `lib/bpm/runtime.ts` **só** quando algum fluxo tem o bloco de aprovação **e** o app tem login. O ator vem da sessão assinada (`mb_session`), e o id dele da tabela de usuários pelo e-mail; os perfis, de `acc.gr` (Gestão de acesso).
- **Tabelas:** `mb_approval_tasks` e `mb_approval_history` no `db/automacoes.json` (`npm run db:setup`), no `db/automacoes.sql` (com GRANT incluindo UPDATE) e criadas sozinhas na primeira aprovação (o núcleo as cria). DDL igual ao do núcleo, conferido por teste.
- **Ações de servidor** (`app/actions/approvals.ts`): listar, detalhar, contar, decidir, cancelar e histórico. Nenhuma recebe o ator do navegador; erros voltam como resultado (o Next esconde a mensagem de um erro lançado em produção).
- **Telas:** `Minhas tarefas` (para decidir, meus pedidos, decididas por mim, com detalhe, comentário e histórico), item no menu com a bolinha de pendentes e o botão **Histórico de aprovações** no registro das tabelas com fluxo de aprovação.
- **Lembretes:** o varredor roda no agendador do app (mesmas travas de `mb_bpm_locks`); o aviso sai pelo SMTP do cliente.
- **Selo e guia:** o aviso "aprovação não funciona" saiu; fica só um aviso quando o bloco aprova por **perfil** (precisa da Gestão de acesso). `DEPLOY.md` explica as aprovações.
- **Testes:** `approvalsExport.test.ts` (geração, sintaxe, segurança, DDL, destinatários) e `approvalsExportRuntime.test.ts`, que **executa o código gerado** com banco e sessão de mentira: Ana cria um pedido, o aprovador vê e decide, quem não é aprovador é recusado, o fluxo continua, o histórico fica e o solicitante cancela.

**Limites declarados:**
- Aprovar por **perfil** exige a opção **Gestão de acesso** na exportação; sem ela só valem usuários específicos (a tabela de login não diz quem é de cada perfil).
- App **sem login** não liga as aprovações (não há quem decida).
- O app exportado **não tem o dono do projeto** (`member:`): quem cancela é só o solicitante.
- O texto das telas do app é em português (o app exportado é só português).
- **Não verificado:** a aparência das telas num navegador, um app exportado rodando de verdade e o Oracle real (o SQL é o mesmo do roteiro Oracle do Agente, e o gerador é testado nos dois bancos, mas ninguém executou o app exportado no Oracle).

**Objetivo:** o app Node exportado executa o bloco "Aguardar aprovação" e tem a tela Minhas tarefas, sem depender do MetaBuilder.

**O que fazer**
1. **Núcleo:** ligar `features.approvals` no runtime do app (`src/lib/generator/layers/bpm.ts`) e as portas que faltam (`ids`, `recipients.resolveIds`, ator vindo da sessão do app com perfis).
2. **Tabelas:** `mb_approval_tasks` e `mb_approval_history` entram no plano do `npm run db:setup` (`db/automacoes.json` e `db/automacoes.sql`, que acabamos de criar) e na checagem "existe antes de criar".
3. **Rotas do app:** listar, decidir, histórico, cancelar e contar, com a sessão do app (o mesmo cuidado de segurança da rota `/api/v1/approvals` do MetaBuilder: quem age vem da sessão, nunca do corpo).
4. **Telas geradas:** Minhas tarefas (versão do app exportado da tela renovada), botão com a bolinha no cabeçalho e o botão "Histórico de aprovações" no registro. É o maior pedaço: o app exportado tem os próprios componentes, então é preciso **gerar** as telas, como a gestão de acesso faz.
5. **Lembretes e e-mail:** o agendador do app executa o varredor; o aviso sai pelo SMTP do cliente (`.env`).
6. **Exportação:** remover o aviso "aprovação não é suportada" (`src/lib/bpm/exportSupport.ts`) e acrescentar à entrega e ao manual o que o cliente precisa criar.
7. **Testes:** os testes do núcleo (`bpmApproval.test.ts`) já cobrem a lógica; falta testar a geração, a sintaxe do código gerado e o `db:setup`.

**Dependências:** para o app exportado em **Oracle**, depende do 3.1 (o núcleo precisa estar validado em Oracle). O mecanismo de tabelas do app (`db:setup`) já existe.
**Riscos:** as telas geradas divergirem da tela do MetaBuilder; aumentar o app exportado; segurança da rota (mesmo rigor, testes específicos).
**Pronto quando:** um app exportado, subido do zero, cria um pedido, o aprovador decide na tela do app e o fluxo continua.

### 3.3 Aprovação no app exportado Java  ·  esforço **XG**  ·  **andamento: ◐ CODADA (30/11/2026), falta o teste do dono num app Java exportado rodando contra um banco**

**Entregas internas:**
1. ☑ **Motor em Java** (`src/lib/bpm/java/BpmEngine.java` e `BpmPorts.java`, embutidos em `bpmJavaFiles.generated.ts` pelo `npm run gen:bpm`): porte de `cli/bpmCore.js` sem Spring (só Jackson e o JDK). Roda as **mesmas 35 fixtures** do motor JavaScript, no JDK 21 real (`bpmJavaConformance.test.ts`; pula sozinho onde não há JDK). Suporta: gatilhos de criar/editar/excluir (depois e "antes de"), agendado, webhook de entrada e botão; condições (grupos E/OU, De/Para, valor anterior, contém, vazio); atualizar, inserir, excluir, webhook de saída e e-mail (personalizado, tabela dinâmica com várias origens); Resposta/Bloqueio; mensagens de sucesso; variáveis. **Ainda sem:** Consultar dados e anexos, Download e Aguardar aprovação (o nó de aprovação para o fluxo com aviso, como no ambiente sem aprovações).
2. ☑ **Ligação ao Spring (30/11/2026):** `BpmService` (JdbcTemplate, JavaMail pelo SMTP da empresa, HttpClient, agendador com trava em `mb_bpm_locks`, execuções em `mb_bpm_runs`, ator vindo do JWT), `BpmController` (botão `POST /api/bpm/actions` só com fluxos ligados a botão; webhook de entrada `/api/bpm/webhook/{id}` com o segredo do fluxo, fora do JWT), retrato dos fluxos em `resources/bpm/workflows.json`, ganchos nos controladores de criar, editar e excluir **só das tabelas que algum fluxo escuta** (bloqueio responde 422 com a mensagem do fluxo; mudança de dados volta para a entidade; "Ao criar/editar/excluir" roda depois, sem atrasar), `db/automacoes.sql`, `spring-boot-starter-mail` no pom, variáveis no `application.properties` e no `.env.example`, e `bpmSupported` aceitando Java. No frontend Java: as ações REST das tabelas com fluxo devolvem o erro como `__bpmError` (o formulário mostra a mensagem) e o botão ligado a fluxo chama a API. **Verificado:** o backend gerado **compila** (Maven offline, JDK 21) em PostgreSQL e Oracle, e um teste JUnit sobe o Spring **sem banco** e confere pelo MockMvc: validação bloqueia com a mensagem do fluxo, webhook recusa sem segredo ou com segredo errado (401), fluxo inexistente (404), método errado (405) e o botão só chama fluxo ligado (400). **Não verificado:** gravação real no banco pelo JdbcTemplate, envio de e-mail, agendamento disparando e a tela no navegador (nenhum app Java foi executado contra um banco).
   **Limites desta entrega:** destinatários "usuários e grupos do sistema" não são resolvidos no Java (vale `BPM_MAIL_FALLBACK`); Aguardar aprovação não existia no Java (hoje existe; ver abaixo); Download e anexos entraram em 03/12/2026.
   **Atualização (03/12/2026):** o app Java passou a resolver os destinatários "usuários e grupos do sistema" (o `approvals.json` agora também sai sem aprovações, com `approvals: false`, quando o app tem tabela de usuários), a ação **Consultar dados** (porte de `runQueryAction`: filtros, ordem, agrupar, campos calculados e relacionados, limite e tempo; `{{nome.tabela}}`, `{{nome.total}}` e a condição `nome.total`; o resultado é guardado na tarefa de aprovação) e os **anexos CSV, JSON e OFX** no e-mail (`BpmAttachments`, igual ao `cli/attachments.js`, conferido por teste); xlsx e pdf saem em CSV, com aviso, até decidirmos levar Apache POI e OpenPDF no pom gerado. **Atualização (03/12/2026, noite):** o app Java agora gera também **xlsx** e **pdf**, sem nenhuma biblioteca nova no pom (`BpmXlsx`: OOXML escrito direto num ZIP; `BpmPdf`: PDF com a Helvetica padrão, cabeçalho repetido por página e numeração). O teste lê a planilha do Java de volta com a biblioteca `xlsx` e confere valores e formatos de célula contra o arquivo do motor JavaScript; o PDF é conferido por estrutura (xref com deslocamentos reais, páginas, título e cabeçalho), não por aparência. **Atualização (03/12/2026, madrugada):** a ação **Download** passou a existir nos apps **Node e Java** exportados, com login: o arquivo vai para a Central de Downloads do app (pasta `EXPORT_DIR` + `.meta.json`, dono = e-mail do usuário; não usa o banco do cliente). Desenho em `docs/central-downloads-export-design.md`. No Node, os anexos do e-mail também passaram a funcionar. Fixtures novas em `conformance/fixtures.json` (Consultar dados, PostgreSQL e Oracle) e `conformance/attachments.json`. No app Node o destinatário do sistema continua só com aprovações.

3. ☑ **Aprovação no Java (30/11/2026):** o bloco "Aguardar aprovação" foi portado no `BpmEngine` (pedir, avisar os aprovadores por e-mail, lembretes de prazo pelo agendador, decidir com retomada do fluxo pelas saídas "aprovado"/"rejeitado", cancelar, histórico, lista por usuário/perfil e contagem). **As mesmas tabelas e o mesmo SQL do motor JavaScript** (o DDL é conferido por teste). Em Spring: `BpmRecipients` (porte de `cli/recipients.js`: perfis e usuários pelas tabelas da Gestão de acesso do app, e-mails dos aprovadores), `BpmApprovalController` (`/api/bpm/approvals/list|decide|cancel|history`; **quem age vem do JWT** que o frontend assina com a sessão: e-mail, nome e grupos; o id do usuário é o da tabela de login) e `resources/bpm/approvals.json`. No frontend Java: as mesmas telas do app Node (Minhas tarefas, bolinha no menu, botão Histórico de aprovações no registro), com ações de servidor que falam com a API; o `api-client` passa a levar o usuário da sessão. **Só liga com bloco de aprovação, login e JWT** (o JWT é o que diz quem decide).
   **Conformidade:** `approvals.json` (8 cenários: pedir, perfis, decidir, rejeitar, quem pediu não aprova o próprio pedido, "pode decidir" do solicitante, cancelar, bloco sem aprovador, Oracle, lembretes com repetição e teto de 3) roda **nos dois motores** (`bpmApprovalConformance.test.ts` no JavaScript e `BpmApprovalRunner.java` no JDK 21, dentro do `bpmJavaConformance.test.ts`).
   **Verificado:** o backend gerado compila (Maven offline, PostgreSQL e Oracle), e testes JUnit sobem o Spring sem banco (JdbcTemplate de mentira): o JWT é conferido (sem token ou token ruim, 4xx; chamada interna sem usuário, 401), as entradas inválidas são recusadas antes de tocar no banco e decidir tarefa inexistente devolve a mensagem do motor; `BpmRecipients` é testado com perfil por tabela de ligação, chaves próprias e usuário escolhido. **Não verificado:** um app Java rodando contra um banco real (gravação das tarefas pelo JdbcTemplate, envio de e-mail, lembretes disparando) e as telas no navegador.
   **Limites:** aprovar por perfil exige a Gestão de acesso na exportação (sem ela só valem usuários específicos); sem JWT não liga; só o solicitante cancela (o app não tem "dono do projeto"); Consultar dados, anexos e Download já existem no Java.

**Correção feita no caminho (também no JavaScript):** o UPDATE com 1 campo e 2 ou mais filtros trocava os valores do WHERE (a renumeração dos marcadores era feita um a um). Agora renumera todos de uma vez, no JavaScript e no Java, com duas fixtures novas (PostgreSQL e Oracle).

**Objetivo:** o mesmo comportamento no backend Spring.

**Por que é muito maior:** o Java **não tem nenhum fluxo** hoje. Antes da aprovação é preciso fazer o **porte do motor** (previsto em `docs/bpm-exportacao-desenho.md`, etapa "3. Java Spring", marcada como grande).

**O que fazer**
1. **Porte do núcleo para Java** (`JdbcTemplate`, JavaMail, cliente HTTP, `@Scheduled`), passando nas **mesmas fixtures** de conformidade do JavaScript. É o que impede os dois de divergirem.
2. Ganchos nos serviços e controladores de criar, editar e excluir.
3. Só então a aprovação: tabelas (o Java já roda `db/access-control.sql`; ganharia o equivalente), serviço de tarefas, endpoints, lembretes e a tela Minhas tarefas no frontend gerado.

**Dependências:** o porte do motor (3.3.1) é pré-requisito de tudo; as fixtures de conformidade precisam estar maduras. **Ordem: depois do 3.2 (aprovação em Node, para o comportamento já estar validado) e antes dos recursos novos do catálogo** (onda 3, decisão de 28/11/2026). Como esse bloco é o maior do plano, vale dividi-lo em entregas internas: primeiro o porte do motor passando nas fixtures com os fluxos que existem hoje, depois a aprovação.
**Riscos:** divergência entre Node e Java (o maior); manutenção em dois motores a cada recurso novo (cada item do catálogo passa a custar quase o dobro). **O dono aceitou essa manutenção dupla (decisão "sempre juntos", seção 6).**
**Pronto quando:** as fixtures de conformidade passam nos dois motores e o teste de ponta a ponta do Java repete o do Node.

---

## 4. Catálogo: o que mais se pode fazer

Cada item diz o que muda no motor, o esforço e de que depende. "Banco do cliente" indica novas tabelas, que somam ao script único do cliente.

| # | Item | Esforço | Depende de | Observação |
|---|---|---|---|---|
| A | **Painel de processos em andamento** | M | — | Mostra em que etapa cada processo está e há quanto tempo. Hoje só as tarefas pausadas têm "estado"; o painel começa por elas e pode registrar mais andamento. É o que mais parece BPM para quem avalia. **Quem vê é o owner quem decide**: entra na matriz de permissões por perfil (como a tela de Automações), com padrão "negado" |

> **Estado do item A (03/12/2026): fatia pequena CODADA** (falta o teste do dono, itens L1 a L7 do roteiro de 03/12). É o painel **somente leitura** das tarefas de aprovação pendentes (etapa, quem é esperado, quem pediu, há quanto tempo) com **contador**, nos três lugares (Agente/runtime, app Node e app Java) e nos dois bancos, com a mesma ação \`approval_overview\` nos dois motores (conformidade JS = Java). **Permissão (decisão 5):** o dono liga por perfil, padrão negado: na plataforma é a tela de sistema "Processos em andamento" na matriz de Permissões; nos apps exportados é a tela \`processos-andamento\` na matriz do app (só existe com gestão de acesso). **Fora desta fatia:** registrar o andamento de outros fluxos (hoje só as tarefas pausadas têm estado), filtros, histórico de etapas já concluídas, tempo médio por etapa (indicadores, item seguinte da onda 4), exportação do painel, e conferência da permissão também no backend Java (hoje no frontend).
| B | **Indicadores** (tempo médio, gargalos, prazos cumpridos) | M | A | Calculados a partir das tarefas e do histórico de execuções |
| C | **Aprovação em sequência ou por maioria** | P a M | — | Estende o modelo de tarefa: várias etapas e regra "todos", "qualquer um" ou "N de M". Banco do cliente: colunas novas |
| D | **Delegação e reatribuição** | P a M | — | Troca o aprovador de uma tarefa e registra no histórico |

> **Estado dos itens B, C e D (03/12/2026): fatias CODADAS** (faltam os testes do dono, seções N, O e P do roteiro de 03/12). **D (delegação):** ações `approval_delegate` e `approval_users` (só do servidor no relay), nos dois motores (conformidade JS = Java), plataforma, app Node e app Java; quem pediu não delega nem assume, a lista de pessoas só vem para aprovador ou dono. **C (quórum e sequência):** o bloco ganhou `approvalQuorum` (2 a 20 pessoas diferentes; uma rejeição rejeita na hora) e `approvalStages` (até 5 etapas seguintes, cada uma com uma aprovação; o quórum vale só na primeira); votos e etapa moram no `ctx` da tarefa; histórico `voted` e `stage_approved`. **Decisão tomada sem consulta:** "maioria" é o número informado (não calcula a metade mais um do perfil) e a etapa seguinte só aceita perfis inteiros no Studio. **B (indicadores):** vêm pela mesma ação `approval_overview` com `metrics` (mesma permissão do painel): aprovadas/rejeitadas, tempo médio de decisão, gargalos por etapa, por aprovador e quantas precisaram de lembrete. **"Prazos cumpridos" ficou de fora:** o prazo do bloco é de lembrete, não de limite; precisa de uma decisão do dono (prazo-limite de verdade?).
| E | **Espera e temporizador** ("aguarde 3 dias") | M | — | Novo bloco que pausa o fluxo e o varredor retoma. Reaproveita a pausa da aprovação. Banco do cliente: tabela de esperas |
| F | **Escalonamento** (sem decisão no prazo: sobe ou avisa outro) | M | E, lembretes | Usa o varredor |
| G | **Formulário próprio na tarefa** (além de aprovar e rejeitar) | M a G | — | Reaproveitar o construtor de formulários; campos preenchidos viram variáveis do fluxo |
| H | **Versionamento das instâncias em andamento** | M | — | Guardar uma cópia do desenho em cada instância, para mudar o fluxo sem quebrar o que está pendente |
| I | **Ramos paralelos e junção** | G | E (estado persistido) | Muda o percurso de "fila em memória" para "fichas" com estado. Mexe no coração do motor, que também vai nos apps exportados: **maior risco de regressão** |
| J | **Sub-processos e tratamento de erro** | G | I | Novos tipos de bloco e semântica de falha |
| K | **BPMN** (importar e exportar um subconjunto) | G a XG | I, J | Subconjunto simples é viável; **cumprir a norma BPMN 2.0 inteira, com a semântica de execução, é outro produto**. Eu não prometeria "compatível com BPMN 2.0" |

Pela **definição de pronto** (seção 6), cada item novo precisa existir em **PostgreSQL e Oracle** e em **Agente, app Node e app Java**. Os esforços acima são do motor JavaScript em PostgreSQL: some o Java e o Oracle.

### Pedido avulso do dono (30/11/2026): e-mail para mais de uma tabela dinâmica

☑ **Codado (30/11/2026), falta o teste do dono** (`emailExtraSources` no nó de e-mail do motor, painel com "+ Adicionar outra tabela", `apply-sync` renomeia colunas das origens extras; testes em `bpmEmailSources.test.ts`). Valem o Agente, o app Node exportado (mesmo motor) e o **app Java** (`emailExtraSources` portado no `BpmEngine`; confirmado em 02/12/2026). Dois detalhes além do pedido: origem extra **sem filtro é ignorada** (para nunca mandar a todos os registros) e a variável de **outra** origem no texto sai vazia. O bloco de e-mail com "Tabela dinâmica" aceita hoje uma tabela alvo, um campo de e-mail e filtros. Passa a aceitar uma **lista de origens** (botão "+ Adicionar outra tabela"; cada origem = tabela, campo de e-mail e filtros). **Decisão do dono: mensagens separadas (opção A)**: cada destinatário recebe a própria mensagem, o corpo usa as variáveis da linha daquela origem, e ninguém vê o endereço do outro. O mesmo endereço em mais de uma origem recebe **uma** mensagem; origem sem registro não impede as demais. Núcleo (`cli/bpmCore.js`, nó de e-mail) + painel (`ActionPropertiesPanel.tsx`) + testes + `npm run gen:bpm`; vale nos dois bancos e no app Node exportado (mesmo motor). Esforço: P a M. Alternativa que já funciona hoje: dois blocos de e-mail em sequência.

### Pedido avulso do dono (30/11/2026): condição com "valor anterior"

☑⚠ **Implementado em 30/11/2026** (a validar na tela): cada regra do bloco If/Else ganhou a caixa **"Usar o valor anterior (do banco)"**. Caso real do roteiro Oracle: o fluxo "Antes de salvar (edição)" com `STATUS == Entregue` olhava o valor NOVO, então deixava trocar um pedido entregue para Pendente e bloqueava, por engano, mudar Enviado para Entregue. Com a caixa marcada a regra olha o registro como estava antes da edição. Sem registro anterior (criação), o campo vale vazio. O Agente só lê o registro anterior quando algum fluxo precisa (`needsOldRow`). Núcleo + painel + 11 testes; o app Node exportado já passava o registro anterior ao motor. Vale nos dois bancos.

### Debate do dono (30/11/2026): aprovação que TRAVA, gravação atômica e campos calculados

**Situação hoje (conferida no código):** a aprovação é um aviso **depois de gravar**: o registro já está no banco quando o gerente decide. O app grava o mestre e depois cada detalhe em comandos separados, **sem transação nem desfazer** (`useMasterData.ts`); se um item falha, o pedido já foi salvo. E o gatilho de PEDIDOS recebe só a linha do pedido (os itens são gravados depois), então uma condição como `ITENS_PEDIDO.QUANTIDADE >= 1000` no gatilho de PEDIDOS **pode não enxergar a quantidade** (a validar com teste).

**Decisões do dono:**
| # | Tema | Decisão |
|---|---|---|
| 1 | Aprovação pode barrar? | **Sim, por escolha de quem monta o fluxo.** O bloco de aprovação ganha um **modo**: (a) **informativo** (grava e avisa; é o padrão e o que existe hoje, para não quebrar fluxos); (b) **gravar como pendente** (nível 1: grava e marca o estado "Aguardando aprovação"); (c) **só gravar após aprovar** (nível 2, retenção: a alteração só entra no banco depois da aprovação). Os modos que travam só valem em gatilhos "Antes de..." (síncronos) |
| 2 | Nível preferido | O dono tende ao **nível 2 (retenção)** e o pedido **precisa ser retido COM os itens** (mestre + detalhes + subdetalhes como um conjunto) |
| 3 | Gravação do documento | Passa a existir um comando **"gravar documento"** (mestre, detalhes e subdetalhes em **uma transação**, tudo ou nada). É pré-requisito do nível 2 e corrige o risco de pedido gravado sem os itens |
| 4 | Condição com valor calculado | A regra do If/Else ganha a fonte **"Campo calculado"**: um campo calculado do caso de uso ou função (SOMA, MÁXIMO, CONTAGEM...) + tabela filha + campo, calculados pelo Agente para o registro atual |

**Itens do catálogo gerados (esforço do motor JS em PostgreSQL; some Oracle, Java e app exportado):**
| # | Item | Esforço | Depende de | Observações |
|---|---|---|---|---|
| H1 | **Gravação atômica de documento** (comando "gravar documento" do Agente, transação PostgreSQL e Oracle, mapa de ids gerados para os filhos, "detecta se o Agente suporta" com retorno ao caminho antigo) | G | — | Toca o caminho de gravação de TODOS os apps: entrar em fatias e com testes. O app Node e o Java exportados precisam gravar na mesma transação |
| H2 | **Campo calculado/agregado nas condições** | M | H1 (para valer com os itens já gravados) | Reaproveita `virtualFields.ts` e a compilação em SQL da consulta |
| H3 | **Modos do bloco de aprovação** | P (nível 1) + G (nível 2) | H1, H2 | Nível 2: reter a alteração na tarefa, aplicar na aprovação, descartar na rejeição, tratar conflito (registro mudou enquanto esperava), reaplicar sem pedir aprovação de novo e disparando "Ao criar/editar", e tela "Minhas tarefas" mostrando atual contra proposto |

**Limite comum:** a trava só vale por caminhos que passam pelo MetaBuilder (alterar direto no banco, ou por outro sistema, não é barrado).

**Ordem proposta:** H1 → H2 → H3 (nível 1, depois nível 2), no início da onda 4. Pela regra "sempre juntos" cada item só é anunciado quando existir também no Java, o que pede o porte do motor Java (onda 3). **Decidido (dono, 30/11/2026):** H1 adiantado para antes das ondas 2 e 3, com o app Node e o Java exportados como **exceção declarada** até lá.

**Estado do H1 (30/11/2026): Fatias 1 e 2 testadas e aprovadas pelo dono (roteiro `docs/roteiro-teste-gravar-documento.md`, Oracle). Falta a mesma bateria no PostgreSQL, se ainda não rodada, e a Fatia 3.**
- Fatia 1 (Agente): comando `save_document` em `cli/documentSave.js` (PostgreSQL com transação; Oracle com conexão própria e commit/rollback), ligações por `ref` (chave gerada do pai vai para o filho), usuário final passa pela política de gravação em cada operação, eventos do motor (Ao criar/editar/excluir) disparam só depois do commit, com mestre e itens já visíveis. Relay: `save_document` liberado a usuário final, com as tabelas das operações conferidas (`tableAccess.ts`).
- Fatia 2 (runtime): `useMasterData.ts` monta as operações (mestre + detalhes + subdetalhes) e envia de uma vez; Agente antigo ("Ação não suportada") volta ao caminho antigo; falha avisa e nada é gravado.
- Fatia 3 (apps exportados): **exceção declarada**. O app Node e o Java exportados continuam gravando mestre e depois cada item (sem transação). Entram na onda 3, junto do porte do motor.

**Estado do H2 (campo calculado nas condições, 30/11/2026): codado nos dois motores, falta o teste do dono na tela.**
- A regra do If/Else ganhou a fonte **"Valor: campo calculado"** (`source: 'calc'`): **função sobre a tabela filha** (Soma, Média, Máximo, Mínimo, Contagem, pelas relações reais do projeto) ou **campo calculado do caso de uso** (os de `virtualFields.ts`). O motor calcula no banco, para o registro do gatilho, com a mesma subconsulta do "Consultar dados" (`virtualFieldSql`), e a condição lê o resultado.
- **Limite honesto:** o cálculo precisa do registro **no banco**. Vale em "Ao criar/editar/excluir" (com o H1 os itens já estão gravados) e em "Antes de editar" (o valor de antes da gravação). ☑ **"Antes de criar" (03/12/2026):** o registro ainda não existe, então o motor calcula sobre o **documento em memória** (`_details` que a tela envia; `calcInMemory` no JavaScript e no Java, 7 fixtures de conformidade): Soma, Média, Máximo, Mínimo e Contagem dos itens da tabela filha, ou a fórmula sobre o próprio registro; vazio/não numérico vale nulo, divisão por zero vale nulo, linha criada sozinha e não tocada não conta; sem `_details` o campo vale "ausente" como antes. **Falta:** "Antes de editar" ainda lê o banco (antes da gravação).
- **Conformidade:** 6 fixtures novas (SOMA, CONTAGEM, abaixo do valor, sem registro, Oracle, tabela fora do projeto) rodam no JavaScript e no Java (41 fixtures nos dois). Vale no Agente, no app Node e no app Java, em PostgreSQL e Oracle.
- ☑ O `apply-sync` (renomear tabelas e colunas) agora também atualiza a tabela filha, as chaves e as colunas da fórmula dentro do campo calculado da regra (02/12/2026; sem teste automático da rota, que depende do Supabase).

### Decisões do dono (30/11/2026): H3, modos do bloco "Aguardar aprovação"

**☑ Codado e verificado (30/11/2026; falta o teste do dono e a release da IDE: CLI primeiro):** nível 1 em "Antes de editar" e em "Antes de criar", nível 2 (retenção) no Agente e no app Node exportado, tela "Minhas tarefas" com atual x proposto. **Limites declarados abaixo.** O modo é escolha de **quem monta o fluxo**, em cada bloco de aprovação. Os três ficam disponíveis; o padrão é o **informativo**, para não mudar nenhum fluxo existente.

| Modo | O que faz | Quando usar |
|---|---|---|
| **Informativo** (hoje) | Grava e a aprovação só avisa e registra quem decidiu | O registro pode existir antes da decisão |
| **Nível 1: gravar como pendente** | Grava e retém **só o campo de estado**; as demais edições entram na hora | A aprovação é sobre a **transição de estado** (ex.: STATUS = Aprovado) |
| **Nível 2: só gravar após aprovar** (retenção) | **Nenhuma** alteração entra no banco até a aprovação; a proposta fica na tarefa (mestre + itens + subitens como um conjunto) | Nada pode valer sem aprovação |

**Gatilhos "Antes de…" (únicos que seguram a gravação):** Antes de criar, Antes de editar e Antes de excluir. Hoje o bloco de aprovação não funciona neles (o motor avisa); o H3 cria o resultado novo "retido, aguardando aprovação". "Ao criar/editar/excluir" e "Ao carregar formulário" não seguram nada.

| Gatilho | Nível 1 | Nível 2 |
|---|---|---|
| Antes de criar | Sim (cria já com o estado "Aguardando aprovação") | Sim |
| Antes de editar | Sim, **só como transição de um campo de estado** | Sim |
| Antes de excluir | Não (não há "gravar") | Sim |

O seletor do Studio só mostra as opções que valem para o gatilho do fluxo.

**Nível 1: o que o bloco configura e faz**
- Configura: o **campo de estado** (ex.: `STATUS`) e o **valor enquanto aguarda** (ex.: "Aguardando aprovação"). O motor captura sozinho o valor que o usuário pediu e o valor anterior.
- Pedido: troca o valor pedido pelo valor "aguardando" antes de gravar; o resto da edição grava normalmente; a tarefa guarda o valor pedido e o anterior.
- **Aprova:** muda só o campo de estado para o valor pedido (aí disparam os fluxos "Ao editar"). **Rejeita:** devolve o valor anterior (ou um valor de rejeição configurado). As outras edições **não** voltam sozinhas.
- Se o estado mudou durante a espera (ex.: pedido cancelado), o motor **não aplica** e avisa.

**Opção "Bloquear edição e exclusão do registro enquanto aguarda aprovação"** (nos dois níveis; **marcada por padrão**)
- Com tarefa pendente para o registro (tabela + chave), editar e excluir são barrados antes de gravar ("Este registro aguarda aprovação e não pode ser alterado"). Quem pediu pode **cancelar a tarefa**, o que libera o registro. A aplicação da própria decisão é isenta. A checagem é do motor (Agente, app Node e app Java); no app exportado a tabela precisa dos ganchos de "Antes de…" mesmo sem fluxo escutando a edição dela.
- **Desmarcada:** no **nível 1** é o comportamento natural (as outras edições seguem possíveis). No **nível 2** aparece **"Se o registro mudar durante a espera"**, com **duas opções excludentes** (rádio): (1) **cancelar a tarefa** e avisar quem pediu (a mais segura); (2) **avisar o gerente** e mostrar o que mudou desde o pedido, para ele decidir. **"Aplicar por cima, sem checar" não será oferecido** (sobrescreve em silêncio o que outra pessoa gravou; só entra depois, se alguém pedir, com aviso fixo).
- **O que conta como "mudou":** padrão **só os campos da proposta**; alternativa **qualquer campo**.
- Em qualquer política, **quem pediu recebe sempre o e-mail** dizendo que o registro mudou e o que aconteceu com a tarefa (o aviso não é uma escolha).

**Tela de quem tenta editar um registro travado (decidido com o dono em 30/11/2026):** a tela **entra somente leitura**, com um aviso no topo ("Este registro aguarda aprovação de [aprovadores], pedido por [nome] em [data]. Não pode ser alterado até a decisão."); o botão Excluir some; **quem pediu vê "Cancelar pedido"**. A validação do servidor **continua** por baixo (a tela pode estar aberta há tempo, e a regra de verdade é do motor). A **lista ganha um cadeado** nas linhas travadas, com a dica "aguarda aprovação de…".
- **Operação "travas da tabela"** (`approval_locks`), uma só para os dois usos: devolve os registros pendentes da tabela (chave, quem pediu, quando, aprovadores); a lista usa tudo (uma consulta por página, não por linha) e a tela do registro filtra pela chave. Custo: um `SELECT` sobre as tarefas **pendentes** da tabela; só roda em tabelas com bloqueio ligado (os fluxos dizem quais); no Agente, a consulta vai **em paralelo** com a leitura do registro (o túnel custa uma ida e volta).
- **Onde a trava é imposta:** no motor, em "Antes de editar" e "Antes de excluir" (apps exportados) e **no próprio Agente**, antes de gravar (atualizar, excluir e gravar documento), porque no Agente os "Antes de…" são orquestrados pela tela e não bastam como proteção.

**Primeira entrega do H3 (30/11/2026):** seletor de modo + **nível 1 só em "Antes de editar"** + opção de bloqueio + travas (consulta, tela somente leitura e cadeado). "Antes de criar" no nível 1 **fica para junto do nível 2**: a tarefa precisa da chave do registro, que ainda não existe antes de gravar. Os valores do nível 1 (campo de estado, valor pedido, valor anterior, valor enquanto aguarda) ficam no `ctx` da tarefa: **sem coluna nova no banco do cliente**.

**Estado da primeira entrega (o que existe)**
- Motor JS (Agente e app Node) e Java: `approvalHold` (nível 1, trava, `approval_locks`, verificação de escrita), com os mesmos 15 cenários de `approvals.json`.
- Agente: trava também na gravação (`update` e `save_document`), com "gravação de cortesia" para a que segue o pedido. Runtime: registro abre somente leitura com aviso e "Cancelar pedido" (`RecordForm` + `ApprovalLockNotice`), cadeado na grade (`DynamicGrid`).
- Apps exportados Node e Java: ação `approvalLocks` (Java: endpoint `/api/bpm/approvals/locks`), `ApprovalLockBanner` na tela do registro (abre somente leitura) e cadeado na lista, só nas tabelas com fluxo de aprovação.
- Studio: seção de modo no bloco (campo de estado, valores, bloqueio), i18n pt/en/es.

**Segunda entrega do H3 (30/11/2026)**
- **Nível 1 em "Antes de criar":** o registro nasce com o estado "aguardando"; a tarefa nasce sem chave e é ligada ao registro quando ele é gravado (evento INSERT; com duas criações ao mesmo tempo, pela assinatura dos valores). **Exige "valor se for rejeitado"** (o registro novo não tem valor anterior; sem ele o bloco falha fechado).
- **Nível 2 (retenção):** `cli/approvalRetain.js` + `BpmApprovalRetain.java` (mesmos cenários de `approvals.json`). Em "Antes de criar/editar/excluir" nada é gravado: a proposta (registro com itens e subitens, como a tela mandou) fica no `ctx` da tarefa. Aprovar grava pela porta `writer` (uma transação) e dispara "Ao criar/editar/excluir" como se quem pediu tivesse gravado; rejeitar descarta; se a gravação falhar, a decisão é desfeita e a tarefa volta a pendente.
- **Conflito (registro mudou durante a espera):** política "cancelar a tarefa e avisar quem pediu por e-mail" (padrão) ou "mostrar o que mudou e deixar o aprovador confirmar" (`confirmConflict`); escopo "campos da proposta" (padrão) ou "qualquer campo". Estas opções só aparecem com a trava desligada; com a trava ligada vale o padrão.
- **Agente:** o pedido sai do "Antes de..." chamado pela tela; a gravação que vem logo depois (insert/update simples ou `save_document`) é **capturada** e vira a proposta (as permissões do usuário final são conferidas nesse momento). A exclusão é montada no pedido. **Limite:** é cooperativo (se a tela não chamar o "Antes de..." antes de gravar, grava normal) e a trava de gravação continua valendo por baixo.
- **App Node exportado:** os ganchos "Antes de..." não gravam quando o fluxo retém; aprovar grava chamando a **própria ação da tabela** (mesmas conversões e colunas permitidas) sem pedir aprovação de novo (`runUnheld`). O ator da sessão agora entra nos "Antes de..." (antes as tarefas do app Node nasciam sem quem pediu). **Itens (03/12/2026):** quando o mestre de um documento é retido, o documento inteiro (mestre + itens + subitens) fica na tarefa (`ctx.ops`, `opsKind: document`); aprovar grava o conjunto numa transação, sem "Antes de..." (`runSkipBefore`), e os itens ficam travados no servidor enquanto o pai espera (Node e Java; veja `docs/bpm-itens-retidos-design.md`). **Limites:** tarefas antigas (sem `ops`) aprovam só o mestre; o "Antes de editar" ainda lê os itens do banco; só vale quando o mestre é a primeira operação do documento.
- **App Java exportado (30/11/2026):** o controlador de cada tabela com gancho registra um **gravador** (`bpmWriteHeld`, via `BpmService.registerHeldWriter`) que grava a alteração aprovada pelo mesmo caminho da API (entidade + serviço, só colunas da tabela; a chave e a auditoria não mudam pela proposta), **sem** os "Antes de...". Aprovar chama esse gravador e dispara "Ao criar/editar/excluir"; se falhar, a decisão é desfeita. Retido na API: 202 com `heldMessage` (o formulário mostra o aviso). Testado com JUnit sem banco (criar, editar, excluir, registro que sumiu, ação desconhecida). **Limites:** como no app Node, só o registro da tabela do gatilho é retido (itens são gravados por chamadas separadas); a validação `@Valid` da API não roda na gravação aprovada (valem as regras do banco); com regras de acesso por linha, o gravador roda com o acesso de quem **aprova**.
- **Minhas tarefas** (runtime e apps): "Será criado/alterado/excluído" com valor de hoje contra o proposto, aviso de conflito e confirmação.
- Correção de um defeito da primeira entrega: o Agente chamava `bpmEngine.assertWriteAllowed`, que a casca do Agente não repassava ao núcleo (daria erro ao gravar com o motor ligado). Agora repassa, com um teste que confere toda chamada de `bpmEngine.*` do `index.js` contra a casca.

**Estado dos testes (01/12/2026):** o bloco "Aguardar aprovação" já tinha sido validado no Oracle real (roteiro do 3.1). O **nível 1 ("Gravar como pendente") foi testado ao vivo pelo dono no Oracle real**, no Agente: itens **1 a 4 e 6** do roteiro abaixo (editar e criar, travar, cancelar, aprovar e rejeitar, e-mails, histórico). O **nível 2 no Agente (item 7) também foi testado e aprovado** pelo dono. **Falta testar:** 5 (apps exportados Node e Java), 8 (conflito), 9 e 10 (apps exportados). Os apps exportados seguem verificados só por testes automáticos (conformidade JS = Java e backend Java compilando em PostgreSQL e Oracle). O nível 2 foi testado no ambiente do dono; testes ao vivo em PostgreSQL só existem para o formulário de pedidos (campos calculados).

**Defeitos achados nesses testes e já corrigidos (release 1.0.26 e 1.0.27):**
- As saídas "Aprovado" e "Rejeitado" do bloco rodavam as duas já no pedido; agora só correm depois da decisão (também no motor Java, com cenário de conformidade).
- O valor "aguardando" se perdia quando a linha da tela tinha o campo em mais de uma grafia (`status` e `STATUS`): a tela junta as chaves iguais ficando com a última, a gravação era barrada pela própria trava e o estado nunca mudava. Agora o valor é trocado em todas as grafias (Agente e Java, com cenário de conformidade).
- Itens (aba "Itens do Pedido") de um registro travado ainda podiam ser criados, editados e excluídos pela tela; os botões agora ficam ocultos. **Limite:** só na interface; a trava do servidor protege o registro do gatilho, não as tabelas de itens.
- **Campos calculados no Oracle (achado em 01/12/2026, corrigido, falta reteste no Oracle):** no formulário de pedidos em Oracle, o **Total Item** de todas as linhas mostrava o valor da primeira linha e o **Total Pedido** (soma dos itens) ficava 0,00; no PostgreSQL o mesmo caso de uso estava certo. Causa: o avaliador de fórmulas (`src/lib/formulaEvaluator.ts`) comparava o nome da tabela do item **diferenciando maiúsculas** (Oracle devolve `ITENS_PEDIDO`, a fórmula guarda `itens_pedido`): a linha de item caía no ramo da linha-mestre e achava o alias da primeira linha, e a lista de itens da soma não era encontrada. Agora as duas buscas ignoram maiúsculas, com testes (`formulaEvaluator.test.ts`) que reproduzem os dois sintomas. **Limite:** o app exportado tem o próprio avaliador (gerado em `relation-section.ts`). Revisado por leitura em 02/12/2026: ele busca os campos ignorando maiúsculas (`getFieldValue`) e não compara o nome da tabela do item, então não tem esse defeito; não foi executado em Oracle real.
- O log do Agente passou a explicar por que a trava barrou uma gravação (campo recebido, valor esperado, se a gravação liberada já foi usada).

**Roteiro de testes do dono (H3)**
1. ☑ *(testado 01/12/2026)* Fluxo "Antes de editar" em pedidos, bloco no modo "Gravar como pendente" (campo STATUS, valor "Aguardando aprovação"). Editar o pedido para STATUS = Aprovado: grava com "Aguardando aprovação", as outras edições entram, a tarefa aparece em Minhas tarefas.
2. ☑ *(testado 01/12/2026)* Reabrir o pedido: somente leitura, aviso no topo; lista com cadeado; quem pediu vê "Cancelar pedido" (outro usuário não).
3. ☑ *(testado 01/12/2026)* Aprovar: STATUS vira Aprovado e disparam os fluxos "Ao editar". Rejeitar: volta ao valor anterior (ou o de rejeição).
4. ☑ *(testado 01/12/2026)* Tentar gravar pelo Agente/API um registro travado: recusado com a mensagem. Desmarcar "Bloquear edição": o registro volta a ser editável e o estado continua "aguardando".
5. ☐ Repetir 1 a 4 no app Node e no app Java exportados (PostgreSQL e Oracle).
6. ☑ *(testado 01/12/2026)* **Nível 1 em "Antes de criar":** bloco "gravar como pendente" com valor de rejeição; criar o registro: nasce "aguardando", aparece em Minhas tarefas e o cadeado na lista; aprovar/rejeitar aplicam o valor.
7. ☑ *(testado e aprovado 01/12/2026)* **Nível 2 no Agente:** fluxo "Antes de editar" com "só gravar após aprovar": editar um pedido com itens, salvar: nada muda no banco; em Minhas tarefas aparece "Será alterado" (atual x proposto) e os itens; aprovar grava pedido e itens; rejeitar descarta. Repetir criando (nada nasce até aprovar) e excluindo.
8. ☐ **Conflito:** com a trava desligada, editar o registro por outro caminho enquanto a tarefa espera; aprovar: política "cancelar" cancela e manda e-mail a quem pediu; política "avisar o gerente" mostra o que mudou e pede confirmação.
9. ☐ **App Node exportado (PostgreSQL e Oracle):** mesmo fluxo com o registro da tabela do gatilho: salvar mostra "Enviado para aprovação"; aprovar grava pela ação da tabela. Conferir que quem pediu consegue cancelar.
10. ☐ **App Java (PostgreSQL e Oracle):** mesmo fluxo do item 9 contra a API: salvar devolve o aviso "Enviado para aprovação"; aprovar grava pelo serviço da tabela; conferir criar, editar e excluir.

**Limites a declarar**
- Em "Antes de editar" o campo calculado (H2) enxerga os itens como estavam **antes** da gravação: se o total é a **soma dos itens** e o usuário os altera na mesma tela, a regra pode ser contornada. Se o total é uma coluna do pedido, funciona. Para somar itens editados junto, falta usar o documento em memória também aqui (o cálculo já existe, desde 03/12/2026, para "Antes de criar").
- Nos apps Node e Java exportados o pedido retido **não leva os itens** (eles são descartados): desenho em `docs/bpm-itens-retidos-design.md`, aguardando decisões do dono.
- A trava só vale pelos caminhos do MetaBuilder: alterar direto no banco ou por outro sistema não é barrado.

**Ordem de entrega:** (1) seletor de modo no bloco (informativo como padrão) + **nível 1** + **opção de bloqueio**; (2) **nível 2** como entrega própria (guardar o documento na tarefa, aplicar na aprovação pelo comando "gravar documento" do H1 sem pedir aprovação de novo e disparando "Ao criar/editar", descartar na rejeição, política de conflito, e a tela Minhas tarefas mostrando atual contra proposto). Cada parte só é dada como pronta nos dois motores, nos dois bancos e nos três lugares onde roda (Agente, app Node e app Java).

---

## 5. Ordem sugerida

Os critérios: o que o dono já decidiu primeiro, depois o que mais valor dá por esforço, e as dependências.

| Onda | Itens | Por quê |
|---|---|---|
| **1** | 3.1 Oracle | Já decidido, independente, e o dono tem o ambiente. Também destrava o 3.2 em Oracle |
| **2** | 3.2 Aprovação no app Node exportado | Já decidido. O mecanismo de tabelas do app já existe |
| **3** | 3.3 **Aprovação no app Java**, incluindo o **porte do motor para Java** | Já decidido e, com a regra "sempre juntos", precisa existir **antes** dos recursos novos: assim cada um deles é construído uma vez em cada motor, sem retrabalho. É o maior bloco do plano |
| **4** | A (painel) e B (indicadores), C (sequência) e D (delegação): **a onda inteira antes de passar à 5** | O que mais pesa na percepção de "BPM" e no pedido dos clientes depois da aprovação simples. Compartilham a base de tarefas. Cada item nasce **nos dois motores e nos dois bancos** |
| **5** | E (espera) e F (escalonamento), **feitos em partes, evoluindo aos poucos** | Compartilham a base de pausa e do varredor. Mesma regra: cada parte só é dada como pronta nos dois motores e nos dois bancos |
| **sob demanda** | G, H, I, J, K | Só com cliente real pedindo; I e J mudam o motor |

**Nota de numeração (28/11/2026):** o porte do Java subiu para a onda 3. O que antes se chamava "onda 3" (painel, indicadores, sequência, delegação) agora é a **onda 4**, e o que era "onda 4" (espera e escalonamento) agora é a **onda 5**. Onde o dono falou de "ondas 3 e 4" ou "depois da onda 4", leia pela nova numeração.

Com as ondas 1 a 5 concluídas, eu me sentiria à vontade para chamar o produto de **"BPM leve"**. Até lá, o nome certo continua sendo **"Automação de processos com aprovações"**.

---

## 6. Decisões

Respostas do dono em 28/11/2026:

| # | Pergunta | Decisão |
|---|---|---|
| 1 | `mb_help_feedback` e `mb_logs` também em Oracle? | **Sim, também em Oracle.** Entra no escopo do 3.1 |
| 2 | Manter dois motores (Node e Java) a cada recurso novo, ou o Java acompanha com defasagem? | **A) Sempre juntos.** O dono não quer separar Node de Java, nem PostgreSQL de Oracle: **uma funcionalidade só é dada como pronta quando está feita em todas as combinações** (ver "Definição de pronto" abaixo) |
| 3 | O Java espera as ondas dos recursos novos? | **Não: o porte do Java sobe para antes** dos recursos novos (decidido em 28/11, ver "Ordem" abaixo). Entre os recursos, a **onda 4 (painel, indicadores, sequência, delegação) é feita inteira** e só depois vem a **5 (espera e escalonamento)**, que pode ser feita **em partes**, evoluindo aos poucos |
| 4 | O projeto Oracle do dono pode ser usado nos roteiros? | **Sim.** O projeto PostgreSQL está mais completo, e o dono **faz o Oracle acompanhar** (mesmas tabelas, usuários e pedidos de teste) |
| 5 | Quem vê o painel de processos? | **O dono do projeto (owner) decide.** O painel entra na **matriz de permissões por perfil**, como já acontece com a tela de Automações: ele configura quais perfis enxergam. Padrão: **negado** (sem permissão explícita, ninguém vê) |
| 6 | Posicionamento | **Mantemos "Automação de processos com aprovações"** por enquanto. Depois de finalizar a **onda 5** (o antigo "onda 4"), conversamos sobre "BPM leve" |

### Decisão 2: sempre juntos — definição de pronto

Hoje existe **um motor** em JavaScript, que roda no Agente e no app Node exportado. O app Java exportado precisará de um **segundo motor**, em Java (item 3.3). Entre "A) sempre juntos" e "B) Java com defasagem declarada", o dono escolheu **A**, com o mesmo raciocínio para PostgreSQL e Oracle.

**Definição de pronto** (vale para todo recurso novo, inclusive os do catálogo da seção 4):

| Eixo | Combinações que precisam funcionar |
|---|---|
| Banco | **PostgreSQL e Oracle** |
| Onde roda | **Agente CLI**, **app Node exportado** e **app Java exportado** |

- Enquanto uma combinação aplicável faltar, o recurso **não é anunciado como pronto** (nem entra nos release notes como entregue).
- Se uma combinação **não puder** existir por natureza (exemplo: Download sem login, que não tem dono para o arquivo), isso é uma **exceção declarada**: fica registrada numa tabela de exceções neste documento, decidida pelo dono, e o selo "Vai no app exportado" a mostra ao desenvolvedor. Hoje as exceções são: Download sem login (com login vai nos apps Node e Java, desde 03/12/2026); aprovação nos apps exportados (o Node e o Java já têm, aguardando o teste do dono; deixa de ser exceção quando os dois forem testados); **gravação atômica do documento (H1)** nos apps exportados (Node e Java) até as ondas 2 e 3.
- O custo dos itens do catálogo (seção 4) **passa a incluir o Java e o Oracle**: cada item custa quase o dobro do que está na tabela se ele precisar existir nos dois motores. Os esforços da seção 4 são estimados para o motor JavaScript em PostgreSQL; some o Java e o Oracle ao planejar.

**Ordem (decidido em 28/11/2026): opção 1.** Como a definição de pronto exige o Java, o **porte do motor Java sobe para antes dos recursos novos**. A sequência fica: 1) Oracle, 2) aprovação no app Node, 3) Java (porte do motor e aprovação), 4) painel, indicadores, sequência e delegação, 5) espera e escalonamento. Cada recurso novo é construído **uma vez em cada motor** (JavaScript e Java) e **nos dois bancos**, sem retrabalho, e só então é anunciado.

Efeito prático: os recursos novos (ondas 4 e 5) chegam **mais tarde** ao cliente, porque o Java vem antes, mas chegam **completos**. Para o cliente que não usa app Java, os dois caminhos de ordem entregariam a mesma coisa; a escolha protege a regra de não anunciar recurso pela metade.

## 7. O que não faremos (limites de arquitetura)

- **Executar fluxos na nuvem do MetaBuilder** contra o banco do cliente. Exigiria acesso direto ao banco, o que contradiz a arquitetura do produto. Consequência aceita: o **Agente precisa estar ligado** para os fluxos agendados rodarem.
- **Prometer BPMN 2.0 completo.** Só um subconjunto, se houver demanda (item K).
