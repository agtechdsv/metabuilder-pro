# Roteiro de testes — 03/12/2026

Cobre o que foi codado e **ainda não foi visto rodando de verdade**. Tudo já está commitado e enviado ao `origin` (`master`), com testes automáticos verdes (`tsc`, `npm test`, `npm run build`), mas esses testes usam banco simulado: falta ver cada item em banco, SMTP e navegador reais. Marque ✅/❌ e anote a tela e a mensagem de erro de cada ❌.

Pré-requisito: `npm run build` limpo (feito) e, para a IDE, `npm run tauri dev` (ou a build atual). Para os apps exportados, gere de novo a partir do Studio (os apps antigos não têm nada disto).

## A. Gravação do documento em uma transação (H1 fatia 3)

**Node + PostgreSQL** (projeto `vendas-pg-node`, ou outro com Pedido → Itens → Subitens)
1. **A1** Cadastrar um pedido novo com 3 itens (um deles com subitens) e salvar. Esperado: pedido, itens e subitens gravados; ao reabrir tudo está lá.
2. **A2** Cadastrar um pedido com um item **inválido** (coluna obrigatória vazia ou valor que o banco recusa). Esperado: mensagem de erro e **nenhum** registro novo (nem o pedido). Conferir no banco: `SELECT count(*)` antes e depois.
3. **A3** Editar um pedido existente: mudar o cabeçalho, alterar 1 item, acrescentar 1 item e salvar. Esperado: tudo ou nada; repetir com um item inválido e ver que o cabeçalho **não** mudou.
4. **A4** Salvar de dentro de uma aba (botão Salvar da própria aba de itens, com o mestre já existente). Esperado: itens gravados numa transação só.
5. **A5** (se o projeto tiver automação "Antes de criar" que bloqueia): o bloqueio aparece com a mensagem do fluxo e nada é gravado.
6. **A6** (se tiver aprovação "só gravar após aprovar" no pedido): a mensagem de "enviado para aprovação" aparece, o pedido não é gravado ainda e os itens dele também não.

**Java Spring** (`vendas-pg-java`, depois `vendas-ora-java`)
7. **A7** Repetir A1 a A3 (Oracle incluído: aqui o id vem pelo JPA, por isso vale em Oracle). Conferir também com JWT ligado e, se houver, com regra de acesso por linha.

**Node + Oracle** (`vendas-ora-node`, se existir): repetir A1 a A3. O id do registro criado volta por `RETURNING ... INTO`; conferir que pedido, itens e subitens ficam ligados certo.

**Modal de um item e exclusão (Node PostgreSQL e Oracle)**
- **A8** Abrir um item no modal, mudar o item e um subitem (e acrescentar outro) e salvar: tudo gravado; repetir com um subitem inválido: nada muda.
- **A9** Excluir um item que tem subitens: some com os subitens. Excluir um registro que outra tabela referencia (chave estrangeira sem cascata): a exclusão falha com a mensagem do banco e **as dependências limpas voltam** (antes ficavam apagadas).

**Fora do escopo (deve continuar como antes — só confirmar que não quebrou):** Node com MySQL, SQL Server e Supabase gravam como sempre (sem transação do documento); excluir nesses bancos segue sem transação; no Java, o modal de um item e a exclusão seguem como antes.

## B. Java: destinatários do sistema (e-mail)
8. **B1** Fluxo com e-mail "usuários e grupos do sistema" num app Java **com login e sem aprovações**: o e-mail chega aos usuários/perfis escolhidos (antes caía no `BPM_MAIL_FALLBACK`). Conferir `backend/src/main/resources/bpm/approvals.json` com `"approvals": false`.
9. **B2** Mesmo teste num app Java **sem login**: continua caindo no fallback (esperado, sem erro).

## C. Java: Consultar dados
10. **C1** Fluxo agendado ou por botão: **Consultar dados** (tabela, colunas, filtro, ordem, limite) → e-mail com `{{nome.tabela}}` e `{{nome.total}}`. Esperado: tabela HTML no corpo igual à do Agente. Rodar em **PostgreSQL e em Oracle**.
11. **C2** Consulta com **agrupar e calcular**, com campo calculado e com campo de tabela relacionada.
12. **C3** "Parar se vazio" ligado e consulta sem linhas: o fluxo não segue (sem e-mail).
13. **C4** Condição usando `nome.total` depois da consulta.
14. **C5** Consulta antes de **Aguardar aprovação**: aprovar e conferir que o e-mail depois da aprovação ainda enxerga `{{nome.tabela}}`.
15. **C6** Ação **Download** no app Java **sem login** continua parando o fluxo com aviso na execução (esperado); com login, ver a seção F.

## D. Java: anexos no e-mail
16. **D1** E-mail com anexo **CSV**, **JSON** e **OFX** do resultado da consulta: abrir cada arquivo (CSV no Excel: acentos, `;` como separador, datas e números).
17. **D2** Pedir **xlsx** (o padrão) e **pdf**: o e-mail chega com a planilha e com o PDF. Abrir a planilha no Excel e no Google Planilhas (números com 2 casas nas colunas decimais, datas como data, acentos) e o PDF num leitor (título, data de geração, tabela, cabeçalho repetido em cada página, "Página n de N", acentos). Testar uma consulta com muitas linhas (várias páginas) e com mais de 5 colunas (página deitada).

## E. Auditoria de dependências
18. **E1** `npm audit --omit=dev` sem vulnerabilidades altas/críticas. Restam 4 só de desenvolvimento/teste (vitest 3 e `xlsx`, que agora está em devDependencies; o `xlsx` de produção é o do CLI, só escrita).

## F. Ação Download nos apps exportados (Node e Java)
19. **F1** App **Node** com login (PostgreSQL): fluxo Consultar dados → **Download** (xlsx) para um usuário e um grupo. Entrar como cada um, abrir **Downloads** no menu e baixar o arquivo; quem não foi escolhido não vê nada.
20. **F2** Mesmo teste no Node com **Oracle**.
21. **F3** App **Java** com login (PostgreSQL e Oracle): mesmo fluxo. Conferir que backend e frontend usam a **mesma pasta** (`EXPORT_DIR`; no docker-compose de produção é o volume `exports`).
22. **F4** Os 5 formatos (xlsx, csv, pdf, json, ofx) abrem corretamente na Central, nos dois apps.
23. **F5** E-mail com **anexo** no app Node (antes o anexo era descartado em silêncio): chega com o arquivo.
24. **F6** App **sem login** com Download: o fluxo para com aviso; o menu não ganha o item Downloads.
25. **F7** O arquivo vence após `EXPORT_RETENTION_HOURS` e some da Central.

