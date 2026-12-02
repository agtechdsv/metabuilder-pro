/**
 * Cópia de segurança do texto não salvo, em disco (IDE Desktop): <pasta do projeto>/.git/mb-session.json. Nunca lança: a cópia é uma proteção,
 * não uma exigência (sem permissão ou sem o .git ainda, só não há cópia). As regras do conteúdo estão em src/lib/sessionBackup.ts.
 */
import { baseFolderPath } from '@/utils/projectFolders'
import { parseBackup, serializeBackup, type SessionBackup } from '@/lib/sessionBackup'
import type { DirtyFile } from '@/lib/ideSession'

async function paths(folder: string): Promise<{ gitDir: string; file: string }> {
  const { join } = await import('@tauri-apps/api/path')
  const gitDir = await join(await baseFolderPath(), folder, '.git')
  return { gitDir, file: await join(gitDir, 'mb-session.json') }
}

/** Grava a cópia dos arquivos alterados; sem nenhum, apaga a cópia antiga. */
export async function writeSessionBackup(folder: string, dirty: Record<string, DirtyFile>): Promise<void> {
  try {
    const fs = await import('@tauri-apps/plugin-fs')
    const { gitDir, file } = await paths(folder)
    if (!(await fs.exists(gitDir))) return
    const text = serializeBackup(dirty)
    if (text === null) {
      if (await fs.exists(file)) await fs.remove(file)
      return
    }
    await fs.writeTextFile(file, text)
  } catch { /* sem cópia desta vez */ }
}

export async function readSessionBackup(folder: string): Promise<SessionBackup | null> {
  try {
    const fs = await import('@tauri-apps/plugin-fs')
    const { file } = await paths(folder)
    if (!(await fs.exists(file))) return null
    return parseBackup(await fs.readTextFile(file))
  } catch { return null }
}

export async function clearSessionBackup(folder: string): Promise<void> {
  try {
    const fs = await import('@tauri-apps/plugin-fs')
    const { file } = await paths(folder)
    if (await fs.exists(file)) await fs.remove(file)
  } catch { /* já não existe */ }
}
