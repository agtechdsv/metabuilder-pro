/**
 * Sessão de um projeto na IDE Local: o que precisa sobreviver quando o dev troca de projeto sem fechar a IDE (abas abertas, aba ativa, pastas
 * expandidas e o texto ALTERADO e ainda não salvo). O resto (texto dos arquivos que só foram abertos, árvore, Git) é relido do disco ao voltar.
 * Funções puras (sem React nem Tauri), para as regras ficarem testáveis.
 */

export interface DirtyFile { content: string; original: string }

export interface IdeSession {
  openFiles: string[]
  activeFile: string | null
  expanded: string[]
  /** só os arquivos alterados e não salvos */
  dirty: Record<string, DirtyFile>
  /** o projeto tinha um merge pendente ao sair (a aba em segundo plano mostra o selo; o merge em si fica na branch da pasta) */
  mergePending?: boolean
}

/** Limite de texto guardado em memória nas sessões em segundo plano (caracteres, ~ bytes): acima disso a IDE avisa. */
export const SESSION_SOFT_LIMIT_CHARS = 20 * 1024 * 1024

/** Chave da sessão/aba de projeto: projeto ou workspace + pasta (a mesma pasta de outro projeto não existe; duas pastas do mesmo projeto são duas abas). */
export const sessionKey = (t: { type: string; id: string; slug: string; folderKey?: string }): string => `${t.type}:${t.id}:${t.folderKey || t.slug}`

export interface CaptureInput {
  openFiles: string[]
  activeFile: string | null
  expanded: string[]
  fileContents: Record<string, string>
  originalFileContents: Record<string, string>
  mergePending?: boolean
}

/** Guarda a sessão: das abas abertas, só o texto das que estão alteradas. */
export function captureSession(i: CaptureInput): IdeSession {
  const dirty: Record<string, DirtyFile> = {}
  for (const path of i.openFiles) {
    const content = i.fileContents[path]
    const original = i.originalFileContents[path]
    if (content !== undefined && content !== original) dirty[path] = { content, original: original ?? '' }
  }
  return { openFiles: [...i.openFiles], activeFile: i.activeFile, expanded: [...i.expanded], dirty, ...(i.mergePending ? { mergePending: true } : {}) }
}

export const dirtyCount = (s: Pick<IdeSession, 'dirty'> | null | undefined): number => (s ? Object.keys(s.dirty).length : 0)

/** Quanto texto a sessão guarda (conteúdo + original dos alterados). */
export const sessionChars = (s: IdeSession): number => Object.values(s.dirty).reduce((n, f) => n + f.content.length + f.original.length, 0)

export interface MergedSession {
  openFiles: string[]
  activeFile: string | null
  contents: Record<string, string>
  originals: Record<string, string>
  /** arquivos alterados cujo texto no disco mudou enquanto o projeto estava em segundo plano */
  conflicts: string[]
  /** abas cujo arquivo não existe mais e não tinha alteração: ficam de fora */
  missing: string[]
}

/**
 * Junta a sessão guardada com o que o disco tem agora (`disk[caminho]` = texto, ou null se o arquivo sumiu):
 *  - aba sem alteração: vale o texto do disco (sempre atualizado);
 *  - aba alterada e o disco igual ao original de antes: mantém a alteração;
 *  - aba alterada e o disco mudou: CONFLITO (a escolha é de quem chama: applyConflictChoice);
 *  - arquivo que sumiu: sai das abas, a não ser que tenha alteração (o texto do dev não se perde).
 */
export function mergeSessionWithDisk(session: IdeSession, disk: Record<string, string | null>): MergedSession {
  const openFiles: string[] = []
  const contents: Record<string, string> = {}
  const originals: Record<string, string> = {}
  const conflicts: string[] = []
  const missing: string[] = []
  for (const path of session.openFiles) {
    const onDisk = disk[path] ?? null
    const mine = session.dirty[path]
    if (!mine) {
      if (onDisk === null) { missing.push(path); continue }
      openFiles.push(path); contents[path] = onDisk; originals[path] = onDisk
      continue
    }
    openFiles.push(path)
    if (onDisk === null) { contents[path] = mine.content; originals[path] = '' ; continue }
    // o disco já tem exatamente o texto do dev (ele salvou e a cópia ficou para trás): não há mais alteração nem conflito
    if (onDisk === mine.content) { contents[path] = onDisk; originals[path] = onDisk; continue }
    if (onDisk === mine.original) { contents[path] = mine.content; originals[path] = onDisk; continue }
    // o disco mudou: por padrão mostra o disco; applyConflictChoice(true) devolve o texto do dev
    conflicts.push(path)
    contents[path] = onDisk; originals[path] = onDisk
  }
  const activeFile = session.activeFile && openFiles.includes(session.activeFile) ? session.activeFile : (openFiles[openFiles.length - 1] ?? null)
  return { openFiles, activeFile, contents, originals, conflicts, missing }
}

export interface SessionSavePlan {
  /** caminho -> texto a gravar no disco */
  toWrite: Record<string, string>
  /** o disco mudou depois da alteração do dev: NÃO grava (sobrescreveria o que veio de fora) */
  conflicts: string[]
  /** o disco já tem o texto do dev */
  alreadySaved: string[]
}

/**
 * "Salvar e fechar" de um projeto em segundo plano: o que pode ser gravado sem pisar em nada. `disk[caminho]` = texto atual, ou null se o arquivo sumiu
 * (aí grava de novo). Arquivo cujo disco mudou desde o original guardado fica de fora, e quem chama NÃO fecha o projeto (o dev resolve antes).
 */
export function planSessionSave(session: Pick<IdeSession, 'dirty'>, disk: Record<string, string | null>): SessionSavePlan {
  const toWrite: Record<string, string> = {}
  const conflicts: string[] = []
  const alreadySaved: string[] = []
  for (const [path, mine] of Object.entries(session.dirty)) {
    const onDisk = disk[path] ?? null
    if (onDisk === null || onDisk === mine.original) toWrite[path] = mine.content
    else if (onDisk === mine.content) alreadySaved.push(path)
    else conflicts.push(path)
  }
  return { toWrite, conflicts, alreadySaved }
}

/** Resolve os conflitos: manter as alterações do dev (continuam "não salvas", comparadas com o disco de agora) ou ficar com a versão do disco. */
export function applyConflictChoice(merged: MergedSession, session: IdeSession, keepMine: boolean): MergedSession {
  if (!keepMine || merged.conflicts.length === 0) return merged
  const contents = { ...merged.contents }
  for (const path of merged.conflicts) contents[path] = session.dirty[path].content
  return { ...merged, contents }
}
