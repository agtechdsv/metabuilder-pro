# Aguardar aprovação: roteiro de testes (27/11/2026)

Testa o bloco **"Aguardar aprovação"** da Automação de processos (Etapas B e C): pedido de aprovação, tela **Minhas tarefas**, histórico no registro e lembretes.
Marque cada item e me mande o que falhar, com a tela e o terminal do CLI.

## O que já foi verificado por mim (sem navegador seu, sem CLI real)

- `tsc`, `npm test` (2100 testes) e `npm run build` limpos.
- Motor com banco de mentira: pausa do fluxo, decisão e retomada pelas duas saídas, só a primeira decisão vale, perfil só vale se assinado pelo servidor, quem pediu não aprova o próprio pedido (salvo opção), fluxo apagado depois do pedido, listas e histórico, cancelamento, prazo e lembretes (até 3, dois agentes ao mesmo tempo mandam um só), agendamento do varredor.
- Servidor: validação do pedido, ator e perfis vindos só da sessão (o corpo é ignorado), anônimo recusado, ver todas só do membro, cancelar só pelo solicitante ou pelo dono, contador (só a quantidade, com tempo limite curto), histórico só de tabela cadastrada e aberta.
- Os testes antigos do motor (75 de conformidade) continuam passando sem mudança.

## O que **não** foi testado (é o objetivo deste roteiro)

CLI real contra um banco, as telas no navegador, e-mail pelo SMTP, **Oracle** (o motor do CLI só liga em PostgreSQL), app ejetado (não leva aprovação) e projeto com várias conexões de banco.

---

## Preparação

> **Recomeçar do zero (combinado em 28/11/2026):** antes de voltar aos testes, apague as duas tabelas de aprovação do banco do cliente de teste (`crm`), para limpar tarefas e histórico dos testes anteriores:
>
> ```sql
> DROP TABLE IF EXISTS mb_approval_history;
> DROP TABLE IF EXISTS mb_approval_tasks;
> ```
>
> Depois, **recrie** com o bloco de aprovações de `scripts/cliente-tabelas-metabuilder.sql` (o usuário do Agente deste teste não tem permissão de criar tabelas) e confira os `GRANT`. Sem recriar, o primeiro pedido volta a dar "Falha na execução do fluxo". Use a IDE **1.0.18** (ou o CLI local): a versão antiga tenta criar as tabelas mesmo com elas prontas.

1. Use um projeto de teste **PostgreSQL** com login de usuários do app e pelo menos **dois perfis** (ex.: *Vendas* e *Gerente*), com um usuário em cada, **mais um terceiro usuário de *Vendas***.
2. Rode o CLI do código novo: `cd cli; node index.js` (o `.exe` só pega a mudança depois de `npm run build` dentro de `cli/`; ele é testado à parte, no item 4.5). Acompanhe as linhas `[BPM] ...` e `[ OK ] approval_...`.
3. No Studio (Automação de processos), monte e **publique** este fluxo de teste na tabela *Pedidos*:

```
[Gatilho: Ao criar Pedidos]
   → [Aguardar aprovação: perfil Gerente | título "Pedido {{pedidos.id}} aguarda aprovação"]
        ├─ Aprovado  → [E-mail ao solicitante: "Aprovado por {{aprovacao.por}}: {{aprovacao.comentario}}"]
        └─ Rejeitado → [E-mail ao solicitante: "Rejeitado: {{aprovacao.comentario}}"]
```

4. Entre no app publicado como o usuário de **Vendas** (o solicitante).

## Parte 1: pedido e decisão

