import { createFilterEnhancer } from './filter-enhance'
import { RouteNode } from '../../ast'
import { renderFormField, getByocComponentName, toPascalCase, FORM_INPUT_FORMAT_HELPERS } from './helpers'

// ─────────────────────────────────────────────────────────────────────────────
// Blueprint Page (Server Component)
// ─────────────────────────────────────────────────────────────────────────────

export function generateBlueprintPage(route: RouteNode): string {
  const mn = route.modelName
  const mnLower = mn.toLowerCase()
  const hasCreate = route.buttons.some(b => b.actionType === 'create') || route.buttons.length === 0

  // Detecta tabelas relacionadas para lookups
  const lookupModels = new Map<string, string>()
  const allFields = [
    ...(route.filterFields || []),
    ...(route.gridFields || []),
    ...(route.formFields || []),
  ]

  allFields.forEach(f => {
    const targetModel = f.config?.relation?.targetModel || (f as any).relation?.targetModel
    const targetTable = f.config?.relation?.targetTable || f.config?.component?.rel_table || f.config?.rel_table
    if (targetModel && targetTable) {
      lookupModels.set(targetTable.toLowerCase(), targetModel)
    } else if (targetTable && !targetTable.includes('-') && targetTable.length < 30) {
      const modelName = toPascalCase(targetTable)
      lookupModels.set(targetTable.toLowerCase(), modelName)
    } else if (f.dbColumn.endsWith('_id') && !f.isPrimaryKey) {
      const base = f.dbColumn.slice(0, -3)
      const table = base.endsWith('s') ? base : (base + 's')
      const modelName = toPascalCase(table)
      lookupModels.set(table.toLowerCase(), modelName)
    }
  })

  lookupModels.delete(mnLower)

  const lookupImports = Array.from(lookupModels.entries()).map(([table, modelName]) =>
    `import { get${modelName}List } from '@/app/actions/${table}'`
  ).join('\n')

  const lookupQueries = Array.from(lookupModels.entries()).map(([table, modelName]) =>
    `  const ${table}LookupList: any = await get${modelName}List().catch((): any => [])`
  ).join('\n')

  const buildOptionsCode: string[] = []
  allFields.forEach(f => {
    const targetTable = f.config?.relation?.targetTable || f.config?.component?.rel_table || f.config?.rel_table || (f.dbColumn.endsWith('_id') ? (f.dbColumn.slice(0, -3).endsWith('s') ? f.dbColumn.slice(0, -3) : f.dbColumn.slice(0, -3) + 's') : null)
    if (targetTable && lookupModels.has(targetTable.toLowerCase())) {
      const t = targetTable.toLowerCase()
      const relLabel = f.config?.component?.rel_label || f.config?.relation?.displayColumn || f.config?.rel_label
      const relValue = f.config?.component?.rel_value || f.config?.relation?.valueColumn || f.config?.rel_value || 'id'
      const labelExpr = relLabel
        ? `r[${JSON.stringify(relLabel)}] ?? r[${JSON.stringify(relLabel.toLowerCase())}] ?? r.display_label ?? Object.values(r)[1] ?? Object.values(r)[0] ?? ''`
        : `r.display_label ?? Object.values(r)[1] ?? Object.values(r)[0] ?? ''`
      const valueExpr = `r[${JSON.stringify(relValue)}] ?? r[${JSON.stringify(relValue.toLowerCase())}] ?? r.id ?? Object.values(r)[0] ?? ''`
      buildOptionsCode.push(`    '${f.dbColumn}': (${t}LookupList || []).map((r: any) => ({ value: String(${valueExpr}), label: String(${labelExpr}) })),`)
    } else if (f.config?.options && Array.isArray(f.config.options) && f.config.options.length > 0) {
      buildOptionsCode.push(`    '${f.dbColumn}': ${JSON.stringify(f.config.options)},`)
    }
  })

  // Filtros
  const filterFields = (route.filterFields && route.filterFields.length > 0)
    ? route.filterFields
    : []

  const filterEnh = createFilterEnhancer(route)
  const filterInputs = filterFields.map(f => {
    const col = f.dbColumn.replace('.', '_')
    const gridSpan = f.config?.gridSpan || f.config?.component?.gridSpan || 3
    const colSpanClass = `col-span-12 md:col-span-${Math.min(12, gridSpan || 3)}`
    const targetTable = f.config?.relation?.targetTable || f.config?.component?.rel_table || f.config?.rel_table || (f.dbColumn.endsWith('_id') ? (f.dbColumn.slice(0, -3).endsWith('s') ? f.dbColumn.slice(0, -3) : f.dbColumn.slice(0, -3) + 's') : null)
    const isRelational = targetTable && lookupModels.has(targetTable.toLowerCase())

    let options = f.config?.options
    const defValExpr = `searchParams?.['${col}_filter'] || searchParams?.['${col}'] || searchParams?.['${f.dbColumn}'] || (('${col}').endsWith('_id') ? searchParams?.['${col}'.slice(0, -3)] : searchParams?.['${col}_id']) || ''`

    // filtro configurado como Autocomplete (Busca Dinâmica): a busca vai ao servidor
    const acFilter = filterEnh.autocomplete(f, col, colSpanClass, 'searchParams')
    if (acFilter) return acFilter

    if (isRelational && targetTable) {
      const targetListVar = `${targetTable.toLowerCase()}LookupList`
      const relLabel = f.config?.component?.rel_label || f.config?.relation?.displayColumn || f.config?.rel_label
      const relValue = f.config?.component?.rel_value || f.config?.relation?.valueColumn || f.config?.rel_value || 'id'
      const labelExpr = relLabel
        ? `r[${JSON.stringify(relLabel)}] ?? r[${JSON.stringify(relLabel.toLowerCase())}] ?? r.display_label ?? Object.values(r)[1] ?? Object.values(r)[0] ?? ''`
        : `r.display_label ?? Object.values(r)[1] ?? Object.values(r)[0] ?? ''`
      const valueExpr = `r[${JSON.stringify(relValue)}] ?? r[${JSON.stringify(relValue.toLowerCase())}] ?? r.id ?? Object.values(r)[0] ?? ''`

      return `
          <div className="flex flex-col gap-1.5 ${colSpanClass}">
            <label className="text-[10px] font-black tracking-widest text-neutral-400 uppercase ml-1">${f.label}</label>
            <select
              name="${col}_filter"
              defaultValue={${defValExpr}}
              className="w-full h-[42px] px-4 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl text-sm text-neutral-900 dark:text-neutral-300 outline-none focus:border-indigo-500 transition-all shadow-sm"
            >
              <option value="">Todos</option>
              {(${targetListVar} || []).map((r: any, i: number) => (
                <option key={i} value={String(${valueExpr})}>{String(${labelExpr})}</option>
              ))}
            </select>
          </div>`
    }

    if (options && options.length > 0) {
      const optsCode = JSON.stringify(options)
      return `
          <div className="flex flex-col gap-1.5 ${colSpanClass}">
            <label className="text-[10px] font-black tracking-widest text-neutral-400 uppercase ml-1">${f.label}</label>
            <select
              name="${col}_filter"
              defaultValue={${defValExpr}}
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
                defaultValue={${defValExpr}}
                className="w-full h-[42px] pl-9 pr-4 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl text-sm text-neutral-900 dark:text-neutral-300 outline-none focus:border-indigo-500 transition-all shadow-sm"
              />
            </div>
          </div>`
  }).map((html, i) => filterEnh.wrap(filterFields[i], html)).join('\n')

  return `import { get${mn}List } from '@/app/actions/${mnLower}'
${lookupImports ? `${lookupImports}\n` : ''}import { BlueprintClient } from './BlueprintClient'
import { DynamicIcon } from '@/app/components/DynamicIcon'
import { CloseModalButton } from '@/components/ui/custom-action-button'
${filterEnh.imports()}import Link from 'next/link'
import { Plus, Search, RefreshCcw } from 'lucide-react'

export const dynamic = 'force-dynamic'

export default async function ${mn}BlueprintPage(props: {
  searchParams?: Promise<Record<string, string | undefined>>
}) {
  const searchParams = props.searchParams ? await props.searchParams : {}
  const isEmbedded = searchParams?.embedded === 'true'
  // quadro: no máximo 5.000 registros (os mais recentes); para ver o resto, use os filtros
  const data: any = await get${mn}List({ limit: 5000 }).catch((): any => [])
  if (Array.isArray(data) && data.length >= 5000) console.warn('[quadro] ${mn}: mostrando só os 5.000 registros mais recentes')
${lookupQueries ? `${lookupQueries}\n` : ''}
  const relationalOptions: Record<string, Array<{ value: string; label: string }>> = {
${[...new Map(buildOptionsCode.map(l => [(/^\s*'([^']+)'/.exec(l) || [])[1] || l, l])).values()].join('\n')}
  }

  return (
    <div className="space-y-6">
      {/* Header Padrão MetaBuilder RuntimeHeader */}
      <div className="px-6 sm:px-10 py-8 flex flex-col sm:flex-row justify-between sm:items-center gap-4 animate-in fade-in slide-in-from-top-4 duration-700">
        <div className="flex items-center gap-5">
          <div className="p-3 bg-indigo-600 rounded-2xl shadow-lg shadow-indigo-500/20 text-white shrink-0">
            <DynamicIcon icon="${route.icon || 'Activity'}" size={24} />
          </div>
          <div className="flex flex-col">
            <h1 className="text-3xl font-black text-neutral-900 dark:text-white tracking-tight">
              ${route.title}
            </h1>
            <div className="flex items-center gap-2 mt-1">
              <div className="w-8 h-1 bg-indigo-600 rounded-full" />
              <span className="text-[10px] font-black uppercase tracking-[0.2em] text-neutral-400">
                FLUXOGRAMA DE PROCESSOS &bull; {data.length} {data.length === 1 ? 'ETAPA' : 'ETAPAS'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          ${hasCreate ? `<Link
            href={\`${route.path}/new\${isEmbedded ? '?embedded=true' : ''}\`}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold tracking-wide transition-all shadow-lg shadow-indigo-500/20 active:scale-95 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Nova Etapa</span>
          </Link>` : ''}
          {isEmbedded && <CloseModalButton />}
        </div>
      </div>

      {/* Barra de Filtros / Argumentos da View (Oculta em modo embutido) */}
      ${filterFields.length > 0 ? `
      {!isEmbedded && (
      <div className="px-6 sm:px-10">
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
                <RefreshCcw className="w-4 h-4" />
                Limpar
              </Link>
            </div>
          </div>
        </form>
      </div>
      )}` : ''}

      {/* Blueprint Interactive Flow Canvas */}
      <div className="px-6 sm:px-10">
        <BlueprintClient
          initialData={data}
          relationalOptions={relationalOptions}
          initialParams={searchParams}
          isEmbedded={isEmbedded}
        />
      </div>
    </div>
  )
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// Blueprint Schema ([route]/schema.ts)
// ─────────────────────────────────────────────────────────────────────────────

export function generateBlueprintSchema(route: RouteNode): string {
  const mn = route.modelName
  const bc = route.blueprintConfig || {
    titleField: 'nome',
    predecessorField: 'predecessor_id',
    scale: 1,
    direction: 'TB',
    animatedEdges: true,
  }

  const rawFilterFields = route.filterFields && route.filterFields.length > 0
    ? route.filterFields
    : route.gridFields.filter(f => !f.isPrimaryKey && !f.isVirtual && !f.isByoc).slice(0, 3)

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

  const fieldsData = JSON.stringify(
    route.gridFields.map(f => ({
      id: f.id,
      dbColumn: f.dbColumn,
      label: f.label,
      dataType: f.dataType,
      config: f.config,
    })),
    null,
    2
  )

  const blueprintConfigObj = {
    titleField: bc.titleField || 'nome',
    predecessorField: bc.predecessorField || 'predecessor_id',
    descField: bc.descField || '',
    statusField: bc.statusField || '',
    scale: typeof bc.scale === 'number' ? bc.scale : 1,
    direction: bc.direction || 'TB',
    animatedEdges: bc.animatedEdges !== false,
    // snake_case aliases para compatibilidade total
    title_field: bc.titleField || 'nome',
    predecessor_field: bc.predecessorField || 'predecessor_id',
    desc_field: bc.descField || '',
    status_field: bc.statusField || '',
    animated_edges: bc.animatedEdges !== false,
  }

  const blueprintConfigData = JSON.stringify(blueprintConfigObj, null, 2)

  const formFieldsForSchema = (route.formFields && route.formFields.length > 0)
    ? route.formFields
    : (route.gridFields && route.gridFields.length > 0)
    ? route.gridFields
    : []

  const zodFields = formFieldsForSchema.map(f => {
    let zType = 'z.any().optional()'
    if (f.dataType === 'number' || f.dataType === 'integer' || f.dataType === 'decimal') {
      zType = 'z.coerce.number().optional()'
    } else if (f.dataType === 'boolean') {
      zType = 'z.boolean().optional()'
    } else {
      zType = 'z.string().optional()'
    }
    return `  ${f.dbColumn}: ${zType},`
  }).join('\n')

  return `// ─────────────────────────────────────────────────────────────────────────────
// Schemas e configurações declarativas para Blueprint de ${route.title}
// ─────────────────────────────────────────────────────────────────────────────

import { z } from 'zod'

export const filterFields = ${filterFieldsData}

export const fields = ${fieldsData}

export const blueprintConfig: any = ${blueprintConfigData}

export const ${mn}Schema = z.object({
${zodFields}
})

export type ${mn}FormData = z.infer<typeof ${mn}Schema>
`
}

// ─────────────────────────────────────────────────────────────────────────────
// Blueprint Client Component ([route]/BlueprintClient.tsx)
// ─────────────────────────────────────────────────────────────────────────────

export function generateBlueprintClient(route: RouteNode): string {
  const mn = route.modelName
  const mnLower = mn.toLowerCase()
  const pk = route.primaryKey || 'id'
  const isDrawer = route.actionInterfaceType === 'drawer'
    || route.rawLayoutConfig?.action_interface_type === 'drawer'
  const isModal = route.actionInterfaceType === 'modal'
    || route.rawLayoutConfig?.action_interface_type === 'modal'
  const isActionOverlay = isDrawer || isModal

  const formFieldsToUse = (route.formFields && route.formFields.length > 0)
    ? route.formFields
    : (route.gridFields && route.gridFields.length > 0)
    ? route.gridFields
    : []

  const modalFormFieldsHtml = formFieldsToUse
    .map(f => renderFormField(f, true, 'isView', 'relationalOptions', true))
    .filter(Boolean)
    .join('\n')

  const byocImports = formFieldsToUse
    .filter(f => f.isByoc || f.dataType === 'byoc' || f.id.startsWith('byoc_'))
    .map(f => getByocComponentName(f))
    .filter((v, i, a) => v && a.indexOf(v) === i)
    .map(name => `import { ${name} } from '@/components/${name}'`)
    .join('\n')

  const modalStateVars = isActionOverlay ? `  const [isModalOpen, setIsModalOpen] = useState(false)
  const [modalMode, setModalMode] = useState<'create' | 'edit' | 'view'>('edit')
  const [activeRecord, setActiveRecord] = useState<any>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)` : ''

  const handleAddBody = isActionOverlay
    ? `    setActiveRecord({})
    setModalMode('create')
    setIsModalOpen(true)`
    : `    router.push('${route.path}/new' + (isEmbedded ? '?embedded=true' : ''))`

  const handleEditBody = isActionOverlay
    ? `    setActiveRecord(row)
    setModalMode('edit')
    setIsModalOpen(true)`
    : `    const recordId = String(row.${pk} || row.id)
    router.push(\`${route.path}/\${recordId}\` + (isEmbedded ? '?embedded=true' : ''))`

  const handleViewBody = isActionOverlay
    ? `    setActiveRecord(row)
    setModalMode('view')
    setIsModalOpen(true)`
    : `    const recordId = String(row.${pk} || row.id)
    router.push(\`${route.path}/\${recordId}\` + (isEmbedded ? '?embedded=true' : ''))`

  const modalSaveHandler = isActionOverlay ? `  const handleSaveRecord = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (modalMode === 'view') return
    setIsSaving(true)
    setSaveError(null)
    try {
      const formData = new FormData(e.currentTarget)
      const payload: Record<string, any> = {}
      formData.forEach((val, key) => {
        payload[key] = val === '' ? null : val
      })

      if (modalMode === 'edit' && activeRecord) {
        const recordId = String(activeRecord.${pk} || activeRecord.id)
        const saved: any = await update${mn}(recordId, payload)
        if (saved && (saved.__bpmError || saved.success === false)) throw new Error(saved.__bpmError || saved.error || 'Não foi possível salvar.')
        setDataList(prev => prev.map(item =>
          String(item.${pk} || item.id) === recordId ? { ...item, ...payload } : item
        ))
      } else {
        const res: any = await create${mn}(payload)
        if (res && (res.__bpmError || res.success === false)) throw new Error(res.__bpmError || res.error || 'Não foi possível salvar.')
        if (res) setDataList(prev => [res, ...prev])
      }
      setIsModalOpen(false)
      setActiveRecord(null)
      router.refresh()
    } catch (err: any) {
      console.error('Erro ao salvar registro:', err)
      setSaveError(err?.message || String(err) || 'Erro ao salvar registro.')
    } finally {
      setIsSaving(false)
    }
  }

  const data = activeRecord
  const isEdit = modalMode === 'edit' || modalMode === 'view'
  const isView = modalMode === 'view'` : ''

  const modalJsx = isActionOverlay ? (
    isDrawer ? `
      {isModalOpen && (
        <div 
          className="fixed inset-0 z-[200] bg-black/60 backdrop-blur-sm flex justify-end animate-in fade-in duration-200"
          onClick={() => setIsModalOpen(false)}
        >
          <div 
            className="w-full max-w-lg h-full bg-white dark:bg-neutral-900 shadow-2xl border-l border-neutral-200 dark:border-neutral-800 flex flex-col animate-in slide-in-from-right duration-300 relative"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between p-6 border-b border-neutral-100 dark:border-neutral-800">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/50 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                  {modalMode === 'view' ? (
                    <Eye className="w-5 h-5" />
                  ) : modalMode === 'create' ? (
                    <Plus className="w-5 h-5" />
                  ) : (
                    <Pencil className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h2 className="text-xl font-bold text-neutral-900 dark:text-white">
                    {modalMode === 'view'
                      ? 'Visualizar Etapa'
                      : modalMode === 'edit'
                      ? 'Editar Etapa'
                      : 'Nova Etapa no Fluxograma'}
                  </h2>
                  <p className="text-xs font-medium text-neutral-400 mt-0.5 font-mono">
                    {modalMode !== 'create'
                      ? ('Registro #' + (activeRecord?.${pk} || activeRecord?.id || ''))
                      : 'Preencha os dados da etapa'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form key={activeRecord ? String(activeRecord.${pk} || activeRecord.id || '') : 'new'} onSubmit={handleSaveRecord} className="flex flex-col flex-1 overflow-hidden">
              {saveError && (
                <div role="alert" className="mx-6 mt-4 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 text-rose-700 dark:text-rose-400 text-xs font-medium">{saveError}</div>
              )}
              <div className="flex-1 overflow-y-auto p-6 space-y-6 custom-scrollbar">
                <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
${modalFormFieldsHtml}
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 p-6 border-t border-neutral-100 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/50">
                {modalMode === 'view' ? (
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="px-6 py-2.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 text-xs font-bold transition-all cursor-pointer"
                  >
                    Fechar
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setIsModalOpen(false)}
                      className="px-5 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-bold text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={isSaving}
                      className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all shadow-lg shadow-indigo-500/20 disabled:opacity-50 cursor-pointer"
                    >
                      <Save className="w-4 h-4" />
                      {isSaving ? 'Salvando...' : 'Salvar Alterações'}
                    </button>
                  </>
                )}
              </div>
            </form>
          </div>
        </div>
      )}` : `
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-neutral-900 rounded-[2rem] border border-neutral-200 dark:border-neutral-800 shadow-2xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between p-6 sm:p-8 border-b border-neutral-100 dark:border-neutral-800">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/50 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                  {modalMode === 'view' ? (
                    <Eye className="w-5 h-5" />
                  ) : modalMode === 'create' ? (
                    <Plus className="w-5 h-5" />
                  ) : (
                    <Pencil className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h2 className="text-xl font-bold text-neutral-900 dark:text-white">
                    {modalMode === 'view'
                      ? 'Visualizar Etapa'
                      : modalMode === 'edit'
                      ? 'Editar Etapa'
                      : 'Nova Etapa no Fluxograma'}
                  </h2>
                  <p className="text-xs font-medium text-neutral-400 mt-0.5 font-mono">
                    {modalMode !== 'create'
                      ? ('Registro #' + (activeRecord?.${pk} || activeRecord?.id || ''))
                      : 'Preencha os dados da etapa'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form key={activeRecord ? String(activeRecord.${pk} || activeRecord.id || '') : 'new'} onSubmit={handleSaveRecord} className="flex flex-col flex-1 overflow-hidden">
              {saveError && (
                <div role="alert" className="mx-6 mt-4 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 text-rose-700 dark:text-rose-400 text-xs font-medium">{saveError}</div>
              )}
              <div className="flex-1 overflow-y-auto p-6 sm:p-8 space-y-6 custom-scrollbar">
                <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
${modalFormFieldsHtml}
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 p-6 sm:p-8 border-t border-neutral-100 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-900/50">
                {modalMode === 'view' ? (
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="px-6 py-2.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 text-xs font-bold transition-all cursor-pointer"
                  >
                    Fechar
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setIsModalOpen(false)}
                      className="px-5 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-bold text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={isSaving}
                      className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all shadow-lg shadow-indigo-500/20 disabled:opacity-50 cursor-pointer"
                    >
                      <Save className="w-4 h-4" />
                      {isSaving ? 'Salvando...' : 'Salvar Alterações'}
                    </button>
                  </>
                )}
              </div>
            </form>
          </div>
        </div>
      )}`
  ) : ''

  return `'use client'

import React, { useState, useEffect, useMemo } from 'react'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { update${mn}, delete${mn}, create${mn} } from '@/app/actions/${mnLower}'
import { fields, blueprintConfig } from './schema'
${byocImports ? `${byocImports}\n` : ''}import { Eye, Pencil, Plus, X, Save } from 'lucide-react'

${FORM_INPUT_FORMAT_HELPERS}

// Carregamento dinâmico sem SSR para segurança do React Flow
const BlueprintBoard = dynamic(
  () => import('@/components/BlueprintBoard').then(mod => mod.BlueprintBoard),
  {
    ssr: false,
    loading: () => (
      <div className="w-full h-[650px] flex flex-col items-center justify-center bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl p-8 space-y-4">
        <div className="w-12 h-12 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-xs font-bold text-neutral-500 uppercase tracking-widest">
          Carregando fluxograma...
        </p>
      </div>
    ),
  }
)

export function BlueprintClient({
  initialData,
  relationalOptions = {},
  initialParams = {},
  isEmbedded = false,
}: {
  initialData: any[]
  relationalOptions?: Record<string, Array<{ value: string; label: string }>>
  initialParams?: Record<string, string | undefined>
  isEmbedded?: boolean
}) {
  const router = useRouter()
  const [dataList, setDataList] = useState<any[]>(initialData)

${modalStateVars}

  useEffect(() => {
    setDataList(initialData)
  }, [initialData])

  // Filtragem dos nós por argumentos/filtros recebidos via searchParams ou custom actions
  const filteredData = useMemo(() => {
    return dataList.filter(item => {
      for (const [rawKey, rawVal] of Object.entries(initialParams || {})) {
        if (!rawVal || !String(rawVal).trim()) continue
        if (rawKey === 'embedded' || rawKey === 'preview' || rawKey === 'return_to' || rawKey === 'parent_id' || rawKey === 'mode' || rawKey === 'view_mode' || rawKey === 'tab' || rawKey === 'layout' || rawKey.includes('.')) continue
        const val = String(rawVal).trim().toLowerCase()
        const col = rawKey.endsWith('_filter') ? rawKey.replace(/_filter$/, '') : rawKey

        const possibleCols = [
          col,
          col.replace(/_/g, '.'),
          col.endsWith('_id') ? col.slice(0, -3) : (col + '_id'),
          rawKey,
        ]

        let matched = false
        for (const c of possibleCols) {
          const itemVal = item[c] ?? (item as any)?.[c.toLowerCase()]
          if (itemVal !== undefined && itemVal !== null) {
            const strVal = String(itemVal).toLowerCase()
            if (strVal === val || strVal.includes(val)) {
              matched = true
              break
            }
          }
        }
        if (!matched) return false
      }
      return true
    })
  }, [dataList, initialParams])

  const handleMove = async (recordId: string, payload: Record<string, any>) => {
    setDataList(prev =>
      prev.map(item =>
        String(item.${pk} || item.id) === recordId
          ? { ...item, ...payload }
          : item
      )
    )
    await update${mn}(recordId, payload)
  }

  const handleDelete = async (row: any) => {
    const recordId = String(row.${pk} || row.id)
    try {
      const res = await delete${mn}(recordId)
      if (res && (res as any).success === false) {
        console.warn('Não foi possível excluir o registro:', (res as any).error)
        return
      }
      setDataList(prev => prev.filter(item => String(item.${pk} || item.id) !== recordId))
      router.refresh()
    } catch (err: any) {
      console.error('Erro ao excluir registro:', err)
    }
  }

  const handleAdd = () => {
${handleAddBody}
  }

  const handleEdit = (row: any) => {
${handleEditBody}
  }

  const handleView = (row: any) => {
${handleViewBody}
  }

${modalSaveHandler}

  return (
    <div className="space-y-6">
      <BlueprintBoard
        data={filteredData}
        fields={fields}
        blueprintConfig={blueprintConfig}
        relationalOptions={relationalOptions}
        onView={handleView}
        onEdit={handleEdit}
        onDelete={handleDelete}
        onMove={handleMove}
      />
${modalJsx}
    </div>
  )
}
`
}
