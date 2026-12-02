/**
 * Cópia de segurança do texto não salvo de um projeto da IDE Local (arquivo .git/mb-session.json da pasta do projeto: fora do que vai para o
 * repositório e apagado junto com a pasta). Serve para o que a sessão em memória não cobre: o X da barra do Windows, queda da janela, falta de energia.
 * Ao abrir o projeto de novo, a IDE oferece recuperar. Só os arquivos ALTERADOS entram (texto e original). Funções puras, para testar.
 */
import type { DirtyFile, IdeSession } from './ideSession'

export const BACKUP_VERSION = 1
/** arquivo acima disto (caracteres) fica de fora da cópia: a IDE não carrega arquivos gigantes para o disco a cada pausa na digitação */
export const BACKUP_MAX_FILE_CHARS = 2 * 1024 * 1024
/** pausa na digitação antes de gravar a cópia (ms) */
export const BACKUP_DEBOUNCE_MS = 4000

export interface SessionBackup {
  version: number
  savedAt: string
  files: Record<string, DirtyFile>
}

/** Os arquivos alterados que cabem na cópia (e quantos ficaram de fora por serem grandes). */
export function pickBackupFiles(dirty: Record<string, DirtyFile>): { files: Record<string, DirtyFile>; skipped: string[] } {
  const files: Record<string, DirtyFile> = {}
  const skipped: string[] = []
  for (const [path, f] of Object.entries(dirty)) {
    if (f.content.length > BACKUP_MAX_FILE_CHARS || f.original.length > BACKUP_MAX_FILE_CHARS) skipped.push(path)
    else files[path] = f
  }
  return { files, skipped }
}

/** Texto do arquivo de cópia; null = não há o que guardar (e o arquivo antigo deve ser apagado). */
export function serializeBackup(dirty: Record<string, DirtyFile>, now: Date = new Date()): string | null {
  const { files } = pickBackupFiles(dirty)
  if (Object.keys(files).length === 0) return null
  const backup: SessionBackup = { version: BACKUP_VERSION, savedAt: now.toISOString(), files }
  return JSON.stringify(backup)
}

/** Lê o arquivo de cópia com tolerância: texto quebrado, versão desconhecida ou arquivos mal formados viram null (nunca derrubam a abertura do projeto). */
export function parseBackup(raw: string | null | undefined): SessionBackup | null {
  if (!raw) return null
  try {
    const j = JSON.parse(raw)
    if (!j || j.version !== BACKUP_VERSION || typeof j.files !== 'object' || j.files === null) return null
    const files: Record<string, DirtyFile> = {}
    for (const [path, f] of Object.entries<any>(j.files)) {
      if (f && typeof f.content === 'string' && typeof f.original === 'string') files[path] = { content: f.content, original: f.original }
    }
    if (Object.keys(files).length === 0) return null
    return { version: BACKUP_VERSION, savedAt: typeof j.savedAt === 'string' ? j.savedAt : '', files }
  } catch {
    return null
  }
}

/** A cópia como sessão (abre as abas dos arquivos alterados), para passar pelo mesmo caminho de restauração da sessão em segundo plano. */
export function backupToSession(b: SessionBackup): IdeSession {
  const openFiles = Object.keys(b.files)
  return { openFiles, activeFile: openFiles[0] ?? null, expanded: [], dirty: b.files }
}