## G. Exclusão em cascata e retenção parcial (03/12/2026)
26. **G1** Excluir um **pedido com itens e subitens** (sem `ON DELETE CASCADE` no banco) nos apps Node (PostgreSQL, Oracle, MySQL, SQL Server) e Java: agora apaga subitens, itens e o pedido numa transação só (até 3 níveis; o Supabase continua com um nível). Se algo falhar, nada some.
27. **G2** Fluxo "Antes de criar/editar" com aprovação num **item** do modal (pai já gravado): o aviso aparece e a lista recarrega sozinha, mostrando o pai e os outros itens gravados (Node e Java).

## H. Flyway no README do backend Java (03/12/2026)
28. **H1** Exportar o app Java com "Gerar Migrations SQL" **desligado** (padrão): o README do backend não tem a seção de migrations e o `pom.xml` não tem Flyway.
29. **H2** Exportar com a opção **ligada** (Flyway) e subir contra um banco **que já tem as tabelas**: o app sobe, cria `flyway_schema_history` e **não** roda o `V1__init.sql` (baseline). Contra um banco **vazio**: o V1 cria as tabelas.
30. **H3** Criar um `V2__teste.sql` simples, subir de novo (roda uma vez) e depois editar o V1 já aplicado: o app deve recusar subir por checksum, como o README avisa. Conferir também `SPRING_FLYWAY_ENABLED=false` (sobe sem o Flyway).

## I. Versões do backend Java (03/12/2026)
Subiram: Spring Boot 3.3.0 → **3.5.16**, jjwt 0.11.5 → **0.13.0** (API nova: `subject()`, `signWith(chave, Jwts.SIG.HS256)`, `Jwts.parser().verifyWith()`) e springdoc 2.5.0 → **2.8.17**. O Maven compilou o backend gerado e os testes com token JWT passaram; falta ver rodando de verdade.
31. **I1** Exportar um app Java **com JWT** e subir contra o banco: entrar pelo frontend (login) e navegar. O token que o frontend assina (HS256, mesmo segredo) deve ser aceito pelo backend; um token adulterado ou expirado deve dar 401.
32. **I2** Com `SWAGGER_ENABLED=true`: abrir `/swagger-ui.html` e `/api-docs` (springdoc 2.8) e conferir que listam a API. Sem a variável, ficam desligados.
> Parte de I1 e I2 já tem teste automático sem banco (`e2e/nodb/java-jwt.spec.ts`, 8 testes): o token no formato do frontend é aceito e os forjados são barrados, e o `/api-docs` do springdoc 2.8 lista as rotas. Falta ver o login **pelo frontend de verdade**, com banco.

33. **I3** Subir o backend Java de um projeto com **Flyway ligado** (Spring Boot 3.5 traz o Flyway 11): conferir que o módulo do seu banco (PostgreSQL ou Oracle) é reconhecido, sem "Unsupported Database".

## J. Campo calculado em "Antes de criar" (03/12/2026)
Agora a regra "Valor: campo calculado" (Soma, Média, Máximo, Mínimo, Contagem sobre os itens, ou fórmula do próprio registro) funciona no gatilho **Antes de criar**: o motor calcula sobre os **itens que a tela mandou** (em memória), porque o pedido ainda não existe no banco. Vale no Agente, no app Node e no app Java; a linha de item criada sozinha pelo formulário e não tocada **não conta**. Testado só com fixtures (JavaScript = Java, 7 cenários).
34. **J1** Fluxo "Antes de criar" no pedido: regra "campo calculado" SOMA(quantidade × preço) dos itens **>= 1000** e resposta que **barra** com mensagem. Cadastrar um pedido novo com itens que somam menos: grava; com itens que somam 1000 ou mais: barra e nada é gravado.
35. **J2** Repetir com **CONTAGEM** dos itens (ex.: "== 3") e conferir que a linha em branco que o formulário cria sozinha não é contada.
36. **J3** Conferir no app Node e no app Java exportados (a tela de cadastro envia os itens junto no "Antes de criar"). Se o app exportado **não** mandar os itens no pedido, o campo vale "ausente" e a regra não barra: me avise.
> Fora desta entrega: em **"Antes de editar"** o campo calculado continua lendo os itens **como estão no banco** (antes da gravação); posso trocar para o documento em memória se você quiser.

## K. Planilha xlsx sem biblioteca no app Node (03/12/2026)
O app Node exportado deixou de depender da biblioteca `xlsx` (SheetJS, com alertas de segurança sem correção): a planilha do anexo de e-mail e da ação Download é escrita por `lib/bpm/xlsxWriter.js`, igual ao Java. Conferido por teste: o ZIP é válido (CRC de cada parte), os valores e formatos lidos de volta são os mesmos do Java, 5 mil linhas, acentos e caracteres especiais.
37. **K1** App Node com ação Download ou e-mail com anexo em **xlsx**: abrir o arquivo no **Excel** e no **Google Planilhas** (aba "Dados", número como número, `#,##0.00` nas colunas numéricas, datas como data, acentos certos). O Excel é o juiz final: os testes só leem o arquivo de volta por uma biblioteca.
38. **K2** Exportar de novo e conferir no `package.json` do app que **não** há mais `xlsx` e que `npm audit --omit=dev` não aponta o SheetJS.
> O Agente (IDE) ainda usa `xlsx` na exportação de dados das telas (`export_handler.js`); fica para uma próxima etapa.

