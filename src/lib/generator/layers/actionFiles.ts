/**
 * Um arquivo de ações por tabela no app exportado.
 *
 * O gerador grava as ações de cada tabela sob vários nomes (nome do modelo, nome da tabela, com e sem "_", e o id do modelo, que é um UUID),
 * e cada arquivo leva funções de compatibilidade para várias grafias (getCLIENTESList, getclientesList...). Isso garante que qualquer import
 * das telas encontre a ação, mas deixa o projeto com dezenas de cópias idênticas e nomes sem sentido.
 *
 * Aqui, no fim da geração (quando todas as telas já existem):
 *  1. cópias idênticas viram UM arquivo (o nome mais próximo do da tabela) e todo import é reescrito para ele;
 *  2. as funções de compatibilidade que nenhum arquivo importa são removidas.
 */

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Nome preferido entre os de um grupo de cópias: o nome da tabela; senão o do modelo; nunca o id (UUID); depois o mais curto. */
function preferredName(names: string[], tables: Set<string>, modelNames: Set<string>): string {
  const score = (n: string) => [tables.has(n) ? 0 : 1, modelNames.has(n) ? 0 : 1, UUID_LIKE.test(n) || /^m-/.test(n) ? 1 : 0, n.includes('_') ? 0 : 1, n.length, n]
  return [...names].sort((a, b) => {
    const sa = score(a), sb = score(b)
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sa[i] < sb[i] ? -1 : 1
    return 0
  })[0]
}

/** Troca os especificadores de módulo de ações pelo nome único (import estático, import dinâmico e './x' dentro de app/actions). */
function rewriteSpecifiers(src: string, rename: Map<string, string>, insideActions: boolean): string {
  let out = src.replace(/(from\s+|import\(\s*)(['"])@\/app\/actions\/([^'"]+)\2/g, (m, lead: string, q: string, name: string) => {
    const to = rename.get(name)
    return to ? `${lead}${q}@/app/actions/${to}${q}` : m
  })
  if (insideActions) {
    out = out.replace(/(from\s+|import\(\s*)(['"])\.\/([^'"/]+)\2/g, (m, lead: string, q: string, name: string) => {
      const to = rename.get(name)
      return to ? `${lead}${q}./${to}${q}` : m
    })
  }
  return out
}

/** Nomes importados de cada módulo de ações (por nome do módulo), em todos os arquivos do app. */
function importedNames(files: Map<string, string>, prefix: string): Map<string, Set<string>> {
  const used = new Map<string, Set<string>>()
  const add = (mod: string, names: string) => {
    const set = used.get(mod) ?? new Set<string>()
    for (const part of names.split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim()
      if (name && name !== 'type') set.add(name.replace(/^type\s+/, ''))
    }
    used.set(mod, set)
  }
  for (const [path, src] of files) {
    if (!path.startsWith(prefix)) continue
    const inside = path.startsWith(prefix + 'app/actions/')
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@\/app\/actions\/([^'"]+)['"]/g)) add(m[2], m[1])
    if (inside) for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]\.\/([^'"/]+)['"]/g)) add(m[2], m[1])
    // import dinâmico ou do módulo inteiro: tudo do módulo pode ser usado (nada é removido dele)
    for (const m of src.matchAll(/(?:import\(\s*|import\s+\*\s+as\s+\w+\s+from\s+)['"]@\/app\/actions\/([^'"]+)['"]/g)) add(m[1], '*')
  }
  return used
}

/** Tira as funções de compatibilidade (uma linha cada, no bloco "Compatibility aliases") que ninguém importa. */
function pruneAliases(src: string, used: Set<string> | undefined): string {
  if (used?.has('*')) return src
  const at = src.indexOf('\n// Compatibility aliases\n')
  if (at < 0) return src
  const head = src.slice(0, at)
  const lines = src.slice(at + 1).split('\n')
  const kept = lines.filter((l, i) => {
    if (i === 0) return true
    const m = /^export async function (\w+)\(/.exec(l)
    return !m || (used?.has(m[1]) ?? false)
  })
  if (kept.length <= 1 || kept.slice(1).every(l => !l.trim())) return head + '\n'
  return head + '\n' + kept.join('\n')
}

export function consolidateActionFiles(files: Map<string, string>, prefix = '', models: Array<{ name: string; dbTable: string }> = []): void {
  const tables = new Set(models.map(m => String(m.dbTable || '').split('.').pop()!.toLowerCase().trim()))
  const modelNames = new Set(models.map(m => String(m.name || '').toLowerCase().trim()))
  const dir = prefix + 'app/actions/'
  // 1) grupos de cópias idênticas
  const byContent = new Map<string, string[]>()
  for (const [path, src] of files) {
    if (!path.startsWith(dir) || !path.endsWith('.ts')) continue
    const name = path.slice(dir.length, -3)
    if (name.includes('/')) continue
    const list = byContent.get(src) ?? []
    list.push(name)
    byContent.set(src, list)
  }
  const rename = new Map<string, string>()
  for (const names of byContent.values()) {
    if (names.length < 2) continue
    const keep = preferredName(names, tables, modelNames)
    for (const n of names) if (n !== keep) rename.set(n, keep)
  }
  if (rename.size > 0) {
    for (const n of rename.keys()) files.delete(dir + n + '.ts')
    for (const [path, src] of [...files]) {
      if (!path.startsWith(prefix) || !/\.(ts|tsx|js|mjs)$/.test(path)) continue
      const next = rewriteSpecifiers(src, rename, path.startsWith(dir))
      if (next !== src) files.set(path, next)
    }
  }
  // 2) funções de compatibilidade sem uso
  const used = importedNames(files, prefix)
  for (const [path, src] of [...files]) {
    if (!path.startsWith(dir) || !path.endsWith('.ts')) continue
    const name = path.slice(dir.length, -3)
    const next = pruneAliases(src, used.get(name))
    if (next !== src) files.set(path, next)
  }
}
