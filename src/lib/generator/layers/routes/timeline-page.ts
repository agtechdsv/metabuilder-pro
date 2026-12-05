import { RouteNode, AppAST } from '../../ast'
import { renderFormField, getByocComponentName, toPascalCase, findDisplayColumn } from './helpers'
import { exportMenuHtml, exportImportLine } from '../export'
import { isAutocompleteField, autocompleteProps } from '../autocomplete'
import { fieldSearchTrigger, normalizeSearchMode } from '../../../filterSearchMode'

// ─────────────────────────────────────────────────────────────────────────────
// Timeline Page (Server Component)
// ─────────────────────────────────────────────────────────────────────────────

export function generateTimelinePage(route: RouteNode, ast?: AppAST): string {
  const mn = route.modelName
  const mnLower = mn.toLowerCase()

  const resolveTarget = (rawTable?: string, rawModel?: string): { table: string; modelName: string } | null => {
    if (!rawTable) return null
    let t = rawTable.trim()
    let m = rawModel?.trim()

    // Se t for um UUID ou contiver traços ou começar com número, tenta achar o modelo real no AST
    if (t.includes('-') || /^[0-9]/.test(t) || !/^[a-zA-Z_]/.test(t)) {
      const found = ast?.models.find(mod => mod.id === t || mod.dbTable === t || mod.name === t)
      if (found && found.dbTable) {
        t = found.dbTable
        m = found.name || toPascalCase(found.dbTable)
      } else {
        // Se for um UUID e não existir no AST como tabela/modelo, descarta para não quebrar a sintaxe JS
        return null
      }
    }

    const cleanTable = t.toLowerCase().replace(/[^a-zA-Z0-9_]/g, '')
    if (!cleanTable || /^[0-9]/.test(cleanTable)) return null

    const modelName = (m && /^[a-zA-Z_]/.test(m))
      ? m.replace(/[^a-zA-Z0-9_]/g, '')
      : toPascalCase(cleanTable)

    if (!modelName || /^[0-9]/.test(modelName)) return null

    return { table: cleanTable, modelName }
  }

  // Detecta todas as tabelas relacionadas necessárias para lookups dos filtros, campos da timeline e abas
  const lookupModels = new Map<string, string>() // table -> modelName
  const allTimelineFields = [
    ...(route.filterFields || []),
    ...(route.gridFields || []),
    ...(route.formFields || []),
    ...route.relationTabs.flatMap(tab => [
      ...(tab.formFields || []),
      ...(tab.gridFields || [])
    ])
  ]

  allTimelineFields.forEach(f => {
    const colOnly = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
    const colLower = colOnly.toLowerCase()
    const targetModel = f.config?.relation?.targetModel || (f as any).relation?.targetModel
    const targetTable = f.config?.relation?.targetTable || f.config?.component?.rel_table || f.config?.rel_table

    const resolved = resolveTarget(targetTable, targetModel)
    if (resolved) {
      lookupModels.set(resolved.table, resolved.modelName)
    } else if (colLower.endsWith('_id') && !f.isPrimaryKey) {
      const base = colOnly.slice(0, -3)
      const table = base.toLowerCase().endsWith('s') ? base.toLowerCase() : (base.toLowerCase() + 's')
      const resolvedFk = resolveTarget(table)
      if (resolvedFk) {
        lookupModels.set(resolvedFk.table, resolvedFk.modelName)
      }
    }
  })

  // Garante inclusão de modelos relacionados a campos da timeline (com metadados ou heurística *_id)
  const extraLookupCols = [route.timelineConfig?.titleField, route.timelineConfig?.descField, route.timelineConfig?.iconField].filter(Boolean) as string[]
  extraLookupCols.forEach(rawCol => {
    const colOnly = rawCol.includes('.') ? rawCol.split('.').pop()! : rawCol
    const colLower = colOnly.toLowerCase()
    const matchedField = allTimelineFields.find(f => 
      (f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn).toLowerCase() === colLower || 
      f.id === rawCol
    )
    const targetModel = matchedField?.config?.relation?.targetModel || (matchedField as any)?.relation?.targetModel
    const targetTable = matchedField?.config?.relation?.targetTable || matchedField?.config?.component?.rel_table || matchedField?.config?.rel_table

    const resolved = resolveTarget(targetTable, targetModel)
    if (resolved) {
      if (!lookupModels.has(resolved.table)) {
        lookupModels.set(resolved.table, resolved.modelName)
      }
    } else if (colLower.endsWith('_id')) {
      const base = colOnly.slice(0, -3)
      const table = base.toLowerCase().endsWith('s') ? base.toLowerCase() : (base.toLowerCase() + 's')
      const resolvedFk = resolveTarget(table)
      if (resolvedFk && !lookupModels.has(resolvedFk.table)) {
        lookupModels.set(resolvedFk.table, resolvedFk.modelName)
      }
    }
  })

  // Remove o próprio modelo se acidentalmente incluído
  lookupModels.delete(mnLower)

  const lookupImports = Array.from(lookupModels.entries()).map(([table, modelName]) =>
    `import { get${modelName}List } from '@/app/actions/${table}'`
  ).join('\n')

  const lookupQueries = Array.from(lookupModels.entries()).map(([table, modelName]) =>
    `  const ${table}LookupList: any = await get${modelName}List().catch((): any => [])`
  ).join('\n')

  const optionsMap = new Map<string, string>()
  allTimelineFields.forEach(f => {
    const colOnly = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
    const colLower = colOnly.toLowerCase()
    const isFk = colLower.endsWith('_id')
    const fkBase = isFk ? colOnly.slice(0, -3) : ''
    const fkTable = isFk ? (fkBase.toLowerCase().endsWith('s') ? fkBase.toLowerCase() : fkBase.toLowerCase() + 's') : null
    const targetTable = f.config?.relation?.targetTable || f.config?.component?.rel_table || f.config?.rel_table || fkTable
    const targetModel = f.config?.relation?.targetModel || (f as any).relation?.targetModel
    const resolved = resolveTarget(targetTable, targetModel)
    const t = resolved?.table || (fkTable ? resolveTarget(fkTable)?.table : null)
    if (t && lookupModels.has(t)) {
      const relLabel = f.config?.component?.rel_label || f.config?.relation?.displayColumn || f.config?.rel_label
      const relValue = f.config?.component?.rel_value || f.config?.relation?.valueColumn || f.config?.rel_value || 'id'
      const filterCol = f.config?.component?.filter_column || f.config?.filter_column || f.config?.filterColumn || ''
      const targetModelObj = ast?.models.find(m => m.dbTable.toLowerCase() === t.toLowerCase() || m.name.toLowerCase() === t.toLowerCase())
      const targetDisplayCol = targetModelObj ? (findDisplayColumn(targetModelObj.fields) || '') : ''
      const labelFallback = `r.display_label ?? Object.entries(r).find(([k, v]) => typeof v === 'string' && v && !/^id$/i.test(k))?.[1] ?? Object.values(r)[1] ?? Object.values(r)[0] ?? ''`
      const labelExpr = relLabel
        ? `r[${JSON.stringify(relLabel)}] ?? r[${JSON.stringify(relLabel.toLowerCase())}] ?? r[${JSON.stringify(relLabel.toUpperCase())}] ?? ${labelFallback}`
        : (targetDisplayCol
            ? `r[${JSON.stringify(targetDisplayCol)}] ?? r[${JSON.stringify(targetDisplayCol.toLowerCase())}] ?? r[${JSON.stringify(targetDisplayCol.toUpperCase())}] ?? ${labelFallback}`
            : labelFallback)
      const valueExpr = `r[${JSON.stringify(relValue)}] ?? r[${JSON.stringify(relValue.toLowerCase())}] ?? r[${JSON.stringify(relValue.toUpperCase())}] ?? r.id ?? r.ID ?? Object.values(r)[0] ?? ''`
      const filterExpr = filterCol ? `r[${JSON.stringify(filterCol)}] ?? r[${JSON.stringify(filterCol.toLowerCase())}] ?? r[${JSON.stringify(filterCol.toUpperCase())}] ?? ''` : `''`
      const altCol = isFk ? colOnly.slice(0, -3) : (colOnly + '_id')
      const tSingular = t.endsWith('s') ? t.slice(0, -1) : t
      const tPlural = t.endsWith('s') ? t : (t + 's')

      const allKeys = [colOnly, colOnly.toLowerCase(), colOnly.toUpperCase(), f.dbColumn, f.dbColumn.toLowerCase(), f.dbColumn.toUpperCase(), f.id, altCol, altCol.toLowerCase(), altCol.toUpperCase(), t, tSingular, tPlural].filter(Boolean)
      allKeys.forEach(k => {
        if (!optionsMap.has(k)) {
          optionsMap.set(k, `    '${k}': (${t}LookupList || []).map((r: any) => ({ ...r, value: String(${valueExpr}), label: String(${labelExpr}), filter_value: String(${filterExpr}) })),`)
        }
      })
    } else if (f.config?.options && Array.isArray(f.config.options) && f.config.options.length > 0) {
      if (!optionsMap.has(colOnly)) {
        optionsMap.set(colOnly, `    '${colOnly}': ${JSON.stringify(f.config.options)},`)
      }
      if (f.dbColumn !== colOnly && !optionsMap.has(f.dbColumn)) {
        optionsMap.set(f.dbColumn, `    '${f.dbColumn}': ${JSON.stringify(f.config.options)},`)
      }
      if (f.id && !optionsMap.has(f.id)) {
        optionsMap.set(f.id, `    '${f.id}': ${JSON.stringify(f.config.options)},`)
      }
    }
  })

  // Garante lookups para campos usados na timeline mesmo se não estiverem em filterFields
  extraLookupCols.forEach(rawCol => {
    const col = rawCol.includes('.') ? rawCol.split('.').pop()! : rawCol
    const colLower = col.toLowerCase()
    if (col && !optionsMap.has(col) && !optionsMap.has(colLower)) {
      const matchedField = allTimelineFields.find(f => (f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn).toLowerCase() === colLower || f.id === rawCol)
      const targetModel = matchedField?.config?.relation?.targetModel || (matchedField as any)?.relation?.targetModel
      const targetTable = matchedField?.config?.relation?.targetTable || matchedField?.config?.component?.rel_table || matchedField?.config?.rel_table
      const resolved = resolveTarget(targetTable, targetModel)
      let t = resolved?.table
      if (!t && colLower.endsWith('_id')) {
        const base = col.slice(0, -3)
        const table = base.toLowerCase().endsWith('s') ? base.toLowerCase() : (base.toLowerCase() + 's')
        t = resolveTarget(table)?.table
      }
      if (t && lookupModels.has(t)) {
        const relLabel = matchedField?.config?.component?.rel_label || matchedField?.config?.relation?.displayColumn || matchedField?.config?.rel_label
        const relValue = matchedField?.config?.component?.rel_value || matchedField?.config?.relation?.valueColumn || matchedField?.config?.rel_value || 'id'
        const filterCol = matchedField?.config?.component?.filter_column || matchedField?.config?.filter_column || matchedField?.config?.filterColumn || ''
        const targetModelObj = ast?.models.find(m => m.dbTable.toLowerCase() === t.toLowerCase() || m.name.toLowerCase() === t.toLowerCase())
        const targetDisplayCol = targetModelObj ? (findDisplayColumn(targetModelObj.fields) || '') : ''
        const labelFallback = `r.display_label ?? Object.entries(r).find(([k, v]) => typeof v === 'string' && v && !/^id$/i.test(k))?.[1] ?? Object.values(r)[1] ?? Object.values(r)[0] ?? ''`
        const labelExpr = relLabel
          ? `r[${JSON.stringify(relLabel)}] ?? r[${JSON.stringify(relLabel.toLowerCase())}] ?? r[${JSON.stringify(relLabel.toUpperCase())}] ?? ${labelFallback}`
          : (targetDisplayCol
              ? `r[${JSON.stringify(targetDisplayCol)}] ?? r[${JSON.stringify(targetDisplayCol.toLowerCase())}] ?? r[${JSON.stringify(targetDisplayCol.toUpperCase())}] ?? ${labelFallback}`
              : labelFallback)
        const valueExpr = `r[${JSON.stringify(relValue)}] ?? r[${JSON.stringify(relValue.toLowerCase())}] ?? r[${JSON.stringify(relValue.toUpperCase())}] ?? r.id ?? r.ID ?? Object.values(r)[0] ?? ''`
        const filterExpr = filterCol ? `r[${JSON.stringify(filterCol)}] ?? r[${JSON.stringify(filterCol.toLowerCase())}] ?? r[${JSON.stringify(filterCol.toUpperCase())}] ?? ''` : `''`
        const mapEntry = `    '${col}': (${t}LookupList || []).map((r: any) => ({ ...r, value: String(${valueExpr}), label: String(${labelExpr}), filter_value: String(${filterExpr}) })),`
        optionsMap.set(col, mapEntry)
        if (colLower !== col) optionsMap.set(colLower, mapEntry)
        if (col.toUpperCase() !== col) optionsMap.set(col.toUpperCase(), mapEntry)
      }
    }
  })

  const hasCreate = route.buttons.some(b => b.actionType === 'create') || route.buttons.length === 0

  const headerButtonsHtml = route.buttons.filter(b => b.placement === 'header').map(b => {
    if (b.actionType === 'create') {
      return `          <Link href={\`${route.path}/new\${isEmbedded ? '?embedded=true' : ''}\`} className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold tracking-wide transition-all shadow-lg shadow-indigo-500/20 active:scale-95">
            <Plus className="w-4 h-4" /> ${b.label}
          </Link>`
    }
    if (b.actionType === 'export') {
    return `          ${exportMenuHtml(route, b.label)}`
  }
    return `          <button type="button" className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-300 text-xs font-bold tracking-wide transition-all shadow-sm active:scale-95">
            ${b.label}
          </button>`
  }).join('\n') || `          <button type="button" className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-300 text-xs font-bold tracking-wide transition-all shadow-sm active:scale-95">
            <Zap className="w-4 h-4 text-neutral-400" /> Automações
          </button>
          <button type="button" className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-300 text-xs font-bold tracking-wide transition-all shadow-sm active:scale-95">
            <Download className="w-4 h-4 text-neutral-400" /> Exportar
          </button>${hasCreate ? `
          <Link href={\`${route.path}/new\${isEmbedded ? '?embedded=true' : ''}\`} className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold tracking-wide transition-all shadow-lg shadow-indigo-500/20 active:scale-95">
            <Plus className="w-4 h-4" /> Novo Registro
          </Link>` : ''}`

  return `${exportImportLine(route)}import type { Metadata } from 'next'
import { Suspense } from 'react'
import Link from 'next/link'
import { get${mn}List } from '@/app/actions/${mnLower}'
${lookupImports ? `${lookupImports}\n` : ''}import { Loader2, Plus, Zap, Download } from 'lucide-react'
import { DynamicIcon } from '@/app/components/DynamicIcon'
import { CloseModalButton } from '@/components/ui/custom-action-button'
import { TimelineClient } from './TimelineClient'

export const metadata: Metadata = { title: '${route.title}' }

function TimelineLoading() {
  return (
    <div className="py-20 flex flex-col items-center justify-center gap-4 text-neutral-400 bg-white dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-[2rem]">
      <Loader2 className="w-10 h-10 animate-spin text-indigo-500" />
      <div className="text-center">
        <h3 className="text-lg font-bold text-neutral-900 dark:text-neutral-200">Conectando ao banco...</h3>
        <p className="text-sm">Buscando dados...</p>
      </div>
    </div>
  )
}

async function ${mn}TimelineContent({
  params,
}: {
  params: { [key: string]: string | undefined }
}) {
  // quadro: no máximo 5.000 registros (os mais recentes); para ver o resto, use os filtros
  const rawData = await get${mn}List({ filters: params, limit: 5000 }).catch(() => [])
  if (Array.isArray(rawData) && rawData.length >= 5000) console.warn('[quadro] ${mn}: mostrando só os 5.000 registros mais recentes')
${lookupQueries}

  const relationalOptions: Record<string, Array<{ value: string; label: string }>> = {
${Array.from(optionsMap.values()).join('\n')}
  }

  return (
    <TimelineClient
      initialData={Array.isArray(rawData) ? rawData : ((rawData as any)?.content ?? [])}
      relationalOptions={relationalOptions}
      initialParams={params}
    />
  )
}

export default async function ${mn}TimelinePage({
  searchParams,
}: {
  searchParams?: Promise<{ [key: string]: string | undefined }>
}) {
  const params = searchParams ? await searchParams : {}
  const isEmbedded = params?.embedded === 'true'
  const isTab = params?.tab === 'true' || params?.view_mode === 'tab'

  return (
    <div className={isEmbedded ? "p-2 sm:p-4 w-full space-y-6 animate-in fade-in duration-300" : "p-6 sm:p-10 max-w-[1600px] mx-auto space-y-8 animate-in fade-in duration-500"}>
      {/* Cabeçalho Externo */}
      {!isTab && (
        <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4">
          <div className="flex items-center gap-5">
            <div className="p-3 bg-indigo-600 rounded-2xl shadow-lg shadow-indigo-500/20 text-white shrink-0">
              <DynamicIcon icon="${route.icon || 'Clock'}" size={24} />
            </div>
            <div className="flex flex-col">
              <h1 className="text-3xl font-black text-neutral-900 dark:text-white tracking-tight">
                ${route.title}
              </h1>
              <div className="flex items-center gap-2 mt-1">
                <div className="w-8 h-1 bg-indigo-600 rounded-full" />
                <span className="text-[10px] font-black uppercase tracking-[0.2em] text-neutral-400">
                  {${JSON.stringify(String(route.description || 'Timeline'))}}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
${headerButtonsHtml}
            {isEmbedded && <CloseModalButton />}
          </div>
        </div>
      )}

      {/* Conteúdo da Timeline dentro de Suspense Streaming */}
      <Suspense fallback={<TimelineLoading />}>
        <${mn}TimelineContent params={params} />
      </Suspense>
    </div>
  )
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// Timeline Schema ([route]/schema.ts)
// ─────────────────────────────────────────────────────────────────────────────

export function generateTimelineSchema(route: RouteNode): string {
  const hasRelationTabs = route.relationTabs.length > 0

  const rawFilterFields = route.filterFields && route.filterFields.length > 0
    ? route.filterFields
    : route.gridFields

  const filterFieldsData = JSON.stringify(
    rawFilterFields.map(f => ({
      id: f.id,
      dbColumn: f.dbColumn,
      label: f.label,
      dataType: f.dataType,
      config: f.config,
    })),
    null,
    2
  )

  const timelineConfigData = JSON.stringify(
    route.timelineConfig || {
      dateField: 'created_at',
      titleField: 'id',
      layoutStyle: 'infographic',
      layoutDirection: 'horizontal',
      layoutMode: 'alternating',
      timelineOrderHorizontal: 'asc',
      timelineOrderVertical: 'asc',
      animated: false,
      cardScale: 1.0,
    },
    null,
    2
  )

  const usedTabPrefixes = new Set<string>()
  const tabConstants: string[] = []

  if (hasRelationTabs) {
    route.relationTabs.forEach((tab, i) => {
      const tabFields = (tab.formFields && tab.formFields.length > 0 ? tab.formFields : tab.gridFields)
        .filter(f => !f.dbColumn.includes('.') || f.dbColumn.startsWith(tab.relatedTable + '.'))

      const basePrefix = tab.relatedTable.toUpperCase().replace(/[^A-Z0-9_]/g, '_')
      const constPrefix = usedTabPrefixes.has(basePrefix) ? `${basePrefix}_${i + 1}` : basePrefix
      usedTabPrefixes.add(constPrefix)

      const fieldsConstName = `${constPrefix}_FIELDS`
      const subDetailsConstName = `${constPrefix}_SUB_DETAILS`

      const mappedFields = tabFields.map(f => ({
        id: f.id,
        label: f.label,
        dbColumn: f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn,
        dataType: f.dataType,
        isPrimaryKey: f.isPrimaryKey,
        config: f.config,
      }))

      const mappedSubDetails = tab.subDetails && tab.subDetails.length > 0
        ? tab.subDetails.map(sub => ({
            relatedTable: sub.relatedTable,
            relatedModelName: sub.relatedModelName,
            foreignKey: sub.foreignKey,
            label: sub.label,
            itemTitleField: sub.itemTitleField,
            fields: (sub.formFields && sub.formFields.length > 0 ? sub.formFields : sub.gridFields).map(f => ({
              id: f.id,
              label: f.label,
              dbColumn: f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn,
              dataType: f.dataType,
              isPrimaryKey: f.isPrimaryKey,
              config: f.config,
            }))
          }))
        : []

      tabConstants.push(
        `// Schema de campos da aba "${tab.label}" (${tab.relatedTable})`,
        `export const ${fieldsConstName} = ${JSON.stringify(mappedFields, null, 2)} as const`,
        ``,
        `// Sub-detalhes da aba "${tab.label}" (${tab.relatedTable})`,
        `export const ${subDetailsConstName} = ${JSON.stringify(mappedSubDetails, null, 2)} as const`,
        ``
      )
    })
  }

  return `// ─────────────────────────────────────────────────────────────────────────────
// Schemas e configurações declarativas para Timeline de ${route.title}
// ─────────────────────────────────────────────────────────────────────────────

export const filterFields = ${filterFieldsData}

export const timelineConfig = ${timelineConfigData} as any
${tabConstants.length > 0 ? `\n${tabConstants.join('\n')}\n` : ''}`
}

// ─────────────────────────────────────────────────────────────────────────────
// Timeline Client Component ('use client')
// ─────────────────────────────────────────────────────────────────────────────

export function generateTimelineClient(route: RouteNode): string {
  const mn = route.modelName
  const mnLower = mn.toLowerCase()
  const hasCreate = route.buttons.some(b => b.actionType === 'create') || route.buttons.length === 0
  const hasRelationTabs = route.relationTabs.length > 0

  // Geração de formulário modal de edição/criação
  const modalFormFieldsHtml = route.formFields
    .map(f => renderFormField(f, true, false, 'relationalOptions'))
    .filter(Boolean)
    .join('\n')

  const byocImports = route.formFields
    .filter(f => f.isByoc || f.dataType === 'byoc' || f.id.startsWith('byoc_'))
    .map(f => getByocComponentName(f))
    .filter((v, i, a) => v && a.indexOf(v) === i)
    .map(name => `import { ${name} } from '@/components/${name}'`)
    .join('\n')

  const relationImports = hasRelationTabs
    ? [
        `import { DetailRelationSection } from '@/components/DetailRelationSection'`,
        ...route.relationTabs.map(t =>
          `import { get${t.relatedModelName}ByField, create${t.relatedModelName}, update${t.relatedModelName}, delete${t.relatedModelName} } from '@/app/actions/${t.relatedTable.toLowerCase()}'`
        ),
      ].join('\n')
    : ''

  const usedTabPrefixes = new Set<string>()
  const modalTabConstNames: string[] = []

  const relationTabPanels = hasRelationTabs
    ? route.relationTabs.map((tab, i) => {
        const basePrefix = tab.relatedTable.toUpperCase().replace(/[^A-Z0-9_]/g, '_')
        const constPrefix = usedTabPrefixes.has(basePrefix) ? `${basePrefix}_${i + 1}` : basePrefix
        usedTabPrefixes.add(constPrefix)

        const fieldsConstName = `${constPrefix}_FIELDS`
        const subDetailsConstName = `${constPrefix}_SUB_DETAILS`

        modalTabConstNames.push(fieldsConstName, subDetailsConstName)

        return `
            <div key="${tab.relatedTable}" className="space-y-3">
              <DetailRelationSection
                label="${tab.label}"
                relatedTable="${tab.relatedTable}"
                foreignKey="${tab.foreignKey}"
                parentId={String(activeRecord?.${route.primaryKey} || activeRecord?.id || '')}
                itemTitleField="${tab.itemTitleField || ''}"
                items={modalRelationItems['${tab.relatedTable}'] || []}
                fields={${fieldsConstName} as any}
                subDetails={${subDetailsConstName} as any}
                createAction={create${tab.relatedModelName}}
                updateAction={update${tab.relatedModelName}}
                deleteAction={delete${tab.relatedModelName}}
                backPath="${route.path}"
                hideFooter={true}
                relationalOptions={relationalOptions}
              />
            </div>`
      }).join('\n')
    : ''

  // filtros da Timeline (a filtragem é no navegador): Autocomplete (busca no servidor, o filtro leva só o valor escolhido) e gatilho "pesquisar ao alterar"
  const tlFilterFields = route.filterFields && route.filterFields.length > 0 ? route.filterFields : route.gridFields
  const searchMode = normalizeSearchMode((route as any).rawLayoutConfig?.filter_search_mode)
  const changeCols = tlFilterFields.filter(f => fieldSearchTrigger({ config: f.config }, searchMode) === 'change').map(f => f.dbColumn)
  const acFilters = tlFilterFields.filter(f => isAutocompleteField(f, 'filter'))
  const acBlocks = acFilters.map(f => {
    const col = JSON.stringify(f.dbColumn)
    const change = changeCols.includes(f.dbColumn)
    return `              if (f.dbColumn === ${col}) {
                return (
                  <div key={f.dbColumn} className={'flex flex-col gap-1.5 ' + colSpanClass}>
                    <label className="text-[10px] font-black tracking-widest text-neutral-400 uppercase ml-1">
                      {f.label}
                    </label>
                    <AutocompleteInput
                      value={filterValues[f.dbColumn] || ''}
                      ${autocompleteProps(f, 'filter')}
                      onChange={(v: any) => ${change ? 'applyNow(f.dbColumn, String(v ?? ""))' : 'setFilterValues(prev => ({ ...prev, [f.dbColumn]: String(v ?? "") }))'}}
                    />
                  </div>
                )
              }
`
  }).join('\n')
  const acImport = acFilters.length > 0 ? "import { AutocompleteInput } from '@/components/AutocompleteInput'\n" : ''

  const schemaImports = `import { filterFields, timelineConfig${modalTabConstNames.length > 0 ? `, ${modalTabConstNames.join(', ')}` : ''} } from './schema'`

  return `'use client'

import React, { useState, useMemo, useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { delete${mn}, update${mn}, create${mn} } from '@/app/actions/${mnLower}'
import { TimelineBoard } from '@/components/TimelineBoard'
import { DynamicIcon } from '@/app/components/DynamicIcon'
${acImport}${byocImports ? `${byocImports}\n` : ''}${relationImports ? `${relationImports}\n` : ''}${schemaImports}
import { Plus, Search, RefreshCcw, Zap, Download, Pencil, X, Save } from 'lucide-react'

function formatDateForInput(v: any) {
  if (!v) return ''
  if (typeof v === 'string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(v)) return v
  try {
    const d = new Date(v)
    if (!isNaN(d.getTime())) {
      const year = d.getUTCFullYear()
      const month = String(d.getUTCMonth() + 1).padStart(2, '0')
      const day = String(d.getUTCDate()).padStart(2, '0')
      return \`\${year}-\${month}-\${day}\`
    }
  } catch (e) {}
  return String(v).slice(0, 10)
}

function formatDatetimeForInput(v: any) {
  if (!v) return ''
  try {
    const d = new Date(v)
    if (!isNaN(d.getTime())) {
      const year = d.getFullYear()
      const month = String(d.getMonth() + 1).padStart(2, '0')
      const day = String(d.getDate()).padStart(2, '0')
      const hours = String(d.getHours()).padStart(2, '0')
      const minutes = String(d.getMinutes()).padStart(2, '0')
      return \`\${year}-\${month}-\${day}T\${hours}:\${minutes}\`
    }
  } catch (e) {}
  return String(v).slice(0, 16)
}

export function TimelineClient({
  initialData,
  relationalOptions = {},
  initialParams = {}
}: {
  initialData: any[]
  relationalOptions?: Record<string, Array<{ value: string; label: string }>>
  initialParams?: Record<string, string | undefined>
}) {
  const router = useRouter()
  const [dataList, setDataList] = useState<any[]>(initialData)
  const [isEmbedded, setIsEmbedded] = useState(initialParams?.embedded === 'true')
  const [isTab, setIsTab] = useState(initialParams?.tab === 'true' || initialParams?.view_mode === 'tab')

  const IGNORED_FILTER_KEYS = useMemo(() => new Set([
    'embedded', 'preview', 'return_to', 'tab', 'view_mode', 'mode', 'layout',
    'sort_by', 'sort_order', 'page', 'limit', 'search', 'parent_id', 'id'
  ]), [])

  const [filterValues, setFilterValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    if (initialParams) {
      const ignored = new Set(['embedded', 'preview', 'return_to', 'tab', 'view_mode', 'mode', 'layout', 'sort_by', 'sort_order', 'page', 'limit', 'search', 'parent_id', 'id'])
      for (const [k, v] of Object.entries(initialParams)) {
        if (v && !ignored.has(k.toLowerCase()) && !k.includes('.')) {
          init[k] = v
        }
      }
    }
    return init
  })

  const [activeFilters, setActiveFilters] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    if (initialParams) {
      const ignored = new Set(['embedded', 'preview', 'return_to', 'tab', 'view_mode', 'mode', 'layout', 'sort_by', 'sort_order', 'page', 'limit', 'search', 'parent_id', 'id'])
      for (const [k, v] of Object.entries(initialParams)) {
        if (v && !ignored.has(k.toLowerCase()) && !k.includes('.')) {
          init[k] = v
        }
      }
    }
    return init
  })

  const [visibleCount, setVisibleCount] = useState(50)
  const BATCH_SIZE = 50

  // Estado da Modal de Ação (quando configurada no Studio como 'modal')
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [modalMode, setModalMode] = useState<'create' | 'edit' | 'view'>('edit')
  const [activeRecord, setActiveRecord] = useState<any>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [modalRelationItems, setModalRelationItems] = useState<Record<string, any[]>>({})

  // Notifica janela pai (caso esteja em iframe/tab) para ocupar a tela inteira em modo modal
  useEffect(() => {
    if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'MB_MODAL_STATE', isOpen: isModalOpen }, '*')
    }
  }, [isModalOpen])

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search)
      if (sp.get('embedded') === 'true' || window.self !== window.top) setIsEmbedded(true)
      if (sp.get('tab') === 'true' || sp.get('view_mode') === 'tab') setIsTab(true)
      const fromUrl: Record<string, string> = {}
      const ignored = new Set(['embedded', 'preview', 'return_to', 'tab', 'view_mode', 'mode', 'layout', 'sort_by', 'sort_order', 'page', 'limit', 'search', 'parent_id', 'id'])
      sp.forEach((val, key) => {
        if (!ignored.has(key.toLowerCase()) && !key.includes('.')) {
          fromUrl[key] = val
        }
      })
      if (Object.keys(fromUrl).length > 0) {
        setFilterValues(prev => ({ ...fromUrl, ...prev }))
        setActiveFilters(prev => ({ ...fromUrl, ...prev }))
      }
    }
  }, [])

  useEffect(() => {
    setDataList(initialData)
  }, [initialData])

  // Busca itens relacionados para o registro aberto na modal
  useEffect(() => {
    if (activeRecord && (activeRecord.${route.primaryKey} || activeRecord.id)) {
      const recId = String(activeRecord.${route.primaryKey} || activeRecord.id)
${hasRelationTabs ? route.relationTabs.map(tab => `      get${tab.relatedModelName}ByField('${tab.foreignKey}', recId)
        .then((items: any) => setModalRelationItems(prev => ({ ...prev, '${tab.relatedTable}': items || [] })))
        .catch(() => {})`).join('\n') : ''}
    } else {
      setModalRelationItems({})
    }
  }, [activeRecord])

  // Filtragem de registros conforme a barra de argumentos/filtros
  const filteredData = useMemo(() => {
    // Quando em modo aba (ex: Personalizado), a filtragem por relação é resolvida exclusivamente no banco
    if (isTab) return dataList

    return dataList.filter(item => {
      for (const [col, val] of Object.entries(activeFilters)) {
        if (!val || !val.trim()) continue
        if (IGNORED_FILTER_KEYS.has(col.toLowerCase())) continue
        if (col.includes('.')) continue // Filtros relacionais são resolvidos no banco de dados

        const possibleCols = [
          col,
          col.toLowerCase(),
          col.endsWith('_id') ? col.slice(0, -3) : (col + '_id'),
        ]

        let itemVal: any = undefined
        for (const c of possibleCols) {
          if (item[c] !== undefined && item[c] !== null) {
            itemVal = item[c]
            break
          }
        }

        if (itemVal === null || itemVal === undefined) return false

        // Comparação flexível para IDs e strings
        const strItemVal = String(itemVal).toLowerCase().trim()
        const strFilterVal = val.toLowerCase().trim()
        if (strItemVal !== strFilterVal && !strItemVal.includes(strFilterVal)) {
          return false
        }
      }
      return true
    })
  }, [dataList, activeFilters, isTab, IGNORED_FILTER_KEYS])

  // Paginação dinâmica por etapas (batching)
  const displayedData = useMemo(() => {
    return filteredData.slice(0, visibleCount)
  }, [filteredData, visibleCount])

  const handleSearch = (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    setActiveFilters({ ...filterValues })
    setVisibleCount(BATCH_SIZE)
  }

  // filtros com "pesquisar ao alterar": aplica na hora (combo, data e Autocomplete); campo de texto só no Enter/Pesquisar
  const CHANGE_COLS = new Set<string>(${JSON.stringify(changeCols)})
  const applyNow = (col: string, v: string) => {
    setFilterValues(prev => ({ ...prev, [col]: v }))
    setActiveFilters(prev => ({ ...prev, [col]: v }))
    setVisibleCount(BATCH_SIZE)
  }

  const handleClear = () => {
    setFilterValues({})
    setActiveFilters({})
    setVisibleCount(BATCH_SIZE)
  }

  const handleDelete = async (recordId: string) => {
    const before = dataList
    setDataList(prev => prev.filter(item => String(item.${route.primaryKey} || item.id) !== String(recordId)))
    // a exclusão que falha (acesso, vínculo, automação) volta o registro para a tela e avisa: nunca aparece como sucesso
    const delRes: any = await delete${mn}(recordId).catch((e: any) => ({ success: false, error: e?.message }))
    if (delRes && (delRes.success === false || delRes.__bpmError)) {
      setDataList(before)
      window.alert(delRes.error || delRes.__bpmError || 'Não foi possível excluir o registro.')
      return
    }
  }

  const handleOpenCreate = () => {
    setActiveRecord(null)
    setModalMode('create')
    setIsModalOpen(true)
  }

  const handleOpenEdit = (record: any) => {
    setActiveRecord(record)
    setModalMode('edit')
    setIsModalOpen(true)
  }

  const handleSubmitModal = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setIsSaving(true)
    setSaveError(null)
    try {
      const formEl = e.currentTarget
      const masterContainer = formEl.querySelector('#timeline-master-fields') || formEl
      const formData = new FormData()
      const inputs = masterContainer.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')
      inputs.forEach(input => {
        if (input.name && !input.disabled) {
          formData.append(input.name, input.value)
        }
      })
      let savedMasterId: any = null
      if (modalMode === 'edit' && activeRecord) {
        const id = activeRecord.${route.primaryKey} || activeRecord.id
        savedMasterId = id
        const saved: any = await update${mn}(id, formData)
        if (saved && (saved.__bpmError || saved.success === false)) throw new Error(saved.__bpmError || saved.error || 'Não foi possível salvar.')
        const updatedEntries = Object.fromEntries(formData.entries())
        setDataList(prev => prev.map(item =>
          String(item.${route.primaryKey} || item.id) === String(id)
            ? { ...item, ...updatedEntries }
            : item
        ))
      } else {
        const res: any = await create${mn}(formData)
        if (res && (res.__bpmError || res.success === false)) throw new Error(res.__bpmError || res.error || 'Não foi possível salvar.')
        if (res) {
          savedMasterId = res.${route.primaryKey} || res.id
          setDataList(prev => [res, ...prev])
        }
      }

${hasRelationTabs ? `      // Salva alterações nas abas de detalhe (relações filhas e sub-itens)
      if (savedMasterId) {
        const savePromises: Promise<any>[] = []
        window.dispatchEvent(new CustomEvent('save-all-relations', {
          detail: { promises: savePromises, parentId: String(savedMasterId) }
        }))
        if (savePromises.length > 0) {
          await Promise.all(savePromises)
        }
      }` : ''}

      setIsModalOpen(false)
      setActiveRecord(null)
      setModalRelationItems({})
      router.refresh()
    } catch (err: any) {
      console.error('Erro ao salvar registro:', err)
      setSaveError(err?.message || String(err) || 'Erro ao salvar registro.')
    } finally {
      setIsSaving(false)
    }
  }

  // Atalhos para compatibilidade com renderFormField
  const data = activeRecord
  const isEdit = modalMode === 'edit' || modalMode === 'view'

  return (
    <div className="space-y-8 animate-in fade-in duration-300">

      {/* Barra de Argumentos / Filtros Dinâmicos (Oculta apenas em abas de Personalizado) */}
      {!isTab && filterFields.length > 0 && (
        <form onSubmit={handleSearch} className="p-6 bg-white dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-800 rounded-3xl shadow-sm space-y-4">
          <div className="grid grid-cols-12 gap-4">
            {filterFields.map((f: any) => {
              const gridSpan = f.config?.filter_config?.component?.gridSpan || f.config?.gridSpan || 3
              const colSpanClass = 'col-span-12 sm:col-span-6 md:col-span-' + Math.min(12, gridSpan)
              const options = relationalOptions?.[f.dbColumn] || f.config?.options || []
              const isDate = f.dataType === 'date' || f.dataType === 'timestamp' || f.dataType === 'timestamptz' || f.dbColumn.includes('data')

${acBlocks}
              if (options && options.length > 0) {
                return (
                  <div key={f.dbColumn} className={'flex flex-col gap-1.5 ' + colSpanClass}>
                    <label className="text-[10px] font-black tracking-widest text-neutral-400 uppercase ml-1">
                      {f.label}
                    </label>
                    <select
                      value={filterValues[f.dbColumn] || ''}
                      onChange={e => CHANGE_COLS.has(f.dbColumn) ? applyNow(f.dbColumn, e.target.value) : setFilterValues(prev => ({ ...prev, [f.dbColumn]: e.target.value }))}
                      className="w-full h-[42px] px-4 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl text-sm text-neutral-900 dark:text-neutral-300 outline-none focus:border-indigo-500 transition-all shadow-sm cursor-pointer"
                    >
                      <option value="">Todos</option>
                      {options.map((opt: any, i: number) => (
                        <option key={i} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>
                )
              }

              if (isDate) {
                return (
                  <div key={f.dbColumn} className={'flex flex-col gap-1.5 ' + colSpanClass}>
                    <label className="text-[10px] font-black tracking-widest text-neutral-400 uppercase ml-1">
                      {f.label}
                    </label>
                    <input
                      type="date"
                      value={filterValues[f.dbColumn] || ''}
                      onChange={e => CHANGE_COLS.has(f.dbColumn) ? applyNow(f.dbColumn, e.target.value) : setFilterValues(prev => ({ ...prev, [f.dbColumn]: e.target.value }))}
                      className="w-full h-[42px] px-4 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl text-sm text-neutral-900 dark:text-neutral-300 outline-none focus:border-indigo-500 transition-all shadow-sm"
                    />
                  </div>
                )
              }

              return (
                <div key={f.dbColumn} className={'flex flex-col gap-1.5 ' + colSpanClass}>
                  <label className="text-[10px] font-black tracking-widest text-neutral-400 uppercase ml-1">
                    {f.label}
                  </label>
                  <div className="relative group">
                    <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 group-focus-within:text-indigo-500 transition-colors" />
                    <input
                      type="text"
                      placeholder={'Filtrar por ' + f.label + '...'}
                      value={filterValues[f.dbColumn] || ''}
                      onChange={e => setFilterValues(prev => ({ ...prev, [f.dbColumn]: e.target.value }))}
                      className="w-full h-[42px] pl-9 pr-4 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl text-sm text-neutral-900 dark:text-neutral-300 outline-none focus:border-indigo-500 transition-all shadow-sm"
                    />
                  </div>
                </div>
              )
            })}
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={handleClear}
              className="px-4 py-2 text-xs font-bold text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-xl transition-all cursor-pointer"
            >
              Limpar
            </button>
            <button
              type="submit"
              className="flex items-center gap-2 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all shadow-md shadow-indigo-500/20 active:scale-95 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" /> Pesquisar
            </button>
          </div>
        </form>
      )}

      {/* Componente TimelineBoard com Direção, Estilos e Controles */}
      <TimelineBoard
        data={displayedData}
        timelineConfig={timelineConfig as any}
        relationalOptions={relationalOptions}
        primaryKeyField="${route.primaryKey || 'id'}"
        onView={handleOpenEdit}
        onEdit={handleOpenEdit}
        onDelete={handleDelete}
        onRefresh={() => router.refresh()}
        onLoadMore={() => setVisibleCount(prev => prev + BATCH_SIZE)}
        hasMore={visibleCount < filteredData.length}
        totalRecords={filteredData.length}
        visibleCount={BATCH_SIZE}
      />

      {/* Modal de Ação / Edição (Configurada no Studio como 'modal') */}
      {isModalOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setIsModalOpen(false)
              setActiveRecord(null)
              setModalRelationItems({})
            }
          }}
          className="fixed inset-0 z-[200] flex items-center justify-center p-4 sm:p-6 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200 cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-neutral-900 rounded-[2rem] border border-neutral-200 dark:border-neutral-800 shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-200 cursor-default"
          >
            {/* Cabeçalho da Modal fiel ao Studio */}
            <div className="flex items-center justify-between p-6 sm:p-8 border-b border-neutral-100 dark:border-neutral-800">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/50 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                  <Pencil className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-neutral-900 dark:text-white">
                    {modalMode === 'edit' ? 'Editar Registro' : 'Novo Registro'}
                  </h2>
                  <p className="text-xs font-medium text-neutral-400 mt-0.5 font-mono">
                    {modalMode === 'edit'
                      ? \`Registro #\${activeRecord?.${route.primaryKey} || activeRecord?.id || ''}\`
                      : 'Preencha os dados do registro'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsModalOpen(false)
                  setActiveRecord(null)
                  setModalRelationItems({})
                }}
                className="w-8 h-8 rounded-full flex items-center justify-center text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                title="Fechar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Formulário com scroll interno e sub-tabelas */}
            <form
              key={modalMode + '-' + (activeRecord?.${route.primaryKey} || activeRecord?.id || 'new')}
              onSubmit={handleSubmitModal}
              className="flex flex-col flex-1 overflow-hidden"
            >
              {saveError && (
                <div role="alert" className="mx-6 mt-4 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 text-rose-700 dark:text-rose-400 text-xs font-medium">{saveError}</div>
              )}
              <div className="p-6 sm:p-8 overflow-y-auto flex-1 space-y-6 custom-scrollbar">
                <div id="timeline-master-fields" className="grid grid-cols-1 md:grid-cols-12 gap-x-6 gap-y-5">
${modalFormFieldsHtml}
                </div>

${hasRelationTabs ? `                {modalMode === 'edit' && activeRecord && (
                  <div className="space-y-6 pt-6 border-t border-neutral-100 dark:border-neutral-800">
${relationTabPanels}
                  </div>
                )}` : ''}
              </div>

              {/* Rodapé da Modal */}
              <div className="flex items-center justify-end gap-3 p-6 border-t border-neutral-100 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/50">
                <button
                  type="button"
                  onClick={() => {
                    setIsModalOpen(false)
                    setActiveRecord(null)
                    setModalRelationItems({})
                  }}
                  className="px-5 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800 text-xs font-bold text-neutral-600 dark:text-neutral-400 transition-all active:scale-95 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold tracking-wide transition-all shadow-lg shadow-indigo-500/20 active:scale-95 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  {isSaving ? 'Salvando...' : 'Salvar Alterações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
`
}
