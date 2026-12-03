// Gera o app de teste (Node + Postgres) a partir do gerador do MetaBuilder, instala as dependências (só na primeira vez) e compila.
// Uso: npm run gen            (app Node + Postgres em e2e/.apps/pg-node)
//      npm run nodb:gen        (apps dos testes SEM banco: node-login e java-nodb; ver e2e/nodb)
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const name = process.argv[2] || 'pg-node'
// "dead" aponta o banco para uma porta que ninguém escuta: os testes sem banco (e2e/nodb) provam que o app se defende sem ele
const DEAD_DB = 'postgresql://nobody:nobody@127.0.0.1:1/semBanco'
const variants = {
  'pg-node': { opts: {}, appDir: '', env: {} },
  'pg-node-bpm': { opts: {}, appDir: '', env: { E2E_BPM: '1' } },
  // app Node com login e a ação Download (Central de Downloads): sessão assinada e arquivos por dono
  'node-login': { opts: {}, appDir: '', env: { E2E_AUTH: '1', E2E_DL: '1', E2E_PG_URL: DEAD_DB } },
  // backend Java Spring com JWT: só o backend (jar), para provar a camada de segurança sem banco
  'java-nodb': { opts: {}, appDir: 'backend', env: { E2E_JAVA: '1', E2E_PG_URL: DEAD_DB }, java: true },
}
const v = variants[name]
if (!v) { console.error('Variante desconhecida:', name, '— disponíveis:', Object.keys(variants).join(', ')); process.exit(1) }

const genDir = path.join(root, 'e2e', '.apps', name)
const appDir = path.join(genDir, v.appDir)
const run = (cmd, args, cwd, env = {}) => {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: true, env: { ...process.env, ...env } })
  if (r.status !== 0) { console.error(`Falhou: ${cmd} ${args.join(' ')}`); process.exit(r.status || 1) }
}

console.log(`\n▶ Gerando o app "${name}"...`)
run('npx', ['vitest', 'run', 'src/lib/generator/__tests__/e2eGenerate.test.ts'], root, { E2E_GEN_DIR: genDir, E2E_GEN_OPTS: JSON.stringify(v.opts), ...(v.env || {}) })
if (v.java) {
  // compila o backend gerado com o Maven e o JDK 21 desta máquina (as bibliotecas vêm do cache ~/.m2; a primeira vez precisa de internet)
  const home = process.env.USERPROFILE || process.env.HOME || ''
  const wrapper = path.join(home, '.m2', 'wrapper', 'dists')
  let mvn = ''
  if (fs.existsSync(wrapper)) for (const d of fs.readdirSync(wrapper)) {
    const base = path.join(wrapper, d)
    for (const sub of fs.readdirSync(base)) { const bin = path.join(base, sub, 'bin', process.platform === 'win32' ? 'mvn.cmd' : 'mvn'); if (!mvn && fs.existsSync(bin)) mvn = bin }
  }
  if (!mvn) { console.error('Maven não encontrado em ~/.m2/wrapper/dists'); process.exit(1) }
  const jdk = [process.env.JAVA_HOME, path.join(home, '.metabuilder', 'jdk21')].filter(Boolean).find(p => fs.existsSync(path.join(p, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac')))
  if (!jdk) { console.error('JDK não encontrado (defina JAVA_HOME ou use ~/.metabuilder/jdk21)'); process.exit(1) }
  console.log('\n▶ Compilando o backend (mvn package)...')
  run('"' + mvn + '"', ['-q', ...(process.env.MB_MVN_ONLINE ? [] : ['-o']), 'package', '-DskipTests'], appDir, { JAVA_HOME: jdk })
  console.log('\n✔ Backend pronto em ' + path.join(appDir, 'target'))
  process.exit(0)
}
if (!fs.existsSync(path.join(appDir, 'node_modules'))) { console.log('\n▶ Instalando dependências (só na primeira vez)...'); run('npm', ['install', '--no-audit', '--no-fund'], appDir) }
console.log('\n▶ Compilando (next build)...')
run('npx', ['next', 'build'], appDir)
console.log(`\n✔ App pronto em ${appDir}`)
