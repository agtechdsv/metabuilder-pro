import { defineConfig } from '@playwright/test'
import path from 'node:path'
import fs from 'node:fs'

/**
 * Testes de ponta a ponta SEM banco de dados: provam que o app exportado se defende sozinho (login, sessão assinada, dono dos arquivos,
 * JWT do backend Java). Nada aqui precisa de Postgres/Oracle: o banco dos apps aponta para uma porta que ninguém escuta (127.0.0.1:1).
 *
 *   cd e2e
 *   npm run nodb:gen     # gera e compila o app Node com login (e2e/.apps/node-login) e o jar do backend Java (e2e/.apps/java-nodb)
 *   npm run nodb:test    # roda os dois projetos abaixo
 *
 * Projetos:
 *   node-login   app Node com login e Download: sessão assinada (HMAC), páginas protegidas e Central de Downloads por dono
 *   java-jwt     backend Java Spring com JWT: o que a camada de segurança aceita e recusa, sem banco (o jjwt novo valida o token do frontend)
 */
export const NODB = {
  nodePort: 3104,
  javaPort: 8191,
  sessionSecret: 'e2e-sem-banco-segredo-de-sessao-32-caracteres',
  jwtSecret: 'e2e-sem-banco-segredo-jwt-de-teste-32-caracteres',
  exportDir: path.resolve(import.meta.dirname, '.apps', 'exports-node-login'),
}

const only = process.env.NODB_ONLY // "node" ou "java": roda só um dos dois
const javaHome = [process.env.JAVA_HOME, path.join(process.env.USERPROFILE || process.env.HOME || '', '.metabuilder', 'jdk21')]
  .filter(Boolean).find(p => fs.existsSync(path.join(p as string, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')))
const javaBackend = path.resolve(import.meta.dirname, '.apps', 'java-nodb', 'backend')
const javaTarget = path.join(javaBackend, 'target')
const jar = fs.existsSync(javaTarget) ? fs.readdirSync(javaTarget).find(n => n.endsWith('.jar') && !n.endsWith('.original')) : undefined
const javaLog = path.resolve(import.meta.dirname, '.apps', 'backend-nodb.log')

export default defineConfig({
  testDir: './nodb',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report-nodb', open: 'never' }]],
  outputDir: 'test-results-nodb',
  use: { channel: 'chrome', headless: true, trace: 'retain-on-failure', screenshot: 'only-on-failure', locale: 'pt-BR' },
  projects: [
    ...(only === 'java' ? [] : [{ name: 'node-login', testMatch: /login\.spec/, use: { baseURL: `http://localhost:${NODB.nodePort}` } }]),
    ...(only === 'node' || !jar ? [] : [{ name: 'java-jwt', testMatch: /java-jwt\.spec/, use: { baseURL: `http://localhost:${NODB.javaPort}` } }]),
  ],
  webServer: [
    ...(only === 'java' ? [] : [{
      command: `npx next start -p ${NODB.nodePort}`,
      cwd: './.apps/node-login',
      url: `http://localhost:${NODB.nodePort}/login`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { MB_SESSION_SECRET: NODB.sessionSecret, EXPORT_DIR: NODB.exportDir },
    }]),
    ...(only === 'node' || !jar ? [] : [{
      // backend Spring Boot sem banco: o pool não derruba a subida e o Hibernate não consulta o banco para escolher o dialeto
      command: `"${javaHome ? path.join(javaHome as string, 'bin', 'java') : 'java'}" -Dspring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false -Dspring.datasource.hikari.initialization-fail-timeout=-1 -Dspring.datasource.hikari.connection-timeout=1500 -Dspring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect -jar "${path.join(javaTarget, jar!)}" > "${javaLog}" 2>&1`,
      cwd: javaBackend,
      url: `http://localhost:${NODB.javaPort}/api-docs`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { SERVER_PORT: String(NODB.javaPort), JWT_SECRET: NODB.jwtSecret, SWAGGER_ENABLED: 'true' },
    }]),
  ],
})
