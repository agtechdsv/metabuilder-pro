/**
 * Pastas do projeto na IDE Local. A base é fixa (<pasta do usuário>\AGTech\MetaBuilderPRO\) e o dev dá o NOME da subpasta: uma por pilha
 * (Node e Java do mesmo projeto), uma cópia de teste, etc. Ficar sempre dentro da pasta do usuário evita permissões extras e limita o que a
 * IDE pode apagar. Cada pasta guarda, dentro do .git (fora do que vai para o repositório), de qual projeto ela é: .git/mb-project.json.
 */

export type Pilha = 'node' | 'java'
export type PilhaDaPasta = Pilha | 'vazia' | 'desconhecida'
export type FolderNameError = 'empty' | 'long' | 'chars' | 'reserved'

export const BASE_REL_DIR = 'AGTech/MetaBuilderPRO'
export const MAX_FOLDER_NAME = 60

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** O nome é válido para uma pasta do projeto? null = sim. */
export function validateFolderName(raw: string): FolderNameError | null {
  const name = raw.trim()
  if (!name) return 'empty'
  if (name.length > MAX_FOLDER_NAME) return 'long'
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.includes('..') || name.endsWith('.')) return 'chars'
  if (RESERVED.test(name)) return 'reserved'
  return null
}

/** A pilha que o NOME da pasta anuncia (vendas-ora-java → java); null se não anuncia nenhuma. */
export function stackOfName(name: string): Pilha | null {
  const m = /-(node|java)(-\d+)?$/i.exec(name.trim())
  return m ? (m[1].toLowerCase() as Pilha) : null
}

export const otherStack = (s: PilhaDaPasta): Pilha | null => (s === 'node' ? 'java' : s === 'java' ? 'node' : null)

/**
 * Nome sugerido para uma pasta nova: <slug>-java ou <slug>-node (a pilha que falta), ou <slug>-2 quando não se sabe.
 * Se o nome já existe (sem diferenciar maiúsculas), acrescenta -2, -3...
 */
export function suggestFolderName(slug: string, stack: Pilha | null, taken: string[]): string {
  const base = stack ? `${slug}-${stack}` : `${slug}-2`
  const used = new Set(taken.map(t => t.toLowerCase()))
  if (!used.has(base.toLowerCase())) return base
  for (let n = 2; n < 100; n++) { const c = `${base}-${n}`; if (!used.has(c.toLowerCase())) return c }
  return `${base}-${Date.now() % 10000}`
}

/** Que pilha uma pasta tem, pelos nomes do que há na raiz dela (em minúsculas). */
export function stackOfEntries(names: string[]): PilhaDaPasta {
  const n = new Set(names.map(x => x.toLowerCase()))
  if (n.has('backend') && (n.has('frontend') || n.has('pom.xml'))) return 'java'
  if (n.has('package.json')) return 'node'
  const trabalho = ['.git', '.gitignore', '.metabuilder', '.metabuilder-generated.json', '.trash']
  if ([...n].every(x => trabalho.includes(x))) return 'vazia'
  return 'desconhecida'
}

export interface ProjectMarker { projectId: string; slug: string }

/** De quem é uma pasta que já existe: deste projeto, de outro, ou não existe (livre). */
export type Dono = 'this' | 'other' | 'free'

export function ownerOfFolder(existe: boolean, marker: ProjectMarker | null, folderName: string, projectId: string, slug: string): Dono {
  if (!existe) return 'free'
  if (marker) return marker.projectId === projectId ? 'this' : 'other'
  // pasta antiga, sem marcador: só a que tem o nome do slug (a padrão de sempre) é deste projeto
  return folderName.toLowerCase() === slug.toLowerCase() ? 'this' : 'other'
}

// ───────────────────────────────────────────────────────────────────────────
// Escolha do dev (por login e projeto) e acesso às pastas (IDE Desktop)
// ───────────────────────────────────────────────────────────────────────────