| # | O que fazer | Esperado | ✔ |
|---|---|---|---|
| 1.1 | Criar um pedido como Vendas | O pedido é salvo normalmente; o terminal mostra a aprovação pedida; **nenhum** dos dois e-mails (Aprovado/Rejeitado) sai | ☑ |
| 1.2 | Conferir o e-mail do Gerente | Chegou "Aprovação pendente: Pedido N aguarda aprovação" | ☑ |
| 1.3 | Ainda como Vendas: o cabeçalho do app | Aparece o atalho **Minhas tarefas** | ☑ |
| 1.4 | Abrir **Minhas tarefas** como Vendas | Aba "A decidir" vazia; em "Meus pedidos" o pedido aparece como **Pendente** | ☑ |
| 1.5 | Como o **terceiro usuário de Vendas**, abrir "A decidir" | Vazio (não é aprovador) | ☑ |
| 1.6 | Sair e entrar como **Gerente**; abrir Minhas tarefas | A tarefa aparece em "A decidir"; ao clicar mostra o registro e o histórico (*Aprovação pedida*) | ☑ |
| 1.7 | Tentar **Rejeitar** sem comentário | Pede o motivo e não rejeita | ☑ |
| 1.8 | **Aprovar** com comentário "Tudo certo" | Mensagem "Aprovado."; a tarefa sai de "A decidir" e vai para "Que decidi"; o e-mail ao solicitante chega com "Aprovado por [nome do Gerente]: Tudo certo" | ☑ |
| 1.9 | Criar outro pedido como Vendas e **rejeitar** como Gerente, com motivo | Só o e-mail de **Rejeitado** sai, com o motivo | ☑ |
| 1.10 | Abrir o pedido (formulário) e clicar em **Histórico de aprovações** | Mostra *Aprovação pedida* e *Aprovado* (ou *Rejeitado*) com nome, data e comentário | ☑ |
| 1.11 | Em um app **sem** o bloco de aprovação (ou despublicando o fluxo de teste) | O atalho "Minhas tarefas" e o botão de histórico **não** aparecem | ☑ |
| 1.12 | Como Gerente, com 2 tarefas pendentes, olhar o botão "Minhas tarefas" do cabeçalho | A **bolinha fica vermelha** (a dica ao passar o mouse diz "2 aprovações aguardando você") e a aba **A decidir** mostra **2**. Ao aprovar uma, o número da aba cai para **1** na hora e a bolinha continua vermelha; ao aprovar a última, a aba fica sem número e a bolinha vira **verde** ("Nenhuma aprovação pendente"). Não há mais consulta a cada 2 minutos: a bolinha se atualiza ao abrir o app, ao voltar para a aba, ao trocar de tela, ao abrir Minhas tarefas e depois de decidir. Logo depois de publicar o fluxo, o atalho pode levar até 30 s para aparecer | ☑ |
| 1.12a | Com o app aberto como Gerente, deixar a aba parada por alguns minutos (o terminal do CLI à vista) | O terminal **não** mostra `Executar approval_list` repetindo a cada 2 minutos; só aparece ao abrir o app, ao voltar para a aba, ao trocar de tela ou ao decidir. Abrir Minhas tarefas não gera uma consulta de contagem extra além da própria lista | ☑ |
| 1.13 | Com o **CLI desligado**, abrir qualquer tela do app como Gerente | As telas abrem normalmente (sem travar); a bolinha fica **cinza** ("Verificando as aprovações...") e não vira verde, porque o app não sabe se há pendência | ☑ |

## Parte 2: regras e segurança

| # | O que fazer | Esperado | ✔ |
|---|---|---|---|
| 2.1 | Criar um pedido com um usuário que é **Gerente e solicitante ao mesmo tempo** (ou marque o gerente como criador) | A tarefa **não** aparece em "A decidir" dele; nenhum outro Gerente fica sem ver | ☑ |
| 2.2 | Marcar "Quem pediu também pode aprovar o próprio pedido" no bloco, republicar e repetir 2.1 | Agora ele pode aprovar | ☑ |
| 2.3 | Com duas abas de Gerentes diferentes abertas na mesma tarefa, aprovar numa e tentar rejeitar na outra | A segunda recebe "Esta tarefa já foi decidida" | ☑ |
| 2.4 | Como dono do projeto (login do MetaBuilder) entrando em `/approvals` | Aparece a aba **Todas (administrador)**; abrir uma tarefa pendente mostra **Cancelar tarefa** | ☑ |
| 2.5 | Cancelar uma tarefa pendente; depois tentar aprovar como Gerente | A tarefa vira Cancelada; aprovar dá "já foi decidida"; o fluxo **não** continua | ☑ |
| 2.6 | Despublicar o fluxo (ou remover o bloco) com uma tarefa pendente e aprovar | A decisão é registrada e aparece o aviso de que o fluxo foi alterado e não continuou | ☑ |
| 2.7 | Sem login (janela anônima) abrir `/approvals` | Não mostra tarefa alguma (pede entrada no app) | ☑ |
| 2.8 | Fluxo com **Antes de criar** + bloco de aprovação | O pedido é salvo; o terminal/histórico de execuções registra o erro "não funciona em Antes de salvar"; nenhuma tarefa criada | ☑ |
| 2.9 | Bloco sem aprovador escolhido | Execução com erro "sem aprovador definido"; nenhuma tarefa criada | ☑ |
| 2.10 | Como **Vendas** (solicitante), abrir "Meus pedidos", clicar num pedido **pendente** e usar **Cancelar tarefa** | O pedido vira Cancelado; some de "A decidir" do Gerente (e a bolinha dele se atualiza na próxima conferência: ao abrir o app, voltar para a aba ou trocar de tela); aprovar depois dá "já foi decidida"; o fluxo **não** continua; o histórico mostra *Cancelado* com o nome do solicitante | ☑ |
| 2.11 | Como Vendas, abrir um pedido **já decidido** em "Meus pedidos" | **Não** aparece o botão de cancelar | ☑ |
| 2.12 | Como o **terceiro usuário de Vendas** (que não pediu), tentar cancelar o pedido do colega (só é possível por chamada direta; pela tela ele nem vê o pedido) | Recusado: "Só quem pediu a aprovação, ou o dono do projeto, pode cancelá-la" (opcional, para quem quiser conferir pela rede) | ☑ |

