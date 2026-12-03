# Ação Download nos apps exportados (Node e Java)

Decisão de 03/12/2026. Substitui o rascunho anterior (que previa uma tabela no banco do cliente: **não há tabela**).

## O que é

A ação **Download** das automações gera o arquivo do resultado de uma consulta (xlsx, csv, pdf, json ou ofx) e o entrega na **Central de Downloads** dos usuários e grupos escolhidos no bloco. No Agente CLI isso já existia; agora vale também nos apps **Node** e **Java Spring** exportados.

## Onde o arquivo fica (importante)

**Não fica no banco do cliente.** Fica no **disco do app**, na pasta `EXPORT_DIR` (padrão `~/Downloads/MetaBuilderExports`; no `docker-compose` de produção é o volume `exports`, em `/data/exports`). É a mesma Central que o app exportado já tinha para as exportações das telas:

- um arquivo `<tela>-<data>-<hex>.<ext>` e, ao lado, `<arquivo>.meta.json` com `id`, `fileName`, `fileType`, `recordCount`, `fileSize`, `screen`, `screenTitle`, `owner`, `createdAt`;
- `owner` = **e-mail do usuário** (a chave do login do app). A Central (`/downloads`, `app/api/downloads/[id]`) lista só os arquivos do dono e apaga os vencidos (`EXPORT_RETENTION_HOURS`).

## Regras

- **Só liga com login** (tabela de usuários): sem login não há dono; o fluxo para nesse passo, com aviso na execução. Os destinatários seguem a mesma regra do e-mail "usuários e grupos do sistema".
- Uma cópia do arquivo por destinatário; limite de 20 MB por arquivo e de 200 destinatários por entrega.
- Nome do arquivo limpo (sem acento, caminho ou caracteres estranhos).
- O item **Downloads** só aparece no menu do app quando o projeto tem uma ação Download e login.

## Como foi feito

- **Motor (`cli/bpmCore.js` e `BpmEngine.java`)**: a porta `downloads` ganhou `requireUuid: false` (o app exportado entrega a qualquer id de usuário; a plataforma segue exigindo UUID). Fixtures compartilhadas em `conformance/fixtures.json`.
- **Node**: `lib/bpm/runtime.ts` monta a porta com `buildAttachment` (mesmo gerador dos anexos de e-mail, `lib/bpm/attachments.js`) e `saveExport` do `lib/export-store`. Dependências `xlsx` e `jspdf` só entram quando o projeto precisa. Efeito colateral bom: os **anexos do e-mail** no app Node, que antes eram descartados em silêncio, agora funcionam.
- **Java**: `BpmService.deliverDownload` grava o arquivo e o `.meta.json` em `app.bpm.export-dir` (`EXPORT_DIR`); o gerador de arquivos (`BpmAttachments`, `BpmXlsx`, `BpmPdf`) não usa biblioteca nova.

## Limites conhecidos

- Backend Java e frontend precisam **enxergar a mesma pasta**. No `docker-compose` de produção isso já vem (volume `exports` compartilhado); em outras hospedagens a pasta deve ser compartilhada à mão.
- Nada foi testado contra banco real, SMTP real nem no navegador; ver o roteiro de testes de 03/12/2026.
