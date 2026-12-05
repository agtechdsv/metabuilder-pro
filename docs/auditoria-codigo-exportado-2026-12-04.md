# Auditoria do código exportado — 04/12/2026

Projetos sincronizados pela IDE local em 04/12/2026 (19:08–19:15): `vendas-pg-node`, `vendas-ora-node`, `vendas-pg-java`, `vendas-ora-java` (pasta `C:\Users\Alexandre\AGTech\MetaBuilderPRO`).
Pergunta: "um dev sênior do cliente aceitaria este código como entregue?"

Como foi feito: três revisores independentes (Node, Java e transversal/primeira impressão), sem receber as conclusões da auditoria de 02/12; compilação e testes rodados de verdade em cópias dos quatro projetos; os achados críticos conferidos por leitura. **Nenhum ataque foi executado com o app rodando.**

## Notas

| Projeto | 02/12 (1ª) | 02/12 (reavaliação) | **04/12** |
|---|---|---|---|
| Node PG | 5,5 | 4,5 | **3** |
| Node Oracle | 5,5 | 5,5 | **3** |
| Java PG | 4,5 | 6,5 | **3** |
| Java Oracle | 4,5 | 5,5 | **2** |

Critério: um achado crítico confirmado ou "não compila" impede passar de 4. A queda vem de regressões introduzidas pelos recursos de 03/12 (o build quebrou e o salvamento por documento abriu um caminho novo de escrita) e de revisores mais fundos.

## Compilação (executado)

| Projeto | Resultado |
|---|---|
| Node PG / Oracle | ❌ `next build` falha: `ApprovalLockBanner.tsx` recebeu a função `delegate()` de outro componente; `lib/bpm/runtime.ts` chama `runSkipBefore`, `attachHeldOps`, `isApplyingApproved`, `parentLockMessage`, ausentes em `core.d.ts` (17 erros) |
| Java PG backend | ✅ compila; **2 testes** (só o resolver de regras); dezenas de avisos de API do Spring marcada para remoção |
| Java Oracle backend | ❌ classes duplicadas que só diferem em maiúsculas (`MBROLEPERMISSIONS*` × `MbRolePermissions*`), colidem no Windows |
| Frontends Java | ❌ `lib/auth-user.ts` importa `@/app/actions/db`, que não existe no alvo Java; `any` implícito no BI |
| `npm audit` (Node) | 8 vulnerabilidades: 1 crítica (Next 16.2.4 fixado no gerador; a plataforma já usa 16.4.6), 4 altas |

Por que passou despercebido: "Executar o app" usa `next dev` (não confere tipos) e os testes do gerador conferem texto e sintaxe, nunca compilam um projeto gerado.

## Críticos (confirmados por leitura)

1. **Node PG — tarefas de aprovação graváveis por qualquer usuário logado.** `saveDocument` (`app/actions/document.ts`) aceita a tabela vinda do navegador, inclusive `mb_approval_tasks`/`mb_approval_history`; `assertWriteAllowed` só barra tabelas que aparecem em telas. Quem pediu pode se pôr como aprovador (`assignees`, `allow_self`) e aprovar o próprio pedido, ou alterar a proposta (`ctx`). `searchOptions` também lê essas tabelas inteiras. Gerador: `layers/components/document-batch.ts`, `layers/autocomplete.ts`, `layers/actions.ts`, `emitter/access-admin.ts`, `parser.ts` (as `mb_*` viram modelo comum).
2. **Java — qualquer usuário logado troca a senha de qualquer conta ou entra no grupo administrador.** O `saveDocument` do frontend não tem guarda; `DocumentController` despacha `usuarios` e `perfis_usuarios`; `hash_senha` é `WRITE_ONLY` (aceito na entrada); `mb-access.json` deixa as duas tabelas sem `systemOnly`. Gerador: `document-batch.ts`, `emitter/java-spring-document.ts`, `emitter/java-spring-access.ts`, `emitter/java-spring-backend.ts`.

## Altos

