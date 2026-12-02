/**
 * Janela de Sincronização da IDE Local: em que aba abrir e quais opções lembrar de cada pasta.
 *  - A aba (Node.js ou Java) vem da PILHA da pasta aberta (vendas-pg-java abre em Java); pasta ainda vazia, pelo sufixo do nome (-java / -node);
 *    sem isso, a última usada nessa pasta; sem nada, Node.js (o padrão de sempre).
 *  - As opções da última sincronização (gestão de acesso, login do app e as opções do Java) ficam guardadas POR PASTA, no computador do dev.
 *    O que o projeto já define (banco, autenticação, nome, slug) não é lembrado: vem sempre do projeto.
 * Funções puras (sem React nem Tauri), para as regras ficarem testáveis.
 */

export type SyncTab = 'nodejs' | 'java'
export type SyncLoginMode = 'project' | 'none' | 'ldap'
export type FolderStack = 'node' | 'java' | 'vazia' | 'desconhecida'

export interface JavaPrefs {
  jdkVersion: '17' | '21'
  groupId: string
  artifactId: string
  port: number
  jwt: boolean
  jwtHash: 'bcrypt' | 'sha256'
  migrations: boolean
  migrationEngine: 'flyway' | 'liquibase'
  testService: boolean
  testController: boolean
  dockerfile: boolean
  dockerCompose: boolean
  envExample: boolean
  swagger: boolean
  readme: boolean
}

export interface SyncPrefs {
  v: 1
  tab: SyncTab
  accessAdmin: boolean
  loginMode: SyncLoginMode
  java: Partial<JavaPrefs>
}

export const syncPrefsKey = (folder: string): string => `mb_ide_sync_prefs_${folder}`

/** A aba em que a janela abre: pilha da pasta > sufixo do nome > última usada > Node.js. */
export function pickInitialTab(stack: FolderStack, nameStack: 'node' | 'java' | null, remembered?: SyncTab | null): SyncTab {
  if (stack === 'java') return 'java'
  if (stack === 'node') return 'nodejs'
  if (nameStack === 'java') return 'java'
  if (nameStack === 'node') return 'nodejs'
  return remembered === 'java' ? 'java' : 'nodejs'
}

const BOOLS: Array<keyof JavaPrefs> = ['jwt', 'migrations', 'testService', 'testController', 'dockerfile', 'dockerCompose', 'envExample', 'swagger', 'readme']

/** Só valores válidos do Java entram (um valor estranho no armazenamento nunca vira opção da janela). */
function sanitizeJava(raw: any): Partial<JavaPrefs> {
  const out: Partial<JavaPrefs> = {}
  if (!raw || typeof raw !== 'object') return out
  if (raw.jdkVersion === '17' || raw.jdkVersion === '21') out.jdkVersion = raw.jdkVersion
  if (typeof raw.groupId === 'string' && raw.groupId.trim() && raw.groupId.length <= 120) out.groupId = raw.groupId.trim()
  if (typeof raw.artifactId === 'string' && raw.artifactId.trim() && raw.artifactId.length <= 120) out.artifactId = raw.artifactId.trim()
  if (Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535) out.port = raw.port
  if (raw.jwtHash === 'bcrypt' || raw.jwtHash === 'sha256') out.jwtHash = raw.jwtHash
  if (raw.migrationEngine === 'flyway' || raw.migrationEngine === 'liquibase') out.migrationEngine = raw.migrationEngine
  for (const k of BOOLS) if (typeof raw[k] === 'boolean') (out as any)[k] = raw[k]
  return out
}

/** Lê o que foi guardado, com tolerância: texto quebrado, versão desconhecida ou campo inválido viram "nada lembrado" (nunca quebram a janela). */
export function parsePrefs(raw: string | null | undefined): SyncPrefs | null {
  if (!raw) return null
  try {
    const j = JSON.parse(raw)
    if (!j || j.v !== 1) return null
    return {
      v: 1,
      tab: j.tab === 'java' ? 'java' : 'nodejs',
      accessAdmin: j.accessAdmin === true,
      loginMode: j.loginMode === 'none' || j.loginMode === 'ldap' ? j.loginMode : 'project',
      java: sanitizeJava(j.java),
    }
  } catch {
    return null
  }
}

export const serializePrefs = (p: Omit<SyncPrefs, 'v'>): string => JSON.stringify({ v: 1, ...p, java: sanitizeJava(p.java) })

/** As opções da janela do Java que valem lembrar (sem banco nem connection string, que vêm do projeto). */
export function pickJavaPrefs(config: Record<string, any>): Partial<JavaPrefs> {
  return sanitizeJava(config)
}

/** Aplica o que foi lembrado sobre os padrões atuais (só chaves que a janela conhece; o resto fica como está). */
export function mergeJavaPrefs<T extends Record<string, any>>(defaults: T, remembered: Partial<JavaPrefs>): T {
  const out: Record<string, any> = { ...defaults }
  for (const [k, v] of Object.entries(remembered)) if (k in defaults && typeof v === typeof (defaults as any)[k]) out[k] = v
  return out as T
}

// ── armazenamento do navegador (localStorage), sempre com try/catch ──
export function readSyncPrefs(folder: string): SyncPrefs | null {
  try { return parsePrefs(typeof localStorage !== 'undefined' ? localStorage.getItem(syncPrefsKey(folder)) : null) } catch { return null }
}

export function saveSyncPrefs(folder: string, prefs: Omit<SyncPrefs, 'v'>): void {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(syncPrefsKey(folder), serializePrefs(prefs)) } catch { /* sem armazenamento: só não lembra */ }
}
