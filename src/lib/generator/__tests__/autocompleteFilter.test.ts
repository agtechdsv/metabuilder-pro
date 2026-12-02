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
  const page = (component: any) => generateListPage({
    id: 'r1', path: '/pedidos', title: 'Pedidos', modelName: 'Pedidos', dbTable: 'pedidos', type: 'list',
    primaryKey: 'id', logicType: 'pesquisa_cadastro', viewSlug: 'pedidos', modelTable: 'pedidos', gridFields: [field(component)], filterFields: [field(component)], formFields: [], buttons: [],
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
})
