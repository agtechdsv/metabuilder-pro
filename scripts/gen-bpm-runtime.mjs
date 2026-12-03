// Embute o núcleo do motor de BPM (cli/bpmCore.js, o MESMO que o Agente CLI usa) e o modelo de e-mail em
// src/lib/generator/bpmRuntimeFiles.generated.ts para o gerador copiá-los, sem alterações, para dentro do app Node exportado.
// Rode `npm run gen:bpm` depois de mexer em qualquer arquivo da lista abaixo (o teste bpmRuntimeFiles falha se esquecer).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// caminho no app exportado → arquivo de origem (relativo à raiz do repositório)
export const BPM_RUNTIME_FILES = [
  ['lib/bpm/core.js', 'cli/bpmCore.js'],
  ['lib/bpm/core.d.ts', 'src/lib/bpm/bpmCore.d.ts'],
  // aprovação: modo "gravar como pendente" e trava de edição (o núcleo o carrega por require('./approvalHold'))
  ['lib/bpm/approvalHold.js', 'cli/approvalHold.js'],
  // aprovação: modo "só gravar após aprovar" (retenção; o núcleo o carrega por require('./approvalRetain'))
  ['lib/bpm/approvalRetain.js', 'cli/approvalRetain.js'],
  ['lib/bpm/emailTemplates.js', 'cli/emailTemplates.js'],
  ['lib/bpm/emailTemplates.d.ts', 'src/lib/bpm/emailTemplates.d.ts'],
  // destinatários "usuários e grupos do sistema" (aprovação por perfil e e-mail do sistema no app exportado)
  ['lib/bpm/recipients.js', 'cli/recipients.js'],
  ['lib/bpm/recipients.d.ts', 'src/lib/bpm/recipients.d.ts'],
  // anexos do e-mail e ação Download (xlsx, csv, pdf, json, ofx): só vai no app quando algum fluxo anexa arquivo ou tem Download (a planilha é escrita por xlsxWriter.js, sem biblioteca; o PDF precisa do jspdf)
  ['lib/bpm/attachments.js', 'cli/attachments.js', t => t.replace("require('./bpmCore')", "require('./core')")],
  ['lib/bpm/attachments.d.ts', 'src/lib/bpm/attachments.d.ts'],
  // planilha xlsx escrita direto em OOXML (sem a biblioteca xlsx, que tem alertas de segurança sem correção); o attachments.js a carrega por require('./xlsxWriter')
  ['lib/bpm/xlsxWriter.js', 'cli/xlsxWriter.js'],
]

// motor em Java (app Java exportado): caminho dentro do pacote bpm → arquivo de origem. O pacote vem como __GROUP__ e o gerador o troca pelo groupId.
// (BpmConformanceRunner.java NÃO entra: é só o teste de conformidade, que roda as fixtures no JDK.)
export const BPM_JAVA_FILES = [
  ['BpmPorts.java', 'src/lib/bpm/java/BpmPorts.java'],
  ['BpmEngine.java', 'src/lib/bpm/java/BpmEngine.java'],
  ['BpmApprovalHold.java', 'src/lib/bpm/java/BpmApprovalHold.java'],
  ['BpmApprovalRetain.java', 'src/lib/bpm/java/BpmApprovalRetain.java'],
  // ligação ao Spring (precisa de Spring, Jackson e JavaMail; tem marcadores __X__ que o gerador preenche)
  ['BpmEmailTemplates.java', 'src/lib/bpm/java/BpmEmailTemplates.java'],
  ['BpmAttachments.java', 'src/lib/bpm/java/BpmAttachments.java'],
  ['BpmXlsx.java', 'src/lib/bpm/java/BpmXlsx.java'],
  ['BpmPdf.java', 'src/lib/bpm/java/BpmPdf.java'],
  ['BpmService.java', 'src/lib/bpm/java/BpmService.java'],
  ['BpmController.java', 'src/lib/bpm/java/BpmController.java'],
  // aprovações (só vão no app quando há bloco de aprovação e JWT): destinatários e REST das tarefas
  ['BpmRecipients.java', 'src/lib/bpm/java/BpmRecipients.java'],
  ['BpmApprovalController.java', 'src/lib/bpm/java/BpmApprovalController.java'],
]

const read = rel => readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n')

export function renderJava() {
  const entries = BPM_JAVA_FILES.map(([dest, src]) => `  ${JSON.stringify(dest)}: ${JSON.stringify(read(src))},`)
  return `// ARQUIVO GERADO por scripts/gen-bpm-runtime.mjs — não edite. Rode \`npm run gen:bpm\`.
// Motor de BPM em Java (pacote bpm do backend Spring), porte de cli/bpmCore.js. \`__GROUP__\` vira o groupId do projeto exportado.

export const BPM_JAVA_FILES: Record<string, string> = {
${entries.join('\n')}
}
`
}

export function render() {
  const entries = BPM_RUNTIME_FILES.map(([dest, src, transform]) => `  ${JSON.stringify(dest)}: ${JSON.stringify(transform ? transform(read(src)) : read(src))},`)
  return `// ARQUIVO GERADO por scripts/gen-bpm-runtime.mjs — não edite. Rode \`npm run gen:bpm\`.
// Núcleo do motor de BPM (lib/bpm/*) copiado para o app Node exportado.

export const BPM_RUNTIME_FILES: Record<string, string> = {
${entries.join('\n')}
}
`
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // só grava se o conteúdo mudou (regravar o mesmo texto mexe na data do arquivo e o Git reavalia, com aviso de CRLF)
  const out = join(root, 'src', 'lib', 'generator', 'bpmRuntimeFiles.generated.ts')
  const next = render()
  const changed = !existsSync(out) || readFileSync(out, 'utf8') !== next
  if (changed) writeFileSync(out, next)
  console.log(`bpmRuntimeFiles.generated.ts: ${BPM_RUNTIME_FILES.length} arquivos (${changed ? 'atualizado' : 'já estava em dia'})`)
  const outJava = join(root, 'src', 'lib', 'generator', 'bpmJavaFiles.generated.ts')
  const nextJava = renderJava()
  const changedJava = !existsSync(outJava) || readFileSync(outJava, 'utf8') !== nextJava
  if (changedJava) writeFileSync(outJava, nextJava)
  console.log(`bpmJavaFiles.generated.ts: ${BPM_JAVA_FILES.length} arquivos (${changedJava ? 'atualizado' : 'já estava em dia'})`)
}
