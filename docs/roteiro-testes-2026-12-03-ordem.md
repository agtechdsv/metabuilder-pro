# Roteiro de 03/12/2026: ordem de execução por exportação

Mesmo conteúdo de `roteiro-testes-2026-12-03.md`, reorganizado **por alvo de exportação**: cada rodada = uma exportação (ou nenhuma) e **tudo** o que se testa nela de uma vez. Os códigos (A1, M2, Q3...) apontam para os itens do roteiro principal, onde estão os passos e o esperado. Marque ✅/❌ aqui e anote a tela e a mensagem de cada ❌.

## Um projeto de teste que cobre quase tudo
Para não exportar várias vezes, use (ou monte) **um** projeto com:
- **Pedido → Itens → Subitens** (três níveis); se hoje só tem Pedido + Itens, acrescente a tabela de subitens ligada a Itens (necessária só para A1/A8/A9/G1/M1).
- **Login e gestão de acesso** ligados, com 3 perfis (por exemplo Gerente com 3 pessoas, Diretoria, Operador) e 1 usuário que será o "solicitante".
- Um fluxo **Antes de criar** no pedido com **Aguardar aprovação** ("só gravar após aprovar") e um segundo fluxo de aprovação **sem reter o pedido** (para S, T, N, O, P), com **Prazo-limite**, **Quantidade fixa 2** e depois **Maioria**.
- Um fluxo **Consultar dados → Download** (xlsx) e outro com **e-mail e anexo**; uma regra **campo calculado** (SOMA dos itens >= 1000).
- Uma tela de **BI** com KPIs e gráficos (um com segunda dimensão).
- Uma tela **Timeline** com filtro Autocomplete.

Regras do jogo: faça a **Rodada 0 primeiro** (ela configura o projeto e valida a plataforma). Depois exporte o mesmo projeto uma vez por alvo. Anote em cada exportação o banco usado.

---

## Rodada 0: Plataforma (Studio + runtime publicado + Agente). Nada de exportar
Pré-requisitos: IDE 1.0.32 instalada e Agente rodando; servidor com o último deploy.

**Configurar no Studio e testar na plataforma**
- [x] **R1** Canal privado: Testar conexão pelo servidor diz "comando assinado"; uma tela do app publicado e uma consulta no Studio respondem.
- [x] **L1** Permissões: linha "Processos em andamento" desligada para todos os perfis; usuário final sem a aba.
- [x] **S1, S2, S3, S4** Prazo-limite: tarefa com prazo, no prazo, atrasada, sem prazo.
- [ ] **X12** {{pedidos.id}} preenchido no e-mail de resposta de pedido novo retido.
- [ ] **Y1, Y2, Y3, Y4, Y5** Desativar/Reativar fluxo (desativar "Aprovação 01" e ver que não dispara; reativar sem republicar).
- [ ] **Z1 a Z7** Duplicar fluxo (cria rascunho, não roda, nome repetido, não herda botão nem tarefas).
- [ ] **X1 a X11** Dois fluxos retendo o mesmo pedido (Aprovação 01 sem condição + Aprovação Pedido >= 10000): duas tarefas, grava só na última aprovação, rejeitar/cancelar derruba as duas, bloqueio descarta, aviso e formulário após reter, "1 de 2" e Motivo nos e-mails/cartões, variáveis {{aprovacao.parte/motivo/titulo}} e e-mails de resposta só na última aprovação. (Precisa do CLI novo: `cd cli; node index.js`.)
- [x] **T1, T2, T3, T4, T5** Maioria automática (3 gerentes = "0 de 2"), solicitante não conta, congelada, voltar para fixa, etapa 2 com usuários específicos.
- [x] **O1, O2, O3, O4** Quórum 2, uma rejeição rejeita, voto repetido, etapa 2.
- [x] **O6** Projetos de aprovação antigos (sem os campos novos) continuam com uma só aprovação.
- [x] **N1, N2, N3, N4, N5** Delegação (inclusive dono do projeto na aba Todas).
- [x] **L2, L3, L4** Painel Processos em andamento (perfil liberado, dono, só leitura, 3 idiomas).
- [x] **P1, P2, P3** Indicadores (depois de ter decidido algumas tarefas nas etapas acima).
- [ ] **J1, J2** Campo calculado em "Antes de criar" (SOMA >= 1000 e CONTAGEM).
- [ ] **Q1, Q2, Q3, Q4, Q5, Q6, Q7, Q8, Q9** BI: combo Exportar (Excel, PDF com gráficos, CSV, JSON), Central de Downloads, Agente desligado, usuário final, arquivo grande.
- [ ] **E1** `npm audit --omit=dev`.
- [ ] **IDE** (item da seção W) A IDE encerra `java.exe` órfão ao fechar; Timeline: filtro Autocomplete na tela publicada.

Dica: faça S, T, O, N e P no **mesmo** fluxo de aprovação, trocando só as opções do bloco: a ordem acima evita reconfigurar.

---

## Rodada 1: Node + PostgreSQL (a mais longa; faça com calma)
Exporte (gere de novo no Studio), `npm install`, suba. Login ligado, Agente conforme o projeto.

