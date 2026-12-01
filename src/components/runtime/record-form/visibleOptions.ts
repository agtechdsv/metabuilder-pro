/**
 * Opções de enum marcadas como "oculta nos formulários" (campo `hidden` do valor, no Studio) não são oferecidas em combos, radios e
 * checkboxes. Um registro que JÁ tem esse valor continua mostrando-o (senão o campo apareceria vazio e o valor se perderia ao salvar).
 */
export function visibleOptions<T extends { hidden?: boolean; value?: unknown; id?: unknown }>(options: T[] | undefined, current: unknown): T[] {
  const list = options || []
  if (!list.some((o) => o && o.hidden)) return list
  const chosen = new Set(
    (Array.isArray(current) ? current : String(current ?? '').split(','))
      .map((v) => String(v ?? '').trim().toLowerCase())
      .filter((v) => v !== ''),
  )
  return list.filter((o) => !o.hidden || chosen.has(String(o.value ?? o.id ?? '').trim().toLowerCase()))
}
