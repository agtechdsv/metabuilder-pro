# Fase 7 — primeira impressão do código exportado (05/12/2026)

Continuação de `docs/auditoria-codigo-exportado-2026-12-04.md` e `docs/reauditoria-2026-12-05.md`. Depois desta fase vem a reauditoria completa (sem pressa, "a real da real").

**Regras desta fase (combinadas com o dono em 05/12):**
- Ordem: reconferência das 4 apps → altos → médios → sincronização → estruturais.
- Compilar e testar só em **cópias** no rascunho; nunca nos repositórios do cliente (`C:\Users\Alexandre\AGTech\MetaBuilderPRO`).
- Commits locais intermediários permitidos (padrão `fix(gerador): ...`, sem Co-Authored-By). **Sem push** até o dono pedir (o push publica o gerador na Vercel).
- Antes de cada commit: `npx tsc --noEmit`, `npx vitest run` (com `MB_COMPILE_JAVA=1` quando mexer no Java) e, no fim de cada bloco, `npm run build`.
- Retomadas agendadas: 05/12 13:31 e depois de 5 em 5 horas. Cada retomada lê esta lista e continua do primeiro item não marcado.

## Andamento

### 0. Reconferência
- [x] 0.1 Tabela de compilação das 4 apps exportadas hoje (tsc, next build, npm test, lint, mvn test), em cópias.

### A. Altos
- [x] A1 Java: trava de aprovação dos itens também no PUT/DELETE direto dos itens (hoje só no DocumentController).
- [x] A2 Java: banco vazio sem administrador (V2 dá permissão a grupo que não existe; Oracle semeia id de teste `e2e00000-...`).
- [x] A3 Documento retido: confirmar se leva operações de outras tabelas que o aprovador não vê; corrigir se sim.
- [x] A4 READMEs do Java verdadeiros (`-Dtest=` inexistente, `/api/auth/login` 501, senha no properties, `.env` que o Spring não lê, `docker run` sem variáveis).
- [x] A5 Marca da ferramenta nas telas ("POWERED BY METABUILDER", "SISTEMA METABUILDER").

### B. Médios
- [x] B1 Número: padrão de milhar só em coluna inteira (`-23.550` em numeric não pode virar -23550).
- [x] B2 Oracle Node: `normalizeOracleParams` não converte texto em data em coluna de texto.
- [x] B3 Java: busca do usuário do login por igualdade (conferir se sobrou algum `LIKE %email%`).
- [x] B4 Java: excluir grupo com membros em transação, sem 500 no meio.
- [x] B5 Java: `e.getMessage()` fora das respostas (DocumentController, BpmApprovalController).
- [x] B6 Java: `mb_logs` como `systemWrite` no backend.
- [x] B7 Comentários com caminhos internos da plataforma; `utils/supabase` em app sem Supabase; `search_path=crm` e `db_schema_name` fixos; `NEXT_PUBLIC_PROJECT_ID` sem uso; webhook documentado no Oracle Node sem a rota.
- [x] B8 Logs de SQL desligados por padrão (Node: console.log de todo SQL; Java: `org.hibernate.SQL=DEBUG`).
- [x] B9 Nomes Java em PascalCase também quando o nome do modelo não tem "_" (`Itenspedido`).
- [x] B10 Testes gerados cobrindo mais (Node: ações/guardas; Java: serviços e controllers além do AccessRules).

### C. Sincronização na IDE
- [x] C1 `mvnw.cmd` (e demais `eol=crlf`) aparecendo alterado logo após exportar (isomorphic-git x `.gitattributes`).
- [x] C2 `package-lock.json` versionado.

### D. Estruturais (pendências de 04/12)
- [x] D1 (item 10) Quadros (kanban, gantt, calendário...) e frontend Java leem a tabela inteira.
- [x] D2 (item 18) Avisos do ESLint (~3 mil por app).
- [x] D3 (item 15) Quebrar `DetailRelationSection` (3.251 linhas).
- [x] D4 (item 12) Java: CRUD genérico / DTOs. **Escopo combinado para não mudar o contrato da API:** (a) a paginação/ordenação segura (pageOf, MAX_PAGE_SIZE) num utilitário único usado por todos os serviços; (b) classe base só para o que é idêntico entre os serviços sem regras de acesso; (c) DTOs de entrada e @Version ficam fora (mudam o JSON da API e exigem coluna nova no banco do cliente).
- [x] D5 (item 19) Testes com banco de verdade. **Escopo:** teste opcional no app Node que só roda com TEST_DATABASE_URL (lê a página de uma tabela, sem gravar nada); no Java, o mesmo com SPRING_DATASOURCE_URL de teste. Sem a variável, fica pulado (o CI de quem recebe não tem banco).

