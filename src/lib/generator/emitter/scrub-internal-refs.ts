/**
 * Comentários do código exportado sem caminhos internos da plataforma (cli/..., src/lib/..., scripts/...) e sem "porte de ...": quem lê o app
 * do cliente não tem esses arquivos. Mexe só em linhas de comentário (//, /*, * e {/* ... *\/}); o código nunca é alterado.
 */
const COMMENT = /^\s*(\/\/|\/\*|\*|\{\/\*)/
const TEXT_FILE = /\.(ts|tsx|js|mjs|cjs|java|d\.ts)$/

export function scrubCommentLine(line: string): string {
  if (!COMMENT.test(line)) return line
  let out = line
    // cabeçalho do núcleo de automações
    .replace(/o Agente CLI \(cli\/bpmEngine\.js, que liga as portas à plataforma: Supabase, API de e-mail e de execuções\)/g, 'a plataforma MetaBuilder (onde os fluxos são desenhados e testados)')
    .replace(/ copiado pelo gerador; ver scripts\/gen-bpm-runtime\.mjs\)/g, ')')
    .replace(/Tipos em src\/lib\/bpm\/bpmCore\.d\.ts\. Fixtures de conformidade \(fluxo \+ dado -> o que deve acontecer\) em src\/lib\/bpm\/conformance\/\*\.json: o porte para Java/g, 'Tipos em core.d.ts. O motor do app Java tem o mesmo comportamento: os dois')
    .replace(/sandbox da plataforma/g, 'editor de telas da plataforma')
    // "Porte de X de cli/arquivo.js" / "porte de cli/arquivo.js" / "Igual a X de cli/arquivo.js"
    .replace(/\b[Pp]orte (de \w+ )?de cli\/[\w.]+/g, 'Mesma regra do motor do app Node')
    .replace(/\bIgual a (\w+) de cli\/[\w.]+/g, 'Mesma regra do motor do app Node ($1)')
    // referências entre parênteses: (cli/x.js), (src/lib/...), (ver scripts/...)
    .replace(/\s*\((?:ver )?(?:cli|src\/lib|scripts)\/[^)]*\)/g, '')
    // o que sobrar: o nome do arquivo interno vira uma descrição
    .replace(/\bcli\/bpmCore\.js\b/g, 'o núcleo de automações')
    .replace(/\bcli\/sqlPolicy\.js\b/g, 'as regras de acesso por linha')
    .replace(/\bcli\/[\w.]+\.js\b/g, 'o motor de automações')
    .replace(/\bsrc\/lib\/[\w./*-]+/g, 'a plataforma')
  return out
}

export function scrubInternalRefs(files: Map<string, string>): void {
  for (const [path, content] of files) {
    if (!TEXT_FILE.test(path) || typeof content !== 'string') continue
    if (!/cli\/|src\/lib\/|scripts\/gen-|sandbox da plataforma/.test(content)) continue
    const next = content.split('\n').map(scrubCommentLine).join('\n')
    if (next !== content) files.set(path, next)
  }
}
