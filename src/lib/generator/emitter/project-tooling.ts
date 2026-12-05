import type { AppAST } from '../ast'
import { generatedTestFiles } from './generated-tests'

/**
 * Ferramentas de um projeto que um dev sênior espera encontrar: EditorConfig, .gitattributes, Prettier, ESLint, scripts
 * (typecheck, lint, test), testes que rodam sem banco e CI de exemplo.
 *
 * Vale para o app Node (raiz) e para o frontend do app Java (`frontend/`); o CI e os arquivos do repositório ficam na raiz do projeto.
 * O backend Java já tem os testes JUnit gerados (sem banco) e o `mvnw`.
 */

export const EDITORCONFIG = `# EditorConfig: https://editorconfig.org
root = true

[*]
charset = utf-8
end_of_line = lf
insert_final_newline = true
trim_trailing_whitespace = true
indent_style = space
indent_size = 2

[*.java]
indent_size = 4

[*.{cmd,bat}]
end_of_line = crlf

[*.md]
trim_trailing_whitespace = false
`

export const GITATTRIBUTES = `# Fim de linha: o repositório guarda LF; .cmd e .bat ficam como estão (CRLF, que é o que o Windows precisa).
# Sem conversão neles: com "eol=crlf" o Git espera LF no repositório e mostraria o mvnw.cmd como alterado logo depois de exportar.
* text=auto eol=lf
*.cmd -text
*.bat -text
# o wrapper do Maven roda em Linux: precisa de LF (e do bit de execução: git update-index --chmod=+x backend/mvnw)
mvnw text eol=lf
*.sh text eol=lf

*.png binary
*.jpg binary
*.jpeg binary
*.gif binary
*.ico binary
*.pdf binary
*.jar binary
*.xlsx binary
`

const PRETTIERRC = {
  semi: false,
  singleQuote: true,
  printWidth: 140,
  trailingComma: 'all',
}

const PRETTIERIGNORE = `node_modules
.next
out
build
coverage
package-lock.json
`

/** ESLint 9 (flat config) com as regras do Next. O código gerado tem muito `any` e variáveis de apoio: viram AVISO (não erro) até serem limpos. */
const ESLINT_CONFIG = `import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores(['.next/**', 'out/**', 'build/**', 'coverage/**', 'next-env.d.ts', 'lib/bpm/*.js']),
  {
    rules: {
      // o código gerado ainda usa \`any\` em muitos pontos e deixa de usar algumas variáveis: aparecem como aviso, não quebram o lint
      // as telas tratam linhas do banco cujas colunas vêm da configuração do projeto (Record<string, any>): no código gerado a regra
      // só repetiria o mesmo aviso milhares de vezes e esconderia os outros. Em código escrito à mão, ligue-a na sua pasta (ex.: files: ['src/**'])
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      '@typescript-eslint/no-require-imports': 'warn',
      '@typescript-eslint/no-empty-object-type': 'warn',
      '@typescript-eslint/ban-ts-comment': 'warn',
      'react/no-unescaped-entities': 'warn',
      // componentes grandes gerados com forwardRef anônimo (a divisão do DetailRelationSection resolve)
      'react/display-name': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/immutability': 'warn',
      'react-hooks/preserve-manual-memoization': 'warn',
      'react-hooks/static-components': 'warn',
      '@next/next/no-img-element': 'warn',
      'prefer-const': 'warn',
    },
  },
])
`

const VITEST_CONFIG = `import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

// Testes rápidos e SEM banco: o banco, a sessão e o SMTP são trocados por dublês dentro de cada teste.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
})
`

/** .npmrc: sem opções que escondem problema (auditoria desligada...). \`legacy-peer-deps\` fica: React 19 ainda tem pacotes com peer antigo. */
export const NPMRC = `# React 19: alguns pacotes ainda declaram peer dependency de versões antigas do React
legacy-peer-deps=true
`

export interface ToolingOptions {
  /** 'node' = app Next com banco (testes das ações); 'java-frontend' = frontend que chama a API Spring */
  kind: 'node' | 'java-frontend'
}

