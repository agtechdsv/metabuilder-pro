import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('barra de filtros: campo Autocomplete (Busca Dinâmica)', () => {
  const bar = read('src/components/runtime/ViewFilterBar.tsx')
  it('renderiza o AutocompleteInput e grava no filtro o valor ESCOLHIDO (não o texto digitado)', () => {
    expect(bar).toContain("import { AutocompleteInput } from '@/components/runtime/AutocompleteInput'")
    expect(bar).toMatch(/\['autocomplete', 'Autocomplete \(Busca Dinâmica\)', 'Autocomplete'\]\.includes\(fieldType\)/)
    expect(bar).toMatch(/onChange=\{\(v: any\) => setFilterValues\(\{ \.\.\.filterValues, \[field\.db_column_name\]: v \?\? '' \}\)\}/)
  })
  it('o ViewContainer repassa projeto, túnel e estado do túnel para a busca ir ao banco', () => {
    expect(read('src/components/runtime/ViewContainer.tsx')).toMatch(/project=\{project\} tunnelChannel=\{tunnelChannel\} isTunnelReady=\{isTunnelReady\}/)
  })
})