Segurança
- Server actions não exigem sessão (`/login` é público no `proxy.ts`; `assertWriteAllowed` libera sem usuário; tabela sem regra fica aberta). A exploração anônima depende do roteamento de actions do Next — **provar com o app rodando**.
- Guarda de "tela só de leitura" depende do cabeçalho `Referer` (controlado pelo cliente); tela sem linha de permissão vale como escrita.
- Java: `canDelete` nunca é verificado; exclusão em cascata por SQL nativo ignora acesso e automações das filhas; token sem usuário passa como "sem restrição"; "Só gravar após aprovar" é contornado no salvamento por documento (a entidade gerenciada é alterada antes do "Antes de..." e o commit grava).
- Permissões e desativação só valem após novo login (até 7 dias); logout por GET sem invalidar.
- Login sem limite de tentativas; e-mail inexistente responde mais rápido (enumeração).
- Java: credenciais do banco e valor padrão do JWT versionados no `application.properties` (Oracle: IP interno e senha).

Correção
- Listas carregam a tabela inteira e paginam/filtram em memória (108 chamadas sem limite); `ORDER BY id` em UUID.
- Editar pedido apaga a hora de `data_pedido` (`timestamptz` em `type=date`, em UTC).
- Exclusão que falha aparece como sucesso (o retorno é descartado em 5 telas).
- Automações "Depois de..." disparam antes do commit da transação do documento.
- Oracle Node: `process.on('uncaughtException')` engole tudo; `ArrayBuffer.prototype` alterado; autocomplete lê 5.000 linhas por tecla; chaves triplicadas em cada linha.
- `parsePayload` transforma texto em número ("1.000", "3,5" em coluna `text`).
- Java: banco vazio não instala (Flyway + `spring.sql.init` misturados; `id INT` sem identity em tabelas com `IDENTITY`); regex quebradas no `document-batch` gerado.

Operação e documentação
- Java: healthcheck de produção testa `/api-docs` (desligado por padrão) → backend "unhealthy", frontend e Caddy não sobem.
- Java: `.env.example` ignorado pelo `.gitignore` (`.env*`), mas o DEPLOY manda copiá-lo; `mvnw` sem bit de execução.
- Nenhum lockfile, e o DEPLOY manda `npm ci`; `.npmrc` com `audit=false` e `legacy-peer-deps`.
- READMEs do Java com afirmações falsas (Next 14, `src/`, testes JUnit+Mockito, `npm run lint`, "o backend não aplica permissões"); Node sem README.
- Histórico git: commit "Apply manual diff resolution in sandbox" com identidade pessoal da máquina e sem edição humana; sincronização nunca apaga arquivos que deixaram de ser gerados (`src/utils/localSyncManager.ts`, `src/utils/gitignoreDefaults.ts`).

## Médios e estrutura (o que dá "cara de gerado sem cuidado")
- Actions duplicadas: 54 arquivos para ~20 tabelas no Node PG, 26 cópias idênticas, 17–18 com nome de UUID nunca importados, 12 aliases por arquivo (`getCLIENTESList`, `getclientesList`...). Entre tabelas, ~80–93% das linhas iguais. Java: ~90% de cada controller/service/spec é o mesmo molde.
- Arquivos gigantes: `DetailRelationSection.tsx` 3.248 linhas (componente de ~2.240 com 15 `useState`), `core.js` 2.685, `bi-registry.ts` 2.459–3.297, `BpmEngine.java` 3.679, `schema.ts` de até 1.296 linhas de JSON.
- Funções copiadas em dezenas de arquivos (`formatWithMask` em 49, `evaluateFormula` em 33).
- ~4.200 `any` no Node PG com `strict: true`; 136–163 `catch` vazios no Java (filtros que falham abertos).
- Java Oracle: classes, campos, JSON e URLs em MAIÚSCULAS (`CLIENTES`, `NOME_EMPRESA`, `/api/PEDIDOS`) — contrato de API diferente do PG.
- Java: entidade JPA como contrato da API (sem DTO de entrada, sem `@Version`, `@Data` com a senha no `toString`); V1 do Flyway sem NOT NULL/FK/UNIQUE/índices e com tipos infiéis.
- Tabelas internas `mb_*` com CRUD público e listadas como "modelos de dados".
- Marca e jargão da plataforma no código e na tela ("Direct Access", "MetaBuilder PRO Enterprise Solutions", "fiel à Web Produção", "o que a IA inventou", referências a arquivos internos); resquício de Supabase (dependências sem uso, shim falso).
- Sem cabeçalhos CSP/HSTS/frame-ancestors; CSV sem proteção contra fórmula; `console.log` de todo SQL; erros do banco chegam ao navegador.
- Rotas com `---` no nome, tela `testecalendar` no app.

