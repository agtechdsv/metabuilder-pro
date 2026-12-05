**REAUDITORIA CONCLUÍDA** (05/12/2026)

# Reauditoria do código exportado — 05/12/2026 (Fase 6)

Projetos: `vendas-pg-node`, `vendas-ora-node`, `vendas-pg-java`, `vendas-ora-java` em `C:\Users\Alexandre\AGTech\MetaBuilderPRO`, exportados com a IDE v1.0.34 (commit `chore(gerador): código gerado do projeto ...` em cada pasta).
Método: o da auditoria de 04/12 (`docs/auditoria-codigo-exportado-2026-12-04.md`). Compilação e testes em cópias no rascunho; revisores independentes; críticos conferidos por leitura. Achado já listado em "Pendências para a rodada final" = pendência conhecida.

## Andamento
- [x] 1. As 4 pastas têm o commit do gerador da v1.0.34.
- [x] 2. Cópias no rascunho e compilação/testes reais.
- [x] 3. Revisores independentes (Node, Java, transversal) — relatórios recebidos; notas dos revisores: pg-node 4, ora-node 3, pg-java 3,5, ora-java 3 (primeira impressão: 6 / 5,5 / 5 / 4,5).
- [x] 4. Críticos conferidos por leitura (abaixo). Em andamento: build Node em cópia com node_modules real e `mvn test` dos dois Java.

## Críticos (conferidos por leitura)
1. **Java (PG e Oracle) — o login não funciona para ninguém. NOVO, causado pela Fase 0.** O frontend busca o usuário pela API (`frontend/lib/auth-user.ts`, `GET /api/usuarios?email=`) e compara a senha com `user['hash_senha']`; a entidade tem `@JsonProperty(access = WRITE_ONLY)` no hash, então a API nunca o devolve: `bcrypt.compare(senha, '')` é sempre falso. Correção: conferir a senha no backend (endpoint de autenticação só para chamada interna) em vez de trazer o hash.
2. **Node (PG e Oracle) — `deleteXWhere` apaga em massa sem a regra do grupo nem o "Antes de excluir". NOVO.** `app/actions/<tabela>.ts`: só `assertTableWrite` (sessão + tabela das telas); `assertWriteAllowed` (grupo só leitura) e os gatilhos do BPM só estão em create/update/delete. Um usuário que só consulta Pedidos chama `deletePedidosWhere({ status: 'Pendente' })`. Correção: guarda de grupo e BPM também no `deleteXWhere`, ou gerar a função só para as tabelas de vínculo da gestão de acesso.
3. **Java — exclusão em cascata física ignora permissões, regras e automações das filhas.** Pendência conhecida (auditoria de 04/12, "Altos": cascata por SQL nativo); a reauditoria a eleva a crítico por apagar itens de pedidos aprovados ao excluir um produto.

## Altos novos
- **Leitura sem o nível da tela (Node e frontend Java):** "nenhum" numa tela só vale para a navegação (`proxy.ts`); as ações de leitura (`getXList`, autocomplete, BI) devolvem a tabela inteira a um grupo sem acesso. `assertTableRead` só barra as `mb_*`. A exportação confere `acc.no`; as ações não.
- **Oracle Node: `/api/ai-db` tem SQL do PostgreSQL** (`$1`, `LIMIT`, `ILIKE`, `RETURNING`, `information_schema`): a tela Gerenciamento de Produtos (tela de IA) não funciona.
- **Frontend Java: tela de IA chama `/api/ai-db`, que não existe no frontend Java** (a confirmar em execução).
- **`/api/ai-db` (Node) não exige a sessão relida:** usuário desativado continua usando a rota até o cookie vencer (7 dias).
- **Documento retido leva operações de outras tabelas que o aprovador não vê** (a confirmar o que a tela de aprovação mostra).
- **Java: a trava de aprovação dos itens só vale no DocumentController**; o PUT/DELETE direto dos itens passa.
- **Java: banco vazio sem administrador** (V2 dá permissão a um grupo que não existe e não cria usuário; no Oracle o id semeado é de fixture de teste `e2e00000-...`).
- **Marca da ferramenta nas telas:** "POWERED BY METABUILDER" no login e "SISTEMA METABUILDER" em ~40 telas (os quatro).
- **READMEs do Java ainda com afirmações falsas:** `-Dtest=TarefasServiceTest` (só existe `AccessRulesTest`), `POST /api/auth/login` devolvendo token (responde 501), senha no `application.properties`, `cp .env.example .env` (o Spring não lê), `docker run` sem variáveis.