## L. Painel e contador de processos em andamento (03/12/2026)
Painel **somente leitura** das aprovações pendentes: em que **etapa** (o rótulo do bloco "Aguardar aprovação") cada processo está, quem está sendo esperado, quem pediu e **há quanto tempo**, com o **contador**. Mesma resposta no motor JavaScript e no Java (nova ação `approval_overview`, 2 cenários de conformidade PG e Oracle). **Quem vê é o dono quem decide**, por perfil, **padrão NEGADO**:
- **Plataforma (Agente/runtime):** aba **"Processos em andamento"** em "Minhas tarefas"; o dono do projeto vê sempre; o usuário final só se o perfil estiver ligado na tela de Permissões do Studio (nova linha "Processos em andamento", interruptor como o de Automações; a linha aparece só em projeto com fluxo ativo de aprovação).
- **App Node e app Java exportados:** nova tela **Processos em andamento** no menu (com contador), que entra na matriz de **Permissões de Telas** do app (padrão nenhum). **Só existe se o app tem gestão de acesso** (sem perfis não há quem decida).
39. **L1** No Studio, abrir **Permissões** do projeto que tem aprovação: conferir a linha **Processos em andamento** (interruptor desligado para todos os perfis). Com ela desligada, entrar no app como usuário final desse perfil: a aba **não aparece** em Minhas tarefas.
40. **L2** Ligar o interruptor de um perfil e entrar com um usuário dele: a aba **Processos em andamento** aparece com o **número** de processos; conferir os cartões **por etapa** (nome do bloco, fluxo, quantidade, "mais antigo") e a tabela (processo, etapa, aguardando quais perfis, quem pediu, parado há quanto tempo, prazo). Decidir uma aprovação em outra janela e clicar **Atualizar**: o contador e a lista diminuem.
41. **L3** Entrar como **dono do projeto**: a aba aparece sem precisar ligar nada. Com o Agente desligado, a aba mostra o erro de sempre e o resto da tela segue funcionando.
42. **L4** Conferir que o painel é **só leitura** (nenhum botão de aprovar, rejeitar ou cancelar) e que os textos aparecem em **português, inglês e espanhol** (troque o idioma).
43. **L5** Exportar o app **Node** com gestão de acesso e aprovação: subir o app, conferir o item **Processos em andamento** no menu **somente** depois de liberar o perfil em **Gestão de Acesso > Permissões de Telas** (vale no próximo login), a tela com cartões e tabela, o contador no menu, e que um usuário **sem** a permissão, digitando o endereço, volta ao início.
44. **L6** Repetir no app **Java** (frontend + backend): mesma tela, mesmo contador. Se um perfil que **você** já tinha desligado na plataforma estiver no app exportado, conferir que a escolha acompanhou a exportação.
45. **L7** Oracle: repetir L2 em um projeto em Oracle (a consulta usa `FETCH FIRST`; só o motor foi conferido com o SQL do Oracle, em banco de mentira).
> Limites desta entrega: a lista mostra até **500** processos (os mais antigos; o painel avisa quando há mais) e só cobre as **tarefas de aprovação pendentes** (o motor não registra o andamento de outros fluxos). Não há filtros, ordenação por coluna nem exportação. No app **Java** a permissão é conferida pelo **frontend** (como nas demais telas do app); a API do backend confia no JWT que o frontend assina.

## M. Pedido retido COM os itens nos apps Node e Java (03/12/2026)
Quando o fluxo retém o **pedido** ("só gravar após aprovar"), agora o **documento inteiro** (pedido + itens + subitens, como a tela mandou) fica guardado na tarefa. Aprovar grava o **conjunto numa transação só**; rejeitar descarta tudo. Detalhes e decisões em `docs/bpm-itens-retidos-design.md`.
- **Aprovar:** nenhum "Antes de..." roda (o aprovador decidiu sobre o conjunto); só os "Ao criar/editar" disparam, como hoje.
- **Trava no servidor:** enquanto o pedido aguarda (trava ligada), o servidor **recusa** gravar/editar os itens dele (antes a interface só escondia os botões).
- **Minhas tarefas:** o detalhe conta os itens por tabela, a partir do que ficou guardado.
- **Tarefa antiga** (criada antes desta versão, sem os itens guardados) aprova só o pedido, como antes.
46. **M1** App **Node** com fluxo "Antes de criar" no pedido + bloco **Aguardar aprovação** em modo "só gravar após aprovar": cadastrar um pedido com 3 itens (um com subitens) e salvar. Esperado: aviso de "enviado para aprovação", **nada** gravado em `pedidos`/`itens`/`subitens`; em **Minhas tarefas** (outro usuário) o detalhe mostra o pedido e **"3 itens"** (e os subitens somados por tabela).
47. **M2** **Aprovar** a tarefa do M1. Esperado: pedido, itens e subitens aparecem **todos** no banco, com os ids ligados certos; os fluxos "Ao criar" do pedido disparam. **Rejeitar** (repetir o M1): nada é gravado.
48. **M3** Durante a espera, tentar **editar um item** do pedido retido (por exemplo pela API, ou por outra aba que já estava aberta): o servidor recusa com "Este registro aguarda aprovação... e não pode ser alterado até a decisão". Com a **trava desligada** no bloco, a edição passa.
49. **M4** Pedido **existente** editado (cabeçalho + 1 item alterado + 1 item novo) com o fluxo "Antes de editar" retendo: nada muda até aprovar; aprovar grava o conjunto (cabeçalho e itens juntos).
50. **M5** **Excluir** um pedido retido ("Antes de excluir"): aprovar apaga subitens, itens e pedido (a cascata de sempre, seção G).
51. **M6** Repetir M1 a M3 no app **Java** (PostgreSQL e Oracle). No Java confira também o corpo do 202 (`heldMessage` e `taskId`) e que o formulário mostra o aviso.
52. **M7** Uma tarefa **antiga** (retida antes desta versão) ainda aprova só o pedido, sem erro.
53. **M8** Se um item do documento falha na aprovação (por exemplo, valor que o banco recusa): a decisão é desfeita (a tarefa volta a pendente), o erro é dito e **nada** foi gravado.
> Limites desta entrega: o tamanho guardado na tarefa é limitado (documento muito grande é recusado na hora, com mensagem, sem reter pela metade). Não implementei o **aviso na tela** para tarefas antigas (decisão 3 do desenho): elas só se comportam como antes. O "Antes de editar" ainda lê os itens **do banco** (não os enviados). No **Agente** (IDE) nada mudou (já guardava o documento via captura da gravação). Vale só para o **mestre na primeira operação** do documento.