const lsGet = (k: string) => { try { return localStorage.getItem(k) || '' } catch { return '' } }
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* sem armazenamento */ } }
const pickKey = (devId: string, projectId: string) => `mb_ide_folder_pick_${devId}_${projectId}`

/** A pasta que este login escolheu para o projeto ('' = nenhuma ainda). */
export const getPickedFolder = (devId: string, projectId: string): string => {
  const v = lsGet(pickKey(devId, projectId))
  return v && validateFolderName(v) === null ? v : ''
}
export const setPickedFolder = (devId: string, projectId: string, name: string) => lsSet(pickKey(devId, projectId), name)

export async function baseFolderPath(): Promise<string> {
  const { homeDir, join } = await import('@tauri-apps/api/path')
  return join(await homeDir(), 'AGTech', 'MetaBuilderPRO')
}

async function lerMarcador(dir: string): Promise<ProjectMarker | null> {
  try {
    const fs = await import('@tauri-apps/plugin-fs')
    const { join } = await import('@tauri-apps/api/path')
    const j = JSON.parse(await fs.readTextFile(await join(dir, '.git', 'mb-project.json')))
    return j && typeof j.projectId === 'string' ? { projectId: j.projectId, slug: String(j.slug || '') } : null
  } catch { return null }
}

/** Registra de qual projeto a pasta é (só se ainda não houver marcador). */
export async function writeProjectMarker(folderName: string, projectId: string, slug: string): Promise<void> {
  try {
    const fs = await import('@tauri-apps/plugin-fs')
    const { join } = await import('@tauri-apps/api/path')
    const dir = await join(await baseFolderPath(), folderName)
    if (await lerMarcador(dir)) return
    await fs.writeTextFile(await join(dir, '.git', 'mb-project.json'), JSON.stringify({ projectId, slug, createdAt: new Date().toISOString() }))
  } catch { /* sem o .git ainda ou sem permissão: o marcador é uma proteção, não uma exigência */ }
}

/** A pasta existe no disco? null = não deu para saber (fora do desktop ou sem permissão): quem chama não decide nada com base nisso. */
export async function folderExists(folderName: string): Promise<boolean | null> {
  try {
    const { exists } = await import('@tauri-apps/plugin-fs')
    const { join } = await import('@tauri-apps/api/path')
    return await exists(await join(await baseFolderPath(), folderName))
  } catch { return null }
}

/** Cria a pasta (vazia) se ainda não existe: a escolha de uma pasta nova precisa existir no disco para não ser tomada por apagada. */
export async function ensureFolder(folderName: string): Promise<void> {
  try {
    const fs = await import('@tauri-apps/plugin-fs')
    await fs.mkdir(`${BASE_REL_DIR}/${folderName}`, { baseDir: fs.BaseDirectory.Home, recursive: true })
  } catch { /* a IDE cria a pasta ao abrir, como sempre */ }
}

export async function detectFolderStack(folderName: string): Promise<PilhaDaPasta> {
  try {
    const { readDir, exists } = await import('@tauri-apps/plugin-fs')
    const { join } = await import('@tauri-apps/api/path')
    const dir = await join(await baseFolderPath(), folderName)
    if (!(await exists(dir))) return 'vazia'
    return stackOfEntries((await readDir(dir)).map(e => e.name))
  } catch { return 'desconhecida' }
}

export interface ProjectFolderInfo { name: string; stack: PilhaDaPasta }