## O que está bom (justo dizer)
SQL sempre parametrizado com colunas permitidas; sessão HMAC em cookie httpOnly/secure; `safeRedirect`; bcrypt sem fallback; regra por linha aplicada em toda leitura (Java por `Specification`); auditoria carimbada no servidor; transação do documento; webhook com segredo em hash e comparação em tempo constante; Docker multi-stage sem root; DEPLOY.md muito bom; Spring Boot 3.5/Java 21 com camadas claras e `readOnly` por padrão; comentários explicam o porquê.

## Plano de correção (no gerador, vale para todos os projetos)

**Fase 0 — bloqueadores baratos (Sonnet):** build do Node e dos frontends Java; classes duplicadas do Oracle (deduplicar modelos sintéticos em `accessAdmin.ts`); Next e dependências vulneráveis; healthcheck Java; `!.env.example` no `.gitignore`; `mvnw` executável; regex do `document-batch`. **Rede de proteção:** teste que gera um projeto e roda `tsc` (e `mvn compile` no Java) — para isso nunca mais passar.

**Fase 1 — segurança (Opus):** lista de tabelas permitidas em `saveDocument`/`searchOptions` e nada de `mb_*`; sessão obrigatória em toda action; guarda que nega por padrão sem depender do `Referer`; Java: `usuarios`/`perfis_usuarios`/`mb_*` como `systemOnly`, senha só por endpoint próprio, `canDelete`, token sem usuário recusado, proposta montada fora da entidade gerenciada; credenciais fora do `application.properties`; revalidar `ativo`/permissões no servidor; limite de tentativas no login; CSV sem fórmula; cabeçalhos de segurança. Provar com o app rodando os itens que dependem de execução.

**Fase 2 — correção:** datas `timestamptz`; resultado da exclusão; "Depois de..." após o commit; `parsePayload` pelo tipo da coluna; paginação/ordenação/filtro no banco; Oracle Node (`uncaughtException`, `ArrayBuffer`, chaves triplicadas, autocomplete); Flyway fiel e instalável em banco vazio.

**Fase 3 — estrutura (Opus, uma mudança por vez):** um arquivo por tabela, sem aliases nem UUID; CRUD genérico no Java (`CrudService<T,ID>`, DTOs, `@Version`, `ProblemDetail`); nomes Java idiomáticos no Oracle e o mesmo JSON do PG; extrair máscaras/fórmulas/datas e quebrar `DetailRelationSection`; tirar marca e jargão da plataforma; README do Node e documentação verificada por teste.

**Fase 4 — ferramentas:** lockfile, ESLint, Prettier, `.editorconfig`, `.gitattributes`, scripts `typecheck`/`test`, testes gerados (login, guarda de acesso, CRUD), CI de exemplo, parar de compilar com `-DskipTests`.

**Fase 5 — sincronização da IDE:** mensagens de commit no padrão, sem identidade pessoal nem "manual diff" sem edição humana, remover arquivos que deixaram de ser gerados, preservar bit de execução.

**Fase 6 — reauditoria** (Opus Alto, eventualmente Ultracode) para medir as notas novas.

Pendências da auditoria de 02/12 que já estavam resolvidas no gerador (não reapareceram): redirecionamento aberto, usuário inativo no login, tabelas de acesso na rota `ai-db`, filtro com ponto pela coluna da senha, POST Java com `id` sobrescrevendo, Swagger aberto.

## Andamento

**Fase 0 — feita (commit faa6a314).** Build do Node e dos frontends Java, Oracle sem classes duplicadas, Next 16.4.6, healthcheck, `.gitignore`, `sh ./mvnw`, regex do `document-batch`; teste `generatedProjectCompiles` (tsc sempre; `mvn compile` com `MB_COMPILE_JAVA=1`).