## N. Delegação de tarefas de aprovação (03/12/2026)
Quem pode decidir uma tarefa (ou o dono do projeto) pode **passá-la a outra pessoa**. Em tarefa de **aprovação única** (sem quórum), a tarefa deixa de valer para os perfis e usuários de antes e passa a valer **só** para a pessoa escolhida. Em tarefa com **quórum** (2 ou mais aprovações na primeira etapa), a pessoa escolhida toma **só o lugar de quem delegou**: os outros aprovadores continuam valendo (ex.: 2 gerentes, um delega ao coordenador: ficam o outro gerente e o coordenador); o histórico registra "de quem para quem" (e o comentário) e a pessoa recebe o e-mail de aviso. Vale na **plataforma (Minhas tarefas), no app Node e no app Java**.
- Quem pediu a aprovação **não** pode delegá-la (nem assumi-la), a menos que o bloco permita aprovar o próprio pedido.
- A lista de pessoas só vem para quem é aprovador de alguma tarefa pendente (ou é o dono): os demais recebem lista vazia.
- O nome das pessoas na lista vem da coluna de nome do cadastro de usuários, quando o projeto a informa; senão aparece o **e-mail**.
54. **N1** Plataforma: com um fluxo "Aguardar aprovação" para o perfil Gerente, abrir **Minhas tarefas > A decidir** como Gerente, abrir a tarefa e clicar **Delegar**. Esperado: aparece a escolha de pessoas; escolher uma e confirmar mostra "Tarefa delegada", a tarefa **some** da sua lista e aparece na da pessoa escolhida (que recebeu o e-mail).
55. **N2** Na tarefa delegada, o **histórico** mostra "Delegada · seu nome" com "você → pessoa". Os outros gerentes **não** a veem mais e, se tentarem decidir pela API, recebem "Você não é aprovador desta tarefa".
56. **N3** A pessoa escolhida **aprova**; o fluxo segue pela saída verde. Delegar uma tarefa **já decidida** é recusado ("Só tarefas pendentes podem ser delegadas").
57. **N4** Quem **pediu** a aprovação tenta delegá-la (ou ser escolhido): recusado.
58. **N5** Como **dono do projeto**, aba **Todas**, delegar uma tarefa de outro perfil: funciona (a lista de pessoas vem preenchida e a tarefa passa à pessoa escolhida). Vale também para o dono que entrou no app como usuário final (corrigido em 04/12/2026: antes a lista vinha vazia e a delegação era recusada).
59. **N6** Repetir N1 a N3 no app **Node** exportado e no app **Java** (a tela é a mesma, "Delegar a..." ao lado de Aprovar/Rejeitar).
60. **N7** Usuário que **não** é aprovador de nada abre o endpoint de pessoas (`/api/bpm/approvals/users` no Java): lista **vazia**.
101. **N8** Tarefa com **quórum 2** (perfil Gerente com 2 ou mais pessoas): o Gerente A delega ao coordenador. Esperado: A **não** vê mais a tarefa nem consegue decidi-la; o outro gerente e o coordenador continuam vendo; a tarefa segue em "0 de 2". Os dois aprovam e o fluxo segue. Recusas: o coordenador **já aprovador** ("Essa pessoa já é aprovadora desta tarefa."); quem **já votou** tenta delegar ("Quem já votou não pode delegar a tarefa."). O **dono do projeto** delegando uma tarefa com quórum **acrescenta** a pessoa (ninguém sai).
> Limites desta entrega: não há "devolver" nem "delegar só por alguns dias" (a delegação é definitiva; o dono do projeto pode delegar de novo). Não há delegação **automática** (ausência/férias). Nas etapas seguintes à primeira (cada uma pede uma aprovação) a delegação passa a tarefa inteira à pessoa, como na aprovação única.

## O. Quórum e aprovação em sequência (03/12/2026)
No bloco **Aguardar aprovação** (Studio) há dois campos novos:
- **Quantas aprovações são necessárias** (2 a 20): pessoas **diferentes** precisam aprovar antes do fluxo seguir (ex.: 2 de 3 gerentes). **Uma rejeição rejeita na hora.** Cada voto fica no histórico ("Voto registrado"); a tarefa continua pendente e quem já votou não a vê mais em "A decidir".
- **Etapas seguintes** (até 5): depois de concluída a primeira etapa, a tarefa passa ao **perfil da etapa seguinte** (que é avisado por e-mail); cada etapa seguinte precisa de **uma** aprovação. O fluxo só segue pela saída verde na **última** etapa. O quórum vale **só na primeira etapa**.
- Nas telas, a tarefa mostra "1 de 2 aprovações" e "Etapa 2 de 3".
61. **O1** Studio: no bloco, informar **2** em "Quantas aprovações são necessárias" e salvar o fluxo. Gerente A aprova: toast "Voto registrado", a tarefa continua pendente, o contador mostra "1 de 2 aprovações" e **some** da lista de A. Gerente B aprova: a tarefa conclui e o fluxo segue pela saída verde.
62. **O2** Mesmo fluxo: A aprova e B **rejeita**: a tarefa é rejeitada na hora (saída vermelha), mesmo com um voto a favor.
63. **O3** A tenta aprovar **de novo** pela API: "Você já votou nesta tarefa".
64. **O4** Adicionar **Etapa 2** com outro perfil (ex.: Diretoria). Depois do quórum da etapa 1, a tarefa **muda** para a Diretoria (e-mail de aviso), os gerentes deixam de poder decidir, e o histórico mostra "Etapa aprovada". Um da Diretoria aprova: o fluxo segue.
65. **O5** Repetir O1 e O4 no app **Node** e no app **Java** (as telas mostram o andamento).
66. **O6** Vários projetos de aprovação **antigos** (sem os campos novos) continuam com uma só aprovação, sem mudança.
> Limites desta entrega: (a etapa seguinte com usuários específicos e a "maioria" automática foram feitas depois: ver a seção T). Dois votos no **mesmo instante** podem se sobrescrever: o motor confere o voto gravado e refaz (até 3 vezes), mas isso só foi testado em fixtures, não com concorrência real. Tarefa já pendente **não** ganha a regra nova (vale para tarefas criadas depois).