**Dados e transação**
- [ ] **A1, A2, A3, A4, A5, A6** Gravação do documento em transação (pedido + itens + subitens). A2 com `SELECT count(*)` antes e depois.
- [ ] **A8, A9** Modal do item e exclusão (cascata, chave estrangeira sem cascata).
- [ ] **G1** Excluir pedido com itens e subitens. **G2** Aviso de aprovação em um item do modal.
- [ ] **J3** Campo calculado: a tela de cadastro envia os itens no "Antes de criar".

**Aprovação (mesmo fluxo da Rodada 0, agora no app)**
- [ ] **M1, M2, M3, M4, M5, M8** Pedido retido com os itens (aprovar, rejeitar, trava, edição, exclusão, falha na aprovação). **M7** só se existir tarefa antiga.
- [ ] **N6, O5, S5, T6** Delegar, quórum/etapas, prazo e maioria no app.
- [ ] **L5, P4** Painel e indicadores no menu do app (permissão em Gestão de Acesso > Permissões de Telas).

**Arquivos e e-mail**
- [ ] **F1, F4 (Node), F5, F6, F7** Download na Central do app, 5 formatos, anexo no e-mail, app sem login, vencimento (`EXPORT_RETENTION_HOURS` baixo).
- [ ] **K1, K2** xlsx aberto no Excel e no Google Planilhas; `package.json` sem `xlsx`.

**BI no app**
- [ ] **V1, V2, V3, V4** `package.json` com `jspdf` e `exceljs`, build, combo Exportar (download direto), PDF com gráficos, aviso "Nada para exportar".

**Extras desta rodada:** Timeline com filtro Autocomplete e "pesquisar ao alterar" (seção W).

---

## Rodada 2: Node + Oracle
Mesmo projeto exportado para Oracle. Rodada curta: o que muda é o SQL.
- [ ] **A1, A2, A3** (id por `RETURNING ... INTO`; pedido, itens e subitens ligados certo), **A8, A9**.
- [ ] **G1** Cascata em Oracle.
- [ ] **F2** Download em Oracle (consulta com `FETCH FIRST`).
- [ ] **M1, M2** Pedido retido e aprovado em Oracle.
- [ ] **L7, P4** Painel e indicadores em Oracle.
- [ ] **V2** BI em Oracle (um gráfico basta).

---

## Rodada 3: Java + PostgreSQL
Exporte Java (JDK/Maven ou o start da IDE). **Marque "Gerar Migrations SQL" desligado** na primeira exportação (H1) e faça a segunda exportação do H2/H3 no fim.
- [ ] **A7** Transação do documento (A1 a A3) com JWT ligado e, se houver, regra de acesso por linha.
- [ ] **I1, I2** Login pelo frontend (token HS256 aceito, adulterado dá 401); Swagger com `SWAGGER_ENABLED=true`.
- [ ] **G1, G2** Cascata e aviso no item.
- [ ] **J3** Campo calculado no Java.
- [ ] **B1** E-mail para usuários/grupos do sistema (app com login, sem aprovações); **B2** (app sem login) cai no fallback.
- [ ] **C1, C2, C3, C4, C5, C6** Consultar dados (tabela HTML, agrupar, parar se vazio, `nome.total`, antes de aprovação).
- [ ] **D1, D2** Anexos CSV/JSON/OFX e xlsx/pdf.
- [ ] **F3, F4 (Java), F6** Download na Central (mesma pasta `EXPORT_DIR` no backend e no frontend); app sem login.
- [ ] **M6** Pedido retido (corpo do 202 com `heldMessage` e `taskId`).
- [ ] **N6, O5, S5, T6, L6, P4** Aprovações, painel e indicadores no Java.
- [ ] **N7** Usuário que não é aprovador abre `/api/bpm/approvals/users`: lista vazia.
- [ ] **Extras (seção W):** campo obrigatório vazio devolve **400 com a lista** do que falta; Timeline com filtro.
- [ ] **H1, H2, H3, I3** Exportar de novo com Flyway ligado: banco com tabelas (baseline), banco vazio (V1), `V2__teste.sql`, checksum, `SPRING_FLYWAY_ENABLED=false`, módulo do banco reconhecido.

Observação: o **BI não existe no app Java** (sem painel completo); nada de V aqui.

---

## Rodada 4: Java + Oracle
Rodada curta, só o que depende do banco.
- [ ] **A7** (A1 a A3; aqui o id vem pelo JPA), **G1**.
- [ ] **C1** Consultar dados em Oracle. **F3** Download em Oracle.
- [ ] **M6** Pedido retido em Oracle. **L6, P4** Painel e indicadores.
- [ ] **I3** Flyway reconhece o módulo do Oracle.

---

## Rodada 5: MySQL e SQL Server (só confirmar que nada quebrou)
- [ ] **A (fora do escopo)** Node com MySQL e com SQL Server grava como sempre.
- [ ] **G1** Cascata em MySQL e SQL Server (Node).
- [ ] **V2** (opcional) BI exporta nos dois.
- [ ] Node com **Supabase** grava como sempre (sem transação do documento).

---

## Ordem sugerida e tempo
1. Rodada 0 (a que mais pode revelar problemas de tela e de Agente).
2. Rodada 1 (Node + PG), a de maior cobertura: se algo grave aparecer, a correção vale para as demais.
3. Rodada 3 (Java + PG), depois 2 e 4 (Oracle), por último a 5.

Se uma rodada achar um ❌ de **motor** (aprovação, transação), pare e me passe antes de seguir: a correção costuma valer para todas as rodadas e evita refazer.