**Fase 1 — feita no gerador (04/12), sem teste com o app rodando.**
- `lib/table-guard.ts` (gerador: `layers/tableGuard.ts`): toda ação `'use server'` exige a sessão (o login e a gestão de acesso rodam como sistema); gravar só nas tabelas das telas; tabelas internas (`mb_approval_*`, `mb_bpm_*`, `mb_*` sem tela) nunca lidas nem gravadas pelo navegador; editar nunca troca a senha. Vale no Node e no frontend Java.
- `saveDocument` (Node e Java) e `searchOptions` só com as tabelas das telas; o documento do frontend Java passa pela guarda antes do backend.
- Java: `systemWrite` no `mb-access.json` (usuários, grupos, vínculo, permissões e tabelas das automações), `checkDelete` (permissão de excluir), `JwtFilter` recusa token sem e-mail e sem `sys`, senha removida do PATCH fora de chamada interna, proposta de edição numa entidade desanexada (o "só gravar após aprovar" não grava mais no commit do documento), credenciais e `jwt.secret` em `backend/local.properties` (fora do Git, da imagem Docker e da Entrega).
- Login: limite de tentativas (10 por conta / 30 por endereço em 15 min), bcrypt de mentira para e-mail inexistente; sair por POST; cadastro relido a cada minuto (usuário desativado perde o acesso; o grupo novo vale sem novo login).
- CSV com proteção contra fórmula (export e BI); cabeçalhos CSP/HSTS/X-Frame-Options/nosniff no `next.config` (CSP e moldura só em produção, a IDE mostra o app em moldura no desenvolvimento).
- Teste `exportedSecurityAttacks`: as explorações do relatório rodando contra o código gerado.

Ficou de fora (decisão do dono): "tela sem linha de permissão vale como escrita" continua (é a regra do Studio; inverter exige migrar as permissões já gravadas); o `Referer` continua só como restrição extra (a guarda por tabela não depende dele). Backend Java sem regras de acesso (`javaNeedsAccess` falso) não tem `systemWrite`: a proteção é a do frontend, o único que tem o JWT_SECRET.

**Fase 2 — feita no gerador (04/12), sem teste com o app rodando nem banco real.**
- `parsePayload`: só coluna numérica vira número ("1.000" e "3,5" num texto ficam texto); tipo sem tamanho (`numeric(10,2)` → numeric).
- Exclusão que falha não aparece mais como sucesso: lista, BI, quadros (kanban, galeria, mapa, agenda, timeline, mapa mental) e abas de itens; o registro volta para a tela e o motivo aparece.
- `timestamp`/`timestamptz` nunca vira campo só de data pelo nome da coluna (`data_pedido` mantém a hora).
- Oracle no Node: `ArrayBuffer` e `uncaughtException` só no Node 24+ e só para o erro do driver (o resto encerra o processo); duas grafias por coluna em vez de três; Autocomplete filtra no banco (`UPPER(TO_CHAR(col)) LIKE`).
- "Depois de...": no documento (Node PG/Oracle e Java) o fluxo só dispara depois do commit e não dispara se a transação for desfeita (`afterCommit` / `TransactionSynchronization`).
- Lista (`pesquisa_cadastro`) no Node PG/Oracle: página, ordenação e filtro no banco (`get…Page`, `COUNT(*) OVER()`); ordem padrão pela coluna de criação. Filtro ou ordem por coluna de outra tabela ainda lê a lista inteira.
- Flyway: V1 com chave gerada pelo banco (identity), tipos com tamanho, NOT NULL, FK + índice nas ligações e e-mail do login único; tabelas de acesso na V2 (idempotente, Oracle ignora ORA-00955) e sem `spring.sql.init` junto.
- Teste `exportedCorrectnessPhase2`.

Ficou de fora: quadros (kanban, gantt, mapa...) e o frontend Java ainda carregam a tabela inteira; o V1 é um retrato do projeto a cada exportação (mudar o esquema muda o checksum de um banco que já rodou a V1 — tratar na Fase 4 com migrações incrementais).