/** package.json com os scripts e as ferramentas de desenvolvimento. */
export function withToolingPackageJson(pkgText: string): string {
  const pkg = JSON.parse(pkgText || '{}')
  pkg.scripts = {
    ...(pkg.scripts || {}),
    typecheck: 'tsc --noEmit',
    lint: 'eslint .',
    test: 'vitest run',
    format: 'prettier --write .',
  }
  pkg.devDependencies = {
    ...(pkg.devDependencies || {}),
    eslint: '^9',
    'eslint-config-next': '^16.4.0',
    prettier: '^3.3.0',
    // o Vitest pede o Vite como "peer"; com legacy-peer-deps o npm não o instala sozinho
    vite: '^8.4.1',
    vitest: '^5.1.2',
  }
  // ordem estável e legível: scripts na ordem de uso
  const order = ['dev', 'build', 'start', 'typecheck', 'lint', 'test', 'format']
  const scripts: Record<string, string> = {}
  for (const k of order) if (pkg.scripts[k]) scripts[k] = pkg.scripts[k]
  for (const k of Object.keys(pkg.scripts)) if (!(k in scripts)) scripts[k] = pkg.scripts[k]
  pkg.scripts = scripts
  pkg.devDependencies = Object.fromEntries(Object.entries(pkg.devDependencies).sort(([a], [b]) => a.localeCompare(b)))
  return JSON.stringify(pkg, null, 2)
}

/** Arquivos de configuração da pasta do app (raiz do app Node ou frontend/ do app Java). */
export function toolingFiles(): Array<[string, string]> {
  return [
    ['.prettierrc.json', JSON.stringify(PRETTIERRC, null, 2) + '\n'],
    ['.prettierignore', PRETTIERIGNORE],
    ['eslint.config.mjs', ESLINT_CONFIG],
    ['vitest.config.mts', VITEST_CONFIG],
  ]
}

/** CI de exemplo (GitHub Actions): confere tipos, lint, testes e build a cada push e pull request. */
export function ciWorkflow(ast: AppAST, java: boolean): string {
  const install = `if [ -f package-lock.json ]; then npm ci; else npm install; fi`
  const nodeJob = (dir: string) => `
    defaults:
      run:
        working-directory: ${dir}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: ${dir === '.' ? 'package.json' : dir + '/package.json'}
      - name: Instalar dependências
        run: ${install}
      - name: Tipos
        run: npm run typecheck
      - name: Lint
        run: npm run lint
      - name: Testes
        run: npm test
      - name: Build
        run: npm run build
        env:
          MB_SESSION_SECRET: segredo-so-para-o-build-de-teste-0123456789
          NEXT_TELEMETRY_DISABLED: '1'`
  const header = `# CI de exemplo (GitHub Actions) — ${ast.projectName}
# Confere tipos, lint, testes e build a cada push e pull request. Ajuste ao seu ambiente (outro CI: os comandos são os mesmos).
name: CI

on:
  push:
    branches: [main, master]
  pull_request:

jobs:`
  if (!java) return `${header}
  app:
    runs-on: ubuntu-latest${nodeJob('.')}
`
  return `${header}
  backend:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: backend
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: 21
          cache: maven
      # compila e RODA os testes (sem banco: JUnit com dublês); nada de -DskipTests
      - name: Compilar e testar
        run: sh ./mvnw -B verify

  frontend:
    runs-on: ubuntu-latest${nodeJob('frontend')}
`
}

/**
 * Põe as ferramentas do projeto nos arquivos gerados. `prefix` é '' (app Node) ou 'frontend/' (app Java); o que é do repositório inteiro
 * (EditorConfig, .gitattributes, CI) fica sempre na raiz do projeto.
 */
export function applyProjectTooling(ast: AppAST, files: Map<string, string>, prefix = '', kind: 'node' | 'java-frontend' = 'node'): void {
  const pkgPath = prefix + 'package.json'
  if (files.has(pkgPath)) files.set(pkgPath, withToolingPackageJson(files.get(pkgPath)!))
  for (const [p, c] of toolingFiles()) files.set(prefix + p, c)
  files.set(prefix + '.npmrc', NPMRC)
  for (const [p, c] of generatedTestFiles(ast, files, prefix, kind)) files.set(prefix + p, c)
  files.set('.editorconfig', EDITORCONFIG)
  files.set('.gitattributes', GITATTRIBUTES)
  files.set('.github/workflows/ci.yml', ciWorkflow(ast, kind === 'java-frontend'))
}

