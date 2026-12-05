import { writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'

/**
 * Apoio dos testes que importam as ações de servidor GERADAS: escreve, ao lado delas, a camada de acesso a dados gerada
 * (app/actions/access.ts e access-registry.ts), com a sessão trocada por um usuário falso e o sqlPolicy.js (o mesmo do
 * Agente) carregado por um pequeno adaptador. Os módulos `@/lib/...` resolvem para o código-fonte do repositório.
 */
export function writeGeneratedAccess(dir: string, files: Map<string, string>) {
  const access = files.get('app/actions/access.ts')!
    .replace("'@/lib/session-server'", "'./session'")
    .replace("'@/lib/rowPolicy/sqlPolicy'", "'./sqlPolicy'")
  writeFileSync(join(dir, 'access.ts'), access)
  writeFileSync(join(dir, 'access-registry.ts'), files.get('app/actions/access-registry.ts')!)
  writeGeneratedGuard(dir, files)
  const cli = join(__dirname, '..', '..', '..', '..', 'cli', 'sqlPolicy.js').split(sep).join('/')
  writeFileSync(join(dir, 'sqlPolicy.ts'), `import { createRequire } from 'node:module'
const m = createRequire(import.meta.url)(${JSON.stringify(cli)})
export const { applyToSelect, guardCustom, enforceWrite, flagAllowed, PolicyError } = m
`)
}

/** A guarda de sessão e de tabelas gerada, ao lado das ações (com a sessão falsa de ./session). */
export function writeGeneratedGuard(dir: string, files: Map<string, string>) {
  writeFileSync(join(dir, 'table-guard.ts'), files.get('lib/table-guard.ts')!.replace("'@/lib/session-server'", "'./session'"))
}

/** Imports das ações geradas trocados pelos arquivos escritos ao lado delas. */
export const localImports = (src: string) => src
  .replace("'@/lib/session-server'", "'./session'")
  .split("'@/lib/table-guard'").join("'./table-guard'")

/** Guarda de sessão e de tabelas que deixa tudo passar (testes que rodam uma ação isolada, com módulos de mentira). */
export const OPEN_TABLE_GUARD = {
  requireActionUser: async () => {},
  assertTableRead: async () => {},
  assertTableWrite: async () => {},
  stripSecretColumns: (d: any) => d,
  asSystem: (fn: () => Promise<any>) => fn(),
  isSystemContext: () => false,
}