## Médios novos (resumo)
- Conversão de número no Node ainda muda valor: `-23.550` (latitude num `numeric`) vira -23550 pelo padrão de milhar.
- Oracle Node: `normalizeOracleParams` converte texto com cara de data em Date também em coluna de texto.
- Java: busca do usuário do login por "contém" (`LIKE %email%`, 5 resultados): pode pegar outra conta ou deslogar quem não aparece entre os 5.
- Java: excluir grupo com membros dá 500 no meio e deixa o grupo sem permissões (sem transação).
- Java: `DocumentController`/`BpmApprovalController` devolvem `e.getMessage()` (detalhe interno) ao cliente.
- Java: `mb_logs` sem `systemWrite` no backend (só a guarda do frontend impede).
- Comentários com caminhos internos da plataforma (`cli/bpmEngine.js`, "porte de cli/bpmCore.js", "sandbox da plataforma"); pasta `utils/supabase` em app sem Supabase; `search_path=crm` e `db_schema_name: "crm"` fixos; variável `NEXT_PUBLIC_PROJECT_ID` documentada sem uso; webhook documentado no Oracle Node sem a rota.
- Logs: `console.log` de todo SQL (Node) e `org.hibernate.SQL=DEBUG` por padrão (Java).
- Nomes Java no Oracle ainda colados (`Categoriasprodutos`, `Itenspedido`): a conversão para PascalCase não separa palavras sem "_" no nome do modelo.
- Testes gerados cobrem pouco (3 arquivos Node; 1 classe Java quando há regras de acesso).
- [x] 5. Notas e relatório final.

## Achados já anotados
- **(novo, baixo) `mvnw.cmd` aparece alterado logo após exportar (as duas Java).** O `.gitattributes` gerado pede `*.cmd text eol=crlf`; a IDE (isomorphic-git) grava o arquivo com CRLF no repositório sem normalizar, e o Git da máquina normaliza para LF ao comparar: o arquivo inteiro aparece como modificado. Também: `package-lock.json` sem versionar depois do `npm install` (esperado: o README manda versionar).
- **(novo, ALTO) `npm test` não roda nos apps exportados (Node e frontend Java).** O Vitest 5 precisa do pacote `vite` (dependência "peer"); o `.npmrc` gerado tem `legacy-peer-deps=true`, então o `npm install` não o instala: `Cannot find package 'vite'`. O teste de compilação da plataforma não pegou porque usava as dependências da plataforma. Correção: `vite` explícito nas devDependencies gerados.
- **pg-node (cópia):** `tsc` ok; lint 0 erro(s) e 3.359 aviso(s) (pendência conhecida, item 18); build: a refazer sem junção de pastas (o Turbopack não aceita `node_modules` fora da raiz).

## Compilação e testes (executado, em cópias)

| Projeto | tsc | next build | npm test | lint | mvn test |
|---|---|---|---|---|---|
| pg-node | ✅ | ✅ | ❌ falta o pacote `vite` | 0 erro / 3.359 avisos | — |
| ora-node | ✅ | ✅ | ❌ falta o pacote `vite` | 0 erro / 3.288 avisos | — |
| pg-java | frontend ❌ 1 erro | frontend ❌ | ❌ falta `vite` | 0 erro / 3.114 avisos | ✅ 2 testes |
| ora-java | frontend ❌ 2 erros | frontend ❌ | ❌ falta `vite` | 0 erro / 3.046 avisos | ✅ 2 testes |

