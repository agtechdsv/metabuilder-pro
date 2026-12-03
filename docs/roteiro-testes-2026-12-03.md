# Roteiro de testes — 03/12/2026

Cobre o que foi codado e **ainda não foi visto rodando de verdade** (nada disso tem commit ainda). Marque ✅/❌ e anote a tela e a mensagem de erro de cada ❌.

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

**Fora do escopo (deve continuar como antes — só confirmar que não quebrou):** Node com Oracle, MySQL, SQL Server e Supabase gravam como sempre (sem transação do documento); salvar pelo **modal de um item** e **excluir** item/subitem continuam em chamadas separadas.

## B. Java: destinatários do sistema (e-mail)
8. **B1** Fluxo com e-mail "usuários e grupos do sistema" num app Java **com login e sem aprovações**: o e-mail chega aos usuários/perfis escolhidos (antes caía no `BPM_MAIL_FALLBACK`). Conferir `backend/src/main/resources/bpm/approvals.json` com `"approvals": false`.
9. **B2** Mesmo teste num app Java **sem login**: continua caindo no fallback (esperado, sem erro).

## C. Java: Consultar dados
10. **C1** Fluxo agendado ou por botão: **Consultar dados** (tabela, colunas, filtro, ordem, limite) → e-mail com `{{nome.tabela}}` e `{{nome.total}}`. Esperado: tabela HTML no corpo igual à do Agente. Rodar em **PostgreSQL e em Oracle**.
11. **C2** Consulta com **agrupar e calcular**, com campo calculado e com campo de tabela relacionada.
12. **C3** "Parar se vazio" ligado e consulta sem linhas: o fluxo não segue (sem e-mail).
13. **C4** Condição usando `nome.total` depois da consulta.
14. **C5** Consulta antes de **Aguardar aprovação**: aprovar e conferir que o e-mail depois da aprovação ainda enxerga `{{nome.tabela}}`.
15. **C6** Ação **Download** no app Java continua parando o fluxo com aviso na execução (esperado).

## D. Java: anexos no e-mail
16. **D1** E-mail com anexo **CSV**, **JSON** e **OFX** do resultado da consulta: abrir cada arquivo (CSV no Excel: acentos, `;` como separador, datas e números).
17. **D2** Pedir **xlsx** (o padrão) e **pdf**: o e-mail chega com o **CSV** e a execução registra o aviso "ainda não é gerado no app Java" (esperado até decidirmos levar Apache POI/OpenPDF).

## E. Auditoria de dependências
18. **E1** `npm audit --omit=dev` sem vulnerabilidades altas/críticas. Restam 4 só de desenvolvimento/teste (vitest 3 e `xlsx`, que agora está em devDependencies; o `xlsx` de produção é o do CLI, só escrita).

## F. Já codado antes e ainda sem teste seu (resumo)
- Filtros Autocomplete e "pesquisar ao alterar" na **Timeline** exportada.
- Java: coluna obrigatória vira **400 com a lista** do que falta; gravação em transação no serviço.
- IDE encerra `java.exe` órfão ao fechar.
- E-mail para **várias tabelas** (mensagens separadas) e aprovação no Java.

## O que NÃO foi testado (honestidade)
- Nenhum destes itens rodou contra **banco real** nem no navegador: os testes automáticos usam banco de mentira e o Spring sem banco; o Maven compilou o backend Java e o motor passou nas fixtures (PG e Oracle) no JDK.
- A transação do documento no Node só tem teste de geração (texto e sintaxe), não de execução com `pg`.
- Envio real de e-mail com anexo (SMTP) e abertura dos arquivos num cliente de e-mail.
