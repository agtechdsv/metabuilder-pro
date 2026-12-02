import { describe, it, expect } from 'vitest'
import { buildProjectSource } from '../projectSource'

/**
 * Filtro Autocomplete e gatilho "pesquisar ao alterar" no app Java: o frontend é gerado pelas mesmas camadas do Node (generateRoutes),
 * mas a busca do Autocomplete passa pela API do backend (`?coluna=texto`) e a Spec do Spring tem de filtrar texto por "contém".
 */
const f = (id: string, model: string, col: string, type: string, pk = false) => ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, is_primary_key: pk })
function fakeSupabase(data: Record<string, any>) {
  return { from: (table: string) => { const rows = data[table]; const chain: any = {
    select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
    single: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
    maybeSingle: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
    then: (res: any) => res({ data: Array.isArray(rows) ? rows : rows ? [rows] : [], error: null }) }; return chain } } as any
}
const ac = { type: 'autocomplete', options_type: 'relational', rel_table: 'clientes', rel_label: 'nome_empresa', rel_value: 'id', min_chars: 2, debounce_ms: 300 }
const world = (trigger?: string) => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: 'postgres' },
  models: [
    { id: 'm1', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public',
      fields: [f('a', 'm1', 'id', 'uuid', true), f('b', 'm1', 'cliente_id', 'uuid'), f('c', 'm1', 'status', 'varchar')] },
    { id: 'm2', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public',
      fields: [f('d', 'm2', 'id', 'uuid', true), f('e', 'm2', 'nome_empresa', 'varchar')] },
  ],
  ui_views: [{
    id: 'v1', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'm1', layout_config: { filter_fields: ['b'] },
    ui_components: [
      { id: 'u1', field_id: 'b', is_visible: true, order_index: 0, config: { zones: ['grid', 'form', 'filter'], component: ac, filter_config: { component: ac, content: trigger ? { search_trigger: trigger } : {} } } },
      { id: 'u2', field_id: 'c', is_visible: true, order_index: 1, config: { zones: ['grid', 'form'] } },
    ],
  }],
  relations: [], project_enumerations: [], project_auth_config: null,
})
const opts = { projectId: 'p1', backendStack: 'java-spring', javaGroupId: 'com.vendas', dbStack: 'postgres', dbConnectionString: 'postgresql://u:p@h:5432/d', authStrategy: 'none' }

describe('app Java: filtro Autocomplete e gatilho de pesquisa', () => {
  it('a busca do Autocomplete usa o filtro por coluna da API do backend (não lê a tabela inteira nem usa o sufixo _filter do Node)', async () => {
    const { files } = await buildProjectSource(world(), opts as any)
    const action = files.get('frontend/app/actions/autocomplete.ts')!
    expect(action).toBeTruthy()
    expect(action).toContain('source.list({ page: 1, limit: lim, filters: { [col]: q } })')
    expect(action).not.toContain("_filter']")
    expect(action).not.toContain('limit: 5000')
  })

  it('a lista do frontend Java usa o AutocompleteInput no filtro e envia ao escolher quando o gatilho é "ao alterar"', async () => {
    const { files } = await buildProjectSource(world('change'), opts as any)
    const page = files.get('frontend/app/(protected)/pedidos/page.tsx')!
    expect(page).toBeTruthy()
    expect(page).toContain("import { AutocompleteInput } from '@/components/AutocompleteInput'")
    expect(page).toMatch(/<AutocompleteInput\s+name="cliente_id_filter"/)
    expect(page).toContain('submitOnChange')
    expect(files.get('frontend/components/AutocompleteInput.tsx')).toBeTruthy()
  })

  it('com o gatilho "só ao pesquisar" nada envia sozinho', async () => {
    const { files } = await buildProjectSource(world('manual'), opts as any)
    expect(files.get('frontend/app/(protected)/pedidos/page.tsx')!).not.toContain('submitOnChange')
  })

  it('a Spec do Spring filtra colunas de texto por "contém" sem diferenciar maiúsculas (o que a busca do Autocomplete espera)', async () => {
    const { files } = await buildProjectSource(world(), opts as any)
    const spec = files.get('backend/src/main/java/com/vendas/specifications/ClientesSpec.java')!
    expect(spec).toContain('params.get("nome_empresa")')
    expect(spec).toMatch(/cb\.like\(cb\.lower\(root\.get\("nomeEmpresa"\)\),\s*"%" \+ val_nomeEmpresa\.toLowerCase\(\) \+ "%"\)/)
  })
})