- **Frontend Java não compila (CRÍTICO, não corrigido na Fase 0):** `app/(protected)/bi---*/AnalyticsClient.tsx:807` — `setExportOpen(o => !o)` com `const setExportOpen = (_v: any) => {}` (BI sem o motor de SQL, `layers/routes/analytics-page.ts:1278`): `o` vira `any` implícito. Correção de uma linha (tipar o parâmetro). Os projetos de teste da Fase 0 não tinham tela de BI no frontend Java, por isso o teste de compilação não pegou.
- O `next build` foi feito com `--webpack` (o Turbopack não aceita `node_modules` ligado de fora da pasta da cópia); o resultado de tipos e páginas é o mesmo.

## Notas

Critério de 04/12: um crítico confirmado ou "não compila" impede passar de 4.

| Projeto | 02/12 | 04/12 | **05/12** | O que segura a nota |
|---|---|---|---|---|
| Node PG | 4,5 | 3 | **4** | compila; crítico `deleteXWhere`; `npm test` não roda |
| Node Oracle | 5,5 | 3 | **3,5** | compila; mesmo crítico; tela de IA quebrada (`/api/ai-db` com SQL do PostgreSQL) |
| Java PG | 6,5 | 3 | **3** | backend ✅ (testes passam); frontend não compila; login não funciona |
| Java Oracle | 5,5 | 2 | **2,5** | idem, mais nomes ainda colados e semente de teste no V2 |

**Leitura honesta:** as notas quase não subiram porque cada projeto ainda tem um bloqueador que impede passar de 4. Por baixo, a base melhorou muito (os três revisores elogiaram sessão, SQL parametrizado, guarda de ações, JWT, cabeçalhos, Flyway com FK, CI e DEPLOY); sem os bloqueadores, a estimativa dos revisores fica em 6 a 7 (primeira impressão 4,5 a 6 com a marca e os READMEs ainda contando).

## O que melhorou desde 04/12 (confirmado)
- Node compila (`next build`), backend Java compila e os testes passam (`mvn test`), Oracle Java sem classes duplicadas.
- Os dois críticos de 04/12 resolvidos: tarefas de aprovação e tabelas de usuários/grupos/permissões fora do alcance do usuário comum; ações sem sessão recusadas.
- Senha nunca trocada por edição, CSV sem fórmula, cabeçalhos de segurança, segredos fora do `application.properties`, limite de login.
- Lista paginada no banco (Node), datas com hora, exclusão que falha avisa, "Depois de..." após o commit, Flyway com identity/FK/índices e acesso na V2.
- Um arquivo de ações por tabela (54 → 27 no PG), sem UUID, `lib/form-helpers`, README do Node, ProblemDetail no Java.
- EditorConfig, .gitattributes, ESLint (0 erro), Prettier, CI de exemplo; `mvnw` 100755; histórico com commits no padrão.

## Bloqueadores para passar de 4 (ordem sugerida)
1. **Java: login** — conferir a senha no backend (endpoint interno, só chamada "sistema") em vez de buscar o hash pela API.
2. **Frontend Java: BI** — tipar `setExportOpen` (1 linha) e pôr uma tela de BI no teste de compilação.
3. **`vite` nas devDependencies** geradas (Node e frontend Java) e o teste de compilação rodando com as dependências do próprio app.
4. **Node: `deleteXWhere`** — guarda do grupo e "Antes de excluir", ou só nas tabelas de vínculo.
5. **Leitura com o nível da tela** — `assertTableRead` conferindo `acc.no` (ações de lista, autocomplete, BI), como a exportação já faz.
6. **`/api/ai-db`** — sessão relida; SQL do Oracle no Node Oracle; a rota (ou a tela de IA) no frontend Java.
7. **Exclusão em cascata** — bloquear quando há filhos (ou conferir permissão e automações das filhas), Node e Java.