## Parte 3: prazo e lembretes (Etapa C)

No bloco, coloque **Lembrar após = 1 hora** e **Repetir a cada = 1 hora**, republique e crie um pedido. (Para não esperar horas, ajuste `due_at` da tarefa no banco do cliente: `UPDATE mb_approval_tasks SET due_at = '2020-01-01T00:00:00.000Z' WHERE status = 'pending';` e espere até 15 minutos, ou reinicie o CLI e aguarde o próximo ciclo.)

| # | O que fazer | Esperado | ✔ |
|---|---|---|---|
| 3.1 | Esperar o ciclo do varredor depois de vencer o prazo | Chega ao Gerente "Lembrete: aprovação pendente: ..."; no histórico do registro aparece **Lembrete enviado** | ☐ |
| 3.2 | Repetir o `UPDATE` do `due_at` mais duas vezes (um por vez) | Chegam o 2º e o 3º lembretes | ☐ |
| 3.3 | Repetir uma 4ª vez | **Não** chega mais lembrete (máximo de 3) | ☐ |
| 3.4 | Bloco com **Lembrar após** e **sem** "Repetir" | Só 1 lembrete | ☐ |
| 3.5 | Aprovar uma tarefa que já tinha prazo vencido, antes do varredor rodar | Nenhum lembrete é enviado depois da decisão | ☐ |
| 3.6 | Bloco **sem** "Lembrar após" | Nenhum lembrete, nunca | ☐ |

## Parte 4: banco e compatibilidade

| # | O que fazer | Esperado | ✔ |
|---|---|---|---|
| 4.1 | No banco do cliente, conferir as tabelas `mb_approval_tasks` e `mb_approval_history` | Criadas na 1ª aprovação; sem senha ou token no `record_snapshot` | ☐ |
| 4.2 | Usuário do banco **sem permissão de criar tabela** (se tiver como simular) | A execução registra erro com a instrução de rodar o script; o **script aparece no console do Agente**; `scripts/mb-approvals.sql` é o mesmo | ☐ |
| 4.3 | Rodar os itens de gatilhos, consulta, e-mail e agendamento de `bpm-roteiro-testes.md` (1.1 a 1.13) | Continuam como estavam (nada mudou fora do bloco novo) | ☐ |
| 4.4 | Exportar um app que tenha fluxo com o bloco de aprovação | O app ejetado gera e roda; o bloco **não** funciona lá (para com aviso). Isso é esperado | ☐ |
| 4.5 | **CLI empacotado (`.exe`)**: dentro de `cli/` rode `npm run build` e use o `.exe` gerado no lugar do `node index.js` (ele traz o **Node 18 do `pkg`**, diferente do Node da sua máquina). Repita pelo menos 1.1, 1.8, 2.10 e 3.1 | Tudo funciona igual ao `node index.js`; nenhum erro de sintaxe ou de função inexistente no terminal do `.exe`. Se algo só falhar no `.exe`, me mande o terminal | ☐ |
| 4.6 | **Domínio próprio**: abrir o app publicado pelo domínio personalizado do projeto (o mesmo teste vale para domínio de workspace, se usar) e entrar como Gerente | O atalho **Minhas tarefas** aparece e leva a `/approvals` **no próprio domínio** (sem `/{workspace}/{projeto}` na frente se o domínio é do projeto); a tela lista as tarefas, aprova e cancela normalmente; "Voltar ao início" volta para a raiz do domínio | ☐ |
| 4.7 | **Domínio próprio, e-mail**: criar um pedido pelo domínio próprio | O e-mail de aviso ao Gerente chega normalmente (o aviso não traz link; ele manda abrir "Minhas tarefas" no aplicativo) | ☐ |

## Parte 5: ajustes de 28/11/2026 (teste de produção)

