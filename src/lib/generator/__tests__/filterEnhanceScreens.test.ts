import { describe, it, expect } from 'vitest'
import ts from 'typescript'
import { generateKanbanPage } from '../layers/routes/kanban-page'
import { generateGalleryPage } from '../layers/routes/gallery-page'
import { generateGanttPage } from '../layers/routes/gantt-page'
import { generateSchedulerPage } from '../layers/routes/scheduler-page'
import { generateAnalyticsPage } from '../layers/routes/analytics-page'
import { generateBlueprintPage } from '../layers/routes/blueprint-page'
import { generateTimelineClient } from '../layers/routes/timeline-page'

/**
 * Filtros Autocomplete e "pesquisar ao alterar" nas telas Kanban, Galeria, Gantt, Agenda, BI e Blueprint do app exportado
 * (a lista já tinha: ver autocompleteFilter.test.ts). Antes só a lista respeitava o que o dev configurou no Studio.
 */
const ac = { type: 'autocomplete', options_type: 'relational', rel_table: 'clientes', rel_label: 'nome_empresa', rel_value: 'id', min_chars: 2, debounce_ms: 300 }
const field = (dbColumn: string, label: string, config: any): any => ({
  id: 'f_' + dbColumn, dbColumn, label, dataType: dbColumn.endsWith('_id') ? 'uuid' : 'varchar',
  isPrimaryKey: false, notNull: false, isSortable: false, isVirtual: false, isByoc: false, config,
})
const route = (filters: any[], layout: any = {}): any => ({
  id: 'r1', path: '/tarefas', title: 'Tarefas', modelName: 'Tarefas', dbTable: 'tarefas', type: 'kanban',
  primaryKey: 'id', logicType: 'kanban', viewSlug: 'tarefas', modelTable: 'tarefas', rawLayoutConfig: layout,
  gridFields: [field('titulo', 'Título', {}), field('status', 'Status', {})], filterFields: filters, formFields: [], buttons: [],
  kanbanConfig: { groupByField: 'status' },
})
const clienteAc = (trigger?: string) => field('cliente_id', 'Cliente', { component: ac, filter_config: { component: ac, content: trigger ? { search_trigger: trigger } : {} } })
const combo = (trigger?: string) => field('status', 'Status', { options: [{ label: 'Novo', value: 'Novo' }, { label: 'Perdido', value: 'Perdido' }], filter_config: { content: trigger ? { search_trigger: trigger } : {} } })
const ast: any = { targetLanguage: 'pt', models: [], routes: [], dbStack: 'postgres', backendStack: 'node', authConfig: undefined }

const screens: Array<[string, (r: any) => string]> = [
  ['Kanban', r => generateKanbanPage(r)],
  ['Galeria', r => generateGalleryPage(r)],
  ['Gantt', r => generateGanttPage(r)],
  ['Agenda', r => generateSchedulerPage(r, ast)],
  ['BI', r => generateAnalyticsPage(r, ast)],
  ['Blueprint', r => generateBlueprintPage(r)],
]

const syntaxErrors = (src: string) => ts.transpileModule(src, { reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ES2022 }, fileName: 'page.tsx' }).diagnostics?.length ?? 0

for (const [name, gen] of screens) {
  describe(`filtros da tela ${name} no app exportado`, () => {
    it('Autocomplete: usa o AutocompleteInput (sem carregar a tabela inteira) e envia ao escolher quando o gatilho é "ao alterar"', () => {
      const src = gen(route([clienteAc('change')]))
      expect(src).toContain("import { AutocompleteInput } from '@/components/AutocompleteInput'")
      expect(src).toMatch(/<AutocompleteInput\s+name="cliente_id_filter"/)
      expect(src).toContain('table="clientes"')
      expect(src).toContain('submitOnChange')
      expect(src).not.toContain('Filter_cliente_id_Select')
      expect(syntaxErrors(src), 'TSX gerado com erro de sintaxe').toBe(0)
    })

    it('Autocomplete com gatilho "só ao pesquisar": nada envia sozinho', () => {
      const src = gen(route([clienteAc('manual')]))
      expect(src).toMatch(/<AutocompleteInput\s+name="cliente_id_filter"/)
      expect(src).not.toContain('submitOnChange')
    })

    it('combo com "pesquisar ao alterar": o quadro do campo vira AutoSubmit e o layout (classes) é o mesmo', () => {
      const src = gen(route([combo('change')]))
      expect(src).toContain("import { AutoSubmit } from '@/components/ui/auto-submit'")
      expect(src).toMatch(/<AutoSubmit className="flex flex-col gap-1\.5 col-span-12 md:col-span-\d+">/)
      expect(syntaxErrors(src), 'TSX gerado com erro de sintaxe').toBe(0)
    })

    it('combo com "só ao pesquisar" ou tela em modo manual: sem AutoSubmit', () => {
      expect(gen(route([combo('manual')]))).not.toContain('AutoSubmit')
      expect(gen(route([combo()], { filter_search_mode: 'manual' }))).not.toContain('AutoSubmit')
    })

    it('campo de texto nunca pesquisa sozinho e filtro sem Autocomplete continua como antes', () => {
      const src = gen(route([field('titulo', 'Título', { filter_config: { content: { search_trigger: 'change' } } })]))
      expect(src).not.toContain('AutoSubmit')
      expect(src).not.toContain('AutocompleteInput')
    })
  })
}

// Timeline: a filtragem é no navegador (TimelineClient), então o Autocomplete é controlado e o "pesquisar ao alterar" aplica o filtro na hora
describe('filtros da tela Timeline no app exportado', () => {
  const tl = (filters: any[], layout: any = {}) => ({ ...route(filters, layout), type: 'timeline', logicType: 'timeline', relationTabs: [], timelineConfig: { dateField: 'criado_em', titleField: 'titulo' } })

  it('Autocomplete: usa o AutocompleteInput controlado e aplica ao escolher quando o gatilho é "ao alterar"', () => {
    const src = generateTimelineClient(tl([clienteAc('change')]) as any)
    expect(src).toContain("import { AutocompleteInput } from '@/components/AutocompleteInput'")
    expect(src).toContain('if (f.dbColumn === "cliente_id") {')
    expect(src).toContain('table="clientes"')
    expect(src).toContain('applyNow(f.dbColumn, String(v ?? ""))')
    expect(src).toContain('new Set<string>(["cliente_id"])')
    expect(syntaxErrors(src), 'TSX gerado com erro de sintaxe').toBe(0)
  })

  it('Autocomplete com gatilho "só ao pesquisar": só guarda o valor; o filtro vale no Pesquisar', () => {
    const src = generateTimelineClient(tl([clienteAc('manual')]) as any)
    expect(src).toContain('<AutocompleteInput')
    expect(src).not.toContain('applyNow(f.dbColumn, String(v')
    expect(src).toContain('new Set<string>([])')
    expect(syntaxErrors(src)).toBe(0)
  })

  it('combo e data com "pesquisar ao alterar" aplicam na hora (CHANGE_COLS); sem Autocomplete não há import dele', () => {
    const src = generateTimelineClient(tl([combo('change')]) as any)
    expect(src).not.toContain("import { AutocompleteInput }")
    expect(src).toContain('new Set<string>(["status"])')
    expect(src).toContain('CHANGE_COLS.has(f.dbColumn) ? applyNow(f.dbColumn, e.target.value)')
    expect(syntaxErrors(src)).toBe(0)
  })
})