## Registro
- **05/12, reconferência (0.1):** as 4 apps exportadas hoje passam em tudo, em cópias: install, tsc, next build, npm test, lint (só erros) e, nas Java, mvn test.
- **A1:** a trava do pai (pedido aguardando aprovação) vale também nas ações dos itens (Node: create/update/delete conferem bpmParentLock; volta como __bpmError) e na API dos itens (Java: 409), não só no documento.
- **A2:** Java ganhou `config/FirstAdminSetup.java`: MB_ADMIN_EMAIL/MB_ADMIN_PASSWORD criam grupo Administradores, usuário e vínculo num banco vazio. A V2 (e o access-control.sql) só dá permissão a grupo que existe no banco.
- **A3:** confirmado e corrigido. O documento só aceita a tabela do mestre e as das abas da tela; retido para aprovação, cada item precisa apontar para o próprio documento (Node e Java). Teste de ataque em exportedSecurityAttacks.
- **A4:** README do backend Java: credenciais em local.properties/variáveis, primeiro acesso, teste citado que existe, login 501 explicado, docker run com variáveis, V1 com FK/índices.
- **A5:** sem POWERED BY/SISTEMA METABUILDER nas telas (subtítulo = descrição da tela); e-mails das automações e descrição da API com o nome do app.
- **B1:** coluna decimal sem vírgula: o ponto é o decimal (-23.550 → -23.55); dois pontos só podem ser milhar.
- **B2:** Oracle Node: a ação informa as colunas de texto (TEXT_COLS) e o cliente do banco não as converte em data.
- **B3:** já resolvido pelo bloqueador 1 (busca por e-mail exato em /api/system/login-user).
- **B4:** excluir grupo/usuário é tudo ou nada: Node numa transação; Java com o backend apagando permissões e vínculos na mesma transação (o frontend faz uma chamada).
- **B5:** Java: DocumentController e BpmApprovalController não devolvem mais o detalhe interno de exceção (fica no log); recusa de controlador (409 etc.) mantém o motivo.
- **B6:** Java: tabelas internas sem tela (mb_logs, mb_help_feedback) são systemOnly no mb-access.json.
- **B7:** comentários do código exportado sem cli/..., src/lib/..., scripts/... e "porte de" (emitter/scrub-internal-refs.ts, aplicado no fim do Node e do Java); webhook só documentado quando existe; NEXT_PUBLIC_PROJECT_ID só com tela de IA. Mantidos de propósito: "Studio" nos comentários (é onde o dev do cliente configura), utils/supabase (o código das telas de IA importa esse caminho) e search_path (vem do esquema configurado no projeto).
- **B8:** SQL fora do log por padrão: Node só com DB_LOG_SQL=1 (ou consulta > 2 s, aviso curto); Java org.hibernate.SQL=WARN.
- **B9:** nome todo em maiúsculas (Oracle: ITENS_PEDIDO) vira ItensPedido (antes ITENSPEDIDO / Itenspedido). Muda nomes de classes/funções no Oracle: a próxima sincronização mostra esse diff.
- **B10:** testes gerados no app Node: releitura da sessão sem ciclo (tests/session-refresh.test.ts), exclusão recusada sem apagar nada e decimal com ponto (tests/actions.test.ts). Java backend continua só com AccessRulesTest quando há regras (os serviços guardados não têm teste unitário gerado).
- **C1:** .gitattributes com `*.cmd -text` e `*.bat -text`: o mvnw.cmd (CRLF) não aparece mais alterado depois de exportar (conferido com Git de verdade, inclusive autocrlf=true).
- **C2:** depois de um npm install que deu certo, a IDE versiona o package-lock.json no ramo atual (LocalSyncManager.commitLockfiles). Vale pela web (sem release da IDE).
- **D1:** quadros (kanban, gantt, galeria, agenda, timeline, mapa, mapa mental, fluxo) leem no máximo 5.000 registros, os mais recentes (antes: a tabela inteira), com aviso no log do servidor quando cortam; o frontend Java para de buscar páginas ao chegar no limite. Paginação de verdade dentro do quadro (janela de datas, colunas sob demanda) fica para depois: muda a interação.
- **D2:** avisos do ESLint (pg-node, medido em cópia): 3.351 → ~200 sem o no-explicit-any. Imports e funções de apoio não usados saem do código exportado (emitter/prune-imports.ts, com teste); catch sem uso da variável aceito; estado das abas só quando há abas. **no-explicit-any desligada no app gerado**, com o motivo no eslint.config (linhas do banco com colunas da configuração): decisão consciente, a reauditoria deve pesar. Achado no caminho: os quadros não mostravam o erro ao salvar pelo modal (saveError nunca aparecia) e o bloqueio de um fluxo nem virava erro; agora aparece.
- **D3:** DetailRelationSection dividido em components/detail-relation/ (types.ts, field-helpers.ts, SubItemAccordion.tsx); o principal reexporta os tipos (emitter/split-detail-relation.ts).
- **D4 (parcial, de propósito):** a paginação/ordenação segura saiu de cada serviço para `services/Paging.java` (uma regra só). Não feito: classe base de CRUD (os serviços com regras de acesso são diferentes entre si; ganho pequeno, risco alto sem teste com banco) e DTOs de entrada / @Version (mudam o JSON da API e exigem coluna nova no banco do cliente). Ficam como pendência estrutural para depois do INPI.
- **D5 (opcional):** `tests/db.integration.test.ts` no app Node: com TEST_DATABASE_URL (PG) ou TEST_DB_* (Oracle) lê uma página de uma tabela pelas ações (só leitura); sem as variáveis fica pulado. Não rodei contra o banco do dono (exigiria ler o .env.local). Java: não feito (precisaria de banco de teste no CI de quem recebe).

