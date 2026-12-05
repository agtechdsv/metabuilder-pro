/**
 * Imports que o arquivo gerado não usa (ícones, helpers, ações de outras tabelas que o modelo da tela importa "por garantia") saem do
 * código exportado: eram a maior parte dos avisos de "variável não usada" do ESLint do app. Só imports nomeados e padrão de arquivos
 * .ts/.tsx; o que aparece em qualquer outro lugar do arquivo (código, JSX, tipo ou até texto) é mantido, então a dúvida sempre mantém.
 */
const CODE_FILE = /\.(ts|tsx)$/
// import X from 'm' · import { a, b as c, type T } from 'm' · import X, { a } from 'm' (uma linha; o gerador escreve assim)
const IMPORT_LINE = /^import\s+(type\s+)?(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*(['"][^'"]+['"]);?[ \t]*$/

function used(name: string, rest: string): boolean {
  // precedido de ponto é propriedade (obj.Nome), não uso; o espalhamento (...Nome) é uso
  return new RegExp('(^|[^\\w$.]|\\.\\.\\.)' + name.replace(/\$/g, '\\$') + '(?![\\w$])').test(rest)
}

export function pruneUnusedImports(source: string): string {
  const lines = source.split('\n')
  const importIdx: number[] = []
  for (let i = 0; i < lines.length; i++) if (IMPORT_LINE.test(lines[i].replace(/\r$/, ''))) importIdx.push(i)
  if (importIdx.length === 0) return source
  const importSet = new Set(importIdx)
  const rest = lines.filter((_l, i) => !importSet.has(i)).join('\n')
  let changed = false
  for (const i of importIdx) {
    const raw = lines[i]
    const cr = raw.endsWith('\r') ? '\r' : ''
    const m = raw.replace(/\r$/, '').match(IMPORT_LINE)!
    const [, typeOnly, def, named, from] = m
    const keepDefault = def && used(def, rest) ? def : ''
    const specs = (named ?? '').split(',').map(s => s.trim()).filter(Boolean)
    const keptSpecs = specs.filter(s => {
      const local = s.replace(/^type\s+/, '').split(/\s+as\s+/).pop()!.trim()
      return used(local, rest)
    })
    if (keepDefault === (def ?? '') && keptSpecs.length === specs.length) continue
    changed = true
    if (!keepDefault && keptSpecs.length === 0) { lines[i] = '\u0000'; continue }
    const parts = [keepDefault, keptSpecs.length ? `{ ${keptSpecs.join(', ')} }` : ''].filter(Boolean).join(', ')
    lines[i] = `import ${typeOnly ?? ''}${parts} from ${from}${cr}`
  }
  return changed ? lines.filter(l => l !== '\u0000').join('\n') : source
}

/** Funções de apoio que o gerador cola nas telas (fórmulas, máscara, datas): só ficam onde o arquivo as usa. */
const HELPERS = ['recalculateFormulas', 'formatWithMask', 'evaluateFormula', 'parseAnyNumber', 'formatDateForInput', 'formatDatetimeForInput', 'formatNumber']

/**
 * Tira as funções de apoio (lista HELPERS) declaradas no nível de cima e não usadas no resto do arquivo. A função vai de "function nome(" no
 * começo da linha até a primeira "}" sozinha no começo de uma linha (é como o gerador as escreve). Repete: tirar uma pode deixar outra sem uso.
 */
export function pruneUnusedHelpers(source: string): string {
  let lines = source.split('\n')
  for (let round = 0; round < 5; round++) {
    let removed = false
    for (const name of HELPERS) {
      const start = lines.findIndex(l => l.startsWith(`function ${name}(`))
      if (start < 0) continue
      let end = -1
      for (let i = start + 1; i < lines.length; i++) if (lines[i].replace(/\r$/, '') === '}') { end = i; break }
      if (end < 0) continue
      const rest = [...lines.slice(0, start), ...lines.slice(end + 1)].join('\n')
      if (used(name, rest)) continue
      const after = end + 1 < lines.length && lines[end + 1].replace(/\r$/, '').trim() === '' ? end + 1 : end
      lines = [...lines.slice(0, start), ...lines.slice(after + 1)]
      removed = true
    }
    if (!removed) break
  }
  const out = lines.join('\n')
  return out === source ? source : out
}

export function pruneImportsInFiles(files: Map<string, string>): void {
  for (const [path, content] of files) {
    if (!CODE_FILE.test(path) || typeof content !== 'string' || path.includes('node_modules')) continue
    const next = pruneUnusedImports(pruneUnusedHelpers(content))
    if (next !== content) files.set(path, next)
  }
}