## P. Indicadores das aprovações (03/12/2026)
No painel **Processos em andamento** (plataforma, app Node e app Java; mesma permissão do painel) há uma seção **Indicadores**: aprovadas, rejeitadas, **tempo médio de decisão**, quantas precisaram de **lembrete**, **gargalos** (etapas mais lentas) e **por aprovador**. Considera as últimas 1000 tarefas concluídas (canceladas não entram nos tempos).
67. **P1** Plataforma: com algumas aprovações já decididas, abrir **Minhas tarefas > Processos em andamento**. Esperado: cartões Aprovadas/Rejeitadas conferem com o que você decidiu; o tempo médio é plausível; "Por aprovador" lista quem decidiu e quantas.
68. **P2** O gargalo mostra a etapa (nome do bloco) mais lenta primeiro. Conferir um caso que você sabe que demorou.
69. **P3** Um perfil **sem** a permissão do painel não vê os indicadores (nem o painel). Sem nenhuma aprovação concluída a seção **não aparece**.
70. **P4** Repetir P1 no app **Node** e no **Java** (PostgreSQL e Oracle).
> Limites desta entrega: sem gráfico de evolução no tempo e sem filtro por período. O "prazo cumprido" **passou a existir**: ver a seção S (prazo-limite opcional).

## Q. BI: exportar o painel (combo, Central de Downloads e gráficos no PDF) (03/12/2026)
No cabeçalho do painel de BI (ao lado de atualizar) há o combo **Exportar**, igual ao das telas de dados: **Excel, CSV, JSON e PDF** (OFX não se aplica ao BI). Saem os dados **como estão na tela** (mesmo período, filtros e regra de acesso: já vieram do servidor). O arquivo é montado **no navegador** e enviado ao servidor, que o entrega ao **Agente**; ele fica na pasta de exportações do Agente e aparece na **Central de Downloads** de quem pediu (como as demais exportações). Se não der para guardar na Central (Agente desligado, arquivo acima de **4 MB**, erro), o arquivo é **baixado direto** no navegador e um aviso explica o motivo.
- **Excel:** aba **Resumo** com os indicadores de um valor só e **uma aba por gráfico**. **CSV:** todos os quadros, um depois do outro, separados por `;` (abre direito no Excel em português). **JSON:** `{ title, generatedAt, indicators: [{ name, columns, rows }] }`. **PDF:** relatório A4 com a **imagem de cada gráfico** que está na tela e a tabela dele (até 60 linhas por quadro; Excel/CSV/JSON levam tudo).
- Pelo Agente: exige **IDE (Agente) na versão nova**: o evento `store_export_file` é novo (release da IDE **antes** do deploy do servidor).
71. **Q1** Abrir um painel de BI com KPIs e gráficos já carregados e, no combo **Exportar**, escolher **Excel**. Esperado: aviso "Exportação de ... pronta! O arquivo está na Central de Downloads" com o botão para abrir a Central; lá o arquivo `.xlsx` aparece e baixa; a aba Resumo traz os KPIs e cada gráfico tem sua aba com os mesmos números da tela.
72. **Q2** Escolher **PDF**: o relatório tem título, data, **a imagem de cada gráfico** e a tabela dele. Conferir números, acentos e se as cores/legendas dos gráficos estão legíveis (também com o tema **escuro** ligado: o texto claro é escurecido para o fundo branco).
73. **Q3** Mudar o **período** ou aplicar um **filtro cruzado** e exportar de novo: o arquivo reflete o que está na tela. Com **regra de acesso** (RLS), o arquivo só traz o que o usuário vê.
74. **Q4** Exportar **antes** de os indicadores carregarem: aviso "Nada para exportar ainda".
75. **Q5** Gráfico com **segunda dimensão** (séries): a aba/quadro tem uma coluna por série.
88. **Q6** Escolher **CSV** e **JSON**: ambos chegam à Central; abrir o CSV no Excel (acentos e colunas certos) e o JSON num editor.
89. **Q7** Com o **Agente desligado**, exportar: o arquivo é **baixado direto** e aparece o aviso "Não foi possível guardar na Central de Downloads (...)".
90. **Q8** Um **usuário final** do app (não o dono) exporta: o arquivo aparece só na Central **dele** (outro usuário não vê).
91. **Q9** Painel com **muitos** gráficos/linhas (arquivo acima de 4 MB): baixa direto, com o aviso de arquivo grande.
> Limites desta entrega: a imagem dos gráficos é uma **fotografia da tela** (só os gráficos desenhados em SVG, que são os do painel; o que estiver recolhido ou ainda sem desenho fica só com a tabela). A fidelidade das cores/fontes no PDF **não foi vista**: foi feita para copiar os estilos da tela, mas só o seu teste confirma. Só no **painel da plataforma** e no app **Node** exportado (seção V); **não** no BI do app **Java** exportado (ele não recebe o motor de BI). **Alertas** (aviso quando um indicador passa de um limite) e a **Fase 7** (IA) ficaram para depois.

## R. Canal privado de comandos e relay (5c): conferência do código (03/12/2026)
Conferi o código antes de mexer: a nota da memória (de outubro) estava **desatualizada**. Hoje: o relay é **sempre** o caminho (não há mais chave para desligar), todo comando sai **assinado** e o servidor publica no tópico **privado** `tunnel-cmd:<projeto>:<hmac>` (commit `f782244e`), as respostas voltam por tópico privado da aba e o BI roda no servidor com a sessão assinada. **Não alterei código nesta frente.**
76. **R1** Com o Agente rodando, abrir uma tela do app publicado e uma consulta no Studio e conferir que ambos respondem (o tráfego passa pelo servidor). No **Testar conexão pelo servidor** do Studio, deve dizer "comando assinado".
> **Limpeza feita (03/12/2026, sem clientes ainda):** o Agente agora ouve **só** o tópico privado (saiu o `commandChannel.js` e a escuta do canal público); a variável `TUNNEL_COMMAND_TOPIC=public` deixou de existir (se estiver na Vercel, pode apagar); `relayEnabled()` e os `if` mortos foram removidos. **Ordem:** mantive a regra do projeto (release da IDE primeiro, depois o deploy do servidor). Na prática: um Agente **novo** só ouve o tópico privado, então **não** funciona com um servidor que ainda publique no canal público (o servidor antigo com `TUNNEL_COMMAND_TOPIC=public` na Vercel); um Agente antigo funciona com o servidor novo. Teste: Agente novo + servidor novo, como no item R1.

