/**
 * Quais abas cada item do menu de contexto fecha (abas de projeto da IDE Local; é o mesmo conjunto de opções do menu das abas de arquivo).
 * Pura (sem React), para ficar testável.
 */
export type CloseKind = 'this' | 'all' | 'saved' | 'right' | 'left' | 'others'

/**
 * `order` = chaves das abas na ordem da faixa; `clicked` = a aba em que o dev clicou com o botão direito; `isDirty(chave)` = tem texto não salvo.
 * "Fechar Salvos" = as que NÃO têm alteração (as que têm continuam abertas).
 */
export function keysToClose(kind: CloseKind, order: string[], clicked: string, isDirty: (key: string) => boolean): string[] {
  const idx = order.indexOf(clicked)
  if (idx < 0) return []
  switch (kind) {
    case 'this': return [clicked]
    case 'all': return [...order]
    case 'saved': return order.filter(k => !isDirty(k))
    case 'right': return order.slice(idx + 1)
    case 'left': return order.slice(0, idx)
    case 'others': return order.filter(k => k !== clicked)
  }
}

/**
 * Reordena as abas: `from` vai para antes ou depois de `to`. Devolve a MESMA lista (mesma referência) quando nada muda (mesma aba, aba desconhecida ou
 * já está nessa posição), para quem chama não precisar regravar nem renderizar de novo.
 */
export function reorderKeys(order: string[], from: string, to: string, side: 'before' | 'after'): string[] {
  if (from === to || !order.includes(from) || !order.includes(to)) return order
  const rest = order.filter(k => k !== from)
  const at = rest.indexOf(to) + (side === 'after' ? 1 : 0)
  const next = [...rest.slice(0, at), from, ...rest.slice(at)]
  return next.every((k, i) => k === order[i]) ? order : next
}

/** Mover uma aba um passo (menu de contexto: Mover para a Esquerda/Direita). Nas pontas, não faz nada. */
export function moveStep(order: string[], key: string, dir: -1 | 1): string[] {
  const i = order.indexOf(key)
  const j = i + dir
  if (i < 0 || j < 0 || j >= order.length) return order
  return reorderKeys(order, key, order[j], dir === -1 ? 'before' : 'after')
}

/** Para onde ir quando a aba ativa é fechada: a vizinha mais próxima que continua aberta (primeiro à direita, depois à esquerda). null = não sobra nenhuma. */
export function nextAfterClose(order: string[], active: string, closing: string[]): string | null {
  const idx = order.indexOf(active)
  if (idx < 0) return null
  const stays = (k: string) => !closing.includes(k)
  return order.slice(idx + 1).find(stays) ?? [...order.slice(0, idx)].reverse().find(stays) ?? null
}
