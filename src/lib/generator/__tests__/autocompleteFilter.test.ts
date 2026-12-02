import { describe, it, expect } from 'vitest'
import ts from 'typescript'
import { generateListPage } from '../layers/routes/list-page'
import { isAutocompleteField } from '../layers/autocomplete'

const ac = { type: 'autocomplete', options_type: 'relational', rel_table: 'clientes', rel_label: 'nome_empresa', rel_value: 'id', min_chars: 2, debounce_ms: 300 }
const field = (component: any): any => ({
  id: 'f1', dbColumn: 'cliente_id', label: 'Cliente', dataType: 'uuid',
  isPrimaryKey: false, notNull: false, isSortable: false, isVirtual: false, isByoc: false,
  config: { component },
})

describe('filtro da lista como Autocomplete no app exportado', () => {
  const page = (component: any, trigger?: string, layout: any = {}) => generateListPage({
    id: 'r1', path: '/pedidos', title: 'Pedidos', modelName: 'Pedidos', dbTable: 'pedidos', type: 'list',
    primaryKey: 'id', logicType: 'pesquisa_cadastro', viewSlug: 'pedidos', modelTable: 'pedidos', rawLayoutConfig: layout, gridFields: [field(component)], filterFields: [Object.assign(field(component), { config: { component, content: trigger ? { search_trigger: trigger } : {} } })], formFields: [], buttons: [],
  } as any)

  it('reconhece o autocomplete do filtro pela zona', () => {
    expect(isAutocompleteField(field(ac), 'filter')).toBe(true)
    expect(isAutocompleteField(field({ type: 'select' }), 'filter')).toBe(false)
  })

  it('com autocomplete: usa AutocompleteInput com o nome cliente_id_filter e não carrega a lista inteira', () => {
    const src = page(ac)
    expect(src).toContain("import { AutocompleteInput } from '@/components/AutocompleteInput'")
    expect(src).toMatch(/<AutocompleteInput\s+name="cliente_id_filter"/)
    expect(src).toContain('table="clientes"')
    expect(src).not.toContain('Filter_cliente_id_Select')
  })

  it('com combo: segue como antes, sem import do autocomplete', () => {
    const src = page({ type: 'select', options_type: 'relational', rel_table: 'clientes', rel_label: 'nome_empresa', rel_value: 'id' })
    expect(src).not.toContain('AutocompleteInput')
    expect(src).toContain('Filter_cliente_id_Select')
  })
  it('gatilho "pesquisar ao alterar": o autocomplete envia o formulário ao escolher e o combo vem dentro do AutoSubmit', () => {
    const auto = page(ac, 'change')
    expect(auto).toContain('submitOnChange')
    const combo = page({ type: 'select', options_type: 'relational', rel_table: 'clientes', rel_label: 'nome_empresa', rel_value: 'id' }, 'change')
    expect(combo).toContain("import { AutoSubmit } from '@/components/ui/auto-submit'")
    expect(combo).toMatch(/<AutoSubmit><Suspense/)
  })

  it('gatilho "só ao pesquisar" (ou tela em modo manual): nada envia sozinho', () => {
    expect(page(ac, 'manual')).not.toContain('submitOnChange')
    const combo = { type: 'select', options_type: 'relational', rel_table: 'clientes', rel_label: 'nome_empresa', rel_value: 'id' }
    expect(page(combo, 'manual')).not.toContain('AutoSubmit')
    expect(page(combo, undefined, { filter_search_mode: 'manual' })).not.toContain('AutoSubmit')
  })
})
