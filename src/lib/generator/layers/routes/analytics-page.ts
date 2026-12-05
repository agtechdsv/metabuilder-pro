import { createFilterEnhancer } from './filter-enhance'
import { RouteNode, AppAST, AnalyticsWidget } from '../../ast'
import { renderGridCellValue, toPascalCase } from './helpers'
import { biEngineEnabled } from '../bi-engine'
import { getGeneratorDictionary } from '../../i18n'

// ─────────────────────────────────────────────────────────────────────────────
// Analytics / Dashboard BI Page Generator (Server-Side Aggregation)
// ─────────────────────────────────────────────────────────────────────────────

export function generateAnalyticsPage(route: RouteNode, ast: AppAST): string {
  // Com SQL direto no banco, os widgets são agregados no banco pelo motor de BI (app/actions/bi.ts)
  const useBiEngine = biEngineEnabled(ast)
  const dict = getGeneratorDictionary(ast.targetLanguage)
  const mn = route.modelName
  const mnLower = mn.toLowerCase()
  const widgets = route.analyticsConfig?.widgets || []
  const primaryKey = route.primaryKey || 'id'
  const hasCreate = route.buttons.some(b => b.actionType === 'create') || route.buttons.length === 0

  const resolveModel = (tableOrId: string) => {
    if (!tableOrId) return undefined
    const clean = tableOrId.toLowerCase().trim()
    return ast.models.find(m =>
      m.id.toLowerCase() === clean ||
      m.dbTable.toLowerCase() === clean ||
      m.name.toLowerCase() === clean
    )
  }

  const getFieldRelTable = (f: any): string | null => {
    if (f.config?.component?.options_type === 'enumeration' || f.config?.options_type === 'enumeration') {
      return null
    }
    const raw = f.config?.relation?.targetTable || f.config?.component?.rel_table || f.config?.rel_table
    if (raw) {
      const m = resolveModel(raw)
      if (m) return m.dbTable.toLowerCase()
      if (!raw.includes('-') && raw.length < 50) return raw.toLowerCase()
      return null
    }
    if (f.dbColumn && f.dbColumn.endsWith('_id') && !f.isPrimaryKey) {
      const base = f.dbColumn.slice(0, -3)
      const tbl = base.endsWith('s') ? base : `${base}s`
      return tbl.toLowerCase()
    }
    return null
  }

  // 1. Identifica todos os modelos necessários para os widgets, joins e grid/filtros
  const referencedTables = new Set<string>()

  // Tabelas referenciadas nas expressões dos widgets
  widgets.forEach(w => {
    if (w.modelId && w.modelId !== route.modelId) {
      const m = resolveModel(w.modelId)
      if (m) referencedTables.add(m.dbTable.toLowerCase())
    }
    if (w.field && typeof w.field === 'string') {
      const matches = w.field.match(/[a-zA-Z0-9_]+\.[a-zA-Z0-9_]+/g)
      if (matches) {
        matches.forEach(match => {
          const t = match.split('.')[0].toLowerCase()
          const m = resolveModel(t)
          if (m) referencedTables.add(m.dbTable.toLowerCase())
          else if (!t.includes('-') && t.length < 50) referencedTables.add(t)
        })
      }
    }
    if (w.groupBy && typeof w.groupBy === 'string') {
      if (w.groupBy.includes('.')) {
        const t = w.groupBy.split('.')[0].toLowerCase()
        const m = resolveModel(t)
        if (m) referencedTables.add(m.dbTable.toLowerCase())
        else if (!t.includes('-') && t.length < 50) referencedTables.add(t)
      } else if (w.groupBy.endsWith('_id')) {
        const base = w.groupBy.slice(0, -3)
        const tbl = base.endsWith('s') ? base : `${base}s`
        referencedTables.add(tbl.toLowerCase())
      }
    }
  })

  // Tabelas nos joins declarados no layout_config (normalizados)
  const rawJoins: Array<{ from: string; to: string; localKey?: string; foreignKey?: string }> =
    route.rawLayoutConfig?.joins || []

  const normalizedJoins = rawJoins.map(j => {
    const fromModel = resolveModel(j.from)
    const toModel = resolveModel(j.to)
    const fromTable = fromModel ? fromModel.dbTable.toLowerCase() : (j.from || '').toLowerCase()
    const toTable = toModel ? toModel.dbTable.toLowerCase() : (j.to || '').toLowerCase()
    return {
      from: fromTable,
      localKey: j.localKey || 'id',
      to: toTable,
      foreignKey: j.foreignKey || `${fromTable}_id`,
    }
  }).filter(j => !j.from.includes('-') && !j.to.includes('-') && j.from && j.to)

  normalizedJoins.forEach(j => {
    if (j.from) referencedTables.add(j.from)
    if (j.to) referencedTables.add(j.to)
  })

  // Tabelas relacionais necessárias para as colunas da grid e filtros
  const allListFields = [...(route.filterFields || []), ...(route.gridFields || [])]
  allListFields.forEach(f => {
    const targetTable = getFieldRelTable(f)
    if (targetTable) referencedTables.add(targetTable)
  })

  // Remove a tabela mestre da lista de lookups adicionais
  referencedTables.delete(route.modelTable.toLowerCase())

  // Mapeia tabela -> ModelNode (APENAS modelos que realmente existem no AST!)
  const relatedModels: Array<{ table: string; modelName: string }> = []
  for (const tbl of Array.from(referencedTables)) {
    const found = resolveModel(tbl)
    if (found) {
      relatedModels.push({ table: found.dbTable.toLowerCase(), modelName: found.name })
    }
  }

  // Gera imports das actions (apenas para modelos válidos no AST)
  const relatedImports = relatedModels
    .map(rm => `import { get${rm.modelName}List } from '@/app/actions/${rm.table}'`)
    .join('\n')

  // Gera destructuring do Promise.all para fetch paralelo
  const allFetchNames = [
    `masterRawData`,
    ...relatedModels.map(rm => `${rm.table.replace(/[^a-zA-Z0-9_]/g, '_')}Data`),
  ]

  // Campo de data declarado explicitamente no analytics_config (fallback: heurística)
  const dateFilterField = route.analyticsConfig?.dateFilterField ?? null

  const masterFetchCall = dateFilterField
    ? `get${mn}List({ dateField: '${dateFilterField}', startDate, endDate, limit: 50_000 }).catch(() => [])`
    : `get${mn}List().catch((): any => [])`

  const allFetchCalls = [
    masterFetchCall,
    ...relatedModels.map(rm => `get${rm.modelName}List().catch((): any => [])`),
  ]
  const parallelFetch = `  const [${allFetchNames.join(', ')}] = await Promise.all([\n    ${allFetchCalls.join(',\n    ')}\n  ])`

  const tablesDataEntries = relatedModels
    .map(rm => `    '${rm.table}': ${rm.table.replace(/[^a-zA-Z0-9_]/g, '_')}Data || [],`)
    .join('\n')

  // Gera mapa de relationalOptions para os campos de lookup da grid e filtros
  const buildOptionsCode: string[] = []
  const registeredOptionKeys = new Set<string>()
  allListFields.forEach(f => {
    if (registeredOptionKeys.has(f.dbColumn)) return
    const isEnum = f.config?.component?.options_type === 'enumeration' || f.config?.options_type === 'enumeration'
    if (isEnum || (f.config?.options && Array.isArray(f.config.options) && f.config.options.length > 0)) {
      if (f.config?.options && Array.isArray(f.config.options) && f.config.options.length > 0) {
        registeredOptionKeys.add(f.dbColumn)
        buildOptionsCode.push(`    '${f.dbColumn}': ${JSON.stringify(f.config.options)},`)
      }
      return
    }

    const targetTable = getFieldRelTable(f)
    if (targetTable && referencedTables.has(targetTable) && relatedModels.some(rm => rm.table === targetTable)) {
      registeredOptionKeys.add(f.dbColumn)
      const t = targetTable
      const varName = `${t.replace(/[^a-zA-Z0-9_]/g, '_')}Data`
      const relLabel = f.config?.component?.rel_label || f.config?.relation?.displayColumn || f.config?.rel_label
      const relValue = f.config?.component?.rel_value || f.config?.relation?.valueColumn || f.config?.rel_value || 'id'
      const labelExpr = relLabel
        ? `r[${JSON.stringify(relLabel)}] ?? r[${JSON.stringify(relLabel.toLowerCase())}] ?? r.nome ?? r.name ?? r.razao_social ?? r.titulo ?? r.descricao ?? r.display_label ?? Object.values(r)[1] ?? Object.values(r)[0] ?? ''`
        : `r.nome ?? r.name ?? r.razao_social ?? r.titulo ?? r.descricao ?? r.display_label ?? Object.values(r)[1] ?? Object.values(r)[0] ?? ''`
      const valueExpr = `r[${JSON.stringify(relValue)}] ?? r[${JSON.stringify(relValue.toLowerCase())}] ?? r.id ?? Object.values(r)[0] ?? ''`
      buildOptionsCode.push(`    '${f.dbColumn}': (${varName} || []).map((r: any) => ({ value: String(${valueExpr}), label: String(${labelExpr}) })),`)
    }
  })

  // Cabeçalhos da tabela com ordenação
  const thCells = route.gridFields
    .filter(f => !f.hidden)
    .map(f => {
      const col = f.dbColumn
      return `                    <th
                      key="${col}"
                      className="px-6 py-4 text-[10px] font-black text-neutral-400 dark:text-neutral-500 tracking-[0.15em] whitespace-nowrap cursor-pointer hover:bg-neutral-200 dark:hover:bg-neutral-800 transition-colors group/th"
                    >
                      <Link
                        href={makeQuery({ sort_by: '${col}', sort_order: sortBy === '${col}' && sortOrder === 'asc' ? 'desc' : 'asc' })}
                        className="flex items-center gap-2"
                      >
                        <span>${f.label.toUpperCase()}</span>
                        <div className={"transition-opacity " + (sortBy === '${col}' ? 'opacity-100' : 'opacity-0 group-hover/th:opacity-100')}>
                          {sortBy === '${col}' ? (
                            sortOrder === 'asc' ? <ArrowUp className="w-3.5 h-3.5 text-indigo-600" /> : <ArrowDown className="w-3.5 h-3.5 text-indigo-600" />
                          ) : (
                            <ArrowUpDown className="w-3.5 h-3.5 text-neutral-400" />
                          )}
                        </div>
                      </Link>
                    </th>`
    })
    .join('\n')

  // Células da tabela
  const tdCells = route.gridFields
    .filter(f => !f.hidden)
    .map(f => `                      <td className="px-6 py-4 text-sm text-neutral-600 dark:text-neutral-400 whitespace-nowrap">\n                        ${renderGridCellValue(f, 'item', 'relationalOptions')}\n                      </td>`)
    .join('\n')

  // Filtros da view
  const relationalFilterComponents: string[] = []
  const filterFields = route.filterFields.length > 0 ? route.filterFields : route.gridFields.filter(f => !f.isPrimaryKey && !f.isVirtual && !f.isByoc).slice(0, 3)
  const filterEnh = createFilterEnhancer(route)
  const filterInputs = filterFields.map(f => {
    const col = f.dbColumn.replace('.', '_')
    const gridSpan = f.config?.gridSpan || f.config?.component?.gridSpan || 3
    const colSpanClass = `col-span-12 md:col-span-${Math.min(12, gridSpan || 3)}`

    const isEnum = f.config?.component?.options_type === 'enumeration' || f.config?.options_type === 'enumeration'
    const targetTable = getFieldRelTable(f)
    const isRelational = !isEnum && !!(targetTable && referencedTables.has(targetTable) && relatedModels.some(rm => rm.table === targetTable))

    let options = f.config?.options
    if ((!options || options.length === 0) && (f.dbColumn.toLowerCase().includes('status') || f.label.toLowerCase().includes('status'))) {
      options = [
        { label: 'Novo', value: 'Novo' },
        { label: 'Contactado', value: 'Contactado' },
        { label: 'Em Negociação', value: 'Em Negociação' },
        { label: 'Fechado Ganho', value: 'Fechado Ganho' },
        { label: 'Perdido', value: 'Perdido' }
      ]
    }

    // filtro configurado como Autocomplete (Busca Dinâmica): a busca vai ao servidor
    const acFilter = filterEnh.autocomplete(f, col, colSpanClass, 'params')
    if (acFilter) return acFilter

    if (isRelational && targetTable) {
      const rm = relatedModels.find(m => m.table === targetTable)
      const modelName = rm ? rm.modelName : toPascalCase(targetTable)
      const relLabel = f.config?.component?.rel_label || f.config?.relation?.displayColumn || f.config?.rel_label
      const relValue = f.config?.component?.rel_value || f.config?.relation?.valueColumn || f.config?.rel_value || 'id'
      const labelExpr = relLabel
        ? `r[${JSON.stringify(relLabel)}] ?? r[${JSON.stringify(relLabel.toLowerCase())}] ?? r.nome ?? r.name ?? r.razao_social ?? r.titulo ?? r.descricao ?? r.display_label ?? Object.values(r)[1] ?? Object.values(r)[0] ?? ''`
        : `r.nome ?? r.name ?? r.razao_social ?? r.titulo ?? r.descricao ?? r.display_label ?? Object.values(r)[1] ?? Object.values(r)[0] ?? ''`
      const valueExpr = `r[${JSON.stringify(relValue)}] ?? r[${JSON.stringify(relValue.toLowerCase())}] ?? r.id ?? Object.values(r)[0] ?? ''`

      relationalFilterComponents.push(`async function Filter_${col}_Select({ defaultValue }: { defaultValue?: string }) {
  const list: any = await get${modelName}List().catch((): any => [])
  return (
    <select
      name="${col}_filter"
      defaultValue={defaultValue || ''}
      className="w-full h-[42px] px-4 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl text-sm text-neutral-900 dark:text-neutral-300 outline-none focus:border-indigo-500 transition-all shadow-sm"
    >
      <option value="">Todos</option>
      {(list || []).map((r: any, i: number) => {
        const val = String(${valueExpr})
        const lbl = String(${labelExpr})
        return <option key={i} value={val}>{lbl}</option>
      })}
    </select>
  )
}`)

      return `
                <div className="flex flex-col gap-1.5 ${colSpanClass}">
                  <label className="text-[10px] font-black tracking-widest text-neutral-400 uppercase ml-1">${f.label}</label>
                  <Suspense
                    fallback={
                      <select
                        name="${col}_filter"
                        defaultValue={params?.['${col}_filter'] || ''}
                        className="w-full h-[42px] px-4 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl text-sm text-neutral-900 dark:text-neutral-300 outline-none focus:border-indigo-500 transition-all shadow-sm opacity-60"
                      >
                        <option value="">Todos</option>
                      </select>
                    }
                  >
                    <Filter_${col}_Select defaultValue={params?.['${col}_filter']} />
                  </Suspense>
                </div>`
    }

    if (options && options.length > 0) {
      const optsCode = JSON.stringify(options)
      return `
                <div className="flex flex-col gap-1.5 ${colSpanClass}">
                  <label className="text-[10px] font-black tracking-widest text-neutral-400 uppercase ml-1">${f.label}</label>
                  <select
                    name="${col}_filter"
                    defaultValue={params?.['${col}_filter'] || ''}
                    className="w-full h-[42px] px-4 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl text-sm text-neutral-900 dark:text-neutral-300 outline-none focus:border-indigo-500 transition-all shadow-sm"
                  >
                    <option value="">Todos</option>
                    {(${optsCode} as Array<{value: string; label: string}>).map((opt, i) => (
                      <option key={i} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>`
    }

    return `
                <div className="flex flex-col gap-1.5 ${colSpanClass}">
                  <label className="text-[10px] font-black tracking-widest text-neutral-400 uppercase ml-1">${f.label}</label>
                  <div className="relative group">
                    <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 group-focus-within:text-indigo-500 transition-colors" />
                    <input
                      type="text"
                      name="${col}_filter"
                      placeholder="Filtrar por ${f.label.toLowerCase()}..."
                      defaultValue={params?.['${col}_filter'] || ''}
                      className="w-full h-[42px] pl-9 pr-4 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl text-sm text-neutral-900 dark:text-neutral-300 outline-none focus:border-indigo-500 transition-all shadow-sm"
                    />
                  </div>
                </div>`
  }).map((html, i) => filterEnh.wrap(filterFields[i], html)).join('\n')

  // Header custom actions & buttons
  const headerButtonsHtml = route.buttons.filter(b => b.placement === 'header').map(b => {
    if (b.actionType === 'create') {
      return `          <Link href="${route.path}/new" className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold tracking-wide transition-all shadow-lg shadow-indigo-500/20 active:scale-95">
            <Plus className="w-4 h-4" /> ${b.label}
          </Link>`
    }
    if (b.actionType === 'custom') {
      const actionConfig = {
        id: b.id,
        label: b.label,
        icon: b.icon || 'Zap',
        style: b.style,
        triggerType: b.triggerType,
        usecaseSlug: b.usecaseSlug,
        usecaseOpenMode: b.usecaseOpenMode || 'modal',
        usecaseModalSize: b.usecaseModalSize || '4xl',
        usecaseModalWidth: b.usecaseModalWidth,
        usecaseModalHeight: b.usecaseModalHeight,
        usecaseSelectedFields: b.usecaseSelectedFields || [],
        usecaseParams: b.usecaseParams || '',
        linkedBpmWorkflows: b.linkedBpmWorkflows,
        linkTarget: b.linkTarget || '',
      }
      return `          <CustomActionButton action={${JSON.stringify(actionConfig)}} variant="header" />`
    }
    return `          <button type="button" className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-300 text-xs font-bold tracking-wide transition-all shadow-sm active:scale-95">
            ${b.label}
          </button>`
  }).join('\n') || (hasCreate ? `          <Link href="${route.path}/new" className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold tracking-wide transition-all shadow-lg shadow-indigo-500/20 active:scale-95">
            <Plus className="w-4 h-4" /> Novo Registro
          </Link>` : '')

  // Filtro de data server-side
  const filteredRowsCode = dateFilterField
    ? `  // Filtro de data aplicado no banco via pushdown\n  const filteredRows = denormalizedRows`
    : `  // Filtro de data via query parameters\n  const filteredRows = denormalizedRows.filter(row => {\n    if (!startDate && !endDate) return true\n    const dateKey = Object.keys(row).find(k => {\n      const kl = k.toLowerCase()\n      return (kl.includes('data') || kl.includes('date') || kl.includes('created')) &&\n        !isNaN(new Date(row[k]).getTime())\n    }) ?? null\n    if (!dateKey) return true\n    const rowDate = new Date(row[dateKey]).getTime()\n    if (isNaN(rowDate)) return true\n    if (startDate && rowDate < new Date(startDate).getTime()) return false\n    if (endDate && rowDate > new Date(endDate + 'T23:59:59').getTime()) return false\n    return true\n  })`

  // Agregação no banco (o mesmo planejador do painel em execução); o navegador não envia SQL
  const engineAggregationCode = `  const biPeriod = startDate || endDate
    ? { from: startDate || '1900-01-01', to: endDate || '2999-12-31' }
    : null
  const biFilters: Record<string, string> = {}
${filterFields.map(f => {
  const col = f.dbColumn.replace('.', '_')
  return `  { const v = params?.['${col}_filter']; if (v) biFilters['${f.dbColumn}'] = v }`
}).join('\n')}
  const biResults = await getBiWidgetsData(WIDGETS.map(w => w.id), { period: biPeriod, filters: biFilters })
  const aggregatedData: Record<string, any> = {}
  const seriesData: Record<string, any> = {}
  const prevData: Record<string, { value: number; from: string; to: string }> = {}
  const widgetErrors: Record<string, string> = {}
  const canDrill: Record<string, boolean> = {}
  let biUpdatedAt = 0
  for (const widget of WIDGETS) {
    const r = biResults[widget.id]
    if (!r) continue
    aggregatedData[widget.id] = r.data
    if (r.series) seriesData[widget.id] = r.series
    if (r.prev !== undefined && r.prevRange) prevData[widget.id] = { value: r.prev, from: r.prevRange.from, to: r.prevRange.to }
    if (r.error) widgetErrors[widget.id] = r.error
    if (r.canDrill) canDrill[widget.id] = true
    if (r.updatedAt && r.updatedAt > biUpdatedAt) biUpdatedAt = r.updatedAt
  }
`

  // Caminho antigo (Supabase, sem SQL direto): agrega em JavaScript no servidor
  const legacyAggregationCode = `  // Junta dados das tabelas em memória (Server-Side Join)
  const denormalizedRows = buildDenormalizedRows(
    '${route.modelTable.toLowerCase()}',
    masterRawData || [],
    JOINS,
    tablesData
  )

${filteredRowsCode}

  // Filtros aplicados também nos widgets do dashboard
  const dashboardRows = filteredRows.filter(row => {
${filterFields.map(f => {
  const col = f.dbColumn.replace('.', '_')
  const rawCol = f.dbColumn
  return `    const val_${col} = params?.['${col}_filter']
    if (val_${col}) {
      const rowVal = String(getRowField(row, '${rawCol}') ?? getRowField(row, '${col}') ?? '').toLowerCase()
      if (!rowVal.includes(String(val_${col}).toLowerCase())) return false
    }`
}).join('\n')}
    return true
  })

  // Agregação de cada widget no Servidor
  const aggregatedData: Record<string, any> = {}
  for (const widget of WIDGETS) {
    aggregatedData[widget.id] = calculateWidgetData(widget, dashboardRows, tablesData)
  }

`

  const widgetsJson = JSON.stringify(widgets, null, 2)
  const joinsJson = JSON.stringify(normalizedJoins, null, 2)
  const defaultItemsPerPage = route.rawLayoutConfig?.items_per_page || 50

  return `import type { Metadata } from 'next'
import { Suspense } from 'react'
${filterEnh.imports()}import Link from 'next/link'
import { get${mn}List, delete${mn} } from '@/app/actions/${mnLower}'
${useBiEngine ? "import { getBiWidgetsData } from '@/app/actions/bi'\n" : ''}${relatedImports ? `${relatedImports}\n` : ''}import { Plus, Pencil, ChevronLeft, ChevronRight, ArrowUpDown, ArrowUp, ArrowDown, Search, Filter, RotateCcw, Loader2 } from 'lucide-react'
import { DynamicIcon } from '@/app/components/DynamicIcon'
import { DeleteButton } from '@/components/ui/delete-button'
import { CustomActionButton } from '@/components/ui/custom-action-button'
import { LimitSelector } from '@/components/ui/limit-selector'
import { AnalyticsClient } from './AnalyticsClient'

export const metadata: Metadata = { title: '${route.title || 'Dashboard Analítico'}' }

// Configuração estática dos widgets e joins
const WIDGETS = ${widgetsJson} as const
const JOINS = ${joinsJson} as const

// ─────────────────────────────────────────────────────────────────────────────
// Helpers de Resolução e Agregação Server-Side (JS)
// ─────────────────────────────────────────────────────────────────────────────

function getRowField(row: Record<string, any>, colName: string): any {
  if (!row || !colName) return undefined
  if (row[colName] !== undefined) return row[colName]

  const target = colName.toLowerCase()
  const shortTarget = target.includes('.') ? target.split('.').pop()! : target

  for (const [k, v] of Object.entries(row)) {
    const kLow = k.toLowerCase()
    if (kLow === target) return v
    if (kLow === shortTarget) return v
    if (kLow.endsWith('.' + shortTarget)) return v
  }
  return undefined
}

function findRowDisplayValue(item: Record<string, any>): string {
  if (!item) return ''
  const candidates = ['nome', 'name', 'razao_social', 'razaosocial', 'descricao', 'description', 'titulo', 'title', 'label', 'display_label']
  for (const c of candidates) {
    const key = Object.keys(item).find(k => k.toLowerCase() === c)
    if (key && item[key] != null && item[key] !== '') return String(item[key])
  }
  for (const [k, v] of Object.entries(item)) {
    const kl = k.toLowerCase()
    if (!kl.includes('id') && !kl.includes('created') && !kl.includes('updated') && typeof v === 'string' && v.trim() !== '') {
      return v
    }
  }
  return String(Object.values(item)[1] ?? Object.values(item)[0] ?? '')
}

function safeEvalMath(expr: string): number {
  const sanitized = expr.replace(/[^0-9+\\-*/(). ]/g, '')
  if (!sanitized) return 0
  try {
    let result: any
    try {
      result = evalArithmetic(sanitized)
    } catch {
      // fora do caso simples (potência, zero à esquerda...): o mesmo cálculo de antes
      result = new Function('"use strict"; return (' + sanitized + ')')()
    }
    const num = Number(result)
    return isNaN(num) ? 0 : num
  } catch {
    return 0
  }
}

// + - * / e parênteses, com a precedência do JavaScript; lança erro diante de qualquer coisa fora disso (o chamador usa o caminho antigo)
function evalArithmetic(s: string): number {
  const n = s.length
  let i = 0
  const fail = (): never => { throw new Error('fora do caso simples') }
  const ws = () => { while (i < n && s[i] === ' ') i++ }
  const primary = (): number => {
    ws()
    if (s[i] === '(') {
      i++
      const v = sum()
      ws()
      if (s[i] !== ')') fail()
      i++
      return v
    }
    const start = i
    while (i < n && ((s[i] >= '0' && s[i] <= '9') || s[i] === '.')) i++
    const tok = s.slice(start, i)
    if (!tok || tok === '.' || tok.split('.').length > 2 || (tok.length > 1 && tok[0] === '0' && tok[1] !== '.')) fail()
    return Number(tok)
  }
  const unary = (): number => {
    ws()
    const c = s[i]
    if (c === '-' || c === '+') {
      if (s[i + 1] === c) fail() // "--" e "++" são operadores de outro tipo no JavaScript
      i++
      const v = unary()
      return c === '-' ? -v : v
    }
    return primary()
  }
  const product = (): number => {
    let v = unary()
    for (;;) {
      ws()
      const c = s[i]
      if (c !== '*' && c !== '/') return v
      if (s[i + 1] === c) fail() // potência e comentário: caminho antigo
      i++
      const r = unary()
      v = c === '*' ? v * r : v / r
    }
  }
  const sum = (): number => {
    let v = product()
    for (;;) {
      ws()
      const c = s[i]
      if (c !== '+' && c !== '-') return v
      if (s[i + 1] === c) fail()
      i++
      const r = product()
      v = c === '+' ? v + r : v - r
    }
  }
  const total = sum()
  ws()
  if (i < n) fail()
  return total
}

// as expressões das fórmulas são as mesmas para todas as linhas: compila cada RegExp uma vez só
const rowRegexCache = new Map<string, RegExp>()
const keyRelevanceCache = new Map<string, Map<string, boolean>>()
function rowRegex(source: string): RegExp {
  let r = rowRegexCache.get(source)
  if (!r) { r = new RegExp(source, 'gi'); rowRegexCache.set(source, r) }
  return r
}

function evaluateRowValue(fieldExpr: string, row: Record<string, any>, isFormula?: boolean): number {
  if (!fieldExpr || fieldExpr === '*') return 1

  if (!isFormula && !fieldExpr.includes('*') && !fieldExpr.includes('+') && !fieldExpr.includes('/') && !fieldExpr.includes('-')) {
    const val = getRowField(row, fieldExpr)
    const num = Number(val)
    return isNaN(num) ? 0 : num
  }

  try {
    // só as colunas que aparecem na fórmula (pelo nome inteiro ou pelo nome curto) podem ser trocadas: as outras não mudam nada
    let relevance = keyRelevanceCache.get(fieldExpr)
    if (!relevance) { relevance = new Map<string, boolean>(); keyRelevanceCache.set(fieldExpr, relevance) }
    const rowKeys: string[] = []
    for (const k of Object.keys(row)) {
      let relevant = relevance.get(k)
      if (relevant === undefined) {
        const exprLow = fieldExpr.toLowerCase()
        relevant = !!k && !k.includes('__label') && (exprLow.includes(k.toLowerCase()) || exprLow.includes((k.includes('.') ? k.split('.').pop()! : k).toLowerCase()))
        relevance.set(k, relevant)
      }
      if (relevant) rowKeys.push(k)
    }
    let expr = fieldExpr
    const sortedKeys = [...rowKeys].sort((a, b) => b.length - a.length)

    for (const key of sortedKeys) {
      if (!key || key.includes('__label')) continue
      const val = Number(row[key]) || 0
      const escaped = key.replace(/[-\\/\\\\^$*+?.()|[\\]{}]/g, '\\\\$&')
      expr = expr.replace(rowRegex(escaped), String(val))
    }

    for (const key of sortedKeys) {
      const short = key.includes('.') ? key.split('.').pop()! : key
      if (!short || short.includes('__label')) continue
      const val = Number(row[key]) || 0
      const escaped = short.replace(/[-\\/\\\\^$*+?.()|[\\]{}]/g, '\\\\$&')
      expr = expr.replace(rowRegex('\\\\b' + escaped + '\\\\b'), String(val))
    }

    return safeEvalMath(expr)
  } catch {
    return 0
  }
}

function formatDateGranularity(rawVal: any, granularity?: string): string {
  if (!rawVal) return 'N/A'
  if (!granularity) {
    if (rawVal instanceof Date) return rawVal.toLocaleDateString('pt-BR')
    return String(rawVal)
  }

  const str = String(rawVal)
  const match = str.match(/^(\\d{4})[-/](\\d{2})[-/](\\d{2})/)
  if (match) {
    const [_, y, m, d] = match
    if (granularity === 'year') return y
    if (granularity === 'month') return \`\${y}-\${m}\`
    if (granularity === 'day') return \`\${y}-\${m}-\${d}\`
  }

  const d = new Date(rawVal)
  if (!isNaN(d.getTime())) {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    if (granularity === 'year') return String(y)
    if (granularity === 'month') return \`\${y}-\${m}\`
    if (granularity === 'day') return \`\${y}-\${m}-\${day}\`
  }

  return String(rawVal)
}

function buildDenormalizedRows(
  masterTable: string,
  masterData: any[],
  joins: readonly any[],
  tablesData: Record<string, any[]>
): any[] {
  if (!masterData || masterData.length === 0) return []

  const masterTbl = masterTable.toLowerCase()

  let currentRows: any[] = masterData.map(masterRow => {
    const base: Record<string, any> = { ...masterRow }
    for (const [k, v] of Object.entries(masterRow)) {
      base[\`\${masterTbl}.\${k.toLowerCase()}\`] = v
    }
    return base
  })

  if (!joins || joins.length === 0) {
    return currentRows
  }

  const joinedTables = new Set<string>([masterTbl])
  const pendingJoins = [...joins]
  let madeProgress = true
  let iterations = 0

  while (madeProgress && pendingJoins.length > 0 && iterations < 20) {
    iterations++
    madeProgress = false

    for (let i = 0; i < pendingJoins.length; i++) {
      const j = pendingJoins[i]
      const fromTbl = (j.from || '').toLowerCase()
      const toTbl = (j.to || '').toLowerCase()

      let sourceTbl = ''
      let targetTbl = ''
      let sourceCol = ''
      let targetCol = ''

      if (joinedTables.has(fromTbl) && !joinedTables.has(toTbl)) {
        sourceTbl = fromTbl
        targetTbl = toTbl
        sourceCol = j.localKey || 'id'
        targetCol = j.foreignKey || \`\${fromTbl}_id\`
      } else if (joinedTables.has(toTbl) && !joinedTables.has(fromTbl)) {
        sourceTbl = toTbl
        targetTbl = fromTbl
        sourceCol = j.foreignKey || \`\${fromTbl}_id\`
        targetCol = j.localKey || 'id'
      }

      if (!sourceTbl || !targetTbl) continue

      const targetData = tablesData[targetTbl] || []
      const nextRows: any[] = []

      // índice da tabela alvo por chave (uma passada), em vez de varrê-la inteira para cada linha; e o enriquecimento de cada linha alvo é montado uma vez só
      const index = new Map<string, any[]>()
      for (const item of targetData) {
        const k = String(item[targetCol] ?? item[targetCol.toLowerCase()] ?? item.id)
        const bucket = index.get(k)
        if (bucket) bucket.push(item)
        else index.set(k, [item])
      }
      const prepared = new Map<any, { keys: Array<[string, string]>; displayVal: string }>()
      const merge = (row: Record<string, any>, match: any, overwrite: boolean) => {
        let p = prepared.get(match)
        if (!p) {
          p = { keys: Object.keys(match).map((k): [string, string] => [k, targetTbl + '.' + k.toLowerCase()]), displayVal: findRowDisplayValue(match) }
          prepared.set(match, p)
        }
        const enriched: Record<string, any> = { ...row }
        for (const [k, pk] of p.keys) {
          const v = match[k]
          enriched[pk] = v
          if (overwrite || enriched[k] === undefined) enriched[k] = v
        }
        if (p.displayVal) {
          enriched[targetTbl + '__label'] = p.displayVal
          enriched[sourceCol + '__label'] = p.displayVal
          enriched[sourceTbl + '.' + sourceCol + '__label'] = p.displayVal
        }
        return enriched
      }

      for (const row of currentRows) {
        const val = row[sourceTbl + '.' + sourceCol.toLowerCase()] ?? row[sourceCol] ?? row[sourceCol.toLowerCase()]
        const matches = val != null ? index.get(String(val)) : undefined

        if (!matches || matches.length === 0) {
          nextRows.push(row)
        } else if (matches.length === 1) {
          nextRows.push(merge(row, matches[0], false))
        } else {
          // 1:N (ex: pedido -> itens_pedido)
          for (const match of matches) nextRows.push(merge(row, match, true))
        }
      }

      currentRows = nextRows
      joinedTables.add(targetTbl)
      pendingJoins.splice(i, 1)
      madeProgress = true
      break
    }
  }

  return currentRows
}

function calculateWidgetData(
  widget: any,
  rows: Record<string, any>[],
  tablesData?: Record<string, any[]>
): number | Array<{ name: string; value: number }> {
  const isKpiOrGauge = widget.type === 'kpi' || widget.type === 'gauge'
  const isFormula = !!widget.useFormula || (widget.field && /[+*\\/-]/.test(widget.field))

  // KPI ou Gauge sem agrupamento (valor escalar único)
  if (isKpiOrGauge && !widget.groupBy) {
    if (widget.calc === 'COUNT') {
      return rows.length
    }
    const values = rows.map(r => evaluateRowValue(widget.field, r, isFormula)).filter(v => !isNaN(v))
    if (values.length === 0) return 0
    if (widget.calc === 'SUM') return values.reduce((a, b) => a + b, 0)
    if (widget.calc === 'AVG') return values.reduce((a, b) => a + b, 0) / (values.length || 1)
    if (widget.calc === 'MIN') return Math.min(...values)
    if (widget.calc === 'MAX') return Math.max(...values)
    return values.reduce((a, b) => a + b, 0)
  }

  // Gráficos (Bar, Line, Pie) ou KPIs/Gauges agrupados
  const groupBy = (widget.groupBy || '').trim()
  const groups: Record<string, { value: number; count: number }> = {}

  for (const row of rows) {
    let groupKey = 'N/A'

    if (groupBy) {
      const parts = groupBy.split('.')
      const colName = parts.length > 1 ? parts[1] : groupBy
      const tblName = parts.length > 1 ? parts[0].toLowerCase() : ''

      let rawGroupVal = getRowField(row, groupBy)

      if (rawGroupVal === undefined && colName) {
        rawGroupVal = getRowField(row, colName)
      }

      const labelKeyCandidates = [
        \`\${groupBy}__label\`,
        \`\${colName}__label\`,
        tblName ? \`\${tblName}__label\` : '',
        colName.endsWith('_id') ? \`\${colName.slice(0, -3)}__label\` : '',
        \`id_\${colName}__label\`
      ].filter(Boolean)

      for (const lk of labelKeyCandidates) {
        if (row[lk] != null && row[lk] !== '') {
          rawGroupVal = row[lk]
          break
        }
      }

      if (rawGroupVal != null && typeof rawGroupVal === 'string' && tablesData) {
        const isUuidOrId = /^[0-9a-fA-F-]{8,}$/.test(rawGroupVal) || /^\\d+$/.test(rawGroupVal)
        if (isUuidOrId) {
          const targetTable = tblName || (colName.endsWith('_id') ? (colName.slice(0, -3).endsWith('s') ? colName.slice(0, -3) : colName.slice(0, -3) + 's') : '')
          if (targetTable && tablesData[targetTable]) {
            const match = tablesData[targetTable].find(item => String(item.id) === String(rawGroupVal))
            if (match) {
              const disp = findRowDisplayValue(match)
              if (disp) rawGroupVal = disp
            }
          }
        }
      }

      if (rawGroupVal != null) {
        groupKey = widget.dateGranularity
          ? formatDateGranularity(rawGroupVal, widget.dateGranularity)
          : String(rawGroupVal)
      }
    }

    if (!groups[groupKey]) {
      groups[groupKey] = { value: 0, count: 0 }
    }

    const val = evaluateRowValue(widget.field, row, isFormula)
    if (widget.calc === 'COUNT') {
      groups[groupKey].value += 1
      groups[groupKey].count += 1
    } else if (widget.calc === 'SUM') {
      groups[groupKey].value += val
      groups[groupKey].count += 1
    } else if (widget.calc === 'AVG') {
      groups[groupKey].value += val
      groups[groupKey].count += 1
    } else if (widget.calc === 'MIN') {
      groups[groupKey].value = groups[groupKey].count === 0 ? val : Math.min(groups[groupKey].value, val)
      groups[groupKey].count += 1
    } else if (widget.calc === 'MAX') {
      groups[groupKey].value = groups[groupKey].count === 0 ? val : Math.max(groups[groupKey].value, val)
      groups[groupKey].count += 1
    } else {
      groups[groupKey].value += val
      groups[groupKey].count += 1
    }
  }

  let result = Object.entries(groups).map(([name, g]) => ({
    name,
    value: widget.calc === 'AVG' ? (g.value / (g.count || 1)) : g.value
  }))

  const sortMode = widget.sortBy || 'value_desc'
  if (sortMode === 'value_asc') result.sort((a, b) => a.value - b.value)
  else if (sortMode === 'label_asc') result.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  else if (sortMode === 'label_desc') result.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))
  else result.sort((a, b) => b.value - a.value)

  if (widget.limitTopN && widget.limitTopN > 0) {
    result = result.slice(0, widget.limitTopN)
  }

  return result
}

function AnalyticsLoading() {
  return (
    <div className="py-20 flex flex-col items-center justify-center gap-4 text-neutral-400 bg-white dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-[2rem]">
      <Loader2 className="w-10 h-10 animate-spin text-indigo-500" />
      <div className="text-center">
        <h3 className="text-lg font-bold text-neutral-900 dark:text-neutral-200">Conectando ao banco...</h3>
        <p className="text-sm">Buscando dados no Direct Access...</p>
      </div>
    </div>
  )
}

${relationalFilterComponents.join('\n\n')}

// ─────────────────────────────────────────────────────────────────────────────
// Analytics Content Component (Async Server Component)
// ─────────────────────────────────────────────────────────────────────────────

async function ${mn}AnalyticsContent({
  params,
}: {
  params: { [key: string]: string | undefined }
}) {
  const startDate = params?.start_date
  const endDate = params?.end_date
  const sortBy = params?.sort_by
  const sortOrder = params?.sort_order || 'asc'
  const page = Math.max(1, parseInt(params?.page || '1', 10) || 1)
  const limit = Math.max(1, parseInt(params?.limit || '${defaultItemsPerPage}', 10) || ${defaultItemsPerPage})

  // Busca paralela de todos os dados no banco
${parallelFetch}

  const tablesData: Record<string, any[]> = {
    '${route.modelTable.toLowerCase()}': masterRawData || [],
${tablesDataEntries}
  }

  const relationalOptions: Record<string, Array<{ value: string; label: string }>> = {
${[...new Map(buildOptionsCode.map(l => [(/^\s*'([^']+)'/.exec(l) || [])[1] || l, l])).values()].join('\n')}
  }

${useBiEngine ? engineAggregationCode : legacyAggregationCode}
  // Filtros da Grid de Registros
  const filteredGridData = (masterRawData || []).filter((item: any) => {
${filterFields.map(f => {
  const col = f.dbColumn.replace('.', '_')
  const rawCol = f.dbColumn
  return `    const val_${col} = params?.['${col}_filter']
    if (val_${col}) {
      const itemVal = String(item['${rawCol}'] ?? item['${col}'] ?? '').toLowerCase()
      if (!itemVal.includes(String(val_${col}).toLowerCase())) return false
    }`
}).join('\n')}
    return true
  })

  if (sortBy) {
    filteredGridData.sort((a: any, b: any) => {
      const rawCol = sortBy.replace('.', '_')
      const valA = a[sortBy] ?? a[rawCol] ?? ''
      const valB = b[sortBy] ?? b[rawCol] ?? ''
      if (typeof valA === 'number' && typeof valB === 'number') {
        return sortOrder === 'asc' ? valA - valB : valB - valA
      }
      return sortOrder === 'asc'
        ? String(valA).localeCompare(String(valB))
        : String(valB).localeCompare(String(valA))
    })
  }

  const totalRows = filteredGridData.length
  const totalPages = Math.ceil(totalRows / limit) || 1
  const paginatedData = filteredGridData.slice((page - 1) * limit, page * limit)

  const makeQuery = (newParams: Record<string, string | number | undefined>) => {
    const q = new URLSearchParams()
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== '') q.set(k, String(v))
      }
    }
    for (const [k, v] of Object.entries(newParams)) {
      if (v === undefined || v === '') q.delete(k)
      else q.set(k, String(v))
    }
    const str = q.toString()
    return str ? ('?' + str) : ''
  }

  return (
    <>
      {/* Seção BI / Analytics Client */}
      <AnalyticsClient
        title="${route.title || 'Dashboard'}"
        icon="${route.icon || 'BarChart3'}"
        widgets={WIDGETS as any}
        aggregatedData={aggregatedData}
        groups={${JSON.stringify(route.analyticsConfig?.groups || [])}}
${useBiEngine ? '        seriesData={seriesData}\n        prevData={prevData}\n        errors={widgetErrors}\n        canDrill={canDrill}\n        filters={biFilters}\n        refreshSeconds={' + (route.analyticsConfig?.refreshSeconds || 0) + '}\n        timeoutSeconds={' + (route.analyticsConfig?.timeoutSeconds || 30) + '}\n        updatedAt={biUpdatedAt || undefined}\n        initialPeriod={biPeriod ? { preset: "custom", from: biPeriod.from, to: biPeriod.to } : undefined}\n' : ''}      />

      {/* Grid de Registros (quando houver gridFields configurados) */}
      {${route.gridFields.length > 0} && (
        <div className="space-y-6 pt-4">
          {/* Tabela de Registros */}
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/50">
                    <th className="w-12 px-6 py-4">
                      <input type="checkbox" aria-label="${dict.list.select_all}" className="rounded border-neutral-300 text-indigo-600 focus:ring-indigo-500" />
                    </th>
${thCells}
                    <th className="px-6 py-4 text-[10px] font-black text-neutral-400 dark:text-neutral-500 tracking-[0.15em] whitespace-nowrap text-right">
                      AÇÕES
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/60">
                  {paginatedData.length === 0 ? (
                    <tr>
                      <td colSpan={${route.gridFields.length + 2}} className="px-6 py-12 text-center text-sm text-neutral-400">
                        Nenhum registro encontrado.
                      </td>
                    </tr>
                  ) : (
                    paginatedData.map((item: any, idx: number) => (
                      <tr key={idx} className="hover:bg-neutral-50/80 dark:hover:bg-neutral-800/40 transition-colors">
                        <td className="w-12 px-6 py-4">
                          <input type="checkbox" aria-label="${dict.list.select_row}" className="rounded border-neutral-300 text-indigo-600 focus:ring-indigo-500" />
                        </td>
${tdCells}
                        <td className="px-6 py-4 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1">
                            <Link
                              href={\`${route.path}/\${item['${primaryKey}']}\`}
                              className="p-1.5 text-neutral-400 hover:text-indigo-600 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-lg transition-all"
                              title="Editar"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </Link>
                            <DeleteButton
                              recordName={String(item['${primaryKey}'] ?? '')}
                              onDelete={async () => {
                                'use server'
                                return await delete${mn}(item['${primaryKey}'])
                              }}
                            />
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Paginação da Tabela */}
            <div className="p-4 border-t border-neutral-100 dark:border-neutral-800 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="text-xs font-black uppercase tracking-wider text-neutral-400">
                  Exibir
                </span>
                <LimitSelector currentLimit={limit} />
                <span className="text-xs font-bold text-neutral-400">
                  | Total: {totalRows}
                </span>
              </div>

              <div className="flex items-center gap-1">
                <Link
                  href={makeQuery({ page: Math.max(1, page - 1) })}
                  aria-label="${dict.list.prev_page}"
                  className={"p-2 rounded-xl border border-neutral-200 dark:border-neutral-800 transition-all " + (page <= 1 ? 'opacity-30 pointer-events-none' : 'hover:bg-neutral-100 dark:hover:bg-neutral-800')}
                >
                  <ChevronLeft className="w-4 h-4" />
                </Link>
                {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                  const p = i + 1
                  const isActive = p === page
                  return (
                    <Link
                      key={p}
                      href={makeQuery({ page: p })}
                      className={"w-8 h-8 flex items-center justify-center rounded-xl text-xs font-black transition-all " + (isActive ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20' : 'text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800')}
                    >
                      {p}
                    </Link>
                  )
                })}
                <Link
                  href={makeQuery({ page: Math.min(totalPages, page + 1) })}
                  aria-label="${dict.list.next_page}"
                  className={"p-2 rounded-xl border border-neutral-200 dark:border-neutral-800 transition-all " + (page >= totalPages ? 'opacity-30 pointer-events-none' : 'hover:bg-neutral-100 dark:hover:bg-neutral-800')}
                >
                  <ChevronRight className="w-4 h-4" />
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

export default async function ${mn}AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | undefined }>
}) {
  const params = await searchParams
  const isEmbedded = params?.embedded === 'true'

  return (
    <div className={isEmbedded ? "p-2 sm:p-4 w-full space-y-6 animate-in fade-in duration-300" : "p-6 sm:p-10 max-w-[1600px] mx-auto space-y-8 animate-in fade-in duration-500"}>
      {/* Cabeçalho da View (Fiel à Web Produção) */}
      {!isEmbedded && (
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4">
        <div className="flex items-center gap-4">
          <div className="p-3 bg-indigo-600 text-white rounded-2xl shadow-lg shadow-indigo-500/20 shrink-0">
            <DynamicIcon icon="${route.icon || 'LayoutDashboard'}" size={24} />
          </div>
          <div>
            <h1 className="text-2xl sm:text-3xl font-black text-neutral-900 dark:text-white tracking-tight">
              ${route.title}
            </h1>
            <p className="text-[10px] font-black uppercase tracking-[0.2em] text-neutral-400 mt-0.5">
              SISTEMA METABUILDER
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
${headerButtonsHtml}
        </div>
      </div>
      )}

      {/* Barra de Filtros / Argumentos da View (Oculta em modo embutido fiel à Web Produção) */}
      ${filterFields.length > 0 ? `
      {!isEmbedded && (
      <form method="GET" className="p-6 bg-neutral-50 dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-3xl shadow-inner">
        <div className="flex flex-col lg:flex-row items-end gap-6">
          <div className="flex-1 grid grid-cols-12 gap-4 w-full">
${filterInputs}
          </div>
          <div className="flex items-center gap-3 mb-[1px]">
            <button
              type="submit"
              className="h-[42px] px-8 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-bold text-xs transition-all shadow-lg shadow-indigo-500/20 flex items-center gap-2 capitalize tracking-wider active:scale-95 shrink-0"
            >
              <Search className="w-4 h-4" />
              Pesquisar
            </button>
            <Link
              href="${route.path}"
              className="h-[42px] px-6 bg-white dark:bg-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 dark:text-neutral-400 border border-neutral-200 dark:border-neutral-700 rounded-xl font-bold text-xs transition-all shadow-sm flex items-center gap-2 capitalize tracking-wider active:scale-95 shrink-0"
            >
              <RotateCcw className="w-4 h-4" />
              Limpar
            </Link>
          </div>
        </div>
      </form>
      )}` : ''}

      {/* Conteúdo Analítico dentro de Suspense Streaming */}
      <Suspense
        key={JSON.stringify(params)}
        fallback={<AnalyticsLoading />}
      >
        <${mn}AnalyticsContent params={params} />
      </Suspense>
    </div>
  )
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// Analytics Client Component Generator
// ─────────────────────────────────────────────────────────────────────────────

export function generateAnalyticsClient(route: RouteNode, ast: AppAST): string {
  // Com o motor de BI ativo o cliente recalcula os widgets pelo servidor quando o período muda
  const live = biEngineEnabled(ast)
  const liveImport = live ? "import { getBiWidgetsData, getBiRecords, exportBiXlsx } from '@/app/actions/bi'\nimport { withTimeout, BiTimeoutError } from '@/lib/bi/perf'\nimport { buildExportSheets, buildDashboardFile, captureWidgetCharts, saveBlob, type ExportFormat } from '@/lib/bi/dashboardExport'\n" : ''
  const liveEffect = live ? `
  // Interações enviadas ao servidor: só os NOMES clicados (o servidor monta as condições)
  const interactInput = () => ({
    cross: Object.entries(crossSel).map(([sourceId, name]) => ({ sourceId, name })),
    drill: drillNames,
  })

  // "Ver registros": as linhas que compõem a barra/fatia clicada
  const openRecords = (w: AnalyticsWidget, name: string) => {
    setRecordsView({ title: w.title, label: name, rows: null, error: null })
    getBiRecords(w.id, name, { period: periodRange, filters: filters || {}, groupPeriods, ownPeriods, interact: interactInput() })
      .then(r => setRecordsView(prev => (prev ? { ...prev, rows: r.rows || null, error: r.error || null } : prev)))
      .catch(() => setRecordsView(prev => (prev ? { ...prev, rows: null, error: 'Não foi possível carregar os registros' } : prev)))
  }

  // Busca os widgets no servidor. "fresh" ignora o cache do servidor; o tempo limite cobre também a rede
  const fetchedSig = useRef<Record<string, string>>({})
  const reqSeq = useRef<Record<string, number>>({})
  const fetchWidgets = (ids: string[], fresh = false) => {
    if (ids.length === 0) return
    const seq: Record<string, number> = {}
    for (const id of ids) { reqSeq.current[id] = (reqSeq.current[id] || 0) + 1; seq[id] = reqSeq.current[id] }
    setLoadingIds(prev => { const next = { ...prev }; for (const id of ids) next[id] = true; return next })
    withTimeout(getBiWidgetsData(ids, { period: periodRange, filters: filters || {}, groupPeriods, ownPeriods, interact: interactInput(), fresh }), (timeoutSeconds + 5) * 1000)
      .then(res => {
        const fresh = ids.filter(id => reqSeq.current[id] === seq[id])
        setAggregatedData(prev => { const next = { ...prev }; for (const id of fresh) if (res[id]) next[id] = res[id].data; return next })
        setSeriesData(prev => { const next = { ...prev }; for (const id of fresh) { if (res[id]?.series) next[id] = res[id].series as any; else delete next[id] } return next })
        setPrevData(prev => {
          const next = { ...prev }
          for (const id of fresh) {
            const r = res[id]
            if (r && r.prev !== undefined && r.prevRange) next[id] = { value: r.prev, from: r.prevRange.from, to: r.prevRange.to }
            else delete next[id]
          }
          return next
        })
        setCanDrillMap(prev => { const next = { ...prev }; for (const id of fresh) next[id] = !!res[id]?.canDrill; return next })
        setCrossIgnoredMap(prev => { const next = { ...prev }; for (const id of fresh) next[id] = !!res[id]?.crossIgnored; return next })
        setErrors(prev => { const next = { ...prev }; for (const id of fresh) { if (res[id]?.error) next[id] = res[id].error as string; else delete next[id] } return next })
        const stamps = fresh.map(id => res[id]?.updatedAt || 0)
        const newest = Math.max(0, ...stamps)
        if (newest) setUpdatedAt(newest)
      })
      .catch(err => {
        const msg = err instanceof BiTimeoutError ? 'Tempo esgotado: o servidor demorou para responder.' : 'Não foi possível atualizar este widget'
        setErrors(prev => { const next = { ...prev }; for (const id of ids) if (reqSeq.current[id] === seq[id]) next[id] = msg; return next })
      })
      .finally(() => {
        setLoadingIds(prev => { const next = { ...prev }; for (const id of ids) if (reqSeq.current[id] === seq[id]) delete next[id]; return next })
      })
  }

  // Recalcula só os widgets cujo período, caminho de drill ou filtro cruzado mudou (os dados iniciais já vieram do servidor)
  useEffect(() => {
    const ids: string[] = []
    for (const w of widgets) {
      const sig = JSON.stringify([widgetPeriod(w), drillNames[w.id] || [], specOf(w).cross_target ? crossSel : null])
      if (fetchedSig.current[w.id] === undefined) { fetchedSig.current[w.id] = sig; continue }
      if (fetchedSig.current[w.id] !== sig) { fetchedSig.current[w.id] = sig; ids.push(w.id) }
    }
    fetchWidgets(ids)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodRange, groupPeriods, ownPeriods, crossSel, drillNames])

  // Atualizar agora, tentar de novo e atualização automática (só com a aba visível)
  const refreshAll = () => fetchWidgets(widgets.map(w => w.id), true)
  const retryWidget = (id: string) => fetchWidgets([id], true)
  const refreshRef = useRef(refreshAll)
  refreshRef.current = refreshAll
  useEffect(() => {
    if (!refreshSeconds) return
    const timer = setInterval(() => { if (document.visibilityState === 'visible') refreshRef.current() }, refreshSeconds * 1000)
    return () => clearInterval(timer)
  }, [refreshSeconds])

  // Exportar o painel como está na tela: Excel (montado no servidor), CSV, JSON e PDF (com a imagem dos gráficos). Baixa direto no navegador.
  const [exportOpen, setExportOpen] = useState(false)
  const [exportBusy, setExportBusy] = useState<string | null>(null)
  const [exportMsg, setExportMsg] = useState<string | null>(null)
  const exportXlsx = async (sheets: { name: string; rows: (string | number)[][] }[]) => {
    const r = await exportBiXlsx(sheets)
    if (!r.ok) throw new Error(r.error)
    const bin = atob(r.base64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  }
  const exportDashboard = async (format: ExportFormat) => {
    setExportOpen(false)
    const sheets = buildExportSheets(widgets as any[], aggregatedData, seriesData, { summary: 'Resumo', indicator: 'Indicador', value: 'Valor', name: 'Nome', untitled: 'Sem título' })
    if (sheets.length === 0) { setExportMsg('Nada para exportar ainda: aguarde os indicadores carregarem.'); return }
    setExportBusy(format)
    setExportMsg(null)
    try {
      const now = new Date()
      const charts = format === 'pdf' ? await captureWidgetCharts(document, sheets.map(s => s.widgetId).filter((x): x is string => !!x)) : {}
      const file = await buildDashboardFile(format, { title: title || 'Painel', subtitle: 'Gerado em ' + now.toLocaleString('pt-BR'), generatedAt: now.toISOString(), sheets, charts, xlsx: exportXlsx })
      saveBlob(file)
    } catch (e: any) {
      setExportMsg((e && e.message) || 'Não foi possível exportar o painel.')
    } finally {
      setExportBusy(null)
    }
  }
` : `
  // sem o motor de SQL (Supabase) não há como consultar os registros
  const openRecords = (_w: AnalyticsWidget, _name: string) => {}
  const refreshAll = () => {}
  const retryWidget = (_id: string) => {}
  // sem o motor de SQL o painel não exporta (o botão fica fora da tela: o trecho abaixo nunca aparece)
  const exportOpen = false
  const setExportOpen = (_v: any) => {}
  const exportBusy: string | null = null
  const exportMsg: string | null = null
  const exportDashboard = async (_format: string) => {}
`

  return `'use client'

${liveImport}import React, { useState, useEffect, useMemo, useRef } from 'react'
import { PERIOD_PRESETS, resolvePeriod, resolveWidgetPeriod, effectivePeriodMode, type PeriodRange } from '@/lib/bi/period'
import { sectionsOf, groupLabel, type BiGroup } from '@/lib/bi/groups'
import { SCALE_PRESETS, presetOf, spanFor, type ScaleKey } from '@/lib/bi/scaleLayout'
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  AreaChart,
  Area,
  LabelList,
} from 'recharts'
import {
  BarChart3,
  PieChart as PieChartIcon,
  TrendingUp,
  Activity,
  Gauge as GaugeIcon,
  Search,
  Plus,
  Minimize2,
  Grid3x3,
  Maximize2,
  MousePointer2,
  LayoutGrid,
  ZoomIn,
  ChevronDown,
  Loader2,
  X,
  Filter,
  CornerUpLeft,
  Table2,
  RefreshCw,
} from 'lucide-react'

interface AnalyticsWidget {
  id: string
  title: string
  type: 'kpi' | 'bar' | 'pie' | 'line' | 'gauge' | string
  modelId: string
  field: string
  calc: string
  groupBy?: string
  width?: 'full' | 'half' | 'third' | 'quarter' | string
  dateGranularity?: string
  sortBy?: string
  limitTopN?: number
  gaugeMin?: number
  gaugeMax?: number
  gaugeTarget?: number
  gaugeStart?: number
  gaugeEnd?: number
  useFormula?: boolean
  /** widget original do projeto (série, comparação...) */
  spec?: any
  color?: string
  format?: string
  decimals?: number
  currency?: string
  showLabels?: boolean
  highlightMax?: boolean
  orientation?: string
}

interface AnalyticsClientProps {
  title: string
  icon?: string
  widgets: AnalyticsWidget[]
  aggregatedData: Record<string, any>
  /** gráficos segmentados: tabela com uma coluna por série */
  seriesData?: Record<string, { rows: any[]; keys: string[] }>
  /** KPIs com comparação: valor e intervalo do período anterior */
  prevData?: Record<string, { value: number; from: string; to: string }>
  /** widgets que falharam: mensagem para o usuário */
  errors?: Record<string, string>
  /** widgets que ainda têm um próximo nível para detalhar */
  canDrill?: Record<string, boolean>
  /** agrupamentos de widgets (a ordem é a da tela) */
  groups?: BiGroup[]
  /** filtros da tela (já aplicados nos dados iniciais; reenviados ao recalcular) */
  filters?: Record<string, string>
  /** período com que a página foi renderizada */
  initialPeriod?: { preset: string; from: string; to: string }
  /** atualização automática, em segundos (0 = desligada) */
  refreshSeconds?: number
  /** tempo máximo de espera de cada indicador, em segundos */
  timeoutSeconds?: number
  /** quando os dados iniciais foram lidos do banco (epoch ms) */
  updatedAt?: number
}

type PeriodChoiceState = { preset: string; from: string; to: string }

const PALETTE = [
  '#6366f1',
  '#8b5cf6',
  '#ec4899',
  '#f43f5e',
  '#f59e0b',
  '#10b981',
  '#06b6d4',
  '#3b82f6',
]

function cn(...classes: (string | boolean | undefined | null)[]) {
  return classes.filter(Boolean).join(' ')
}

export function AnalyticsClient({
  title,
  icon = 'BarChart3',
  widgets,
  aggregatedData: initialAggregated,
  seriesData: initialSeries,
  prevData: initialPrev,
  errors: initialErrors,
  canDrill: initialCanDrill,
  groups,
  filters,
  initialPeriod,
  refreshSeconds = 0,
  timeoutSeconds = 30,
  updatedAt: initialUpdatedAt,
}: AnalyticsClientProps) {
  const [mounted, setMounted] = useState(false)
  const [isEditMode, setIsEditMode] = useState(false)
  const [expandedWidgetId, setExpandedWidgetId] = useState<string | null>(null)
  // Escala: muda a densidade do painel (cards por linha, altura, gráficos), não só o zoom
  const [scaleKey, setScaleKey] = useState<ScaleKey>('normal')
  const preset = presetOf(scaleKey)

  // Resultados (iniciais do servidor; atualizados quando o período muda)
  const [aggregatedData, setAggregatedData] = useState<Record<string, any>>(initialAggregated)
  const [seriesData, setSeriesData] = useState<Record<string, { rows: any[]; keys: string[] }>>(initialSeries || {})
  const [prevData, setPrevData] = useState<Record<string, { value: number; from: string; to: string }>>(initialPrev || {})
  const [errors, setErrors] = useState<Record<string, string>>(initialErrors || {})
  const [loadingIds, setLoadingIds] = useState<Record<string, boolean>>({})
  const [updatedAt, setUpdatedAt] = useState<number | null>(initialUpdatedAt || null)

  // Período: barra do painel, barra de cada grupo e seletor próprio de cada widget
  const groupList = groups || []
  const groupIds = groupList.map(g => g.id)
  const [period, setPeriod] = useState<PeriodChoiceState>(initialPeriod || { preset: 'all', from: '', to: '' })
  const [groupPeriods, setGroupPeriods] = useState<Record<string, PeriodChoiceState>>({})
  const [ownPeriods, setOwnPeriods] = useState<Record<string, PeriodChoiceState>>({})
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const periodRange = useMemo(() => resolvePeriod(period.preset, { from: period.from, to: period.to }), [period])
  const specOf = (w: AnalyticsWidget) => w.spec || { id: w.id }
  const widgetPeriod = (w: AnalyticsWidget): PeriodRange | null =>
    resolveWidgetPeriod(specOf(w), { panel: periodRange, groupIds, groupPeriods, ownPeriods })
  const modeOf = (w: AnalyticsWidget) => effectivePeriodMode(specOf(w), groupIds)

  // Interações: filtro cruzado e drill-down (só com o motor de BI, porque o servidor refaz a consulta)
  const [crossSel, setCrossSel] = useState<Record<string, string>>({})
  const [drillNames, setDrillNames] = useState<Record<string, string[]>>({})
  const [canDrillMap, setCanDrillMap] = useState<Record<string, boolean>>(initialCanDrill || {})
  const [crossIgnoredMap, setCrossIgnoredMap] = useState<Record<string, boolean>>({})
  const [pointMenu, setPointMenu] = useState<{ x: number; y: number; name: string; actions: { key: string; label: string; run: () => void }[] } | null>(null)
  const [recordsView, setRecordsView] = useState<{ title: string; label: string; rows: any[] | null; error: string | null } | null>(null)
  const hasCrossTargets = widgets.some(w => !!specOf(w).cross_target)
  const canClick = (w: AnalyticsWidget) => {
    const sp = specOf(w)
    return ${live ? 'true' : 'false'} && !!sp.group_by && ((!!sp.cross_source && hasCrossTargets) || (!!sp.drill_detail && !!canDrillMap[w.id]) || !!sp.drill_records)
  }
  const onPoint = (w: AnalyticsWidget, name: string, ev?: any) => {
    if (!canClick(w)) return
    const sp = specOf(w)
    const actions: { key: string; label: string; run: () => void }[] = []
    if (sp.cross_source && hasCrossTargets) {
      const active = crossSel[w.id] === name
      actions.push({
        key: 'cross',
        label: active ? 'Limpar o filtro dos outros gráficos' : 'Filtrar os outros gráficos por "' + name + '"',
        run: () => setCrossSel(prev => { const next = { ...prev }; if (next[w.id] === name) delete next[w.id]; else next[w.id] = name; return next }),
      })
    }
    if (sp.drill_detail && canDrillMap[w.id]) {
      actions.push({ key: 'drill', label: 'Detalhar "' + name + '"', run: () => setDrillNames(prev => ({ ...prev, [w.id]: [...(prev[w.id] || []), name] })) })
    }
    if (sp.drill_records) actions.push({ key: 'records', label: 'Ver os registros de "' + name + '"', run: () => openRecords(w, name) })
    if (actions.length === 0) return
    if (actions.length === 1) { actions[0].run(); return }
    const x = Math.min(Number(ev?.clientX ?? window.innerWidth / 2), window.innerWidth - 280)
    const y = Math.min(Number(ev?.clientY ?? window.innerHeight / 2), window.innerHeight - (actions.length * 44 + 24))
    setPointMenu({ x: Math.max(8, x), y: Math.max(8, y), name, actions })
  }
  // Quem foi clicado, a partir do estado que o recharts entrega no onClick do gráfico
  const chartClick = (w: AnalyticsWidget, data: any[]) => (state: any, ev: any) => {
    const i = Number(state?.activeTooltipIndex ?? state?.activeIndex)
    const name = Number.isInteger(i) && data[i] ? String(data[i].name) : state?.activeLabel !== undefined ? String(state.activeLabel) : null
    if (name !== null) onPoint(w, name, ev)
  }
  const clickStyle = (w: AnalyticsWidget) => (canClick(w) ? { cursor: 'pointer' } : undefined)
  // esmaece as barras/fatias que não são o valor filtrado
  const dimOf = (w: AnalyticsWidget, name: any) => (crossSel[w.id] !== undefined && crossSel[w.id] !== String(name) ? 0.3 : 1)
  // sem o motor de BI (Supabase) não há como recalcular por período: as barras não aparecem
  const hasPeriod = (w: AnalyticsWidget) => ${live ? 'true' : 'false'} && !!specOf(w).period_field
  const followsPanel = (w: AnalyticsWidget) => hasPeriod(w) && modeOf(w) === 'panel'
  const day = (d: string) => d.split('-').reverse().join('/')

  useEffect(() => {
    setMounted(true)
  }, [])
${liveEffect}

  const scaleIcons: Record<ScaleKey, React.ReactNode> = {
    small: <Minimize2 className="w-3.5 h-3.5" />,
    medium: <Grid3x3 className="w-3.5 h-3.5" />,
    normal: <LayoutGrid className="w-3.5 h-3.5" />,
    large: <Maximize2 className="w-3.5 h-3.5" />,
    xl: <ZoomIn className="w-3.5 h-3.5" />,
  }
  const scales = SCALE_PRESETS.map(pr => ({ key: pr.key, icon: scaleIcons[pr.key], label: pr.label }))

  // Rótulo do campo do widget (igual ao do painel): fórmula, tabela toda ou a coluna
  const fieldLabel = (w: AnalyticsWidget): string => {
    if (w.spec?.use_formula || w.useFormula) return 'fórmula'
    if (!w.field || w.field === '*') return 'toda tabela'
    return w.field.split('.').pop() as string
  }

  const formatNumber = (val: any) => {
    const num = Number(val)
    if (isNaN(num)) return String(val ?? '-')
    return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(num)
  }

  // Formatação por widget (mesma lógica do app web): number | currency | currency_compact | compact | percent
  const BI_COLORS: Record<string, string> = { indigo: '#6366f1', emerald: '#10b981', sky: '#0ea5e9', violet: '#8b5cf6', amber: '#f59e0b', rose: '#f43f5e', slate: '#64748b' }
  const biColor = (c?: string) => BI_COLORS[c || ''] || '#6366f1'
  const fmt = (val: any, widget: AnalyticsWidget, axis = false): string => {
    if (val === null || val === undefined || val === '') return ''
    const num = Number(val)
    if (!Number.isFinite(num)) return String(val)
    // compatibilidade: sem formato definido, campos "preco" continuam saindo como moeda
    let format = widget.format || (widget.field && widget.field.toLowerCase().includes('preco') ? 'currency' : 'number')
    if (axis) {
      if (format === 'currency') format = 'currency_compact'
      else if (format === 'number') format = 'compact'
    }
    const dec = typeof widget.decimals === 'number' ? Math.max(0, Math.min(6, Math.trunc(widget.decimals))) : undefined
    try {
      if (format === 'currency') return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: dec ?? 2, maximumFractionDigits: dec ?? 2 }).format(num)
      if (format === 'currency_compact') return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', notation: 'compact', compactDisplay: 'short', maximumFractionDigits: axis ? Math.min(dec ?? 1, 1) : (dec ?? 1) }).format(num)
      if (format === 'compact') return new Intl.NumberFormat('pt-BR', { notation: 'compact', compactDisplay: 'short', maximumFractionDigits: axis ? Math.min(dec ?? 1, 1) : (dec ?? 1) }).format(num)
      if (format === 'percent') return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: dec ?? 1 }).format(num) + '%'
      return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: dec ?? 2, minimumFractionDigits: dec ?? 0 }).format(num)
    } catch {
      return String(num)
    }
  }

  // ── Renderizador de Gauge Radial ──
  const renderGauge = (val: number, widget: AnalyticsWidget, isExpanded = false) => {
    const min = widget.gaugeMin ?? 0
    const target = widget.gaugeTarget ?? 70
    const scaleStart = widget.gaugeStart ?? 0
    const scaleEnd = widget.gaugeEnd ?? 100
    const rawVal = typeof val === 'number' ? val : 0
    const percentage = Math.min(Math.max(((rawVal - scaleStart) / (scaleEnd - scaleStart)) * 100, 0), 100)
    const radius = isExpanded ? 90 : 60
    const strokeWidth = isExpanded ? 16 : 10
    const circumference = Math.PI * radius
    const rotation = -90 + (percentage / 100) * 180
    const isBelowMin = rawVal < min
    const isInRange = rawVal >= min && rawVal < target
    const uniqueId = \`gauge-\${widget.id}\`
    const viewBox = isExpanded ? '0 0 240 140' : '0 0 160 100'
    const cx = isExpanded ? 120 : 80
    const cy = isExpanded ? 110 : 80

    return (
      <div className="flex flex-col items-center justify-center p-4">
        <div className="relative overflow-hidden" style={{ width: isExpanded ? 240 : 160, height: isExpanded ? 130 : 90 }}>
          <svg viewBox={viewBox} className="w-full h-full">
            <defs>
              <linearGradient id={\`grad-red-\${uniqueId}\`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#ef4444" />
                <stop offset="100%" stopColor="#991b1b" />
              </linearGradient>
              <linearGradient id={\`grad-amber-\${uniqueId}\`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#f59e0b" />
                <stop offset="100%" stopColor="#92400e" />
              </linearGradient>
              <linearGradient id={\`grad-green-\${uniqueId}\`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#10b981" />
                <stop offset="100%" stopColor="#064e3b" />
              </linearGradient>
            </defs>
            <circle
              cx={cx}
              cy={cy}
              r={radius}
              fill="none"
              strokeWidth={strokeWidth}
              strokeDasharray={\`\${circumference} \${circumference}\`}
              strokeDashoffset={0}
              transform={\`rotate(180 \${cx} \${cy})\`}
              className="text-neutral-100 dark:text-neutral-800 stroke-current"
            />
            <circle
              cx={cx}
              cy={cy}
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth={strokeWidth}
              strokeDasharray={\`\${(percentage / 100) * circumference} 1000\`}
              strokeDashoffset={0}
              strokeLinecap="round"
              transform={\`rotate(180 \${cx} \${cy})\`}
              className={\`transition-all duration-1000 ease-out \${
                isBelowMin ? 'text-red-500' : isInRange ? 'text-amber-500' : 'text-emerald-500'
              }\`}
            />
            <g transform={\`rotate(\${rotation} \${cx} \${cy})\`} style={{ filter: 'drop-shadow(0px 2px 3px rgba(0,0,0,0.3))' }}>
              <path
                d={\`M \${cx - (isExpanded ? 4 : 2)} \${cy} L \${cx} \${cy - radius} L \${cx + (isExpanded ? 4 : 2)} \${cy} Z\`}
                fill={isBelowMin ? \`url(#grad-red-\${uniqueId})\` : isInRange ? \`url(#grad-amber-\${uniqueId})\` : \`url(#grad-green-\${uniqueId})\`}
                className="transition-all duration-1000 ease-out"
              />
              <circle cx={cx} cy={cy} r={isExpanded ? 6 : 4} className="fill-neutral-900 dark:fill-white" />
            </g>
          </svg>
          <div className="absolute left-1/2 -translate-x-1/2 text-center pointer-events-none" style={{ top: isExpanded ? '55%' : '45%' }}>
            <span className="text-xl sm:text-2xl font-black text-neutral-900 dark:text-white">
              {fmt(rawVal, widget)}
            </span>
          </div>
        </div>
        <div className="mt-2 flex items-center justify-between w-full max-w-[200px] text-[10px] font-bold text-neutral-400">
          <span>Min: {min}</span>
          <span className="text-emerald-500 font-black">Alvo: {target}</span>
          <span>Max: {scaleEnd}</span>
        </div>
      </div>
    )
  }

  // ── Renderizador de KPI ──
  const renderKpi = (val: any, widget: AnalyticsWidget, isExpanded = false) => {
    if (Array.isArray(val)) {
      return (
        <div className="grid grid-cols-2 gap-3 p-2 max-h-[280px] overflow-y-auto custom-scrollbar">
          {val.map((item, idx) => (
            <div key={idx} className="p-3 bg-neutral-50 dark:bg-neutral-800/40 rounded-2xl border border-neutral-100 dark:border-neutral-800">
              <span className="text-[10px] font-black uppercase text-neutral-400 block truncate">{item.name}</span>
              <span className="text-xl font-black text-neutral-900 dark:text-white mt-1 block">
                {fmt(item.value, widget)}
              </span>
            </div>
          ))}
        </div>
      )
    }

    const num = Number(val)
    const formatted = fmt(num, widget)
    const kpiLen = formatted.length

    return (
      <div className="flex flex-col items-center justify-center p-6 text-center">
        <span className={\`font-black tracking-tight text-neutral-900 dark:text-white transition-all \${
          isExpanded
            ? (kpiLen > 14 ? 'text-5xl' : kpiLen > 10 ? 'text-6xl' : 'text-7xl')
            : (kpiLen > 14 ? 'text-3xl' : kpiLen > 10 ? 'text-4xl' : kpiLen > 8 ? 'text-4xl sm:text-5xl' : 'text-5xl sm:text-6xl')
        }\`}>
          {formatted}
        </span>
        <div className="mt-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 text-[10px] font-black tracking-wider uppercase">
          <Activity className="w-3 h-3" />
          {widget.calc} / {fieldLabel(widget)}
        </div>
        {widget.spec?.compare_previous && prevData?.[widget.id] && (() => {
          const prev = prevData[widget.id]
          const cur = Number.isFinite(num) ? num : 0
          const up = cur >= prev.value
          const good = widget.spec?.compare_invert ? !up : up
          const pct = prev.value === 0 ? null : ((cur - prev.value) / Math.abs(prev.value)) * 100
          // 99,96% não pode aparecer como "100%": só mostramos 100% quando for exatamente isso
          const absPct = pct === null ? 0 : Math.abs(pct)
          const shownPct = absPct < 100 && Math.round(absPct * 10) / 10 >= 100 ? 99.9 : absPct
          const day = (d: string) => d.split('-').reverse().join('/')
          return (
            <div className="mt-3 flex flex-col items-center gap-0.5">
              {pct === null ? (
                <span className="text-[10px] font-bold text-neutral-400 text-center">sem dados no período anterior ({day(prev.from)} – {day(prev.to)})</span>
              ) : (
                <>
                  <span className={cn('text-sm font-black tracking-tight', good ? 'text-emerald-500' : 'text-red-500')}>
                    {up ? '▲' : '▼'} {new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(shownPct)}%
                  </span>
                  <span className="text-[10px] font-bold text-neutral-400 text-center">
                    vs {day(prev.from)} – {day(prev.to)}: {fmt(prev.value, widget)}
                  </span>
                </>
              )}
            </div>
          )
        })()}
      </div>
    )
  }

  // ── Renderizador de Gráficos (Bar, Line, Pie) ──
  const renderChartContent = (widget: AnalyticsWidget, isExpanded = false) => {
    if (loadingIds[widget.id]) {
      return <div className="flex-1 flex items-center justify-center p-8"><Loader2 className="w-8 h-8 animate-spin text-indigo-600" /></div>
    }
    if (errors?.[widget.id]) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center text-xs font-bold text-red-400 px-4">
          <span>{errors[widget.id]}</span>
          {${live ? 'true' : 'false'} && (
            <button type="button" onClick={() => retryWidget(widget.id)} className="flex items-center gap-1 px-3 py-1 rounded-lg border border-red-200 dark:border-red-900/50 text-[9px] font-black uppercase tracking-widest text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30">
              <RefreshCw className="w-3 h-3" /> Tentar de novo
            </button>
          )}
        </div>
      )
    }
    const data = aggregatedData[widget.id]
    if (data === undefined || data === null) {
      return <div className="flex-1 flex items-center justify-center text-xs font-bold text-neutral-400">Sem dados disponíveis</div>
    }

    if (widget.type === 'kpi') return renderKpi(data, widget, isExpanded)
    if (widget.type === 'gauge') return renderGauge(data, widget, isExpanded)

    const chartData = Array.isArray(data) ? data : []
    const height = isExpanded ? 400 : preset.chartHeight

    if (chartData.length === 0) {
      return <div className="flex-1 flex items-center justify-center text-xs font-bold text-neutral-400">Nenhum registro para o período</div>
    }

    const primary = biColor(widget.color)
    const tick = { fontSize: 10, fontWeight: 700, fill: '#888888' }
    const tooltipStyle = { borderRadius: '1rem', border: '1px solid #ffffff20', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', backgroundColor: '#18181b', color: '#fff' }
    const tooltipFormatter = (value: any) => [fmt(value, widget), widget.calc]
    const axisFormatter = (value: any) => fmt(value, widget, true)
    const labelStyle = { fontSize: 10, fontWeight: 800, fill: '#888888' }
    const maxValue = Math.max(...chartData.map((r: any) => Number(r.value) || 0))
    const barFill = (value: any) => (widget.highlightMax && (Number(value) || 0) !== maxValue ? primary + '66' : primary)
    const horizontal = widget.type === 'bar' && widget.orientation === 'horizontal'
    const shortName = (v: any) => { const t = String(v); return t.length > 16 ? t.slice(0, 15) + '…' : t }
    const total = chartData.reduce((acc: number, r: any) => acc + (Number(r.value) || 0), 0)
    const gradId = 'bi-grad-' + widget.id

    // Gráfico segmentado (segunda dimensão): uma série por cor, empilhada quando configurado
    const seg = seriesData?.[widget.id]
    if (seg && seg.rows.length > 0 && (widget.type === 'bar' || widget.type === 'line' || widget.type === 'area')) {
      const stackId = widget.spec?.stacked ? 'stack' : undefined
      const common = (
        <>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#88888820" />
          <XAxis dataKey="name" axisLine={false} tickLine={false} tick={tick} tickFormatter={shortName} interval={0} />
          <YAxis axisLine={false} tickLine={false} tick={tick} tickFormatter={axisFormatter} />
          <Tooltip contentStyle={tooltipStyle} formatter={(value: any, name: any) => [fmt(value, widget), name]} />
          <Legend iconType="circle" wrapperStyle={{ fontSize: '10px', fontWeight: 800 }} />
        </>
      )
      return (
        <div className="w-full mt-2 relative" style={{ height }}>
          <ResponsiveContainer width="100%" height="100%">
            {widget.type === 'bar' ? (
              <BarChart data={seg.rows} margin={{ top: 10, right: 10, left: -10, bottom: 0 }} onClick={chartClick(widget, seg.rows)} style={clickStyle(widget)}>
                {common}
                {seg.keys.map((k, i) => (
                  <Bar key={k} dataKey={k} stackId={stackId} fill={PALETTE[i % PALETTE.length]} radius={stackId ? 0 : [6, 6, 0, 0]} />
                ))}
              </BarChart>
            ) : widget.type === 'line' ? (
              <LineChart data={seg.rows} margin={{ top: 10, right: 10, left: -10, bottom: 0 }} onClick={chartClick(widget, seg.rows)} style={clickStyle(widget)}>
                {common}
                {seg.keys.map((k, i) => (
                  <Line key={k} type="monotone" dataKey={k} stroke={PALETTE[i % PALETTE.length]} strokeWidth={3} dot={{ r: 3 }} />
                ))}
              </LineChart>
            ) : (
              <AreaChart data={seg.rows} margin={{ top: 10, right: 10, left: -10, bottom: 0 }} onClick={chartClick(widget, seg.rows)} style={clickStyle(widget)}>
                {common}
                {seg.keys.map((k, i) => (
                  <Area key={k} type="monotone" dataKey={k} stackId={stackId} stroke={PALETTE[i % PALETTE.length]} fill={PALETTE[i % PALETTE.length] + '55'} strokeWidth={2} />
                ))}
              </AreaChart>
            )}
          </ResponsiveContainer>
        </div>
      )
    }

    return (
      <div className="w-full mt-2 relative" style={{ height }}>
        {widget.type === 'pie' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none" style={{ paddingBottom: 36 }}>
            <span className="text-[9px] font-black uppercase tracking-widest text-neutral-400">Total</span>
            <span className="text-xl font-black tracking-tighter text-neutral-900 dark:text-white">{fmt(total, widget, true)}</span>
          </div>
        )}
        <ResponsiveContainer width="100%" height="100%">
          {widget.type === 'bar' ? (
            <BarChart data={chartData} layout={horizontal ? 'vertical' : 'horizontal'} margin={{ top: widget.showLabels ? 18 : 10, right: horizontal && widget.showLabels ? 56 : 10, left: horizontal ? 0 : -10, bottom: 0 }} onClick={chartClick(widget, chartData)} style={clickStyle(widget)}>
              <CartesianGrid strokeDasharray="3 3" vertical={horizontal} horizontal={!horizontal} stroke="#88888820" />
              {horizontal ? (
                <>
                  <XAxis type="number" axisLine={false} tickLine={false} tick={tick} tickFormatter={axisFormatter} />
                  <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tick={tick} width={112} tickFormatter={shortName} />
                </>
              ) : (
                <>
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={tick} tickFormatter={shortName} interval={0} />
                  <YAxis axisLine={false} tickLine={false} tick={tick} tickFormatter={axisFormatter} />
                </>
              )}
              <Tooltip cursor={{ fill: '#88888810' }} contentStyle={tooltipStyle} formatter={tooltipFormatter} />
              <Bar dataKey="value" radius={horizontal ? [0, 8, 8, 0] : [8, 8, 0, 0]}>
                {chartData.map((r: any, i: number) => (
                  <Cell key={'bar-' + i} fill={barFill(r.value)} fillOpacity={dimOf(widget, r.name)} />
                ))}
                {widget.showLabels && <LabelList dataKey="value" position={horizontal ? 'right' : 'top'} formatter={axisFormatter} style={labelStyle} />}
              </Bar>
            </BarChart>
          ) : widget.type === 'line' ? (
            <LineChart data={chartData} margin={{ top: widget.showLabels ? 22 : 10, right: 10, left: -10, bottom: 0 }} onClick={chartClick(widget, chartData)} style={clickStyle(widget)}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#88888820" />
              <XAxis dataKey="name" axisLine={false} tickLine={false} tick={tick} tickFormatter={shortName} interval={0} />
              <YAxis axisLine={false} tickLine={false} tick={tick} tickFormatter={axisFormatter} />
              <Tooltip contentStyle={tooltipStyle} formatter={tooltipFormatter} />
              <Line type="monotone" dataKey="value" stroke={primary} strokeWidth={3} dot={{ r: 4, fill: primary }} activeDot={{ r: 6 }}>
                {widget.showLabels && <LabelList dataKey="value" position="top" formatter={axisFormatter} style={labelStyle} />}
              </Line>
            </LineChart>
          ) : widget.type === 'area' ? (
            <AreaChart data={chartData} margin={{ top: widget.showLabels ? 22 : 10, right: 10, left: -10, bottom: 0 }} onClick={chartClick(widget, chartData)} style={clickStyle(widget)}>
              <defs>
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={primary} stopOpacity={0.45} />
                  <stop offset="100%" stopColor={primary} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#88888820" />
              <XAxis dataKey="name" axisLine={false} tickLine={false} tick={tick} tickFormatter={shortName} interval={0} />
              <YAxis axisLine={false} tickLine={false} tick={tick} tickFormatter={axisFormatter} />
              <Tooltip contentStyle={tooltipStyle} formatter={tooltipFormatter} />
              <Area type="monotone" dataKey="value" stroke={primary} strokeWidth={3} fill={'url(#' + gradId + ')'}>
                {widget.showLabels && <LabelList dataKey="value" position="top" formatter={axisFormatter} style={labelStyle} />}
              </Area>
            </AreaChart>
          ) : (
            <PieChart>
              <Pie
                data={chartData}
                innerRadius={height * 0.24}
                outerRadius={height * 0.36}
                paddingAngle={chartData.length > 1 ? 4 : 0}
                dataKey="value"
                label={widget.showLabels ? ((e: any) => (total > 0 ? Math.round((Number(e.value) / total) * 100) + '%' : '')) : false}
                labelLine={false}
                onClick={(entry: any, _i: number, ev: any) => onPoint(widget, String(entry?.name ?? entry?.payload?.name), ev)}
                style={clickStyle(widget)}
              >
                {chartData.map((r: any, index: number) => (
                  <Cell key={'cell-' + index} fill={PALETTE[index % PALETTE.length]} fillOpacity={dimOf(widget, r.name)} />
                ))}
              </Pie>
              <Tooltip contentStyle={tooltipStyle} formatter={tooltipFormatter} />
              <Legend
                verticalAlign="bottom"
                height={36}
                iconType="circle"
                wrapperStyle={{ fontSize: '10px', fontWeight: 800, textTransform: 'uppercase' }}
                formatter={(name: any, entry: any) => {
                  const v = Number(entry?.payload?.value) || 0
                  const pct = total > 0 ? ' (' + Math.round((v / total) * 100) + '%)' : ''
                  return shortName(name) + ' · ' + fmt(v, widget, true) + pct
                }}
              />
            </PieChart>
          )}
        </ResponsiveContainer>
      </div>
    )
  }

  // Classes por número de colunas (de 12), escritas por extenso para o Tailwind gerá-las
  const COL_CLASS: Record<number, string> = {
    2: 'col-span-12 sm:col-span-6 lg:col-span-2',
    3: 'col-span-12 sm:col-span-6 lg:col-span-3',
    4: 'col-span-12 sm:col-span-6 lg:col-span-4',
    6: 'col-span-12 lg:col-span-6',
    12: 'col-span-12',
  }
  const BOX: Record<ScaleKey, { compact: string; full: string; pad: string; gap: string }> = {
    small: { compact: 'min-h-[110px]', full: 'min-h-[210px]', pad: 'p-3', gap: 'gap-3' },
    medium: { compact: 'min-h-[145px]', full: 'min-h-[275px]', pad: 'p-4', gap: 'gap-5' },
    normal: { compact: 'min-h-[180px]', full: 'min-h-[340px]', pad: 'p-6', gap: 'gap-6' },
    large: { compact: 'min-h-[220px]', full: 'min-h-[400px]', pad: 'p-6', gap: 'gap-6' },
    xl: { compact: 'min-h-[260px]', full: 'min-h-[460px]', pad: 'p-8', gap: 'gap-6' },
  }
  const box = BOX[scaleKey]
  const getColSpanClass = (width?: string) => COL_CLASS[spanFor(width, scaleKey)]

  const inputCls = 'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-2 py-1 text-[10px] font-bold text-neutral-900 dark:text-white'
  const chipCls = (active: boolean) => cn('px-3 py-1.5 rounded-xl text-[9px] font-black uppercase tracking-widest border transition-all', active ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white dark:bg-neutral-900 text-neutral-400 border-neutral-200 dark:border-neutral-800 hover:text-neutral-600')
  const presetOptions = [...PERIOD_PRESETS, { id: 'custom', label: 'Personalizado' }]

  // Barra de período (painel ou grupo)
  const renderPeriodBar = (label: string, count: number, value: PeriodChoiceState, onChange: (patch: Partial<PeriodChoiceState>) => void) => (
    <div className="flex flex-wrap items-center gap-2 px-2">
      <span className="text-[9px] font-black uppercase tracking-widest text-neutral-400 mr-1">{label}</span>
      <span className="text-[9px] font-bold text-neutral-400 mr-2">
        afeta {count} {count === 1 ? 'indicador' : 'indicadores'} (marcados com 📅)
      </span>
      {presetOptions.map(o => (
        <button key={o.id} type="button" onClick={() => onChange({ preset: o.id })} className={chipCls(value.preset === o.id)}>
          {o.label}
        </button>
      ))}
      {value.preset === 'custom' && (
        <>
          <input type="date" value={value.from} onChange={e => onChange({ from: e.target.value })} className={inputCls} />
          <span className="text-[10px] text-neutral-400">até</span>
          <input type="date" value={value.to} onChange={e => onChange({ to: e.target.value })} className={inputCls} />
        </>
      )}
    </div>
  )

  // Período efetivo do widget (e o seletor próprio, quando ele tem um)
  const renderPeriodInfo = (w: AnalyticsWidget) => {
    if (!hasPeriod(w)) return null
    const wp = widgetPeriod(w)
    const mode = modeOf(w)
    const own = ownPeriods[w.id] || { preset: 'all', from: '', to: '' }
    const setOwn = (patch: Partial<PeriodChoiceState>) => setOwnPeriods(prev => ({ ...prev, [w.id]: { ...own, ...patch } }))
    const smallCls = 'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-md px-1 py-0.5 text-[9px] font-bold text-neutral-700 dark:text-neutral-200'
    return (
      <div className="flex flex-wrap items-center gap-1">
        <p className="text-[8px] font-black text-indigo-500 uppercase tracking-tighter">
          📅 {wp ? day(wp.from) + ' – ' + day(wp.to) : 'Todo o período'}{mode === 'fixed' ? ' · fixo' : mode === 'group' ? ' · grupo' : ''}
        </p>
        {mode === 'own' && (
          <>
            <select value={own.preset} onChange={e => setOwn({ preset: e.target.value })} className={smallCls}>
              {presetOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            {own.preset === 'custom' && (
              <>
                <input type="date" value={own.from} onChange={e => setOwn({ from: e.target.value })} className={smallCls} />
                <input type="date" value={own.to} onChange={e => setOwn({ to: e.target.value })} className={smallCls} />
              </>
            )}
          </>
        )}
      </div>
    )
  }

  const renderCard = (w: AnalyticsWidget) => {
          const colSpan = getColSpanClass(w.width)
          const iconType =
            w.type === 'kpi' ? <Activity className="w-4 h-4 text-indigo-500" /> :
            w.type === 'gauge' ? <GaugeIcon className="w-4 h-4 text-cyan-500" /> :
            w.type === 'line' ? <TrendingUp className="w-4 h-4 text-amber-500" /> :
            w.type === 'pie' ? <PieChartIcon className="w-4 h-4 text-pink-500" /> :
            <BarChart3 className="w-4 h-4 text-indigo-500" />

          return (
            <div
              key={w.id}
              data-widget-id={w.id}
              className={cn(
                colSpan,
                "bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-[2.5rem] flex flex-col justify-between shadow-sm hover:shadow-xl hover:border-indigo-500/30 transition-all group relative overflow-hidden",
                box.pad,
                w.type === 'kpi' && !w.groupBy ? box.compact : box.full
              )}
            >
              <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-500/5 blur-3xl rounded-full -mr-16 -mt-16 pointer-events-none group-hover:bg-indigo-500/10 transition-all" />

              <div className="flex items-center justify-between mb-2 relative z-10">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 bg-neutral-100 dark:bg-neutral-800 rounded-2xl">
                    {iconType}
                  </div>
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-wider text-neutral-900 dark:text-white">
                      {w.title}
                    </h3>
                    <p className="text-[9px] font-bold text-neutral-400 uppercase tracking-tight">
                      {w.calc} ({fieldLabel(w)})
                    </p>
                    {renderPeriodInfo(w)}
                    {(drillNames[w.id] || []).length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 text-[9px] font-black uppercase tracking-tighter text-indigo-500">
                        <button type="button" title="Voltar um nível" onClick={() => setDrillNames(prev => ({ ...prev, [w.id]: (prev[w.id] || []).slice(0, -1) }))} className="p-0.5 rounded hover:bg-indigo-50 dark:hover:bg-indigo-950/40"><CornerUpLeft className="w-3 h-3" /></button>
                        <button type="button" onClick={() => setDrillNames(prev => ({ ...prev, [w.id]: [] }))} className="hover:underline">Todos</button>
                        {(drillNames[w.id] || []).map((n, i) => <span key={i}>› {n}</span>)}
                      </div>
                    )}
                    {crossIgnoredMap[w.id] && (
                      <p className="text-[8px] font-black text-neutral-400 uppercase tracking-tighter" title="Este indicador não tem relação com a tabela do filtro cruzado ativo; o filtro foi ignorado aqui.">
                        ⛔ filtro cruzado não se aplica
                      </p>
                    )}
                  </div>
                </div>

                <button
                  onClick={() => setExpandedWidgetId(w.id)}
                  className="p-2 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-xl text-neutral-400 hover:text-indigo-600 transition-all"
                  title="Expandir"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex-1 flex flex-col justify-center relative z-10">
                {renderChartContent(w)}
              </div>
            </div>
          )
  }

  // Seções: soltos no topo e, depois, os grupos na ordem definida (grupo sem widget não aparece)
  const sections = sectionsOf(widgets.map(w => ({ ...w, group_id: w.spec?.group_id as string | undefined })), groupList)
    .filter(sec => sec.widgets.length > 0)
    .map(sec => ({ key: sec.group?.id ?? '__none__', group: sec.group, widgets: sec.widgets as AnalyticsWidget[] }))

  const renderGroupHeader = (group: BiGroup, n: number) => {
    const collapsed = !!collapsedGroups[group.id]
    return (
      <button
        type="button"
        onClick={() => setCollapsedGroups(prev => ({ ...prev, [group.id]: !prev[group.id] }))}
        className="flex items-center gap-3 w-full min-w-0 text-left px-2 group/gh"
        aria-expanded={!collapsed}
      >
        <span className="p-1.5 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-neutral-500 group-hover/gh:text-indigo-600 transition-all">
          <ChevronDown className={cn('w-4 h-4 transition-transform duration-300', collapsed && '-rotate-90')} />
        </span>
        <span className="text-xs font-black uppercase tracking-[0.2em] text-neutral-700 dark:text-neutral-200 truncate">{groupLabel(group)}</span>
        <span className="shrink-0 text-[9px] font-black px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300">
          {n} {n === 1 ? 'indicador' : 'indicadores'}
        </span>
        <span className="flex-1 h-px bg-neutral-200 dark:bg-neutral-800" />
      </button>
    )
  }

  const panelFollowers = widgets.filter(followsPanel).length

  if (!mounted) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-6 bg-neutral-200 dark:bg-neutral-800 rounded-xl w-48" />
        <div className="grid grid-cols-12 gap-6">
          <div className="col-span-12 lg:col-span-4 h-64 bg-neutral-100 dark:bg-neutral-800/40 rounded-[2.5rem]" />
          <div className="col-span-12 lg:col-span-4 h-64 bg-neutral-100 dark:bg-neutral-800/40 rounded-[2.5rem]" />
          <div className="col-span-12 lg:col-span-4 h-64 bg-neutral-100 dark:bg-neutral-800/40 rounded-[2.5rem]" />
        </div>
      </div>
    )
  }

  const expandedWidget = widgets.find(w => w.id === expandedWidgetId)

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {/* Subheader da Seção de Indicadores de Desempenho (Fiel à Web Produção) */}
      <div className="flex justify-between items-center px-2">
        <h2 className="text-sm font-black uppercase tracking-[0.2em] text-neutral-400">
          Indicadores de Desempenho
        </h2>

        <div className="flex items-center gap-3">
          {${live ? 'true' : 'false'} && (
            <div className="flex items-center gap-2 text-[9px] font-bold text-neutral-400">
              {updatedAt && <span className="hidden sm:inline">Atualizado às {new Date(updatedAt as number).toLocaleTimeString('pt-BR')}</span>}
              {refreshSeconds > 0 && <span className="hidden md:inline" title={'Atualização automática a cada ' + (refreshSeconds >= 3600 ? refreshSeconds / 3600 + ' h' : refreshSeconds >= 60 ? Math.round(refreshSeconds / 60) + ' min' : refreshSeconds + ' s')}>⟳</span>}
              {exportMsg && <span className="text-red-500">{exportMsg}</span>}
              <div className="relative">
                <button type="button" onClick={() => setExportOpen(o => !o)} disabled={exportBusy !== null} className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-300 hover:text-indigo-600 transition-all disabled:opacity-50">
                  {exportBusy !== null ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  Exportar
                  <ChevronDown className="w-3 h-3" />
                </button>
                {exportOpen && (
                  <div className="absolute right-0 top-full mt-1 w-40 z-50 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 shadow-xl p-1">
                    {([['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV'], ['json', 'JSON'], ['pdf', 'PDF com gráficos']] as const).map(([fmt, label]) => (
                      <button key={fmt} type="button" onClick={() => void exportDashboard(fmt)} className="w-full text-left px-3 py-2 rounded-lg text-xs font-bold text-neutral-700 dark:text-neutral-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:text-indigo-600">{label}</button>
                    ))}
                  </div>
                )}
              </div>
              <button type="button" onClick={refreshAll} title="Atualizar agora" className="p-2 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-500 hover:text-indigo-600 transition-all">
                <RefreshCw className={cn('w-3.5 h-3.5', Object.keys(loadingIds).length > 0 && 'animate-spin')} />
              </button>
            </div>
          )}
          <button
            onClick={() => setIsEditMode(!isEditMode)}
            className={cn(
              "flex items-center gap-2 px-5 py-2.5 rounded-2xl text-[10px] font-black uppercase tracking-widest transition-all",
              isEditMode
                ? "bg-indigo-600 text-white shadow-xl shadow-indigo-500/40 scale-105"
                : "bg-white dark:bg-neutral-900 text-neutral-500 dark:text-neutral-400 border border-neutral-200 dark:border-neutral-800 hover:bg-neutral-50 shadow-sm active:scale-95"
            )}
          >
            <MousePointer2 className="w-3.5 h-3.5" />
            {isEditMode ? 'Salvar Layout' : 'Organizar Dashboard'}
          </button>

          <div className="flex items-center bg-white dark:bg-neutral-900 p-1 rounded-xl border border-neutral-200 dark:border-neutral-800 hidden md:flex">
            {scales.map(s => (
              <button
                key={s.key}
                onClick={() => setScaleKey(s.key)}
                title={s.label}
                className={cn(
                  "p-1.5 rounded-lg transition-all",
                  scaleKey === s.key
                    ? "bg-neutral-100 dark:bg-neutral-800 text-indigo-600 dark:text-indigo-400 shadow-sm"
                    : "text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300"
                )}
              >
                {s.icon}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Barra de período do painel */}
      {panelFollowers > 0 && renderPeriodBar('Período', panelFollowers, period, patch => setPeriod(p => ({ ...p, ...patch })))}

      {/* Filtros cruzados ativos */}
      {Object.keys(crossSel).length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-2">
          <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest text-neutral-400 mr-1"><Filter className="w-3 h-3" /> Filtros cruzados</span>
          {Object.entries(crossSel).map(([sourceId, name]) => (
            <button
              key={sourceId}
              type="button"
              title="Remover este filtro"
              onClick={() => setCrossSel(prev => { const next = { ...prev }; delete next[sourceId]; return next })}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-[9px] font-black uppercase tracking-widest hover:bg-indigo-500 transition-all"
            >
              {widgets.find(x => x.id === sourceId)?.title || 'Gráfico'}: {name} <X className="w-3 h-3" />
            </button>
          ))}
          {Object.keys(crossSel).length > 1 && (
            <button type="button" onClick={() => setCrossSel({})} className="px-2 py-1 text-[9px] font-black uppercase tracking-widest text-neutral-400 hover:text-red-500">Limpar todos</button>
          )}
        </div>
      )}

      {/* Seções: soltos no topo e os grupos na ordem definida */}
      <div className="space-y-8">
        {sections.map(sec => {
          const collapsed = !!(sec.group && collapsedGroups[sec.key])
          const groupFollowers = sec.group ? sec.widgets.filter(w => hasPeriod(w) && modeOf(w) === 'group').length : 0
          return (
            <div key={sec.key} className="space-y-4">
              {sec.group && renderGroupHeader(sec.group, sec.widgets.length)}
              {sec.group && !collapsed && groupFollowers > 0 && renderPeriodBar(
                'Período do grupo',
                groupFollowers,
                groupPeriods[sec.key] || { preset: 'all', from: '', to: '' },
                patch => setGroupPeriods(prev => ({ ...prev, [sec.key]: { ...(prev[sec.key] || { preset: 'all', from: '', to: '' }), ...patch } })),
              )}
              {!collapsed && (
                <div className={cn("grid grid-cols-12", box.gap)} style={{ zoom: preset.zoom }}>
                  {sec.widgets.map(w => renderCard(w))}
                </div>
              )}
            </div>
          )
        })}

      <div className={cn("grid grid-cols-12", box.gap)} style={{ zoom: preset.zoom }}>

        {/* Card Novo Indicador (Fiel à Web Produção) */}
        <div className={cn(COL_CLASS[spanFor("third", scaleKey)], box.full, "border-2 border-dashed border-neutral-200 dark:border-neutral-800 rounded-[2.5rem] flex flex-col items-center justify-center p-8 text-neutral-400 hover:text-indigo-600 hover:border-indigo-500 hover:bg-indigo-50/20 dark:hover:bg-indigo-900/10 transition-all cursor-pointer group")}>
          <div className="w-14 h-14 rounded-full bg-neutral-100 dark:bg-neutral-800 flex items-center justify-center mb-4 group-hover:scale-110 group-hover:bg-indigo-600 group-hover:text-white transition-all shadow-md shadow-neutral-500/5">
            <Plus className="w-6 h-6" />
          </div>
          <div className="text-center">
            <span className="text-xs font-black uppercase tracking-widest block text-neutral-600 dark:text-neutral-300 group-hover:text-indigo-600 transition-colors">
              Novo Indicador
            </span>
            <span className="text-[10px] font-bold text-neutral-400 mt-0.5 block">
              Expandir Dashboard
            </span>
          </div>
        </div>
      </div>
      </div>

      {pointMenu && (
        <div className="fixed inset-0 z-[120]" onClick={() => setPointMenu(null)}>
          <div className="absolute w-64 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 shadow-2xl p-1.5" style={{ left: pointMenu.x, top: pointMenu.y }} onClick={e => e.stopPropagation()}>
            <p className="px-3 pt-2 pb-1 text-[9px] font-black uppercase tracking-widest text-neutral-400 truncate">{pointMenu.name}</p>
            {pointMenu.actions.map(a => (
              <button key={a.key} type="button" onClick={() => { setPointMenu(null); a.run() }} className="w-full text-left px-3 py-2.5 rounded-xl text-xs font-bold text-neutral-700 dark:text-neutral-200 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:text-indigo-600 transition-all">
                {a.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {recordsView && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-6 bg-black/50 backdrop-blur-sm" onClick={() => setRecordsView(null)}>
          <div className="bg-white dark:bg-neutral-900 rounded-3xl border border-neutral-200 dark:border-neutral-800 shadow-2xl w-full max-w-6xl max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-neutral-100 dark:border-neutral-800">
              <div className="min-w-0">
                <h3 className="flex items-center gap-2 text-sm font-black uppercase tracking-widest text-neutral-900 dark:text-white truncate"><Table2 className="w-4 h-4 text-indigo-500 shrink-0" /> {recordsView.title}</h3>
                <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-tight truncate">{recordsView.label}{recordsView.rows ? ' · ' + recordsView.rows.length + (recordsView.rows.length >= 200 ? '+ (mostrando os 200 mais recentes)' : ' registros') : ''}</p>
              </div>
              <button type="button" onClick={() => setRecordsView(null)} className="p-2 rounded-xl bg-neutral-100 dark:bg-neutral-800 text-neutral-500 hover:text-red-500 transition-all"><X className="w-4 h-4" /></button>
            </div>
            <div className="flex-1 overflow-auto">
              {recordsView.error ? (
                <div className="p-10 text-center text-xs font-bold text-red-500">{recordsView.error}</div>
              ) : !recordsView.rows ? (
                <div className="p-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-indigo-600" /></div>
              ) : recordsView.rows.length === 0 ? (
                <div className="p-10 text-center text-xs font-black uppercase text-neutral-300">Nenhum registro</div>
              ) : (() => {
                // o Oracle devolve as colunas em caixa alta (às vezes duplicadas): mostra cada coluna uma vez
                const seen = new Set<string>()
                const cols = Object.keys(recordsView.rows[0]).filter(k => { const l = k.toLowerCase(); if (seen.has(l)) return false; seen.add(l); return true }).slice(0, 14)
                const cell = (v: any) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))
                return (
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-neutral-50 dark:bg-neutral-900">
                      <tr>{cols.map(k => <th key={k} className="px-4 py-3 text-[9px] font-black uppercase tracking-widest text-neutral-400 whitespace-nowrap">{k}</th>)}</tr>
                    </thead>
                    <tbody>
                      {recordsView.rows.map((r, i) => (
                        <tr key={i} className="border-t border-neutral-100 dark:border-neutral-800/60 hover:bg-neutral-50 dark:hover:bg-neutral-800/40">
                          {cols.map(k => <td key={k} className="px-4 py-2.5 text-neutral-700 dark:text-neutral-300 whitespace-nowrap max-w-[240px] truncate" title={cell(r[k])}>{cell(r[k])}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Widget Expandido */}
      {expandedWidget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-[3rem] p-8 max-w-4xl w-full shadow-2xl relative">
            <button
              onClick={() => setExpandedWidgetId(null)}
              className="absolute top-6 right-6 p-3 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-500 rounded-2xl transition-all"
            >
              <Minimize2 className="w-5 h-5" />
            </button>

            <div className="mb-6">
              <h2 className="text-lg font-black uppercase tracking-wider text-neutral-900 dark:text-white">
                {expandedWidget.title}
              </h2>
              <p className="text-xs font-bold text-neutral-400 uppercase">
                {expandedWidget.calc} — {fieldLabel(expandedWidget)}
              </p>
            </div>

            <div className="min-h-[400px] flex items-center justify-center">
              {renderChartContent(expandedWidget, true)}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
`
}
