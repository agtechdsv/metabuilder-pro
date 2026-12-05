/**
 * Funções auxiliares das telas (máscara, datas, fórmulas) num módulo só: lib/form-helpers.ts.
 *
 * As camadas do gerador colam as mesmas funções em cada tela (formatWithMask em ~50 arquivos, evaluateFormula em ~30). No fim da geração,
 * a versão mais comum de cada função vai para lib/form-helpers.ts e as telas que tinham EXATAMENTE essa versão passam a importá-la.
 * Uma tela com outra versão (ou cuja função chama uma auxiliar que ficou com outra versão) continua com a sua, para não mudar o comportamento.
 */

const HELPERS = [
  'parseAnyNumber', 'evaluateFormula', 'recalculateFormulas',
  'formatWithMask', 'formatDateForInput', 'formatDatetimeForInput', 'formatDateTimeForInput', 'toCamel',
]
const MIN_FILES = 3

type Fn = { name: string; text: string }

/** Funções de nível de arquivo (começam na coluna 0 e fecham com "}" na coluna 0). */
function topLevelHelpers(src: string): Fn[] {
  const out: Fn[] = []
  for (const m of src.matchAll(/(^|\n)(function (\w+)\([^\n]*\{\n[\s\S]*?\n\})(?=\n)/g)) {
    if (HELPERS.includes(m[3])) out.push({ name: m[3], text: m[2] })
  }
  return out
}

const refsOf = (fn: Fn) => HELPERS.filter(h => h !== fn.name && new RegExp('\\b' + h + '\\(').test(fn.text))

export function hoistSharedHelpers(files: Map<string, string>, prefix = ''): void {
  const candidates = [...files].filter(([p, s]) =>
    p.startsWith(prefix) && (p.startsWith(prefix + 'app/') || p.startsWith(prefix + 'components/')) && /\.(tsx?)$/.test(p) && !/^['"]use server['"]/.test(s))

  // versão mais comum de cada função
  const counts = new Map<string, Map<string, number>>()
  const perFile = new Map<string, Fn[]>()
  for (const [p, s] of candidates) {
    const fns = topLevelHelpers(s.replace(/\r\n/g, '\n'))
    if (fns.length === 0) continue
    perFile.set(p, fns)
    for (const fn of fns) {
      const byText = counts.get(fn.name) ?? new Map<string, number>()
      byText.set(fn.text, (byText.get(fn.text) ?? 0) + 1)
      counts.set(fn.name, byText)
    }
  }
  const chosen = new Map<string, string>()
  for (const [name, byText] of counts) {
    const [text, n] = [...byText].sort((a, b) => b[1] - a[1])[0]
    if (n >= MIN_FILES) chosen.set(name, text)
  }
  if (chosen.size === 0) return
  // a função compartilhada só pode chamar auxiliares que também estão no módulo
  let changed = true
  while (changed) {
    changed = false
    for (const [name, text] of chosen) {
      if (refsOf({ name, text }).some(r => !chosen.has(r))) { chosen.delete(name); changed = true }
    }
  }
  if (chosen.size === 0) return

  let used = false
  for (const [p, fns] of perFile) {
    // o que sai desta tela: as funções idênticas à compartilhada, desde que as auxiliares que elas chamam também saiam
    const local = new Map(fns.map(f => [f.name, f]))
    const out = new Set(fns.filter(f => chosen.get(f.name) === f.text).map(f => f.name))
    let again = true
    while (again) {
      again = false
      for (const name of [...out]) {
        // chama uma auxiliar que esta tela mantém com outra versão: fica (e o que dependia dela também)
        if (refsOf(local.get(name)!).some(r => local.has(r) && !out.has(r))) { out.delete(name); again = true }
      }
    }
    if (out.size === 0) continue
    let src = files.get(p)!.replace(/\r\n/g, '\n')
    for (const name of out) src = src.replace(local.get(name)!.text + '\n', '')
    const imp = `import { ${[...out].sort().join(', ')} } from '@/lib/form-helpers'\n`
    const head = src.match(/^((?:\/\/[^\n]*\n)*['"]use client['"];?\n)/)
    src = head ? head[1] + imp + src.slice(head[1].length) : imp + src
    files.set(p, src)
    used = true
  }
  if (!used) return
  const body = [...chosen].map(([, text]) => 'export ' + text).join('\n\n')
  files.set(prefix + 'lib/form-helpers.ts',
    '// ARQUIVO GERADO — funções das telas (máscara, datas e fórmulas) usadas por vários formulários e listas.\n\n' + body + '\n')
}