## S. Prazo-limite opcional da aprovação (03/12/2026)
No bloco **Aguardar aprovação** (Studio) há um campo novo, **Prazo-limite**, **separado do lembrete**. Dois modos: **Daqui a** (quantidade + unidade: **minutos, horas, dias, semanas ou meses**, até 1 ano, contado do pedido; mês curto vale o último dia, ex.: 31/01 + 1 mês = 28/02) ou **Data e hora específica**. O formato antigo (só horas) continua valendo. É **opcional**: em branco, a aprovação funciona como sempre e entra nos indicadores como "Sem prazo". Preenchido, a tarefa guarda a data-limite (contada **do pedido**, vale para a aprovação inteira, mesmo com várias etapas). **Só mede**: nada é decidido nem escalado sozinho (isso fica para a Onda 5). Não precisou de SQL novo (a data vai dentro dos dados da tarefa). Vale na plataforma, no app Node e no app Java.
- Na tarefa pendente aparece "Prazo-limite: data/hora" (em vermelho e "atrasada" depois de vencido).
- O painel **Processos em andamento > Indicadores** ganha uma segunda linha de cartões quando existe ao menos uma tarefa com prazo: **No prazo**, **Fora do prazo**, **Sem prazo** (concluídas) e **Atrasadas agora** (pendentes já vencidas).
77. **S1** Studio: no bloco, em **Prazo-limite**, deixar **Daqui a** = 1 **hora** e salvar o fluxo. Disparar o fluxo: na tarefa (aberta em Minhas tarefas) aparece "Prazo-limite: ..." em âmbar.
78. **S2** Decidir a tarefa **dentro** do prazo: em Indicadores, **No prazo** sobe 1.
79. **S3** Deixar outra tarefa passar do prazo (ou usar prazo de 1 h e esperar): a tarefa mostra "atrasada" em vermelho e **Atrasadas agora** conta 1; ao decidi-la depois, ela vira **Fora do prazo** e **Atrasadas agora** volta a 0.
80. **S4** Fluxo **sem** prazo-limite: nada aparece na tarefa e a decisão conta como **Sem prazo**. A linha de cartões só aparece se alguma tarefa teve prazo.
81. **S5** Repetir S1 a S3 no app **Node** e no app **Java**.
96. **S6** Studio: trocar a unidade para **minutos**, **dias**, **semanas** e **meses** (a quantidade se ajusta ao teto: 525600 min, 365 dias, 52 semanas, 12 meses). Salvar, reabrir o bloco (o valor e a unidade voltam) e disparar: a tarefa mostra a data-limite coerente (ex.: 3 dias = daqui a 3 dias, na mesma hora).
97. **S7** Studio: escolher **Data e hora específica**, preencher uma data e hora **futuras** e salvar: a tarefa mostra essa data/hora (no fuso do navegador). Com uma data **já passada**: a tarefa nasce "atrasada". Um fluxo salvo antes (só horas) abre mostrando "N horas".
> Limites desta entrega: o prazo conta do **pedido** (não reinicia a cada etapa); tarefas já pendentes **não** ganham prazo (vale para as criadas depois); o horário comparado é o do servidor/Agente (relógio da máquina).

## T. Maioria automática e etapas com usuários específicos (03/12/2026)
No bloco **Aguardar aprovação**, em **Quantas aprovações são necessárias** há agora **duas opções**: **Quantidade fixa** (o número de 2 a 20, como antes) e **Maioria dos aprovadores** (sem número: o sistema calcula).
- **Maioria:** no momento do **pedido**, o sistema conta as pessoas escolhidas em "Quem pode aprovar" (perfis inteiros e usuários específicos, sem repetir), **tira quem pediu** (a menos que o bloco permita aprovar o próprio pedido) e exige **metade mais uma** (4 pessoas = 3; 3 = 2; 2 = 2; máximo 20). Esse número **fica gravado naquela tarefa**: se alguém entrar ou sair do perfil depois, a tarefa em votação não muda; a **próxima** tarefa já conta de novo. Com menos de 2 pessoas (ou se a contagem falhar) vale a aprovação simples ou o número fixo do bloco.
- **Etapas seguintes (2, 3...):** agora, em cada etapa, clicar no perfil abre a **mesma janela** de "Quem pode aprovar", onde se escolhe o **perfil inteiro** ou **só usuários específicos**. (O motor já aceitava; faltava a tela.)
82. **T1** Studio: no bloco, escolher **Maioria dos aprovadores** (some o campo de número e aparece a explicação). Em "Quem pode aprovar", marcar o perfil Gerente com 3 pessoas e salvar. Disparar o fluxo por **outra** pessoa: a tarefa mostra "0 de 2 aprovações". Com 4 gerentes seria "0 de 3".
83. **T2** Pedir a aprovação **sendo você** um dos gerentes (sem a opção "quem pediu também aprova"): você **não** conta; com a opção marcada, conta.
84. **T3** Com a tarefa pendente, **adicionar um gerente ao perfil**: a tarefa em andamento **continua** com o mesmo número; um pedido **novo** já usa a contagem nova.
85. **T4** Trocar de volta para **Quantidade fixa**, digitar 2 e salvar: volta ao comportamento anterior (as tarefas já criadas não mudam).
86. **T5** Adicionar **Etapa 2**, clicar no perfil Diretoria e escolher **só alguns usuários**: o botão mostra "(2 sel.)". Depois do quórum da etapa 1, só esses usuários veem a tarefa e só eles aprovam.
87. **T6** Repetir T1 e T5 no app **Node** e no **Java** (a tarefa mostra o andamento).
> Limites desta entrega: a maioria considera **só a primeira etapa** (as seguintes precisam de uma aprovação cada). A contagem usa a mesma consulta que resolve os destinatários do e-mail; se o projeto não informa a tabela de usuários/perfis, não há como contar e vale a regra sem "maioria". Testado nos dois motores só com dados de mentira.