| # | O que fazer | Esperado | ✔ |
|---|---|---|---|
| 5.1 | Como Vendas, abrir um pedido pendente em "Meus pedidos" e clicar em **Cancelar tarefa** | Abre o **modal do MetaBuilder** (título, "Cancelar tarefa" e "Voltar"), sem `confirm` do navegador. "Voltar" não cancela | ☑ |
| 5.2 | Confirmar o cancelamento do 5.1 e abrir o histórico do pedido (abas "Todas" e "Meus pedidos") | O evento mostra **quem cancelou de verdade** (o usuário de Vendas), não "Administrador do projeto" | ☑ |
| 5.3 | Como dono, cancelar uma tarefa pela aba **Todas** | Continua aparecendo como administrador (o dono pode cancelar qualquer tarefa) | ☑ |
| 5.4 | Criar um pedido novo e ver o e-mail do Gerente | Chega no **modelo do MetaBuilder** (cabeçalho em degradê, cartão com título e "Solicitado por", instrução de abrir Minhas tarefas). Exige a release da IDE (CLI) nova | ☑ |
| 5.5 | Com o prazo vencido (3.1), ver o e-mail de lembrete | Modelo "Ação Requerida" (vermelho), com o cartão da tarefa | ☑ |
| 5.6 | No app, entrar como AgTech, abrir um caso de uso (ex.: Kanban), **Sair** e entrar como outro usuário | Cai na **tela inicial**, não no Kanban do usuário anterior. Sessão que expira continua voltando à tela de origem | ☑ |
| 5.7 | **Zoom no app desktop (Tauri)**: ver a lupa no cabeçalho do app, depois do avatar; usar Ctrl +, Ctrl −, Ctrl 0 e Ctrl + roda do mouse | A lupa abre a barra de zoom e os atalhos mudam o zoom, que fica guardado | ☑ |
| 5.8 | No **navegador** (Chrome): abrir o app | **Sem** lupa (o Ctrl +/−/roda do próprio navegador já dá zoom) | ☑ |

Observação do zoom: o app desktop **instalado** vem do repositório-template externo. Para a lupa e os atalhos funcionarem nele, a janela precisa da permissão `core:webview:allow-set-webview-zoom` (hoje concedida às janelas `main`, `ide-local` e `tunnel-logs` do `src-tauri/capabilities/desktop.json`). Se a janela do app tiver outro nome, acrescente-o à lista `windows` no template.

## Parte 6: grupo de usuários finais edita as automações (29/11/2026)

Antes: o interruptor "Automação de processos" na matriz de permissões só deixava o grupo **abrir** a tela; salvar e publicar exigiam login do MetaBuilder. Agora o servidor grava (rota `/api/automations/flows`). Preparação: rode `scripts/bpm-workflow-historico.sql` no SQL Editor da plataforma (cria o histórico; sem ele tudo funciona, só não registra quem agiu).

| # | O que fazer | Esperado | ✔ |
|---|---|---|---|
| 6.1 | Na matriz, deixe "Automação de processos" ligado só para **Administrador**. Entre no app como Administrador (`alexandregms`), numa janela **sem** login do MetaBuilder | A tela de Automações abre | ☑ |
| 6.2 | Como Administrador, abra "Aprovação Pedido", marque o grupo Gerente inteiro e clique **Publicar** | Avisos verdes **sem** o aviso do Agente CLI; no banco `bpm_workflows.updated_at` muda e o aprovador passa a ser o grupo | ☑ |
| 6.3 | Como Administrador, **Salvar rascunho**, **criar fluxo novo** e **renomear** | Funcionam e aparecem para o dono | ☑ |
| 6.4 | Como Administrador, criar um fluxo novo (rascunho) e **excluí-lo**; depois abrir um fluxo **já publicado** | O rascunho exclui normalmente; no publicado o botão de excluir **não aparece** (só dono/dev) e, forçando pelo console, o servidor recusa com 403 | ☑ |
| 6.5 | Como Funcionária (sem a permissão), abrir `/automations` | Mensagem de acesso negado; um POST direto à rota devolve 403 | ☑ |
| 6.6 | Como dono (login do MetaBuilder), abrir o mesmo fluxo | Vê as alterações do Administrador; pode excluir | ☑ |
| 6.7 | No banco: `SELECT action, actor_kind, actor_name, created_at FROM bpm_workflow_history ORDER BY created_at DESC` | Uma linha por ação, com **quem** publicou (Administrador do app ou dono) | ☑ |
| 6.8 | Criar um pedido novo como Ana (Gerente) depois de publicar o 6.2 | O pedido aparece em "A decidir" do **AG Tech Trade** (e não da Ana) | ☑ |

Regras de segurança desta parte: usuário final só grava se o grupo tiver o interruptor; projeto **sem login** e visitante anônimo **não** gravam (só o dono/dev); o servidor confere que o fluxo é do projeto; quem agiu vem da sessão assinada.

## Sobre a ordem de publicação

O protocolo do túnel mudou: publique a **release da IDE (CLI) primeiro** e só depois o deploy do servidor. Sem o CLI novo, o editor deixa montar o bloco, mas o CLI antigo trataria um fluxo com ele como um nó qualquer e seguiria as duas saídas.
