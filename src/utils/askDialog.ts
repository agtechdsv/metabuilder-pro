/**
 * Pergunta sim/não com o modal do próprio app (AskDialogHost, montado no Providers). Mesma assinatura do `ask` do plugin de diálogo do Tauri,
 * então serve de troca direta. Sem o modal montado (ex.: testes), cai no diálogo nativo do desktop e, por último, no confirm() do navegador.
 */
export interface AskOptions {
  title?: string
  kind?: 'info' | 'warning' | 'error'
  okLabel?: string
  cancelLabel?: string
  /** só um botão (aviso que bloqueia uma ação): sem "Cancelar" */
  hideCancel?: boolean
}

/** Uma opção da pergunta com mais de duas saídas (ex.: Salvar e fechar / Fechar e descartar / Cancelar). */
export interface AskChoice {
  id: string
  label: string
  /** primary = o caminho recomendado (azul); danger = destrutivo (vermelho); neutral = sair sem fazer nada (padrão) */
  tone?: 'primary' | 'danger' | 'neutral'
}

export interface AskRequest {
  message: string
  options: AskOptions
  resolve: (ok: boolean) => void
  /** pergunta com várias saídas: o modal mostra estes botões no lugar de OK/Cancelar e responde por `resolveChoice` (null = fechou/Esc) */
  choices?: AskChoice[]
  resolveChoice?: (id: string | null) => void
}

let host: ((req: AskRequest) => void) | null = null

/** O AskDialogHost se registra aqui ao montar; devolve a função que o desregistra. */
export function registerAskHost(fn: (req: AskRequest) => void): () => void {
  host = fn
  return () => { if (host === fn) host = null }
}

/**
 * Pergunta com mais de duas saídas. Devolve o `id` da escolhida, ou null se o dev fechou (Esc / clique fora / "Cancelar" sem id).
 * Sem o modal montado (testes) cai no confirm(): OK = a opção "primary" (ou a primeira), Cancelar = null.
 */
export async function askChoice(message: string, options: Pick<AskOptions, 'title' | 'kind'> & { choices: AskChoice[] }): Promise<string | null> {
  const { choices, ...rest } = options
  if (host) {
    const show = host
    return new Promise<string | null>(resolveChoice => show({ message, options: rest, choices, resolveChoice, resolve: () => {} }))
  }
  const ok = typeof confirm === 'function' ? confirm(message) : false
  return ok ? (choices.find(c => c.tone === 'primary') ?? choices[0])?.id ?? null : null
}

export async function askDialog(message: string, options: AskOptions = {}): Promise<boolean> {
  if (host) {
    const show = host
    return new Promise<boolean>(resolve => show({ message, options, resolve }))
  }
  try {
    const { ask } = await import('@tauri-apps/plugin-dialog')
    return await ask(message, options)
  } catch {
    return typeof confirm === 'function' ? confirm(message) : false
  }
}
