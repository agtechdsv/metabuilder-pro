import { AppAST } from '../ast'
import { splitDetailRelationSection } from './split-detail-relation'
import { pruneImportsInFiles } from './prune-imports'
import { scrubInternalRefs } from './scrub-internal-refs'
import { generateJavaFrontend } from './java-spring-frontend'
import { generateSpringBootBackend, generateRootReadme, randomJwtSecret, generateBackendDockerfile } from './java-spring-backend'
import { addJavaDeployPack } from './deploy-pack'
import { assertPolicySupported } from '../layers/access'
import { accessSql } from '../accessAdmin'
import { MAVEN_WRAPPER_FILES } from '../mavenWrapper.generated'
import { javaNeedsAccess } from './java-spring-access'

/**
 * java-spring-project.ts — Orquestrador do modo java-spring (Módulo 4)
 *
 * Gera um ZIP com estrutura dupla:
 *   frontend/  → Next.js chamando REST API (sem acesso direto ao banco)
 *   backend/   → Spring Boot 3.x + Java 21 com Entity/Repository/Service/Controller
 *   README.md  → Documentação master raiz do projeto full-stack
 */
export function generateJavaSpringProject(input: AppAST): Map<string, string> {
  // Oracle: classes e atributos com nomes Java (Clientes, nomeEmpresa), não CLIENTES/NOME_EMPRESA
  const ast = javaFriendlyModelNames(input)
  // acesso por linha configurado no projeto não é aplicado pelo backend Java: recusa em vez de exportar sem a proteção
  assertPolicySupported(ast)

  const files = new Map<string, string>()

  // BLOCO 1 — Frontend Next.js (modo REST client)
  // o segredo JWT é um só: o backend valida e o frontend assina com ele
  const jwtSecret = randomJwtSecret()
  generateJavaFrontend(ast, files, jwtSecret)

  // BLOCO 2 — Backend Spring Boot
  generateSpringBootBackend(ast, files, jwtSecret)

  // Pacote de produção: Dockerfiles, compose com HTTPS, .env.example, rota de saúde e guia DEPLOY.md
  addJavaDeployPack(ast, files, generateBackendDockerfile(ast))

  // Script das tabelas de acesso: é do banco do backend, então fica na raiz (e não dentro do frontend)
  if (ast.accessAdmin) {
    files.delete('frontend/db/access-control.sql')
    files.set('db/access-control.sql', accessSql(ast))
    // o backend roda o mesmo script ao subir (spring.sql.init): cria só o que falta
    files.set('backend/src/main/resources/db/access-control.sql', accessSql(ast))
  }

  // Maven Wrapper: rodar o backend não exige Maven instalado (o wrapper baixa o Maven na primeira execução; é o mesmo que a IDE Local usa)
  for (const [name, content] of Object.entries(MAVEN_WRAPPER_FILES)) files.set(`backend/${name}`, content)

  // Notas no README do backend: como rodar sem Maven instalado e, se houver, como o acesso por linha funciona
  const readme = files.get('backend/README.md')
  if (readme) {
    let extra = [
      '',
      '## ▶️ Rodando sem instalar o Maven',
      '',
      'A pasta já traz o Maven Wrapper: na primeira execução ele baixa o Maven sozinho. Só é preciso o **JDK ' + (ast.javaVersion ?? 21) + '**.',
      '',
      '```bash',
      'sh ./mvnw spring-boot:run        # Linux/macOS',
      '.\\mvnw.cmd spring-boot:run     # Windows',
      '```',
      '',
      'Na IDE do MetaBuilder o JDK 21 portátil fica em `%USERPROFILE%\\.metabuilder\\jdk21` e é usado automaticamente.',
    ]
    if (javaNeedsAccess(ast)) {
      extra = extra.concat([
        '',
        '## 🔐 Acesso por linha, tabelas bloqueadas e auditoria',
        '',
        'As regras configuradas no projeto estão em `src/main/resources/mb-access.json` e valem em toda consulta e gravação (pacote `access`).',
        'O usuário vem no JWT que o frontend assina a cada chamada (e-mail, nome e colunas do cadastro). Sem usuário, ou sem o dado que a regra pede, a tabela fica negada.',
        'Chamadas internas do app (login e telas de gestão de acesso) vão marcadas como sistema e não passam pelas regras do usuário final.',
        'Colunas de auditoria (criado/atualizado em/por) são preenchidas pelo servidor; o que a tela enviar nelas é descartado.',
      ])
    }
    files.set('backend/README.md', readme + extra.join(String.fromCharCode(10)) + String.fromCharCode(10))
  }

  // BLOCO 3 — Root README
  files.set('README.md', generateRootReadme(ast))
  // a aba de itens (DetailRelationSection) em arquivos menores: tipos, regras dos campos e acordeão dos subitens
  splitDetailRelationSection(files, 'frontend/')
  // comentários sem caminhos internos da plataforma (cli/..., src/lib/...)
  scrubInternalRefs(files)
  // imports que o arquivo não usa saem (eram a maior parte dos avisos do ESLint do app)
  pruneImportsInFiles(files)

  return files
}


/**
 * Nomes Java idiomáticos no Oracle: o banco devolve as tabelas em MAIÚSCULAS e o modelo vinha com o mesmo nome (classe CLIENTES,
 * repositório CLIENTESRepository). Aqui o modelo todo em maiúsculas ganha nome PascalCase (Clientes, ItensPedido) em todo o projeto Java
 * (backend e frontend, que nascem do mesmo AST). Tabela, colunas e JSON continuam os do banco: só os nomes do código mudam.
 */
export function javaFriendlyModelNames(ast: AppAST): AppAST {
  const rename = new Map<string, string>()
  const taken = new Set(ast.models.map(m => m.name))
  for (const m of ast.models) {
    if (!m.name || /[a-z]/.test(m.name)) continue
    const base = m.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('')
    if (!base || !/^[A-Za-z]/.test(base)) continue
    let next = base
    for (let i = 2; taken.has(next) && next !== m.name; i++) next = base + i
    if (next === m.name) continue
    taken.add(next)
    rename.set(m.name, next)
  }
  if (rename.size === 0) return ast
  // só as chaves que guardam NOME de modelo (modelName, relatedModelName, targetModel, usersModel, model...); nunca nome de tabela nem id
  const isModelKey = (k: string) => /model/i.test(k) && !/table|id$/i.test(k)
  const walk = (v: any, key = ''): any => {
    if (typeof v === 'string') return isModelKey(key) && rename.has(v) ? rename.get(v) : v
    if (Array.isArray(v)) return v.map(x => walk(x, key))
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      const out: any = {}
      for (const [k, x] of Object.entries(v)) out[k] = walk(x, k)
      return out
    }
    return v
  }
  const next = walk(ast) as AppAST
  next.models = next.models.map(m => (rename.has(m.name) ? { ...m, name: rename.get(m.name)! } : m))
  return next
}
