/**
 * Troca de projeto/workspace dentro da IDE Local (combo do cabeçalho): lista agrupada por workspace e a decisão do que fazer ao trocar.
 * Funções puras (sem React nem Tauri), para as regras ficarem testáveis.
 */

export interface TargetWorkspace { id: string; name: string; slug: string }
export interface TargetProject { id: string; name: string; slug: string; workspace_id?: string | null }

export interface TargetGroup {
  workspace: TargetWorkspace
  projects: TargetProject[]
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' })

/** Workspaces em ordem alfabética, cada um com os seus projetos (também em ordem). Projeto sem workspace conhecido fica de fora (não há como abri-lo). */
export function groupTargets(workspaces: TargetWorkspace[], projects: TargetProject[]): TargetGroup[] {
  return [...(workspaces || [])].sort(byName).map((workspace) => ({
    workspace,
    projects: (projects || []).filter((p) => p.workspace_id === workspace.id).sort(byName),
  }))
}

/** Filtro de texto do combo: mantém o workspace se o nome dele casa (com todos os projetos) ou só os projetos que casam. */
export function filterTargetGroups(groups: TargetGroup[], query: string): TargetGroup[] {
  const q = (query || '').trim().toLowerCase()
  if (!q) return groups
  const has = (s: string) => s.toLowerCase().includes(q)
  const out: TargetGroup[] = []
  for (const g of groups) {
    if (has(g.workspace.name) || has(g.workspace.slug)) { out.push(g); continue }
    const projects = g.projects.filter((p) => has(p.name) || has(p.slug))
    if (projects.length > 0) out.push({ workspace: g.workspace, projects })
  }
  return out
}

/** O alvo já está sincronizado neste computador (a pasta tem código)? Por id (marcador da pasta) ou, em pasta antiga sem marcador, pelo slug. */
export function isTargetSynced(target: { id: string; slug: string }, synced: { ids: Set<string>; slugs: Set<string> } | null): boolean {
  if (!synced) return false
  return synced.ids.has(target.id) || synced.slugs.has(target.slug.toLowerCase())
}

export type SwitchBlockReason = 'busy'
/** Arquivos não salvos NÃO são aviso: ficam guardados na sessão do projeto (src/lib/ideSession.ts). Só o servidor (que será parado) pede confirmação. */
export type SwitchWarning = 'server'

export type SwitchPlan =
  | { kind: 'noop' }
  | { kind: 'block'; reason: SwitchBlockReason }
  | { kind: 'confirm'; warnings: SwitchWarning[] }
  | { kind: 'switch' }

export interface SwitchInput {
  sameTarget: boolean
  /** sincronização, commit, push, pull, confirmação de merge ou descarte em andamento */
  busy: boolean
  serverRunning: boolean
}

/**
 * O que fazer ao escolher outro alvo no combo ou na faixa de abas:
 *  - o mesmo alvo: nada;
 *  - operação em andamento: BLOQUEIA, com mensagem (interromper no meio pode deixar o repositório numa situação ruim);
 *  - servidor rodando: pede confirmação (ele será parado);
 *  - senão: troca direto. Merge pendente NÃO bloqueia: ele fica na branch sync-sandbox da pasta do projeto e volta quando o dev retornar (a aba
 *    do projeto em segundo plano mostra o selo "merge pendente"); o que estava aberto e não salvo fica guardado na sessão do projeto.
 */
export function planSwitch(i: SwitchInput): SwitchPlan {
  if (i.sameTarget) return { kind: 'noop' }
  if (i.busy) return { kind: 'block', reason: 'busy' }
  const warnings: SwitchWarning[] = []
  if (i.serverRunning) warnings.push('server')
  return warnings.length > 0 ? { kind: 'confirm', warnings } : { kind: 'switch' }
}