## U. Tema padrão da tela de login (04/12/2026)
O "Tema padrão" de **Configurar Login > Personalização visual** não era aplicado: a tela de login do app publicado sempre abria no tema global (escuro em aba nova). Agora **Claro** e **Escuro** valem para a tela de login; **Automático** deixa o tema do usuário. (Um usuário que já tinha escolhido o tema no navegador também passa a ver o tema do projeto no login, e a escolha fica gravada nesse navegador.)
98. **U1** Studio: deixar o tema padrão em **Claro**, salvar, abrir o login do app em **aba anônima** (sem tema salvo): abre **claro**.
99. **U2** Trocar para **Escuro** e salvar: o login abre **escuro**, mesmo num navegador que estava claro.
100. **U3** Trocar para **Automático**: o login segue o tema que o navegador já tinha (o botão de tema aparece na tela).
> Limite: o tema é aplicado ao abrir (pode haver um instante com o tema anterior antes de trocar). O app **exportado** tem a própria tela de login, que não foi alterada.

## X. Mais de um fluxo retendo o MESMO pedido (04/12/2026)
Antes, quando um fluxo "Antes de salvar" retinha o pedido ("só gravar após aprovar"), os **outros fluxos nem rodavam** (por isso o fluxo dos 10.000 nunca era avaliado). Agora **todos os fluxos rodam**: cada um que pede aprovação cria a sua tarefa e o pedido só é gravado quando **todas** estiverem aprovadas (a última decisão grava).
102. **X1** Dois fluxos "Antes de salvar (Novo)" em pedidos, ambos com "Só gravar após aprovar": um sem condição (aprovador A) e outro com a condição Total >= 10000 (aprovador B). Criar um pedido de **15.000**: nascem **2 tarefas** (A e B recebem o e-mail e veem a sua em "A decidir"); o pedido **não** é gravado.
103. **X2** A aprova: o pedido continua **não gravado**. B aprova: o pedido **é gravado** (com os itens) e os fluxos "Ao criar" disparam uma vez.
104. **X3** Novo pedido de 15.000: A **rejeita**. A tarefa de B é **cancelada** e nada é gravado.
105. **X4** Novo pedido de **500** (só o fluxo sem condição vale): nasce **1 tarefa**; aprovando, grava (como antes).
106. **X5** Quem pediu **cancela** o pedido (aba "Meus pedidos"): as duas tarefas ficam canceladas.
107. **X6** Pedido de 15.000 em que um terceiro fluxo **bloqueia** a gravação (Resposta/Bloqueio): o pedido é recusado e **nenhuma** tarefa fica pendente.
108. **X7** Salvar um pedido retido: aparece **só** "Enviado para aprovação" (sem "Registro criado com sucesso!") e o formulário volta **em branco** (a aba Itens não fica zerada com o resto preenchido).
109. **X8** Os dois e-mails ao Gerente dizem **"Aprovação 1 de 2 deste pedido"** e **"Aprovação 2 de 2"** (só aparece quando o pedido tem mais de uma aprovação; com uma só, o e-mail é como antes). Os cartões de "A decidir" e "Meus pedidos" (e o detalhe) mostram a mesma frase.
110. **X9** No bloco "Aguardar aprovação", o campo novo **Motivo (opcional)** (aceita variáveis, ex.: "Pedido acima de {{pedidos.total}}") aparece no e-mail ao aprovador, no cartão e no detalhe da tarefa.
111. **X10** Nos nós "Enviar E-mail" depois de Aprovado/Rejeitado, as variáveis novas **{{aprovacao.parte}}** (ex.: "1 de 2"), **{{aprovacao.motivo}}** e **{{aprovacao.titulo}}** aparecem no seletor e funcionam. Escreva um texto diferente em cada fluxo para o Funcionário distinguir os dois e-mails.
112. **X11** **Momento dos e-mails de resposta:** com 2 aprovações, quando só a primeira é aprovada **nenhum** e-mail "aprovado" sai e o pedido não é gravado; quando a última é aprovada, o pedido é gravado e os dois e-mails "aprovado" saem juntos. Rejeitando uma das tarefas: só o e-mail "rejeitado" **daquele** fluxo sai (a outra tarefa é cancelada e nenhum "aprovado" sai).
113a. **X12** Pedido **novo** retido: depois da última aprovação, o e-mail/ação de resposta que usa **{{pedidos.id}}** sai com o **número do pedido criado** (antes saía em branco). Em pedido editado já funcionava.
> Limites: a numeração "1 de 2" segue a ordem dos fluxos, não a ordem em que as pessoas aprovam. No app **exportado** (Node e Java) a tela "Minhas tarefas" mostra a mesma frase e o motivo (cartão e detalhe); só tem teste de geração, nunca rodou de verdade. Vale também para "Antes de editar/excluir". Os conflitos de edição (registro mudou) são conferidos na decisão final.

## Y. Desativar e reativar um fluxo (04/12/2026)
Novo botão **Desativar** (ao lado de Renomear/Excluir) em fluxos já publicados: o fluxo **deixa de rodar** (e de ir no app exportado), mas a versão publicada e o rascunho ficam guardados. Desativado, o botão vira **Reativar** (volta a rodar com a versão publicada, sem republicar). Quem pode: o mesmo que pode publicar.
113. **Y1** Fluxo publicado (ex.: "Aprovação 01"): clicar **Desativar**. O combo mostra ⚫ "Desativado" e o painel de automações mostra o selo "Desativado". Criar um pedido: o fluxo **não** dispara (nenhuma aprovação dele).
114. **Y2** Clicar **Reativar**: volta 🟢 "Publicado" e passa a disparar de novo, sem publicar.
115. **Y3** Fluxo só rascunho (nunca publicado): **não** mostra Desativar/Reativar.
116. **Y4** Desativar um fluxo com tarefa de aprovação pendente: a tarefa fica na lista; ao decidir, o aviso diz que o fluxo está desativado e não continuou. Reativando, decisões novas continuam normalmente. (Nota: decidir antes de reativar **grava** a decisão sem retomar o fluxo.)
117. **Y5** Se o CLI estiver fora, aparece o aviso para reiniciar o túnel (como ao publicar). Webhook de um fluxo desativado é recusado.
> Limite: não há "desativar por período". O histórico do fluxo registra "deactivated" e "activated".

