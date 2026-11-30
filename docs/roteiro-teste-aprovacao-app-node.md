# Roteiro de testes: aprovação no app Node exportado (item 3.2)

Faça no **PostgreSQL** e depois no **Oracle**. Precisa de um projeto com um fluxo "Ao criar" (ex.: Pedidos) que tenha o bloco **Aguardar aprovação**, com saídas Aprovado e Rejeitado (e-mail ou atualização). Marque `[x]` ao testar.

## Preparação
- [ ] P.1 Exporte o projeto na IDE Desktop (Ejetar para uma pasta), com **Backend Node** e a opção **Gestão de acesso** ligada.
- [ ] P.2 Configure o `.env.local` (banco, `MB_SESSION_SECRET`, SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`).
- [ ] P.3 Rode `npm install` e `npm run db:setup`. Aparecem `mb_bpm_runs`, `mb_bpm_locks`, `mb_approval_tasks` e `mb_approval_history` entre as tabelas prontas.
- [ ] P.4 Suba o app (`npm run dev`). Tenha dois usuários: **A** (quem pede) e **B** (aprovador; do perfil escolhido no bloco, ou escolhido como usuário específico).

## Parte 1: pedir e ser avisado
- [ ] 1.1 Logado como **A**, crie um pedido. A tela confirma normalmente.
- [ ] 1.2 **B** recebe o e-mail "Aprovação pendente" (moldura do MetaBuilder).
- [ ] 1.3 Logado como **B**, o menu mostra **Minhas tarefas** com a bolinha vermelha "1".
- [ ] 1.4 Logado como **A**, o menu **não** tem bolinha, e a aba **Meus pedidos** mostra o pedido como Pendente.

## Parte 2: decidir
- [ ] 2.1 **B** abre Minhas tarefas > a tarefa: vê o registro, escreve um comentário e clica **Aprovar**. Aparece "Aprovação registrada.", a bolinha some.
- [ ] 2.2 O fluxo continua pela saída **Aprovado** (e-mail ou atualização acontece, com "por <nome de B>" e o comentário).
- [ ] 2.3 Repita com outro pedido e **Rejeitar**: sai pela saída Rejeitado.
- [ ] 2.4 Em **Decididas por mim** aparecem as duas tarefas, com quem decidiu e o comentário.

## Parte 3: histórico do registro
- [ ] 3.1 Abra o pedido (edição): o botão **Histórico de aprovações** aparece no cabeçalho e mostra Solicitada, Aprovada (com o nome e o comentário).
- [ ] 3.2 Numa tela **sem** fluxo de aprovação, o botão **não** aparece.

## Parte 4: segurança
- [ ] 4.1 **A** (que pediu) não vê a tarefa em "Para decidir" e não consegue decidi-la.
- [ ] 4.2 Um usuário que não é aprovador não vê a tarefa em "Para decidir".
- [ ] 4.3 Tarefa já decidida: abrir de novo não mostra os botões Aprovar/Rejeitar.
- [ ] 4.4 Sem login (janela anônima), `/minhas-tarefas` leva ao login.
- [ ] 4.5 **A** cancela o próprio pedido pendente em **Meus pedidos** (botão Cancelar pedido); a tarefa some de "Para decidir" do B.

## Parte 5: lembretes e prazos
- [ ] 5.1 Num bloco com prazo curto (ex.: 1 hora) o aprovador recebe o lembrete (varre a cada 15 minutos). Com várias instâncias do app, só chega um.

## Parte 6: variações
- [ ] 6.1 Aprovador escolhido como **usuário específico** (não perfil): funciona.
- [ ] 6.2 Exporte **sem** a opção Gestão de acesso, com aprovador por perfil: o Studio mostra o aviso no selo, e ninguém consegue decidir pelo perfil (o app não sabe quem é de cada perfil). Com usuário específico, funciona.
- [ ] 6.3 Botão de ação ligado a um fluxo com aprovação (se tiver): a tarefa nasce em nome de quem clicou.
- [ ] 6.4 App exportado de um projeto **sem** nenhum bloco de aprovação: não ganha Minhas tarefas, nem tabelas de aprovação, nem o botão de histórico.
