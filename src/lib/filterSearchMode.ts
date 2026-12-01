/**
 * Modo da pesquisa dos filtros de uma tela (Studio: zona de filtros) e gatilho por filtro (Studio: gaveta do campo).
 *
 *  - Modo da tela: 'auto' (padrão, como sempre foi: cada filtro alterado já pesquisa) ou 'manual' (os filtros são um RASCUNHO: só vão ao banco
 *    ao clicar em Pesquisar ou apertar Enter).
 *  - Gatilho do filtro (`content.search_trigger` na configuração do filtro): 'change' (pesquisa ao alterar), 'manual' (só ao pesquisar) ou vazio
 *    (segue o modo da tela). Serve para, por exemplo, combos e datas pesquisarem na hora e os campos de texto só no Enter.
 *
 * Funções puras (sem React), para o comportamento ficar testável.
 */

export type SearchMode = 'auto' | 'manual'
export type FieldTrigger = 'change' | 'manual'

export const normalizeSearchMode = (value: unknown): SearchMode => (value === 'manual' ? 'manual' : 'auto')

const zoneOf = (field: any) => field?.config?.filter_config || field?.config || {}

/** O que vale para este filtro: o gatilho dele ou, sem ele, o modo da tela. */
export function fieldSearchTrigger(field: any, mode: SearchMode): FieldTrigger {
  const own = zoneOf(field).content?.search_trigger
  if (own === 'change' || own === 'manual') return own
  return mode === 'manual' ? 'manual' : 'change'
}

/** Os valores de um filtro ficam em `coluna`, ou em `coluna_start` / `coluna_end` (intervalo). */
export function filterOfKey(key: string, filterFields: any[]): any | undefined {
  return (filterFields || []).find((f: any) => {
    const col = f?.db_column_name
    return !!col && (key === col || key === `${col}_start` || key === `${col}_end`)
  })
}

/** Chaves cujo valor mudou (inclui as que sumiram), ignorando vazio x ausente. */
export function changedKeys(prev: Record<string, any>, next: Record<string, any>): string[] {
  const empty = (v: unknown) => v === undefined || v === null || v === ''
  const keys = new Set([...Object.keys(prev || {}), ...Object.keys(next || {})])
  return Array.from(keys).filter((k) => {
    const a = (prev || {})[k]
    const b = (next || {})[k]
    if (empty(a) && empty(b)) return false
    return String(a) !== String(b)
  })
}

/** Há filtros alterados que ainda não foram pesquisados? */
export const filtersDiffer = (draft: Record<string, any>, applied: Record<string, any>): boolean => changedKeys(draft, applied).length > 0

/**
 * A alteração deve ir ao banco agora? Sim se ALGUMA chave alterada pertence a um filtro que pesquisa ao alterar (a pesquisa usa o que está na tela,
 * inclusive o que estava pendente em outros filtros). Chaves que não são de nenhum filtro (vindas de fora) valem na hora.
 */
export function shouldApplyNow(changed: string[], filterFields: any[], mode: SearchMode): boolean {
  if (changed.length === 0) return true
  return changed.some((k) => {
    const f = filterOfKey(k, filterFields)
    return !f || fieldSearchTrigger(f, mode) === 'change'
  })
}

/** A tela precisa do botão Pesquisar (mesmo que o Studio o tenha escondido)? */
export function needsSearchButton(filterFields: any[], mode: SearchMode): boolean {
  return (filterFields || []).some((f: any) => fieldSearchTrigger(f, mode) === 'manual')
}