**Fase 3 — parte feita no gerador (04/12), sem teste com o app rodando.**
- Um arquivo de ações por tabela (`layers/actionFiles.ts`): cópias idênticas viram o arquivo com o nome da tabela, os imports são reescritos, nada com nome de UUID; funções de compatibilidade (getCLIENTESList...) só ficam se algum arquivo as importa.
- `lib/form-helpers.ts` (`layers/sharedHelpers.ts`): máscara, datas e fórmulas iguais em várias telas num módulo só (só sai da tela a função cuja versão é a compartilhada, junto com as que ela chama).
- Sem marca/jargão: "fiel à Web Produção", "Direct Access", selo "MetaBuilder PRO" no menu, "o que a IA inventou"; rodapé dos e-mails com o nome do app; pacotes do Supabase só quando usados.
- README do app Node montado dos arquivos gerados e conferido por teste; READMEs do Java corrigidos (Next 16, pastas sem `src/`, sem `npm run lint`, regras de acesso descritas como são).
- Java: erros em `ProblemDetail` (RFC 9457) com `message`; erro do banco e erro inesperado com mensagem genérica (detalhe só no log); senha fora do `toString`/`equals`.
- Java Oracle: classes PascalCase e atributos camelCase (Pedidos.clienteId) em backend e frontend; colunas e JSON continuam os do banco.
- Testes: `exportedStructurePhase3` e o projeto Oracle em MAIÚSCULAS no `generatedProjectCompiles` (tsc + mvn).

Ficou para uma próxima rodada (mudam contrato ou exigem teste de tela): CRUD genérico no Java (`CrudService<T,ID>`) e DTOs de entrada; `@Version` (exige coluna nova no banco do cliente); JSON do Oracle igual ao do PG (muda o contrato da API e o frontend); quebrar o `DetailRelationSection` (~3.200 linhas, só com teste de tela).

**Fase 4 — feita no gerador (05/12), sem teste com o app rodando.**
- Java: testes gerados ligados por padrão (IDE e `buildProjectSource`) e **rodando sem banco**: o teste de compilação agora roda `mvn test` (não só `compile`) em PG, Oracle em maiúsculas e no projeto com acesso/aprovação. Corrigidos os testes gerados que falhavam sem banco: `@MockBean JwtUtil` (filtro JWT), `BpmService` e `EntityManagerFactory` nos controladores com automação, `EntityManager` (cascata) injetado por `ReflectionTestUtils`, "Antes de criar" de mentira. Fora o `-DskipTests` do Dockerfile, do DEPLOY e dos READMEs (a imagem só sai se os testes passam). Ficou `-DskipTests` só no empacotamento da Entrega da IDE (`deliveryBuild.ts`).
- App Node e frontend Java: `.editorconfig`, `.gitattributes`, `.prettierrc.json`, `eslint.config.mjs` (ESLint 9 + regras do Next; `any` e variável sem uso viram aviso, só erro reprova), scripts `typecheck`, `lint`, `test`, `format`, `vitest.config.mts`, `.npmrc` sem `audit=false`/`prefer-offline`.
- `tests/` dentro do app (Vitest, sem banco): guarda de sessão e de tabelas, limite de login e ações de uma tabela (sem sessão recusa, texto continua texto, página ordena só por coluna da tabela). O teste de compilação roda `npm test`, `eslint` e `tsc` dentro de projetos gerados (PG, Oracle, com acesso/aprovação e frontend Java).
- CI de exemplo `.github/workflows/ci.yml` (Node: tipos, lint, testes, build; Java: `mvnw verify` + o mesmo no frontend).
- Lockfile: o gerador não instala pacotes, então não há `package-lock.json`. DEPLOY e README mandam `npm install` uma vez e versionar o lock (depois `npm ci`); o Dockerfile e o CI já usam `npm ci` quando o lock existe. Versões ainda com `^` (não dá para fixar sem resolver).
- Login: o link "voltar ao início" virou `<Link>` (erro do ESLint do Next).

