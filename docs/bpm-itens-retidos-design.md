# Itens retidos com o pedido (nível 2) nos apps Node e Java: desenho

Estado: **IMPLEMENTADO (03/12/2026) nos apps Node e Java, com as sugestões aceitas pelo dono; falta o teste real (roteiro, seção M).** Desvio: o aviso na tela para tarefas antigas (decisão 3) não foi feito; elas aprovam só o mestre, como antes. Complementa a seção H3 de `docs/bpm-plano-evolucao.md`.

## O problema (confirmado no código)

No **Agente** a retenção guarda o documento inteiro (mestre + itens + subitens) na tarefa: a tela manda tudo num `save_document`, o Agente captura e, na aprovação, grava tudo numa transação.

Nos **apps exportados** (Node e Java) o documento é gravado por `saveDocument` (`app/actions/document.ts`; `DocumentService` no Java), **operação por operação**, cada uma pela ação da própria tabela, com os ganchos "Antes de…". Quando o gancho do **mestre** retém:

1. a tarefa nasce só com os **campos do mestre** (a ação da tabela só recebe `data` do mestre);
2. os itens e subitens, que dependem do id do mestre, caem no ramo `HeldRef` (Node) / `skip` (Java) e **não são gravados nem guardados**;
3. na aprovação, só o mestre é gravado: **os itens se perdem**. O usuário vê "Enviado para aprovação" e, depois de aprovado, tem um pedido vazio.

Hoje isso está declarado como limite ("só o registro da tabela do gatilho é retido"), mas é a lacuna mais perigosa do nível 2 nos apps exportados.

Segundo defeito, menor: a trava (cadeado) só protege o **mestre**; os itens de um pedido aguardando aprovação continuam editáveis pelo servidor (a interface esconde os botões, o servidor não barra).

## Desenho proposto

### 1. Reter o conjunto
- No `saveDocument`, quando uma operação **raiz** (sem pai no documento) volta retida, o documento **inteiro** é anexado à tarefa: `ctx.ops` = a lista de operações como chegou (com as referências `__mbref__N`), em vez de descartar os itens.
- Tudo o que já é retido hoje continua igual (a tarefa, o aviso "Enviado para aprovação", o cadeado). A única mudança é guardar as operações **restantes** junto da tarefa, pela mesma porta que o Agente usa (`ctx.ops`, já existente: `approvalRetain.js` aceita `ops`).
- O limite de tamanho já existente (`MAX_BYTES`) vale; passou dele, o pedido falha fechado ("a alteração é grande demais para ficar retida") e **nada é gravado**.

### 2. Aprovar grava o conjunto
- A porta `writer.apply` passa a, quando a tarefa tem `ctx.ops`, rodar **o `saveDocument` inteiro numa transação**, com os ganchos "Antes de…" desligados (`runUnheld`, como hoje para o mestre) e **depois** da transação disparar "Ao criar/editar" de cada registro, como se quem pediu tivesse gravado.
- Falhou: a decisão é desfeita e a tarefa volta a pendente (mecanismo que já existe).
- Java: o `DocumentService` ganha o mesmo caminho (`applyHeldDocument`), chamado pelo gravador registrado em `BpmService.registerHeldWriter`.

### 3. Travar os itens
- Os itens de um mestre com tarefa pendente passam a ser barrados **no servidor**: a ação/rota de cada tabela filha pergunta ao motor "o pai deste item está travado?" (pela relação `fk → pai` que o gerador já conhece) e recusa com a mesma mensagem do cadeado.
- Custo: uma consulta por gravação de item. Só é gerada para tabelas que são filhas de uma tabela com bloco de aprovação "reter"; as demais ficam como estão.

### 4. Tela "Minhas tarefas"
- Já mostra "3 itens em pedido_itens" (`detailCounts`); passa a funcionar também para os apps exportados, porque a proposta passa a levar os itens.

## Decisões que preciso de você

| # | Pergunta | Minha sugestão |
|---|---|---|
| 1 | Se o mestre é retido mas um item é gravado por outro caminho (editar item avulso, fora do documento)? | Barrar (item 3 do desenho): enquanto o pedido espera, nada dele muda |
| 2 | Na aprovação, os "Antes de…" **dos itens** rodam? | **Não**: o aprovador decidiu sobre o conjunto; só os "Ao criar/editar" disparam |
| 3 | O que fazer com tarefas **antigas** (criadas antes desta versão, sem `ctx.ops`)? | Aprovam como hoje (só o mestre) e a tela avisa "esta tarefa não leva os itens" |
| 4 | Retenção de **exclusão** de pedido com itens: a cascata (até 3 níveis) roda na aprovação? | Sim, a mesma transação de exclusão em cascata de hoje |

## Plano de entrega (se aprovado)

1. `layers/components/document-batch.ts` (Node) e `java-spring-document.ts` (Java): guardar `ops` e aplicar o conjunto na aprovação.
2. `layers/bpm.ts` / `java-spring-bpm.ts`: `writer.apply` com conjunto; consulta de trava para tabelas filhas.
3. Conformidade: cenários novos em `approvals.json` (retém com itens, aprova grava tudo, rejeita descarta, falha desfaz) rodando em JS e Java.
4. Testes de geração (Node e Java) e um teste de execução do Java com JUnit sem banco (como o do gravador atual).
5. Roteiro: itens para você testar em PostgreSQL e Oracle nos dois apps.

Risco: **alto**, porque muda o fluxo de aprovação e a gravação transacional dos dois apps. Por isso só entra depois das suas respostas, e cada passo é dado como pronto apenas com os dois motores, os dois bancos e os dois apps.
