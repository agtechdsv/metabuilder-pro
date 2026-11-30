# Roteiro de testes: gravação atômica de documento (H1)

Vale para **PostgreSQL e Oracle** (rode os dois). Precisa do Agente CLI **novo** (`cd cli; node index.js`) e de um cadastro com **mestre + itens** (ex.: Pedido + Itens do pedido; se tiver, também subitens).
Marque `[x]` ao testar.

## Parte 1: caminho feliz
- [x] 1.1 Novo pedido com 3 itens: salva, aparece o aviso de sucesso, e no banco há 1 pedido e 3 itens ligados a ele.
- [x] 1.2 Novo pedido com itens e **subitens** (se existir): todos gravados, cada filho ligado ao pai certo.
- [x] 1.3 Editar o pedido: mudar 1 item, incluir 1 novo e excluir 1: tudo refletido no banco depois de uma única gravação.
- [x] 1.4 Pedido sem nenhum item: grava normalmente (caminho simples).
- [x] 1.5 No log do Agente aparece "Gravar documento (transação)".

## Parte 2: tudo ou nada
- [x] 2.1 Forçar erro num item (ex.: campo obrigatório em branco, ou valor maior que a coluna aceita): aparece o erro e **nenhum** registro foi gravado (nem o pedido).
- [x] 2.1b A mensagem de erro vem em linguagem amigável **no idioma da tela** (troque entre português, inglês e espanhol e repita): por exemplo "O campo preco_unitario é obrigatório…". O log do Agente continua mostrando o ORA-xxxxx original.
- [x] 2.2 Corrigir o item e salvar de novo: grava tudo, sem pedido duplicado.
- [x] 2.3 Editar um pedido com 1 item inválido: o pedido e os outros itens **não** mudam no banco.
- [x] 2.4 Derrubar o Agente no meio (fechar a janela logo após clicar em Salvar): o app avisa para conferir se foi salvo; no banco é ou tudo ou nada.

## Parte 3: automações (motor)
- [x] 3.1 Fluxo "Ao criar" no pedido que consulta os itens (ex.: e-mail com a lista de itens): quando dispara, os itens **já existem**.
- [x] 3.2 Fluxo "Ao editar" e "Ao excluir" nos itens dispara uma vez por item alterado/excluído.
- [x] 3.3 Erro na gravação (2.1): **nenhum** fluxo "Ao criar/editar" dispara.
- [x] 3.4 Log do projeto (`mb_logs`) registra as gravações do documento.

## Parte 4: usuário final e permissões
- [x] 4.1 Usuário final **com** permissão de gravar: salva normalmente.
- [x] 4.2 Usuário final **sem** permissão de gravar nos itens: a gravação é recusada e nada é salvo (nem o pedido).
- [x] 4.3 Regras de linha (política por tabela) continuam valendo para o usuário final.

## Parte 5: compatibilidade
- [x] 5.1 Agente **antigo** (o `.exe` atual): o cadastro com itens ainda salva pelo caminho antigo, sem erro visível. (Recarregue a página depois de trocar o Agente.)
- [x] 5.2 Aprovação, e-mail e botão com fluxo seguem funcionando como antes.

## Parte 6: exceção declarada
- [x] 6.1 App **exportado** (Node e Java) continua gravando como antes (mestre e depois cada item); a transação única ainda **não** vale neles (onda 3).