Ficou: `react/display-name` e ~1.000 avisos do ESLint (857 `any`, 163 variáveis sem uso) até a Fase 3 final; testes de CRUD contra banco real não foram gerados (precisariam de banco no CI de quem recebe o projeto).

**Fase 5 — feita na IDE (05/12), sem teste numa sincronização de verdade.**
- Arquivos que deixaram de ser gerados: o ramo `upstream` guarda a lista do que o gerador entregou (`.metabuilder-generated.json`); na sincronização seguinte, o que saiu da geração sai do upstream e a mesclagem decide: arquivo que o dev não editou sai também do ramo dele; editado vira conflito na revisão; arquivo criado pelo dev nunca entra na lista. Projeto antigo (sem lista): a lista é deduzida do histórico do upstream (o que ele tem e o ponto de onde saiu não tinha). Arquivo ignorado pelo Git (`.env.local`, `local.properties`) nunca entra na lista.
- Commits no padrão: `chore(gerador): código gerado do projeto X` (autor "MetaBuilder <gerador@metabuilder.app>", nunca uma pessoa), `chore(sync): incorpora o código gerado...` na mesclagem e `fix(sync): ajustes feitos na revisão...` só quando o dev editou algo; acabou o "Apply manual diff resolution in sandbox" sem edição. Mesclagem que parou em conflito é completada com os dois pais. Confirmar com marcas `<<<<<<<`/`>>>>>>>` sobrando é recusado.
- `mvnw` e `*.sh` entram no Git com o bit de execução (100755) mesmo no Windows.
- Testes: `syncPlan` (regras) e `syncGitBehavior` (isomorphic-git de verdade numa pasta temporária: sai quando não editado, conflito quando editado, arquivo do dev intacto, mvnw 100755).

## Pendências para a rodada final (depois da Fase 6)

Juntadas das fases acima. Cada uma precisa de decisão do dono ou de teste que hoje não existe.

**Provar com o app rodando (nada das Fases 1–3 foi testado assim)**
1. Login: bloqueio após 10 tentativas, e-mail inexistente no mesmo tempo, sair por POST.
2. Usuário desativado / grupo trocado vale em até 1 minuto (hoje a página dá erro em vez de mandar para o login: o `proxy.ts` ainda confia no cookie).
3. Ação chamada sem sessão (pelo id, a partir do `/login`) é recusada.
4. CSP em produção não quebra telas (mapa com o CSS do unpkg, BI, IA).
5. `backend/local.properties` chega à pasta do projeto pela sincronização da IDE.
6. Exclusão recusada mostra o aviso na tela.
7. Flyway num banco vazio de verdade: V1 com FK e V2 do Oracle (bloco PL/SQL).

**Decisões do dono**
8. Tela sem linha de permissão vale como escrita (regra do Studio). Inverter exige migrar as permissões já gravadas.
9. Backend Java sem regras de acesso não tem `systemWrite`: a proteção é a do frontend.

**Trabalho que ficou**
10. Quadros (kanban, gantt, mapa, agenda...) e o frontend Java ainda carregam a tabela inteira; a lista do Node também, quando filtra/ordena por coluna de outra tabela.
11. Flyway: V1 é um retrato a cada exportação (mudar o esquema quebra o checksum de quem já rodou a V1) → migrações incrementais.
12. Java: CRUD genérico (`CrudService<T,ID>`) e DTOs de entrada.
13. `@Version` (precisa de coluna nova no banco do cliente).
14. JSON do Oracle igual ao do PG (muda o contrato da API e o frontend).
15. Quebrar o `DetailRelationSection` (~3.200 linhas): só com teste de tela.
16. Fase 5 na IDE: provar numa sincronização de verdade (projeto antigo com as cópias de ações; arquivo editado pelo dev; mvnw executável no Linux; histórico com as mensagens novas).
17. `package-lock.json` real: gerar exige `npm install` (o gerador não roda); versões ainda com `^`.
18. ~1.000 avisos do ESLint no código gerado (`any`, variáveis sem uso) e `react/display-name` no `DetailRelationSection`.
19. Testes gerados com banco de verdade (CRUD) — só valem com um banco no CI de quem recebe.