### Correção dos 7 (05/12/2026, no gerador; falta exportar de novo e conferir nas 4 apps)
1. **Login Java:** novo `controllers/SystemLoginController.java` (`POST /api/system/login`, `GET /api/system/login-user`), só para o token "sistema" quando há regras; confere bcrypt/sha256/md5/texto no backend e devolve o usuário sem o hash. O frontend (`lib/auth-user.ts`) chama `verifyLogin` e não toca mais na senha.
2. **BI no frontend Java:** `setExportOpen` tipado; o teste de compilação ganhou uma tela de BI e uma tela de IA.
3. **`vite`** nas devDependencies geradas (Node e frontend Java), com teste.
4. **`deleteXWhere`:** só existe na tabela de vínculo usuário-grupo da gestão de acesso, e lá também passa pela guarda do grupo.
5. **Leitura pelo nível da tela:** `READ_SCREENS` (tabela → telas que a mostram, inclusive consultas e abas) e `assertTableRead` recusa quando todas essas telas estão em "sem acesso" para o grupo.
6. **`/api/ai-db`:** sessão relida (`requireActionUser`), leitura/gravação pelo nível da tela, colunas só do modelo (sem `information_schema`), SQL do Oracle no app Oracle, erro sem detalhe do banco; no frontend Java a rota fala com a API REST (igualdade, editar/excluir pela chave).
7. **Exclusão em cascata:** segue a opção **"Em cascata"** do botão Excluir da tela, como na plataforma (revisto após o teste do dono em 05/12: a primeira versão decidia pelos itens do formulário e ignorava a opção). Marcada: apaga antes o que aponta para o registro. Desmarcada: qualquer tabela com linhas apontando **recusa** a exclusão com a mesma mensagem da plataforma (409 no Java), conferido antes de apagar qualquer coisa. O vínculo usuário-grupo e as permissões do grupo sempre saem junto; coluna de auditoria só é anulada. Se várias telas usam a tabela, basta uma com a opção marcada.

### Achados no teste do dono (05/12, corrigidos)
- Login em ciclo: a releitura da sessão montava as permissões pelas ações, que pediam a sessão de novo; agora vale a sessão assinada durante a releitura (teste `sessionRefreshLoop`).
- `READ_SCREENS` com id do modelo no lugar do nome da tabela.
- Card de grupo do menu dava 404: o app ganhou o dashboard do grupo (`/grupo/<id>`), respeitando "Disponibilizar DashBoard"; o menu abre o grupo ao passar o mouse ("Expandir ao passar o mouse") e o clique leva ao dashboard do grupo.

## Depois dos bloqueadores (sobe a primeira impressão)
- Tirar "POWERED BY METABUILDER" e "SISTEMA METABUILDER" das telas; comentários com caminhos internos; `utils/supabase` → `lib/local-db`.
- READMEs do Java verdadeiros (teste citado que não existe, `/api/auth/login`, `.env`, `docker run`), primeiro administrador num banco vazio, semente sem id de teste.
- Busca do usuário do login por igualdade (não "contém"); excluir grupo em transação; `e.getMessage()` fora das respostas; `mb_logs` como `systemWrite`.
- Número com padrão de milhar só quando a coluna é inteira; Oracle Node sem converter texto em data.
- Logs de SQL desligados por padrão; nomes Java PascalCase também sem "_" no nome; `.gitattributes` x isomorphic-git (`mvnw.cmd` sempre "alterado").

## Pendências conhecidas que a reauditoria confirmou (lista de 04/12)
- Itens 10 (quadros e frontend Java leem a tabela inteira), 12 (CRUD genérico/DTOs), 15 (`DetailRelationSection` com 3.251 linhas), 17 (sem `package-lock`), 18 (avisos do ESLint), 19 (testes com banco) — continuam.
- Item 8 ("tela sem linha vale como escrita") e o `Referer` como restrição extra — continuam (decisão do dono).
- Itens 1 a 7 e 16 (provar com o app rodando) — em parte: o dono instalou e abriu o pg-node; login e navegação não foram verificados nesta reauditoria.
