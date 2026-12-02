import type { RouteNode } from '../../ast'
import { isAutocompleteField, autocompleteProps } from '../autocomplete'
import { fieldSearchTrigger, normalizeSearchMode } from '../../../filterSearchMode'

/**
 * Filtros das telas Kanban, Galeria, Gantt, Agenda, Blueprint e BI do app exportado: o que a lista já faz, em um lugar só.
 *  - campo configurado no Studio como Autocomplete (Busca Dinâmica): a busca vai ao servidor e o filtro leva só o valor escolhido;
 *  - gatilho "pesquisar ao alterar" (do filtro, ou o modo da tela): combos e Autocomplete enviam o formulário ao escolher; campo de texto só no Enter/Pesquisar.
 * Cada tela monta o próprio HTML dos filtros; este módulo só acrescenta essas duas regras sem mexer no resto do layout.
 */
export function createFilterEnhancer(route: Pick<RouteNode, 'rawLayoutConfig'>) {
  let usesAutocomplete = false
  let usesAutoSubmit = false
  const mode = normalizeSearchMode((route as any).rawLayoutConfig?.filter_search_mode)
  const onChange = (f: any) => fieldSearchTrigger({ config: f.config }, mode) === 'change'

  return {
    /** Filtro Autocomplete: devolve o HTML do campo, ou null quando o filtro não é Autocomplete (a tela segue com o código dela). */
    autocomplete(f: any, col: string, colSpanClass: string, paramsVar: 'params' | 'searchParams'): string | null {
      if (!isAutocompleteField(f, 'filter')) return null
      usesAutocomplete = true
      return `
          <div className="flex flex-col gap-1.5 ${colSpanClass}">
            <label className="text-[10px] font-black tracking-widest text-neutral-400 uppercase ml-1">${f.label}</label>
            <AutocompleteInput
              name="${col}_filter"
              defaultValue={${paramsVar}?.['${col}_filter'] || ''}
              ${autocompleteProps(f, 'filter')}${onChange(f) ? ' submitOnChange' : ''}
            />
          </div>`
    },

    /**
     * Combo (lista fixa ou relacional) com "pesquisar ao alterar": o próprio quadro do campo passa a ser o AutoSubmit (mesma classe, então o layout não muda).
     * Autocomplete e campo de texto ficam como estão.
     */
    wrap(f: any, html: string): string {
      if (!onChange(f)) return html
      if (html.includes('<AutocompleteInput') || html.includes('<input') || !/<select|<Suspense/.test(html)) return html
      const m = html.match(/^(\s*)<div className="(flex flex-col gap-1\.5[^"]*)">([\s\S]*)<\/div>\s*$/)
      if (!m) return html
      usesAutoSubmit = true
      return `${m[1]}<AutoSubmit className="${m[2]}">${m[3]}</AutoSubmit>`
    },

    /** Linhas de import que a página gerada precisa (vazio quando nenhum filtro usou os recursos). Chamar depois de montar os filtros. */
    imports(): string {
      return (usesAutocomplete ? "import { AutocompleteInput } from '@/components/AutocompleteInput'\n" : '')
        + (usesAutoSubmit ? "import { AutoSubmit } from '@/components/ui/auto-submit'\n" : '')
    },
  }
}