## Z. Duplicar um fluxo (04/12/2026)
Botão **Duplicar** no canvas (ao lado de Desativar). Pede um nome (sugere "Cópia de ...") e cria um **rascunho** com a estrutura e as configurações do fluxo aberto (o rascunho, se houver; senão a versão publicada). Quem edita e publica é você.
118. **Z1** Abra um fluxo publicado, clique em Duplicar, aceite o nome sugerido: abre o novo fluxo com os mesmos blocos e configurações, marcado como **Rascunho (não publicado)**. O original continua igual.
119. **Z2** O rascunho **não roda**: um pedido que casaria com ele não gera tarefa nem e-mail por ele (só pelo original). Só passa a rodar depois de publicar.
120. **Z3** Nome já usado por outro fluxo (inclusive só mudando maiúsculas): recusado com a mensagem de nome repetido.
121. **Z4** Se o original estava ligado a um **botão** (gatilho Botão), a cópia **não** vem ligada: o botão continua disparando só o original. Ligue o da cópia à mão se quiser.
122. **Z5** Aprovações pendentes do original **não** vão para a cópia (ela nasce sem tarefas).
123. **Z6** Alterações do original **ainda não salvas** na tela não entram na cópia (só o que está salvo como rascunho/publicado). Salve o rascunho antes se quiser levá-las.
124. **Z7** Funciona com o usuário final que tem a permissão "Automações" e fica no histórico como "duplicated" (a ação nova só exige o SQL do histórico se a tabela tiver restrição; o comentário do script foi atualizado).

## V. Exportar o painel de BI no app Node exportado (03/12/2026)
O painel de BI do **app Node** exportado (com PostgreSQL, Oracle, MySQL ou SQL Server) ganhou o botão **Exportar** (Excel, CSV, JSON e PDF com gráficos), no cabeçalho, ao lado de atualizar. Aqui o arquivo é **baixado direto** no navegador (o app exportado não tem Agente nem Central de Downloads). O **Excel é montado no servidor do app** (biblioteca `exceljs`, a mesma dos demais Excel do app exportado; o SheetJS **não** vai no app exportado); CSV, JSON e PDF são montados no navegador (o PDF usa `jspdf`). O `package.json` do app passa a incluir `jspdf` e `exceljs` quando o painel de BI ao vivo existe.
- **Fora desta entrega:** app com **Supabase** (sem SQL direto; o painel dele agrega em JavaScript) e app com backend **Java** (o frontend Java **não recebe o motor de BI**: não há painel completo para exportar).
92. **V1** Exportar o projeto como app **Node** (com um painel de BI), instalar (`npm install`) e rodar. Conferir que o `package.json` tem `jspdf` e `exceljs` e que o `npm run build` passa.
93. **V2** Abrir o painel de BI no app: o combo **Exportar** aparece. **Excel**, **CSV**, **JSON** e **PDF** baixam, com os mesmos números da tela (período e filtros aplicados).
94. **V3** No **PDF**, conferir as imagens dos gráficos (e o tema escuro). **Excel**: uma aba por gráfico e a aba Resumo.
95. **V4** Exportar **antes** de os indicadores carregarem: aparece o aviso "Nada para exportar ainda".
> Limites desta entrega: **nada disto rodou num app exportado de verdade**: só o texto gerado (sintaxe e presença dos arquivos e dependências) tem teste; o `npm install`, o build do app exportado, o download e o PDF com as imagens nunca foram vistos funcionando. O Excel do app exportado não lê banco (só converte o que o navegador envia, com tetos de tamanho).

## W. Já codado antes e ainda sem teste seu (resumo)
- Filtros Autocomplete e "pesquisar ao alterar" na **Timeline** exportada.
- Java: coluna obrigatória vira **400 com a lista** do que falta; gravação em transação no serviço.
- IDE encerra `java.exe` órfão ao fechar.
- E-mail para **várias tabelas** (mensagens separadas) e aprovação no Java.

## O que NÃO foi testado (honestidade)
- **Delegação, quórum/etapas e indicadores (seções N, O e P):** o motor (JavaScript e Java, mesmos cenários de conformidade no JDK, em banco de mentira), a leitura do pedido no servidor e o texto/sintaxe do código gerado foram conferidos; **nenhuma tela foi aberta no navegador**, nenhum app exportado foi executado e **nada rodou com banco real** (nem Oracle). A tela da plataforma, o Studio (campos de quórum e etapas) e o envio real dos e-mails de aviso nunca foram vistos funcionando.
- **Exportação do BI (seção Q):** só a montagem dos arquivos (funções puras: abas, CSV, JSON), a validação e a entrega no servidor (com Agente e banco de mentira) e a gravação na pasta do Agente têm teste. **Nunca rodou** com o Agente real, nem o envio de arquivo grande em pedaços pelo Realtime, nem o PDF com a imagem dos gráficos (a captura depende do navegador), nem o download aberto no Excel/leitor de PDF.
- **Canal privado (seção R):** só leitura do código e dos testes que já existiam; nada foi executado contra o Agente real.
- **Itens retidos junto do pedido (seção M):** o motor (JavaScript e Java, mesmos cenários de conformidade no JDK) e o código gerado (Node: texto e sintaxe; Java: compila no Maven em PostgreSQL e Oracle) foram conferidos; **nenhum app exportado foi executado**, nem com banco real. A transação do documento aprovado, a trava dos itens e o 202 com `taskId` só foram vistos no código gerado.
- **Painel e contador de processos em andamento:** codado e testado só com fixtures, testes de geração e o Spring sem banco; **não** foi aberto no navegador, nem rodou em app exportado, nem com banco real (itens L1 a L7).
- Nenhum destes itens rodou contra **banco real** nem no navegador: os testes automáticos usam banco de mentira e o Spring sem banco; o Maven compilou o backend Java e o motor passou nas fixtures (PG e Oracle) no JDK.
- A transação do documento no Node só tem teste de geração (texto e sintaxe), não de execução com `pg`.
- A Central do app exportado com os arquivos da ação Download rodando de verdade (nenhum app exportado foi executado); o Java só foi compilado (a gravação do arquivo e do .meta.json pelo serviço não tem teste de execução; o gerador de arquivos tem).
- Envio real de e-mail com anexo (SMTP) e abertura dos arquivos num cliente de e-mail.