/** Todas as pastas deste projeto (pelo marcador; a pasta antiga com o nome do slug também conta). */
export async function listProjectFolders(projectId: string, slug: string): Promise<ProjectFolderInfo[]> {
  try {
    const { readDir } = await import('@tauri-apps/plugin-fs')
    const { join } = await import('@tauri-apps/api/path')
    const base = await baseFolderPath()
    const out: ProjectFolderInfo[] = []
    for (const e of await readDir(base)) {
      if (!e.isDirectory) continue
      const dir = await join(base, e.name)
      const dono = ownerOfFolder(true, await lerMarcador(dir), e.name, projectId, slug)
      if (dono === 'this') out.push({ name: e.name, stack: stackOfEntries((await readDir(dir)).map(x => x.name)) })
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  } catch { return [] }
}

/**
 * Apaga a pasta inteira (arquivos, histórico Git e a própria pasta). Só apaga uma pasta deste projeto (marcador ou nome do slug),
 * com nome válido e dentro da base fixa; qualquer outra coisa é recusada. Devolve null se apagou ou o motivo da recusa.
 */
export async function deleteProjectFolder(folderName: string, projectId: string, slug: string): Promise<'invalid' | 'not_mine' | 'failed' | null> {
  if (validateFolderName(folderName) !== null || folderName !== folderName.trim()) return 'invalid'
  if ((await folderOwner(folderName, projectId, slug)) !== 'this') return 'not_mine'
  try {
    const fs = await import('@tauri-apps/plugin-fs')
    await fs.remove(`${BASE_REL_DIR}/${folderName}`, { baseDir: fs.BaseDirectory.Home, recursive: true })
    return null
  } catch { return 'failed' }
}

/**
 * Renomeia uma pasta deste projeto (a que a IDE criou ao abrir, vazia) para o nome da pilha. Só renomeia se a de origem é deste projeto,
 * o destino tem nome válido e ainda não existe. Devolve true se renomeou; false deixa tudo como estava (quem chama segue o fluxo normal).
 */
export async function renameProjectFolder(from: string, to: string, projectId: string, slug: string): Promise<boolean> {
  if (validateFolderName(to) !== null || to !== to.trim() || from.toLowerCase() === to.toLowerCase()) return false
  if ((await folderOwner(from, projectId, slug)) !== 'this') return false
  if ((await folderOwner(to, projectId, slug)) !== 'free') return false
  try {
    const fs = await import('@tauri-apps/plugin-fs')
    await fs.rename(`${BASE_REL_DIR}/${from}`, `${BASE_REL_DIR}/${to}`, { oldPathBaseDir: fs.BaseDirectory.Home, newPathBaseDir: fs.BaseDirectory.Home })
    return true
  } catch { return false }
}

/**
 * Quais projetos e workspaces já têm pasta COM CÓDIGO neste computador (uma leitura só da pasta base). Pasta que só tem os arquivos de trabalho da IDE
 * (.git, .gitignore, .metabuilder) não conta: a IDE a cria ao abrir, antes de sincronizar. `ids` vem do marcador da pasta; `slugs` cobre a pasta antiga,
 * sem marcador, que tem o nome do slug.
 */
export async function scanSyncedFolders(): Promise<{ ids: Set<string>; slugs: Set<string> }> {
  const ids = new Set<string>()
  const slugs = new Set<string>()
  try {
    const { readDir } = await import('@tauri-apps/plugin-fs')
    const { join } = await import('@tauri-apps/api/path')
    const base = await baseFolderPath()
    for (const e of await readDir(base)) {
      if (!e.isDirectory) continue
      const dir = await join(base, e.name)
      try {
        const stack = stackOfEntries((await readDir(dir)).map(x => x.name))
        if (stack === 'vazia') continue
        const marker = await lerMarcador(dir)
        if (marker) ids.add(marker.projectId)
        else slugs.add(e.name.toLowerCase())
      } catch { /* pasta ilegível: não conta */ }
    }
  } catch { /* fora do desktop ou sem pasta base: nada sincronizado */ }
  return { ids, slugs }
}

/** De quem é a pasta com esse nome (livre se não existe). */
export async function folderOwner(folderName: string, projectId: string, slug: string): Promise<Dono> {
  try {
    const { exists } = await import('@tauri-apps/plugin-fs')
    const { join } = await import('@tauri-apps/api/path')
    const dir = await join(await baseFolderPath(), folderName)
    return ownerOfFolder(await exists(dir), await lerMarcador(dir), folderName, projectId, slug)
  } catch { return 'free' }
}
