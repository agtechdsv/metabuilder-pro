/**
 * Operações de Git/Sincronização que podem continuar em segundo plano enquanto o dev troca de projeto na IDE Local.
 * Cada operação é do projeto onde começou (chave = sessionKey); ao terminar, só mexe na tela se esse projeto AINDA for o ativo. Se não for, o
 * resultado fica na pasta do projeto (a IDE relê branch, merge pendente e árvore do disco ao voltar) e o dev é avisado por mensagem e pelo selo da aba.
 * Funções puras (sem React nem Tauri), para as regras ficarem testáveis.
 */

/** Só estas três continuam em segundo plano: são longas (rede, geração, escrita de muitos arquivos) e só mexem na pasta do próprio projeto. */
export type OpKind = 'sync' | 'push' | 'pull'

export type RunningOps = Record<string, OpKind[]>

export const opsOf = (running: RunningOps, key: string): OpKind[] => running[key] || []
export const isOpRunning = (running: RunningOps, key: string, kind: OpKind): boolean => opsOf(running, key).includes(kind)

export function addOp(running: RunningOps, key: string, kind: OpKind): RunningOps {
  if (!key || isOpRunning(running, key, kind)) return running
  return { ...running, [key]: [...opsOf(running, key), kind] }
}

export function removeOp(running: RunningOps, key: string, kind: OpKind): RunningOps {
  if (!isOpRunning(running, key, kind)) return running
  const left = opsOf(running, key).filter(k => k !== kind)
  const { [key]: _gone, ...rest } = running
  return left.length > 0 ? { ...rest, [key]: left } : rest
}

/** Alguma das chaves tem operação em andamento? (fechar o projeto ou a IDE nesse momento interromperia no meio) */
export const anyRunning = (running: RunningOps, keys: string[]): boolean => keys.some(k => opsOf(running, k).length > 0)

/** A tela do projeto da operação ainda é a ativa? Se sim a operação atualiza a tela; senão só avisa. */
export const operationOwnsScreen = (opKey: string, activeKey: string): boolean => !!opKey && opKey === activeKey

export type SyncOutcome = 'no_changes' | 'clean' | 'conflicts'

/** Resultado de uma sincronização: sem diferença entre o sandbox e o local, merge limpo, ou conflitos. */
export function syncOutcome(diffCount: number, mergeOid: unknown): SyncOutcome {
  if (diffCount === 0) return 'no_changes'
  return mergeOid ? 'clean' : 'conflicts'
}

/** Depois da sincronização o projeto fica com merge pendente (sandbox) se houve diferença. */
export const outcomeLeavesMerge = (o: SyncOutcome): boolean => o !== 'no_changes'

/** Mensagem de uma operação que terminou: com o nome do projeto quando ele não está na tela. */
export function withProject(text: string, projectName: string, onScreen: boolean): string {
  return onScreen ? text : `${projectName}: ${text}`
}
