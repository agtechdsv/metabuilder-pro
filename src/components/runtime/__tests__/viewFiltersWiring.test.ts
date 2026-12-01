import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Guarda da ligação do "modo da pesquisa" (src/lib/filterSearchMode.ts): a busca de dados só pode usar os filtros APLICADOS; o rascunho
 * (o que está nos campos) vai só para a barra de filtros. Se alguém voltar a mandar o rascunho ao banco, o modo manual deixa de valer.
 */
const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

describe('ligação do modo da pesquisa dos filtros', () => {
  const container = read('src/components/runtime/ViewContainer.tsx')
  const hook = read('src/components/runtime/hooks/useViewFilters.ts')

  it('toda busca de dados usa os filtros aplicados, nunca o rascunho', () => {
    expect(container).not.toMatch(/fetchData\(\s*filterValues\b/)
    expect(container).toMatch(/filterValues:\s*appliedValues/)
  })

  it('só a barra de filtros recebe o rascunho; Pesquisar aplica e evita a busca repetida', () => {
    expect(container).toMatch(/<ViewFilterBar[\s\S]*filterValues=\{filterValues\}/)
    expect(container).toMatch(/searchedNowRef/)
    expect(container).toMatch(/applyFilters\(\)/)
    expect(container).toMatch(/searchPending=\{isDirty\}/)
  })

  it('o botão Pesquisar é obrigatório quando algum filtro só pesquisa ao clicar', () => {
    expect(container).toMatch(/\|\|\s*hasManualFilters/)
  })

  it('o hook separa rascunho e aplicado e só notifica quem está de fora quando aplica', () => {
    expect(hook).toMatch(/appliedFilters/)
    expect(hook).toMatch(/shouldApplyNow\(/)
    expect(hook).toMatch(/commitFilters\(defaults\)/)
  })

  it('o modo chega do Studio (layout_config.filter_search_mode) até o ViewContainer', () => {
    expect(read('src/app/[workspace_slug]/[project_slug]/[view_slug]/page.tsx')).toMatch(/filterSearchMode=\{view\.layout_config\?\.filter_search_mode\}/)
    expect(read('src/components/runtime/ViewPageContent.tsx')).toMatch(/filterSearchMode=\{filterSearchMode\}/)
    expect(read('src/lib/build-view-props.ts')).toMatch(/filterSearchMode:\s*view\.layout_config\?\.filter_search_mode/)
  })
})
