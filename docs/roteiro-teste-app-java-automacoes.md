# Roteiro de testes: automações e aprovação no app Java exportado (item 3.3)

Faça no **PostgreSQL** e depois no **Oracle**. Precisa de um projeto com: (a) um fluxo **"Antes de criar"** que bloqueia com uma mensagem; (b) um fluxo **"Ao criar"** com e-mail; (c) um fluxo **agendado**; (d) um fluxo **"Ao criar"** com **Aguardar aprovação** (saídas Aprovado e Rejeitado); (e) um botão ligado a um fluxo. Marque `[x]` ao testar.

## Preparação
- [ ] P.1 Exporte o projeto na IDE Desktop com **backend Java Spring**, **JWT ligado** e a opção **Gestão de acesso**.
- [ ] P.2 Configure o backend (`JWT_SECRET`, banco, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`) e o frontend (`JWT_SECRET` igual, `MB_SESSION_SECRET`).
- [ ] P.3 Se o usuário do banco **não** cria tabelas, rode `db/automacoes.sql` (cria `mb_bpm_*` e `mb_approval_*`); senão o app as cria sozinho.
- [ ] P.4 Suba o backend (`./mvnw spring-boot:run`) e o frontend (`npm install`, `npm run dev`). Tenha dois usuários: **A** (quem pede) e **B** (aprovador, do perfil escolhido no bloco).

## Parte 1: validação e eventos
- [ ] 1.1 Criar um registro que o fluxo "Antes de criar" bloqueia: a tela mostra a **mensagem do fluxo** e nada é gravado.
- [ ] 1.2 Criar um registro válido: grava, e o e-mail do fluxo "Ao criar" chega.
- [ ] 1.3 Editar e excluir um registro de uma tabela com fluxo: os fluxos "Antes de editar/excluir" e "Ao editar/excluir" agem como no app Node.
- [ ] 1.4 `mb_bpm_runs` registra as execuções (sucesso, erro, bloqueio).

## Parte 2: botão, webhook e agendamento
- [ ] 2.1 O botão ligado a um fluxo dispara o fluxo (a tela não mostra erro).
- [ ] 2.2 `POST /api/bpm/webhook/<id>` com o segredo certo (`Authorization: Bearer`) dispara o fluxo; sem segredo ou com segredo errado, 401.
- [ ] 2.3 O fluxo agendado dispara no horário (com **duas instâncias** do backend, dispara uma vez só).

## Parte 3: aprovação
- [ ] 3.1 Logado como **A**, crie um registro: o fluxo cria a tarefa e **B** recebe o e-mail "Aprovação pendente".
- [ ] 3.2 Logado como **B**, o menu mostra **Minhas tarefas** com a bolinha "1"; **A** não tem bolinha e vê o pedido em **Meus pedidos**.
- [ ] 3.3 **B** abre a tarefa, comenta e **Aprova**: o fluxo continua pela saída Aprovado, com o nome de B e o comentário no e-mail ou na atualização.
- [ ] 3.4 Outro pedido, **Rejeitar**: sai pela saída Rejeitado.
- [ ] 3.5 O botão **Histórico de aprovações** no registro mostra Solicitada e Aprovada, com nome e comentário.
- [ ] 3.6 **A** não decide o próprio pedido; um usuário que não é aprovador não vê a tarefa em "Para decidir"; tarefa já decidida não mostra Aprovar/Rejeitar.
- [ ] 3.7 **A** cancela o próprio pedido pendente em **Meus pedidos**.
- [ ] 3.8 Bloco com prazo curto: o aprovador recebe o lembrete (varre a cada 15 minutos).

## Parte 4: variações e segurança
- [ ] 4.1 Aprovador escolhido como **usuário específico** (não perfil): funciona.
- [ ] 4.2 Exporte **sem** Gestão de acesso com aprovador por perfil: o Studio avisa no selo e ninguém decide pelo perfil.
- [ ] 4.3 Exporte **sem JWT**: não há Minhas tarefas, e o bloco de aprovação para com aviso na execução.
- [ ] 4.4 Chamar `/api/bpm/approvals/list` do backend sem token ou com token inválido: recusado.
