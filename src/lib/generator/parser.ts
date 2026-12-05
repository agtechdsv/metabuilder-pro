import { cleanRowPolicy, cleanTableAccessMode } from '../rowPolicy/policy'
import { cleanAuditConfig, effectiveAudit } from '../rowPolicy/audit'
import { buildAccessAdmin } from './accessAdmin'
import { buildBpmExport } from './bpmExport'
import {
  AppAST,
  BackendStack,
  JavaVersion,
  DbType,
  WorkspaceAST,
  WorkspaceProjectNode,
  ModelNode,
  RouteNode,
  ActionNode,
  FieldNode,
  ResolvedField,
  ResolvedFieldConfig,
  ViewButton,
  CustomActionDef,
  CustomSlotTab,
  RelationTab,
  SubRelationDetail,
  NavigationItem,
  AuthConfig,
  ButtonStyle,
  ButtonActionType,
  TimelineConfig,
  AnalyticsConfig,
  AnalyticsWidget,
  SchedulerConfig,
  GalleryConfig,
  GanttConfig,
  MapConfig,
  BlueprintConfig,
  MindmapConfig,
  MindmapLevel,
} from './ast'
import { getActionContexts, getActionGroupFields } from '@/lib/customActionsHelper'
import { resolveRelations, resolveAllJoins } from '@/lib/relationPathFinder'
import { flattenGroupChildren } from '@/lib/slotGroups'
import { cleanRlsRules } from '@/lib/bi/access'
import { perfSettings } from '@/lib/bi/perf'

/**
 * parser.ts
 *
 * Converte o JSON exportado do MetaBuilder para a AST do CleanCodeGenerator.
 *
 * Replica FIELMENTE as 5 etapas que o Runtime Web executa em [view_slug]/page.tsx:
 *   Etapa 1 — Leitura completa de ui_views + ui_components + fields
 *   Etapa 2 — Resolução do logic_type 'personalizado' (herança do UC mestre)
 *   Etapa 3 — Separação e ordenação de campos por zona (grid / form / filter)
 *   Etapa 4 — Aplicação de fields_metadata (labels, cores, formatos por zona)
 *   Etapa 5 — Resolução de campos de JOIN entre tabelas (tabela.coluna)
 */

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function toPascalCase(str: string): string {
  // nome todo em maiúsculas (o padrão do Oracle: ITENS_PEDIDO) vira minúsculo antes, para as palavras se separarem (ItensPedido, não ITENSPEDIDO)
  const s = str || ''
  return (/[a-z]/.test(s) ? s : s.toLowerCase())
    .replace(/[^a-zA-Z0-9]+(.)/g, (_m, chr) => chr.toUpperCase())
    .replace(/^[a-z]/, (m) => m.toUpperCase())
}

// ─────────────────────────────────────────────────────────────────────────────
// Normalização de tipos (DB-agnostic)
// Converte tipos brutos de qualquer banco para um tipo canônico universal.
// Tipos canônicos: varchar | char | text | clob | integer | numeric | boolean
//                  date | timestamp | time | uuid | json | blob
// Garante que o gerador de view produza código IDÊnTICO independente
// de o projeto usar Postgres, Oracle, MySQL ou SQL Server.
// ─────────────────────────────────────────────────────────────────────────────
export function normalizeDbColumnType(rawType: string): string {
  // Remove precisão/escala: VARCHAR2(255) → varchar2, NUMBER(10,2) → number
  const t = (rawType || '').toLowerCase().trim().replace(/\s*\(.*\)/, '').trim()

  // ── Oracle ──────────────────────────────────────────────────────────────────────
  if (t === 'varchar2' || t === 'nvarchar2') return 'varchar'
  if (t === 'nchar') return 'char'
  if (t === 'nclob') return 'clob'
  if (t === 'number' || t === 'binary_float' || t === 'binary_double') return 'numeric'
  if (t === 'long') return 'text'
  if (t === 'raw' || t === 'long raw') return 'blob'
  if (t === 'xmltype' || t === 'sys.xmltype') return 'text'
  if (t.startsWith('interval')) return 'varchar'

  // ── Postgres ───────────────────────────────────────────────────────────────────
  if (t === 'character varying') return 'varchar'
  if (t === 'character') return 'char'
  if (['bigint', 'int8', 'int4', 'int2', 'smallint', 'integer', 'int', 'serial', 'bigserial', 'smallserial'].includes(t)) return 'integer'
  if (['real', 'double precision', 'money', 'decimal', 'float8', 'float4'].includes(t)) return 'numeric'
  if (t === 'bytea') return 'blob'
  if (t === 'timestamptz' || t.startsWith('timestamp')) return 'timestamp'
  if (t === 'timetz' || t.startsWith('time')) return 'time'
  if (t === 'boolean' || t === 'bool') return 'boolean'
  if (t === 'jsonb') return 'json'
  if (t === 'tsvector' || t === 'tsquery') return 'text'

  // ── SQL Server ────────────────────────────────────────────────────────────────
  if (t === 'nvarchar') return 'varchar'
  if (t === 'ntext') return 'text'
  if (['datetime', 'datetime2', 'smalldatetime', 'datetimeoffset'].includes(t)) return 'timestamp'
  if (t === 'bit') return 'boolean'
  if (t === 'image' || t === 'varbinary') return 'blob'
  if (t === 'tinyint') return 'integer'
  if (t === 'uniqueidentifier') return 'uuid'
  if (t === 'smallmoney') return 'numeric'

  // ── MySQL / MariaDB ─────────────────────────────────────────────────────────────
  if (['tinytext', 'mediumtext', 'longtext'].includes(t)) return 'text'
  if (['tinyblob', 'mediumblob', 'longblob'].includes(t)) return 'blob'
  if (t === 'enum' || t === 'set') return 'varchar'
  if (t === 'year') return 'integer'
  if (t === 'double') return 'numeric'

  // ── Já canônico ou desconhecido → retorna como está (lowercase sem precisão) ──
  return t || 'varchar'
}

/**
 * Mapeia um tipo canônico (pós-normalização) para o FieldNode['type'] da AST.
 * Usando normalizeDbColumnType primeiro, este mapeamento funciona corretamente
 * para Postgres, Oracle, MySQL e SQL Server sem ramificações por banco.
 */
function mapFieldType(dbType: string, uiWidget?: string): FieldNode['type'] {
  // Oracle armazena booleans como VARCHAR2 com default 'true'/'false'.
  // O campo fica configurado com ui_widget='checkbox' no Supabase → detectamos aqui.
  if (uiWidget === 'checkbox') return 'boolean'

  const canonical = normalizeDbColumnType(dbType)
  if (canonical === 'integer' || canonical === 'numeric') return 'number'
  if (canonical === 'boolean') return 'boolean'
  if (canonical === 'date' || canonical === 'timestamp' || canonical === 'time') return 'date'
  if (canonical === 'uuid') return 'uuid'
  if (canonical === 'json') return 'json'
  return 'string'
}

/**
 * Encontra a coluna de exibição preferencial de uma tabela.
 * Usa normalizeDbColumnType para identificar colunas de texto corretamente
 * independente de os tipos virem como VARCHAR2 (Oracle), character varying (PG),
 * nvarchar (SQL Server) ou text (MySQL).
 */
function findDisplayColumn(fields: any[]): string {
  if (!fields || fields.length === 0) return ''
  const TEXT_CANONICAL = new Set(['varchar', 'char', 'text', 'clob', 'string'])
  const strField = fields.find((f: any) => {
    if (f.is_primary_key || f.isPrimary) return false
    return TEXT_CANONICAL.has(normalizeDbColumnType(String(f.data_type || f.type || '')))
  })
  if (strField) return strField.db_column_name || strField.dbColumn || ''
  const pkField = fields.find((f: any) => f.is_primary_key || f.isPrimary)
  if (pkField) return pkField.db_column_name || pkField.dbColumn || ''
  return fields[0]?.db_column_name || fields[0]?.dbColumn || ''
}

function enrichFieldsWithRelations(
  fieldsList: ResolvedField[],
  model: { id: string; dbTable: string },
  rawRelations: any[],
  rawModels: any[],
  rawFields: any[]
): ResolvedField[] {
  return fieldsList.map(f => {
    if (f.config?.component?.options_type === 'enumeration' || f.config?.options_type === 'enumeration') {
      return f
    }
    if (f.config?.relation?.targetTable && f.config?.relation?.displayColumn) {
      return f
    }
    const configuredTarget = f.config?.component?.rel_table || f.config?.rel_table || f.config?.relation?.targetTable
    const configuredDisplay = f.config?.component?.rel_label || f.config?.rel_label || f.config?.relation?.displayColumn
    const configuredValue = f.config?.component?.rel_value || f.config?.rel_value || f.config?.relation?.valueColumn

    const colOnly = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
    const fkRel = rawRelations.find((r: any) =>
      r.from_model_id === model.id && (r.from_field_id === f.id || r.from_column === colOnly)
    )
    // Matching case-insensitive: rel_table="funcionarios" deve encontrar db_table_name="FUNCIONARIOS" (Oracle)
    const configuredTargetLower = configuredTarget?.toLowerCase()
    let targetModel = configuredTarget
      ? rawModels.find((m: any) => m.db_table_name.toLowerCase() === configuredTargetLower)
      : (fkRel ? rawModels.find((m: any) => m.id === fkRel.to_model_id) : null)

    if (targetModel) {
      const targetFields = rawFields.filter((rf: any) => rf.model_id === targetModel.id)
      const pkCol = configuredValue || targetFields.find((rf: any) => rf.is_primary_key)?.db_column_name || targetFields[0]?.db_column_name || ''
      const dispCol = configuredDisplay || findDisplayColumn(targetFields) || pkCol
      return {
        ...f,
        config: {
          ...f.config,
          relation: {
            targetTable: targetModel.db_table_name,
            targetModel: toPascalCase(targetModel.db_table_name),
            displayColumn: dispCol,
            valueColumn: pkCol,
          }
        }
      }
    }
    return f
  })
}

/**
 * Resolve se um campo pertence a uma tabela de JOIN (model_id diferente da view).
 * Retorna { dbColumn, sqlExpression } no mesmo formato que o Runtime usa.
 */
function resolveFieldJoin(
  field: any,
  viewModelId: string,
  allModels: any[]
): { dbColumn: string; sqlExpression: string } {
  const colName = field.db_column_name
  if (field.model_id && field.model_id !== viewModelId) {
    const joinedTable = allModels.find((m: any) => m.id === field.model_id)?.db_table_name
    if (joinedTable) {
      return {
        dbColumn: `${joinedTable}.${colName}`,
        sqlExpression: `${joinedTable}.${colName} AS "${joinedTable}.${colName}"`,
      }
    }
  }
  return { dbColumn: colName, sqlExpression: colName }
}

/**
 * Aplica fields_metadata de uma view sobre uma lista de campos de uma zona.
 * Mesma lógica do Runtime: meta por zona sobrepõe meta global.
 */
function applyFieldsMeta(
  fieldId: string,
  zone: 'grid' | 'form' | 'filter',
  fieldsMetadata: Record<string, any>,
  baseFieldConfig: any,
  rawField?: any,
  modelName?: string,
  enumsMap: Record<string, Array<{ label: string; value: string }>> = {}
): ResolvedFieldConfig {
  const colName = (rawField?.db_column_name || '').toLowerCase()
  const rawId = (rawField?.id || fieldId || '').toLowerCase()
  const tblName = (modelName || '').toLowerCase()
  const fullColName = tblName && colName ? `${tblName}.${colName}` : ''

  // Busca chaves candidatas no fieldsMetadata do Studio com prioridade crescente:
  // As chaves específicas com prefixo da zona vêm por último para prevalecerem sobre chaves genéricas.
  const candidateKeys = [
    rawId || null,
    fieldId,
    colName || null,
    fullColName || null,
    colName ? `${zone}-${colName}` : null,
    fullColName ? `${zone}-${fullColName}` : null,
    rawId ? `${zone}-${rawId}` : null,
    `${zone}-${fieldId}`,
  ].filter(Boolean) as string[]

  let mergedMeta: Record<string, any> = {}
  for (const k of candidateKeys) {
    if (fieldsMetadata[k]) {
      mergedMeta = { ...mergedMeta, ...fieldsMetadata[k] }
    }
  }

  // Busca também por chaves case-insensitive e correspondência parcial no fieldsMetadata
  for (const [mk, mv] of Object.entries(fieldsMetadata)) {
    const mkLower = mk.toLowerCase()
    // IMPORTANTE: Nunca permita que metadados explicitamente prefixados com outra zona sobrescrevam a zona atual!
    const otherZones = ['grid', 'form', 'filter'].filter(z => z !== zone)
    if (otherZones.some(oz => mkLower.startsWith(`${oz}-`))) {
      continue
    }

    if (
      (colName && (mkLower === colName || mkLower === `${zone}-${colName}` || mkLower.endsWith(`.${colName}`))) ||
      (rawId && (mkLower === rawId || mkLower === `${zone}-${rawId}` || mkLower.endsWith(rawId))) ||
      (fullColName && (mkLower === fullColName || mkLower === `${zone}-${fullColName}`))
    ) {
      mergedMeta = { ...mergedMeta, ...mv }
    }
  }

  const merged = { ...baseFieldConfig, ...mergedMeta }

  let options =
    mergedMeta.options ||
    mergedMeta.component?.options ||
    mergedMeta.component?.fixed_options ||
    mergedMeta.fixed_options ||
    merged.options ||
    merged.component?.options ||
    merged.component?.fixed_options ||
    merged.fixed_options ||
    rawField?.options ||
    rawField?.enum_values ||
    rawField?.fixed_options ||
    baseFieldConfig?.options ||
    baseFieldConfig?.enum_values ||
    baseFieldConfig?.fixed_options

  const comp = mergedMeta.component || merged.component || baseFieldConfig?.component
  const compType = String(comp?.type || '').toLowerCase()
  if (comp && comp.options_type === 'enumeration' && comp.rel_table && !['text', 'number', 'textarea'].includes(compType)) {
    const enumOpts = enumsMap[comp.rel_table] || enumsMap[comp.rel_table.toLowerCase()]
    if (enumOpts && enumOpts.length > 0) {
      options = enumOpts
    }
  }

  if (typeof options === 'string') {
    try {
      const parsed = JSON.parse(options)
      if (Array.isArray(parsed)) options = parsed
    } catch (_) {}
    if (typeof options === 'string') {
      options = options.split(/[\n,]+/).map(s => s.trim()).filter(Boolean).map(s => ({ label: s, value: s }))
    }
  }

  if (Array.isArray(options)) {
    options = options.map((opt: any) => typeof opt === 'string' ? { label: opt, value: opt } : opt)
  }


  if (options && Array.isArray(options) && options.length > 0) {
    merged.options = options
    if (merged.component) {
      merged.component = { ...(merged.component || {}), options }
    }
  }

  const relation = mergedMeta.relation || merged.relation || rawField?.relation || baseFieldConfig?.relation

  // Extrai colunas de 1 a 12 com prioridade ABSOLUTA para a metadata da zona configurada no Studio
  const rawCols =
    mergedMeta.component?.gridSpan ??
    mergedMeta.component?.modalGridSpan ??
    mergedMeta.gridSpan ??
    mergedMeta.modalGridSpan ??
    mergedMeta.component?.columns ??
    mergedMeta.component?.col_span ??
    mergedMeta.component?.colspan ??
    mergedMeta.component?.layout_padrao?.colunas ??
    mergedMeta.component?.layout_padrao?.ocupar_colunas ??
    mergedMeta.layout_padrao?.colunas ??
    mergedMeta.layout_padrao?.ocupar_colunas ??
    mergedMeta.layout?.columns ??
    mergedMeta.layout?.col_span ??
    mergedMeta.columns ??
    mergedMeta.col_span ??
    mergedMeta.colSpan ??
    mergedMeta.ocupar_colunas ??
    baseFieldConfig?.component?.gridSpan ??
    baseFieldConfig?.gridSpan ??
    baseFieldConfig?.columns ??
    baseFieldConfig?.col_span

  let columns: number | undefined
  if (rawCols !== undefined && rawCols !== null && rawCols !== '') {
    if (typeof rawCols === 'number') {
      columns = rawCols
    } else if (typeof rawCols === 'string') {
      const m = rawCols.match(/\d+/)
      if (m) columns = parseInt(m[0], 10)
    }
  }

  const formulaTokens =
    mergedMeta.content?.formula_tokens ||
    mergedMeta.formula_tokens ||
    mergedMeta.formulaTokens ||
    merged.content?.formula_tokens ||
    merged.formula_tokens ||
    merged.formulaTokens ||
    baseFieldConfig?.content?.formula_tokens ||
    baseFieldConfig?.formula_tokens ||
    []

  const dependsOn =
    mergedMeta.component?.depends_on ||
    merged.component?.depends_on ||
    mergedMeta.depends_on ||
    merged.depends_on ||
    baseFieldConfig?.component?.depends_on ||
    baseFieldConfig?.depends_on
  const filterColumn =
    mergedMeta.component?.filter_column ||
    merged.component?.filter_column ||
    mergedMeta.filter_column ||
    merged.filter_column ||
    baseFieldConfig?.component?.filter_column ||
    baseFieldConfig?.filter_column

  return {
    label: mergedMeta.label || merged.label,
    width: mergedMeta.width || mergedMeta.component?.width || merged.width,
    gridSpan: columns || mergedMeta.gridSpan || mergedMeta.component?.gridSpan || merged.gridSpan || merged.component?.gridSpan,
    modalGridSpan: mergedMeta.component?.modalGridSpan || mergedMeta.modalGridSpan || merged.component?.modalGridSpan || merged.modalGridSpan,
    columns: columns || mergedMeta.columns || mergedMeta.col_span || merged.columns || merged.col_span,
    format: mergedMeta.format || merged.format,
    options,
    relation,
    formulaTokens,
    formula_tokens: formulaTokens,
    depends_on: dependsOn,
    dependsOn,
    filter_column: filterColumn,
    filterColumn,
    readOnly: mergedMeta.readOnly || mergedMeta.read_only || mergedMeta.content?.readonly || merged.readOnly || merged.read_only || merged.content?.readonly,
    required: mergedMeta.required || mergedMeta.is_required || mergedMeta.content?.required || merged.required || merged.is_required || merged.content?.required,
    placeholder: mergedMeta.placeholder || mergedMeta.content?.placeholder || merged.placeholder || merged.content?.placeholder,
    multiline: mergedMeta.multiline || mergedMeta.is_multiline || merged.multiline || merged.is_multiline,
    rows: mergedMeta.rows || mergedMeta.component?.rows || merged.rows || merged.component?.rows,
    ...merged,
    ...(columns ? { columns, gridSpan: columns } : {}),
    ...(options ? { options } : {}),
    ...(formulaTokens && formulaTokens.length > 0 ? { formulaTokens, formula_tokens: formulaTokens } : {}),
    ...(dependsOn ? { depends_on: dependsOn, dependsOn } : {}),
    ...(filterColumn ? { filter_column: filterColumn, filterColumn } : {}),
  }
}

/**
 * Converte um componente de ui + field + metadata em um ResolvedField.
 * Replica o .map() que o Runtime usa para montar displayFields e formFields.
 */
function buildResolvedField(
  component: any,
  field: any,
  zone: 'grid' | 'form' | 'filter',
  viewModelId: string,
  allModels: any[],
  fieldsMetadata: Record<string, any>,
  enumsMap: Record<string, Array<{ label: string; value: string }>> = {}
): ResolvedField {
  const model = allModels.find(m => m.id === field.model_id || m.id === viewModelId)
  const modelTableName = model?.db_table_name || ''
  const { dbColumn, sqlExpression } = resolveFieldJoin(field, viewModelId, allModels)
  const zoneConfig =
    zone === 'filter'
      ? { ...(field.config?.filter_config || {}), ...(component.config?.filter_config || {}) }
      : zone === 'grid'
      ? { ...(field.config?.grid_config || {}), ...(component.config?.grid_config || {}) }
      : { ...(field.config?.form_config || {}), ...(component.config?.form_config || {}) }
  const baseConfig = { ...(field.config || {}), ...(component.config || {}), ...zoneConfig }
  const config = applyFieldsMeta(field.id, zone, fieldsMetadata, baseConfig, field, modelTableName, enumsMap)
  const labelFromMeta =
    config.label?.text ||
    (typeof config.label === 'string' ? config.label : null) ||
    config.texto_exibicao ||
    config.display_text
  const label =
    typeof labelFromMeta === 'string' && labelFromMeta.trim()
      ? labelFromMeta
      : component.label || field.display_name || field.db_column_name

  return {
    id: field.id,
    dbColumn,
    sqlExpression,
    label,
    dataType: normalizeDbColumnType(field.data_type || 'varchar'),
    isPrimaryKey: field.is_primary_key || false,
    notNull: isRequiredColumn(field),
    isSortable: field.is_sortable || false,
    isVirtual: false,
    isByoc: false,
    config,
  }
}

const AUDIT_COLUMN = /^(criado_|atualizado_|created_|updated_|deleted_)|^(created|updated)(_at|_by)?$/i

/** NOT NULL, sem valor padrão, fora a chave primária e as colunas de auditoria (preenchidas pelo próprio app/banco). */
function isRequiredColumn(field: any): boolean {
  if (field.is_nullable !== false || field.is_primary_key) return false
  if (field.default_value != null && String(field.default_value).trim() !== '') return false
  return !AUDIT_COLUMN.test(String(field.db_column_name || ''))
}

/**
 * Constrói um ResolvedField para campos virtuais (virt_*) ou BYOC (byoc_*).
 * Replica o inject de campos virtuais que o Runtime faz após o sort.
 */
function buildVirtualField(
  id: string,
  zone: 'grid' | 'form',
  fieldsMetadata: Record<string, any>,
  byocMap: Record<string, string>
): ResolvedField {
  const zoneMeta = fieldsMetadata[`${zone}-${id}`] || {}
  const globalMeta = fieldsMetadata[id] || {}
  const meta = { ...globalMeta, ...zoneMeta }

  const isByoc = id.startsWith('byoc_')
  const byocName = isByoc ? id.split('_').slice(2).join('_') : ''
  const labelText = meta.label?.text || (isByoc ? `[BYOC] ${byocName}` : 'Campo Calculado')

  const formulaTokens = meta.content?.formula_tokens || meta.formula_tokens || meta.formulaTokens || []
  const dependsOn = meta.component?.depends_on || meta.depends_on || meta.dependsOn
  const filterColumn = meta.component?.filter_column || meta.filter_column || meta.filterColumn
  const config: ResolvedFieldConfig = {
    ...meta,
    formulaTokens,
    formula_tokens: formulaTokens,
    ...(dependsOn ? { depends_on: dependsOn, dependsOn } : {}),
    ...(filterColumn ? { filter_column: filterColumn, filterColumn } : {}),
    ...(isByoc ? { compiledCode: byocMap[byocName] } : {}),
  }

  return {
    id,
    dbColumn: id,
    sqlExpression: `NULL AS "${id}"`,
    label: labelText,
    dataType: isByoc ? 'byoc' : 'virtual',
    isPrimaryKey: false,
    isSortable: false,
    isVirtual: !isByoc,
    isByoc,
    config,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Etapa 3 + 4 + 5 — Resolve campos de uma view para as 3 zonas
// ─────────────────────────────────────────────────────────────────────────────

interface ZoneResolutionResult {
  gridFields: ResolvedField[]
  formFields: ResolvedField[]
  filterFields: ResolvedField[]
  primaryKey: string
}

function resolveViewZones(
  view: any,
  allModels: any[],
  allFields: any[],
  byocMap: Record<string, string>,
  enumsMap: Record<string, Array<{ label: string; value: string }>> = {}
): ZoneResolutionResult {
  const layoutConfig = view.layout_config || {}
  const fieldsMetadata: Record<string, any> = layoutConfig.fields_metadata || {}

  // Arrays de IDs na ordem exata configurada pelo dev no Studio
  const gridFieldsOrder: string[] = layoutConfig.grid_fields || []
  const formFieldsOrder: string[] = layoutConfig.form_fields || []
  const filterFieldsOrder: string[] = layoutConfig.filter_fields || []

  const rawComponents: any[] = view.ui_components || []
  const components = rawComponents.map((c: any) => {
    let cfg = c.config
    if (typeof cfg === 'string') {
      try { cfg = JSON.parse(cfg) } catch (_) {}
    }
    return { ...c, config: cfg || {} }
  })
  const viewModelId: string = view.model_id

  // ── Grid Fields ──
  // Componentes que têm zones=['grid'] OU não têm zones (legado = grid)
  const gridComponents = components
    .filter((c: any) => {
      if (c.is_visible === false) return false
      const zones: string[] = c.config?.zones || []
      const field = allFields.find((f: any) => f.id === c.field_id)
      if (!field || field.is_visible_in_list === false) return false
      return zones.includes('grid') || zones.length === 0
    })
    .sort((a: any, b: any) => {
      const fIdA = allFields.find((f: any) => f.id === a.field_id)?.id
      const fIdB = allFields.find((f: any) => f.id === b.field_id)?.id
      const idxA = fIdA ? gridFieldsOrder.indexOf(fIdA) : -1
      const idxB = fIdB ? gridFieldsOrder.indexOf(fIdB) : -1
      if (idxA === -1 && idxB === -1) return (a.order_index || 0) - (b.order_index || 0)
      if (idxA === -1) return 1
      if (idxB === -1) return -1
      return idxA - idxB
    })

  let gridFields: ResolvedField[] = gridComponents.flatMap((c: any) => {
    const field = allFields.find((f: any) => f.id === c.field_id)
    if (!field) return []
    return [buildResolvedField(c, field, 'grid', viewModelId, allModels, fieldsMetadata, enumsMap)]
  })

  // Injeta campos virtuais/BYOC no grid pertencentes a este modelo
  gridFieldsOrder
    .filter((id: string) => id.startsWith('virt_') || id.startsWith('byoc_'))
    .forEach((id: string) => {
      const meta = fieldsMetadata[id] || fieldsMetadata[`grid-${id}`] || {}
      const assignedModelId = id.startsWith('byoc_') ? meta.byoc_model_id : meta.virtual_model_id
      if (assignedModelId && assignedModelId !== viewModelId) {
        return
      }
      if (!gridFields.find((f) => f.id === id)) {
        gridFields.push(buildVirtualField(id, 'grid', fieldsMetadata, byocMap))
      }
    })

  // Re-sort incluindo virtuais
  gridFields.sort((a, b) => {
    const idxA = gridFieldsOrder.indexOf(a.id)
    const idxB = gridFieldsOrder.indexOf(b.id)
    if (idxA === -1 && idxB === -1) return 0
    if (idxA === -1) return 1
    if (idxB === -1) return -1
    return idxA - idxB
  })

  // ── Form Fields ──
  const formComponents = components
    .filter((c: any) => {
      if (c.is_visible === false) return false
      const zones: string[] = c.config?.zones || []
      if (!zones.includes('form')) return false
      const field = allFields.find((f: any) => f.id === c.field_id)
      if (!field || field.is_visible_in_form === false) return false
      // Garante que o form do mestre contenha apenas campos do modelo mestre
      if (field.model_id && field.model_id !== viewModelId) return false
      return true
    })
    .sort((a: any, b: any) => {
      const fIdA = allFields.find((f: any) => f.id === a.field_id)?.id
      const fIdB = allFields.find((f: any) => f.id === b.field_id)?.id
      const idxA = fIdA ? formFieldsOrder.indexOf(fIdA) : -1
      const idxB = fIdB ? formFieldsOrder.indexOf(fIdB) : -1
      if (idxA === -1 && idxB === -1) return (a.order_index || 0) - (b.order_index || 0)
      if (idxA === -1) return 1
      if (idxB === -1) return -1
      return idxA - idxB
    })

  let formFields: ResolvedField[] = formComponents.flatMap((c: any) => {
    const field = allFields.find((f: any) => f.id === c.field_id)
    if (!field) return []
    return [buildResolvedField(c, field, 'form', viewModelId, allModels, fieldsMetadata, enumsMap)]
  })

  // Injeta componentes BYOC e virtuais no form pertencentes a este modelo
  formFieldsOrder
    .filter((id: string) => id.startsWith('byoc_') || id.startsWith('virt_'))
    .forEach((id: string) => {
      const meta = fieldsMetadata[id] || fieldsMetadata[`form-${id}`] || {}
      const assignedModelId = id.startsWith('byoc_') ? meta.byoc_model_id : meta.virtual_model_id
      if (assignedModelId && assignedModelId !== viewModelId) {
        return
      }
      if (!formFields.find((f) => f.id === id)) {
        formFields.push(buildVirtualField(id, 'form', fieldsMetadata, byocMap))
      }
    })

  formFields.sort((a, b) => {
    const idxA = formFieldsOrder.indexOf(a.id)
    const idxB = formFieldsOrder.indexOf(b.id)
    if (idxA === -1 && idxB === -1) return 0
    if (idxA === -1) return 1
    if (idxB === -1) return -1
    return idxA - idxB
  })

  // ── Filter Fields ──
  const filterComponents = components
    .filter((c: any) => {
      if (c.is_visible === false) return false
      const zones: string[] = c.config?.zones || []
      const isExplicitFilterZone = zones.includes('filter')
      const isExplicitFilterOrder = filterFieldsOrder.includes(c.field_id) || filterFieldsOrder.includes(c.id)
      if (!isExplicitFilterZone && !isExplicitFilterOrder) return false
      const field = allFields.find((f: any) => f.id === c.field_id)
      if (!field || field.is_searchable === false) return false
      return true
    })
    .sort((a: any, b: any) => {
      const fIdA = allFields.find((f: any) => f.id === a.field_id)?.id
      const fIdB = allFields.find((f: any) => f.id === b.field_id)?.id
      const idxA = fIdA ? filterFieldsOrder.indexOf(fIdA) : -1
      const idxB = fIdB ? filterFieldsOrder.indexOf(fIdB) : -1
      if (idxA === -1 && idxB === -1) return (a.order_index || 0) - (b.order_index || 0)
      if (idxA === -1) return 1
      if (idxB === -1) return -1
      return idxA - idxB
    })

  const filterFields: ResolvedField[] = filterComponents.flatMap((c: any) => {
    const field = allFields.find((f: any) => f.id === c.field_id)
    if (!field) return []
    return [buildResolvedField(c, field, 'filter', viewModelId, allModels, fieldsMetadata, enumsMap)]
  })

  // Se algum campo em filterFieldsOrder não estava em filterComponents, adiciona diretamente
  filterFieldsOrder.forEach((id: string) => {
    if (!filterFields.find((f) => f.id === id)) {
      const field = allFields.find((f: any) => f.id === id)
      if (field) {
        const dummyComp = { id: `filter_${id}`, field_id: id, config: fieldsMetadata[id] || {} }
        filterFields.push(buildResolvedField(dummyComp, field, 'filter', viewModelId, allModels, fieldsMetadata, enumsMap))
      }
    }
  })

  // ── Primary Key ──
  const pkComponent = components.find((c: any) => {
    const field = allFields.find((f: any) => f.id === c.field_id)
    return field?.is_primary_key === true
  })
  const pkField = allFields.find((f: any) => f.id === pkComponent?.field_id)
  const primaryKey = pkField?.db_column_name || 'id'

  return { gridFields, formFields, filterFields, primaryKey }
}

// ─────────────────────────────────────────────────────────────────────────────
// Etapa 2 — Resolução do 'personalizado' (herança do UC mestre)
// ─────────────────────────────────────────────────────────────────────────────

function resolvePersonalizadoView(view: any, allViews: any[]): any {
  const masterSlug: string | undefined =
    view.layout_config?.master_use_case_slug ||
    view.layout_config?.custom_slots?.[0]?.use_case_slug
  let resolvedMasterView: any = null

  // Tenta pelo slug configurado (evita auto-referência)
  if (masterSlug && masterSlug !== view.slug) {
    const mv = allViews.find((v: any) => v.slug === masterSlug && v.logic_type !== 'personalizado')
    if (
      mv &&
      ((mv.layout_config?.grid_fields?.length || 0) > 0 ||
        (mv.layout_config?.form_fields?.length || 0) > 0)
    ) {
      resolvedMasterView = mv
    }
  }

  // Fallback: UC irmão do mesmo model com mais campos configurados
  if (!resolvedMasterView) {
    const siblings = allViews.filter(
      (v: any) =>
        v.model_id === view.model_id &&
        v.logic_type !== 'personalizado' &&
        v.id !== view.id
    )
    const ranked = siblings
      .filter(
        (v: any) =>
          (v.layout_config?.grid_fields?.length || 0) > 0 ||
          (v.layout_config?.form_fields?.length || 0) > 0
      )
      .sort(
        (a: any, b: any) =>
          (b.layout_config?.form_fields?.length || 0) +
          (b.layout_config?.grid_fields?.length || 0) -
          ((a.layout_config?.form_fields?.length || 0) +
            (a.layout_config?.grid_fields?.length || 0))
      )
    resolvedMasterView = ranked[0] || siblings[0] || null
  }

  if (!resolvedMasterView) return view

  // Herda campos e configurações do mestre (mesma lógica do Runtime)
  return {
    ...view,
    model_id: view.model_id || resolvedMasterView.model_id,
    ui_components: resolvedMasterView.ui_components,
    layout_config: {
      ...view.layout_config,
      grid_fields: resolvedMasterView.layout_config?.grid_fields,
      filter_fields: resolvedMasterView.layout_config?.filter_fields,
      form_fields: resolvedMasterView.layout_config?.form_fields,
      fields_metadata: {
        ...(view.layout_config?.fields_metadata || {}),
        ...(resolvedMasterView.layout_config?.fields_metadata || {}),
      },
    },
    buttons_config: resolvedMasterView.buttons_config,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Buttons — converte buttons_config bruto em ViewButton[]
// ─────────────────────────────────────────────────────────────────────────────

function parseButtons(buttonsConfig: any[]): ViewButton[] {
  if (!Array.isArray(buttonsConfig)) return []

  const ROW_IDS = new Set(['view', 'edit', 'delete'])
  const FILTER_IDS = new Set(['search', 'clear'])
  const HEADER_IDS = new Set(['add', 'create', 'export'])

  const ROW_LABELS = new Set(['visualizar', 'view', 'editar', 'edit', 'excluir', 'delete', 'deletar', 'remover', 'apagar'])
  const FILTER_LABELS = new Set(['pesquisar', 'search', 'buscar', 'limpar', 'clear', 'filtrar', 'filtro', 'limpa'])
  const HEADER_LABELS = new Set(['novo registro', 'novo', 'adicionar', 'add', 'create', 'exportar', 'exportar dados', 'export'])

  return buttonsConfig
    .filter((b: any) => b && b.visible !== false)
    .map((b: any, idx: number): ViewButton => {
      const id = String(b.id || '').toLowerCase().trim()
      const rawAction = String(b.action_key || b.action_type || b.action || b.type || '').toLowerCase().trim()
      const label = String(b.custom_label || b.label || b.name || '').toLowerCase().trim()

      let actionType: ButtonActionType = 'custom'
      let placement: 'header' | 'row' | 'form' | 'filter' = 'header'

      if (id === 'add' || rawAction === 'create') {
        actionType = 'create'
        placement = 'header'
      } else if (id === 'export' || rawAction === 'export') {
        actionType = 'export'
        placement = 'header'
      } else if (id === 'view' || rawAction === 'view') {
        actionType = 'view'
        placement = 'row'
      } else if (id === 'edit' || rawAction === 'update' || rawAction === 'edit' || rawAction === 'pencil') {
        actionType = 'edit'
        placement = 'row'
      } else if (id === 'delete' || rawAction === 'delete') {
        actionType = 'delete'
        placement = 'row'
      } else if (id === 'search' || rawAction === 'search') {
        actionType = 'search'
        placement = 'filter'
      } else if (id === 'clear' || rawAction === 'clear') {
        actionType = 'clear'
        placement = 'filter'
      } else {
        actionType = (b.action_type || 'custom') as ButtonActionType
        if (ROW_IDS.has(id) || ROW_LABELS.has(label)) {
          placement = 'row'
        } else if (FILTER_IDS.has(id) || FILTER_LABELS.has(label)) {
          placement = 'filter'
        } else if (HEADER_IDS.has(id) || HEADER_LABELS.has(label)) {
          placement = 'header'
        } else if (b.placement === 'row' || b.placement === 'form' || b.placement === 'header' || b.placement === 'filter') {
          placement = b.placement
        } else {
          placement = 'row'
        }
      }

      return {
        id: b.id || `btn_${idx}`,
        label: b.custom_label || b.label || b.name || 'Ação',
        icon: b.icon,
        style: (b.style || b.variant || 'primary') as ButtonStyle,
        actionType,
        placement,
        confirmationMessage: b.confirmation_message,
        customLogic: b.custom_logic || b.logic,
        linkTarget: b.link_target || b.url,
        ...(actionType === 'delete' && b.cascade_delete === true ? { cascadeDelete: true } : {}),
      }
    })
    // topo da tela como na plataforma: Exportar, depois os demais, e Novo Registro por último (sort estável)
    .sort((x, y) => headerRank(x) - headerRank(y))
}

function headerRank(b: ViewButton): number {
  if (b.placement !== 'header') return 1
  return b.actionType === 'export' ? 0 : b.actionType === 'create' ? 2 : 1
}

// ─────────────────────────────────────────────────────────────────────────────
// Custom Actions — converte layout_config.custom_actions em ViewButton[]
// Respeita os contextos de exibição configurados pelo dev (row, global_top, master)
// ─────────────────────────────────────────────────────────────────────────────

function parseCustomActions(customActions: any[], allViews: any[] = []): ViewButton[] {
  if (!Array.isArray(customActions)) return []
  const buttons: ViewButton[] = []

  for (const act of customActions) {
    if (!act || act.enabled === false) continue

    const label = act.label || act.name || 'Ação Customizada'
    const icon = act.icon || act.custom_icon || 'Receipt'

    // Resolve URL / caso de uso de destino se o trigger for use_case
    const targetUseCaseSlug = act.usecase_slug || act.target_use_case
    let linkTarget = act.linkTarget || act.url || act.target_url
    if (!linkTarget && targetUseCaseSlug) {
      const targetView = allViews.find(
        (v: any) => v.slug === targetUseCaseSlug || v.id === targetUseCaseSlug || v.name?.toLowerCase() === String(targetUseCaseSlug).toLowerCase()
      )
      const targetSlug = targetView?.slug || targetUseCaseSlug
      linkTarget = `/${targetSlug}`
    }

    const triggerType = act.trigger_type || (targetUseCaseSlug ? 'usecase' : 'custom')
    const usecaseSlug = targetUseCaseSlug
    const usecaseOpenMode = act.usecase_open_mode || 'modal'
    const usecaseModalSize = act.usecase_modal_size || '4xl'
    const usecaseModalWidth = act.usecase_modal_width
    const usecaseModalHeight = act.usecase_modal_height
    const usecaseSelectedFields = act.usecase_selected_fields || []
    const usecaseParams = act.usecase_params || ''

    const searchContexts = [
      ...getActionContexts(act, 'search'),
      ...getActionContexts(act, 'scheduler'),
      ...getActionContexts(act, 'calendar'),
      ...getActionContexts(act, 'board'),
    ]
    const masterContexts = getActionContexts(act, 'master')

    const baseButton: Partial<ViewButton> = {
      label,
      icon,
      color: act.color,
      style: (act.style || 'primary') as ButtonStyle,
      actionType: 'custom',
      confirmationMessage: act.confirmation_message,
      customLogic: act.custom_logic || act.logic || act.trigger_type,
      linkTarget,
      triggerType,
      usecaseSlug,
      usecaseOpenMode,
      usecaseModalSize,
      usecaseModalWidth,
      usecaseModalHeight,
      usecaseSelectedFields,
      usecaseParams,
      linkedBpmWorkflows: Array.isArray(act.linked_bpm_workflows) && act.linked_bpm_workflows.length ? act.linked_bpm_workflows : undefined,
    }

    // 1. Linha do Grid de Pesquisa / Card de Agenda / Kanban / Galeria
    if (searchContexts.includes('row') || searchContexts.includes('card') || searchContexts.includes('item')) {
      buttons.push({
        ...baseButton,
        id: act.id || `custom_act_${label.toLowerCase().replace(/\s+/g, '_')}`,
        placement: 'row',
      } as ViewButton)
    }

    // 2. Cabeçalho / Topo Global da Pesquisa
    if (searchContexts.includes('global_top')) {
      buttons.push({
        ...baseButton,
        id: act.id || `custom_act_${label.toLowerCase().replace(/\s+/g, '_')}_top`,
        placement: 'header',
      } as ViewButton)
    }

    // 3. Topo do Formulário Mestre
    if (masterContexts.includes('global_top') || masterContexts.includes('field_group')) {
      buttons.push({
        ...baseButton,
        id: act.id || `custom_act_${label.toLowerCase().replace(/\s+/g, '_')}_form`,
        placement: 'form',
      } as ViewButton)
    }
  }

  return buttons
}


/** Ação customizada → definição do botão (sem o lugar onde aparece). */
function customActionDef(act: any, allViews: any[]): CustomActionDef {
  const label = act.label || act.name || 'Ação Customizada'
  const targetUseCaseSlug = act.usecase_slug || act.target_use_case
  let linkTarget = act.linkTarget || act.url || act.target_url
  if (!linkTarget && targetUseCaseSlug) {
    const targetView = allViews.find(
      (v: any) => v.slug === targetUseCaseSlug || v.id === targetUseCaseSlug || v.name?.toLowerCase() === String(targetUseCaseSlug).toLowerCase()
    )
    linkTarget = '/' + (targetView?.slug || targetUseCaseSlug)
  }
  return {
    id: act.id || ('custom_act_' + String(label).toLowerCase().replace(/\s+/g, '_')),
    label,
    icon: act.icon || act.custom_icon || 'Receipt',
    color: act.color,
    style: (act.style || 'primary') as ButtonStyle,
    triggerType: act.trigger_type || (targetUseCaseSlug ? 'usecase' : 'custom'),
    usecaseSlug: targetUseCaseSlug,
    usecaseOpenMode: act.usecase_open_mode || 'modal',
    usecaseModalSize: act.usecase_modal_size || '4xl',
    usecaseModalWidth: act.usecase_modal_width,
    usecaseModalHeight: act.usecase_modal_height,
    usecaseSelectedFields: act.usecase_selected_fields || [],
    usecaseParams: act.usecase_params || '',
    linkedBpmWorkflows: Array.isArray(act.linked_bpm_workflows) && act.linked_bpm_workflows.length ? act.linked_bpm_workflows : undefined,
    linkTarget,
  }
}

/**
 * Onde o dev colocou cada ação customizada, fora da tela de pesquisa (essa já vira botão de linha/topo em parseCustomActions):
 *  - formulário mestre: no topo (global_top) ou agrupada a um campo (field_group, à esquerda ou à direita do campo);
 *  - cada aba de relacionamento (location detail:<modelo da aba>): no topo da aba (global_top) ou em cada linha (row).
 * Usa as mesmas regras de leitura da plataforma (getActionContexts / getActionGroupFields).
 */
function resolveActionPlacements(rawActions: any[], allViews: any[], relationTabs: RelationTab[]): {
  masterActions: CustomActionDef[]
  fieldActions: Record<string, { left: CustomActionDef[]; right: CustomActionDef[] }>
} {
  const masterActions: CustomActionDef[] = []
  const fieldActions: Record<string, { left: CustomActionDef[]; right: CustomActionDef[] }> = {}
  if (!Array.isArray(rawActions)) return { masterActions, fieldActions }
  for (const tab of relationTabs) { tab.actionsTop = []; tab.actionsRow = [] }

  for (const act of rawActions) {
    if (!act || act.enabled === false) continue
    const def = customActionDef(act, allViews)

    const master = getActionContexts(act, 'master')
    if (master.includes('global_top')) masterActions.push(def)
    if (master.includes('field_group')) {
      for (const raw of getActionGroupFields(act, 'master')) {
        const col = String(raw).replace(/^(master|detail):/, '')
        if (!col) continue
        const slot = (fieldActions[col] ||= { left: [], right: [] })
        ;(act.group_position === 'left' ? slot.left : slot.right).push(def)
      }
    }

    for (const tab of relationTabs) {
      const ctx = getActionContexts(act, 'detail:' + tab.relatedModelId)
      if (ctx.includes('global_top')) tab.actionsTop!.push(def)
      if (ctx.includes('row')) tab.actionsRow!.push(def)
    }
  }
  return { masterActions, fieldActions }
}

function extractItemTitleField(
  rawItemTitle: any,
  localModelId: string,
  allFields: any[],
  rawRelations: any[]
): string {
  if (!rawItemTitle) return ''
  let parsed: any = null
  if (typeof rawItemTitle === 'string' && rawItemTitle.startsWith('{')) {
    try { parsed = JSON.parse(rawItemTitle) } catch (e) {}
  } else if (typeof rawItemTitle === 'object' && rawItemTitle !== null) {
    parsed = rawItemTitle
  }

  if (parsed) {
    // 1. Se a configuração tiver relation_path, o campo FK local na tabela filha é foreign_column_id
    if (parsed.relation_path && parsed.relation_path.length > 0) {
      const localFkFieldId = parsed.relation_path[0]?.foreign_column_id
      if (localFkFieldId) {
        const matchedLocalFk = allFields.find((f: any) => f.id === localFkFieldId)
        if (matchedLocalFk) {
          return matchedLocalFk.db_column_name
        }
      }
    }

    // 2. Se o target_field_id pertencer a outro modelo, busca a FK local neste modelo que aponta para ele
    if (parsed.target_field_id) {
      const targetField = allFields.find((f: any) => f.id === parsed.target_field_id)
      if (targetField) {
        if (targetField.model_id === localModelId) {
          return targetField.db_column_name
        }
        const fkRel = rawRelations.find((r: any) =>
          r.from_model_id === localModelId && r.to_model_id === targetField.model_id
        )
        if (fkRel) {
          const fkField = allFields.find((f: any) => f.id === fkRel.from_field_id)
          if (fkField) return fkField.db_column_name
        }
      }
    }

    if (parsed.display_label) {
      return parsed.display_label.split('.').pop()!
    }
  }

  // 3. Fallback: string direta (id, UUID, ou nome de coluna)
  const matchedField = allFields.find((f: any) => f.id === rawItemTitle)
  if (matchedField) {
    if (matchedField.model_id === localModelId) return matchedField.db_column_name
    const fkRel = rawRelations.find((r: any) =>
      r.from_model_id === localModelId && r.to_model_id === matchedField.model_id
    )
    if (fkRel) {
      const fkField = allFields.find((f: any) => f.id === fkRel.from_field_id)
      if (fkField) return fkField.db_column_name
    }
    return matchedField.db_column_name
  }

  if (typeof rawItemTitle === 'string') {
    return rawItemTitle.split('.').pop()!
  }
  return ''
}

// ─────────────────────────────────────────────────────────────────────────────
// Relation Tabs — resolve abas de detalhe (relações 1:N)
// ─────────────────────────────────────────────────────────────────────────────

function resolveRelationTabs(
  view: any,
  allViews: any[],
  rawRelations: any[],
  allModels: any[],
  allFields: any[],
  byocMap: Record<string, string>,
  enumsMap: Record<string, Array<{ label: string; value: string }>> = {}
): RelationTab[] {
  const tabs: RelationTab[] = []
  const layoutConfig = view.layout_config || {}
  const joins: any[] = layoutConfig.joins || []
  const detailsDisplayMode: Record<string, string> = layoutConfig.details_display_mode || {}
  const hiddenDetails: string[] = layoutConfig.hidden_details || []
  const tablesConfig: string[] = view.tables_config || []

  const parentModel = allModels.find((m: any) => m.id === view.model_id)
  const parentTableName = (parentModel?.db_table_name || '').toLowerCase()
  const parentTableSingular = parentTableName.endsWith('s') ? parentTableName.slice(0, -1) : parentTableName

  // Relações onde esta view é o "pai" (to_model_id = view.model_id ou master_model_id = view.model_id)
  const parentRelations: any[] = rawRelations.filter(
    (r: any) => (r.to_model_id && r.to_model_id === view.model_id) || (r.master_model_id && r.master_model_id === view.model_id)
  )

  // Fallback via Heurística: Modelos filhos que possuem chave estrangeira para o pai
  for (const childModel of allModels) {
    if (childModel.id === view.model_id) continue
    const already = parentRelations.some((r: any) => (r.from_model_id || r.detail_model_id) === childModel.id)
    if (already) continue

    const childFields = allFields.filter((f: any) => f.model_id === childModel.id)
    const fkField = childFields.find((f: any) => {
      const col = (f.db_column_name || '').toLowerCase()
      const fkt = (f.foreign_key_table || '').toLowerCase()
      return (
        (fkt && fkt === parentTableName) ||
        col === `${parentTableName}_id` ||
        col === `${parentTableSingular}_id` ||
        (f.config?.relation?.targetTable && f.config.relation.targetTable.toLowerCase() === parentTableName)
      )
    })

    if (fkField) {
      parentRelations.push({
        from_model_id: childModel.id,
        to_model_id: view.model_id,
        from_field_id: fkField.id,
        to_field_id: parentModel?.fields?.find((f: any) => f.is_primary_key || f.db_column_name === 'id')?.id,
      })
    }
  }

  for (const rel of parentRelations) {
    const fromId = rel.from_model_id || rel.detail_model_id
    const childModel = allModels.find((m: any) => m.id === fromId)
    if (!childModel) continue

    // Auto-relacionamentos (ex: tarefa_antecessora -> tarefas) nunca são abas de detalhe
    if (childModel.id === view.model_id) continue

    // Se o childModel está explicitamente oculto ou não faz parte dos joins/detalhes configurados:
    if (hiddenDetails.includes(childModel.id) || (childModel.db_table_name && hiddenDetails.includes(childModel.db_table_name))) continue
    if (detailsDisplayMode[childModel.id] === 'hidden' || (childModel.db_table_name && detailsDisplayMode[childModel.db_table_name] === 'hidden')) continue

    const childModelFields = allFields.filter((f: any) => f.model_id === childModel.id)
    const childModelFieldIds = new Set(childModelFields.map((f: any) => f.id))
    const parentViewFormFieldsOrder: string[] = layoutConfig.form_fields || []

    // Se a view possui tables_config explícito (modelos selecionados no Studio), valida pertinência
    if (tablesConfig && tablesConfig.length > 0) {
      const isInTables = tablesConfig.some((t: string) =>
        t === childModel.id ||
        t === childModel.db_table_name ||
        t.toLowerCase() === childModel.db_table_name?.toLowerCase()
      )
      const hasConfiguredFields = childModelFields.some((f: any) => parentViewFormFieldsOrder.includes(f.id))
      const isExplicitTab = detailsDisplayMode[childModel.id] === 'tabs' || detailsDisplayMode[childModel.id] === 'sections'
      const isJoined = joins.some((j: any) => j.table === childModel.db_table_name || j.model_id === childModel.id)

      if (!isInTables && !hasConfiguredFields && !isExplicitTab && !isJoined) {
        continue
      }
    }

    const fkFieldId = rel.from_field_id || rel.foreign_column_id
    let fkFieldRaw = allFields.find((f: any) => f.id === fkFieldId)
    if (!fkFieldRaw) {
      fkFieldRaw = childModelFields.find((f: any) => {
        const col = (f.db_column_name || '').toLowerCase()
        const fkt = (f.foreign_key_table || '').toLowerCase()
        return (fkt && fkt === parentTableName) || col === `${parentTableName}_id` || col === `${parentTableSingular}_id`
      })
    }
    const foreignKey = fkFieldRaw?.db_column_name || `${parentTableName}_id`

    const childModelName = toPascalCase(childModel.db_table_name)

    const childView = allViews.find(
      (v: any) => (v.model_id === fromId || v.model_id === childModel.id) && v.logic_type !== 'personalizado'
    )
    const parentViewFieldsMetadata = {
      ...(childView?.layout_config?.fields_metadata || {}),
      ...(layoutConfig.fields_metadata || {}),
    }

    // 1. Prioridade Máxima: Campos configurados diretamente no Use Case atual (layout_config da view pai no Studio)
    const configuredChildFieldIds = parentViewFormFieldsOrder.filter(fid => {
      if (childModelFieldIds.has(fid)) return true
      if (fid.startsWith('virt_') || fid.startsWith('byoc_')) {
        const meta = parentViewFieldsMetadata[fid] || {}
        return meta.virtual_model_id === childModel.id || meta.byoc_model_id === childModel.id
      }
      return false
    })

    const childViewFieldsMetadata = {
      ...(childView?.layout_config?.fields_metadata || {}),
      ...parentViewFieldsMetadata,
    }

    let childGridFields: ResolvedField[] = []
    let childFormFields: ResolvedField[] = []

    if (configuredChildFieldIds.length > 0) {
      const formComponents = (view.ui_components || []).filter((c: any) => {
        const field = allFields.find((f: any) => f.id === c.field_id)
        return field && childModelFieldIds.has(field.id)
      })
      childFormFields = configuredChildFieldIds.map(fid => {
        if (fid.startsWith('virt_') || fid.startsWith('byoc_')) {
          return buildVirtualField(fid, 'form', childViewFieldsMetadata, byocMap)
        }
        const field = allFields.find((f: any) => f.id === fid)
        const comp = formComponents.find((c: any) => c.field_id === fid) || { field_id: fid, config: {} }
        return buildResolvedField(comp, field, 'form', childModel.id, allModels, childViewFieldsMetadata, enumsMap)
      })
      childGridFields = childFormFields.slice(0, 6)
    } else if (childView) {
      const resolved = resolveViewZones(childView, allModels, allFields, byocMap)
      childGridFields = resolved.gridFields
        .filter(f => {
          const colName = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
          return f.isVirtual || childModelFieldIds.size === 0 || childModelFields.some(mf => mf.db_column_name === colName)
        })
        .slice(0, 6)
      childFormFields = resolved.formFields
        .filter(f => {
          const colName = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
          return f.isVirtual || childModelFieldIds.size === 0 || childModelFields.some(mf => mf.db_column_name === colName)
        })
      if (childFormFields.length === 0) {
        childFormFields = childGridFields
      }
    } else {
      // Fallback: usa os campos do modelo filho
      const auditColumns = new Set(['criado_em', 'atualizado_em', 'created_at', 'updated_at', 'deleted_at'])
      const candidateFields = childModelFields.filter((f: any) =>
        !f.is_primary_key &&
        f.db_column_name !== foreignKey &&
        !auditColumns.has(f.db_column_name.toLowerCase())
      )
      const listToMap = candidateFields.length > 0 ? candidateFields : childModelFields
      childGridFields = listToMap.map((f: any): ResolvedField => {
        const dt = (f.data_type || '').toLowerCase()
        const isDate = dt === 'date' || dt.includes('time') || f.db_column_name.includes('data')
        const isLookup = Boolean(f.foreign_key_table || f.is_foreign_key || f.db_column_name.endsWith('_id') || f.db_column_name.startsWith('id_') || f.config?.relation)
        const cols = isDate ? 3 : isLookup ? 9 : 6
        const width = isDate ? '25%' : isLookup ? '75%' : '50%'

        return {
          id: f.id,
          dbColumn: f.db_column_name,
          sqlExpression: f.db_column_name,
          label: f.display_name || f.db_column_name,
          dataType: f.data_type || 'varchar',
          isPrimaryKey: f.is_primary_key || false,
          isSortable: f.is_sortable || false,
          isVirtual: false,
          isByoc: false,
          config: { columns: cols, width, gridSpan: cols, modalGridSpan: cols, modalWidth: width, ...(f.config || {}) },
        }
      })
      childFormFields = childGridFields
    }

    // Enriquece campos de FK/Lookup com a relação para a tabela destino respeitando as configs do Studio e dicionário do banco
    const enrichRelationFields = (fieldsList: ResolvedField[]) => {
      return fieldsList.map(f => {
        if (f.config?.component?.options_type === 'enumeration' || f.config?.options_type === 'enumeration') {
          return f
        }
        if (f.config?.relation?.targetTable && f.config?.relation?.displayColumn) {
          return f
        }

        const configuredTarget = f.config?.component?.rel_table || f.config?.rel_table || f.config?.relation?.targetTable
        const configuredDisplay = f.config?.component?.rel_label || f.config?.rel_label || f.config?.relation?.displayColumn
        const configuredValue = f.config?.component?.rel_value || f.config?.rel_value || f.config?.relation?.valueColumn

        const colOnly = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
        const fkRel = rawRelations.find((r: any) =>
          r.from_model_id === childModel.id && (r.from_field_id === f.id || r.from_column === colOnly)
        )
        let targetModel = configuredTarget
          ? allModels.find((m: any) =>
              m.id === configuredTarget ||
              m.db_table_name?.toLowerCase() === String(configuredTarget).toLowerCase() ||
              m.name?.toLowerCase() === String(configuredTarget).toLowerCase()
            )
          : (fkRel ? allModels.find((m: any) => m.id === fkRel.to_model_id) : null)

        if (targetModel && targetModel.db_table_name) {
          const targetTableName = targetModel.db_table_name
          const targetFields = allFields.filter((tf: any) => tf.model_id === targetModel.id)
          const pkCol = configuredValue || targetFields.find((tf: any) => tf.is_primary_key)?.db_column_name || targetFields[0]?.db_column_name || 'id'
          const dispCol = configuredDisplay || findDisplayColumn(targetFields) || pkCol

          return {
            ...f,
            config: {
              ...f.config,
              relation: {
                targetTable: targetTableName,
                targetModel: toPascalCase(targetTableName),
                displayColumn: dispCol,
                valueColumn: pkCol,
              }
            }
          }
        }
        return f
      })
    }

    const uniqueByDbCol = (list: ResolvedField[]) => {
      const seen = new Set<string>()
      return list.filter(f => {
        const colOnly = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
        const key = (colOnly || f.id).toLowerCase()
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
    }

    childGridFields = uniqueByDbCol(enrichRelationFields(childGridFields))
    childFormFields = uniqueByDbCol(enrichRelationFields(childFormFields))

    const tabLabel = layoutConfig.details_tab_titles?.[childModel.id] || childModel.display_name || childModelName

    // Identifica o campo configurado no Studio como título do item (details_item_titles)
    const rawItemTitle = layoutConfig.details_item_titles?.[childModel.id] || layoutConfig.details_item_titles?.[childModel.db_table_name] || ''
    const itemTitleField = extractItemTitleField(rawItemTitle, childModel.id, allFields, rawRelations)

    // Identifica sub-detalhes (relações 1:N filhas deste modelo)
    // Apenas considera se houver campos do sub-modelo explicitamente configurados na tela pelo Studio
    const subRelations = rawRelations.filter((r: any) => {
      if (r.to_model_id !== childModel.id || r.from_model_id === view.model_id) return false
      const subModel = allModels.find((m: any) => m.id === r.from_model_id)
      if (!subModel) return false

      const subModelFields = allFields.filter((f: any) => f.model_id === subModel.id)
      const subModelFieldIds = new Set(subModelFields.map((f: any) => f.id))
      const hasConfiguredFields = parentViewFormFieldsOrder.some(fid => {
        if (subModelFieldIds.has(fid)) return true
        if (fid.startsWith('virt_') || fid.startsWith('byoc_')) {
          const meta = parentViewFieldsMetadata[fid] || {}
          return meta.virtual_model_id === subModel.id || meta.byoc_model_id === subModel.id
        }
        return false
      })
      return hasConfiguredFields
    })
    const subDetails: SubRelationDetail[] = subRelations.map((sr: any) => {
      const subModel = allModels.find((m: any) => m.id === sr.from_model_id)
      if (!subModel) return null
      const subFkField = allFields.find((f: any) => f.id === sr.from_field_id)
      const subFkCol = subFkField?.db_column_name || `${childModel.db_table_name}_id`
      const subModelName = toPascalCase(subModel.db_table_name)
      const subView = allViews.find(
        (v: any) => v.model_id === subModel.id && v.logic_type !== 'personalizado'
      )

      const subModelFields = allFields.filter((f: any) => f.model_id === subModel.id)
      const subModelFieldIds = new Set(subModelFields.map((f: any) => f.id))

      const configuredSubFieldIds = parentViewFormFieldsOrder.filter(fid => {
        if (subModelFieldIds.has(fid)) return true
        if (fid.startsWith('virt_') || fid.startsWith('byoc_')) {
          const meta = parentViewFieldsMetadata[fid] || {}
          return meta.virtual_model_id === subModel.id || meta.byoc_model_id === subModel.id
        }
        return false
      })

      let subGridFields: ResolvedField[] = []
      let subFormFields: ResolvedField[] = []

      const subViewFieldsMetadata = {
        ...(subView?.layout_config?.fields_metadata || {}),
        ...parentViewFieldsMetadata,
      }

      if (configuredSubFieldIds.length > 0) {
        const subComponents = (view.ui_components || []).filter((c: any) => {
          const field = allFields.find((f: any) => f.id === c.field_id)
          return field && subModelFieldIds.has(field.id)
        })
        subFormFields = configuredSubFieldIds.map(fid => {
          if (fid.startsWith('virt_') || fid.startsWith('byoc_')) {
            return buildVirtualField(fid, 'form', subViewFieldsMetadata, byocMap)
          }
          const field = allFields.find((f: any) => f.id === fid)
          const comp = subComponents.find((c: any) => c.field_id === fid) || { field_id: fid, config: {} }
          return buildResolvedField(comp, field, 'form', subModel.id, allModels, subViewFieldsMetadata, enumsMap)
        })
        subGridFields = subFormFields
      } else if (subView) {
        const resolved = resolveViewZones(subView, allModels, allFields, byocMap)
        subGridFields = resolved.gridFields.filter(f => {
          const colName = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
          return f.isVirtual || subModelFieldIds.size === 0 || subModelFields.some(mf => mf.db_column_name === colName)
        })
        subFormFields = resolved.formFields.filter(f => {
          const colName = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
          return f.isVirtual || subModelFieldIds.size === 0 || subModelFields.some(mf => mf.db_column_name === colName)
        })
        if (subFormFields.length === 0) subFormFields = subGridFields
      } else {
        const auditColumns = new Set(['criado_em', 'atualizado_em', 'created_at', 'updated_at', 'deleted_at'])
        const subFields = allFields.filter((f: any) =>
          f.model_id === subModel.id &&
          !f.is_primary_key &&
          f.db_column_name !== subFkCol &&
          !auditColumns.has(f.db_column_name.toLowerCase())
        )
        subGridFields = subFields.map((f: any): ResolvedField => {
          const label = f.display_name || f.db_column_name
            .replace(/_/g, ' ')
            .replace(/\b\w/g, (c: string) => c.toUpperCase())
          return {
            id: f.id,
            dbColumn: f.db_column_name,
            sqlExpression: f.db_column_name,
            label,
            dataType: f.data_type || 'varchar',
            isPrimaryKey: f.is_primary_key || false,
            isSortable: f.is_sortable || false,
            isVirtual: false,
            isByoc: false,
            config: f.config || {},
          }
        })
        subFormFields = subGridFields
      }

      const enrichSubFields = (fieldsList: ResolvedField[]) => {
        return fieldsList.map(f => {
          const configuredTarget = f.config?.component?.rel_table || f.config?.rel_table || f.config?.relation?.targetTable
          const configuredDisplay = f.config?.component?.rel_label || f.config?.rel_label || f.config?.relation?.displayColumn
          const configuredValue = f.config?.component?.rel_value || f.config?.rel_value || f.config?.relation?.valueColumn

          const colOnly = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
          const fkRel = rawRelations.find((r: any) =>
            r.from_model_id === subModel.id && (r.from_field_id === f.id || r.from_column === colOnly)
          )
          let targetModel = configuredTarget
            ? allModels.find((m: any) =>
                m.id === configuredTarget ||
                m.db_table_name?.toLowerCase() === String(configuredTarget).toLowerCase() ||
                m.name?.toLowerCase() === String(configuredTarget).toLowerCase()
              )
            : (fkRel ? allModels.find((m: any) => m.id === fkRel.to_model_id) : null)

          if (targetModel) {
            const targetFields = allFields.filter((tf: any) => tf.model_id === targetModel.id)
            const pkCol = configuredValue || targetFields.find((tf: any) => tf.is_primary_key)?.db_column_name || targetFields[0]?.db_column_name || ''
            const dispCol = configuredDisplay || findDisplayColumn(targetFields) || pkCol

            return {
              ...f,
              config: {
                ...f.config,
                relation: {
                  targetTable: targetModel.db_table_name,
                  targetModel: toPascalCase(targetModel.db_table_name),
                  displayColumn: dispCol,
                  valueColumn: pkCol,
                }
              }
            }
          }
          return f
        })
      }

      subGridFields = uniqueByDbCol(enrichSubFields(subGridFields))
      subFormFields = uniqueByDbCol(enrichSubFields(subFormFields))

      const rawSubItemTitle = layoutConfig.details_item_titles?.[subModel.id] || layoutConfig.details_item_titles?.[subModel.db_table_name] || ''
      const subItemTitleField = extractItemTitleField(rawSubItemTitle, subModel.id, allFields, rawRelations)

      return {
        relatedModelId: subModel.id,
        relatedTable: subModel.db_table_name,
        relatedModelName: subModelName,
        foreignKey: subFkCol,
        label: layoutConfig.details_tab_titles?.[subModel.id] || subModel.display_name || subModelName,
        itemTitleField: subItemTitleField,
        gridFields: subGridFields,
        formFields: subFormFields,
      }
    }).filter(Boolean) as SubRelationDetail[]

    tabs.push({
      relatedModelId: rel.from_model_id,
      relatedTable: childModel.db_table_name,
      relatedModelName: childModelName,
      foreignKey,
      sourceKey: 'id',
      displayMode: rel.display_mode || 'tab',
      label: tabLabel,
      itemTitleField,
      gridFields: childGridFields,
      formFields: childFormFields,
      subDetails,
    })
  }

  return tabs
}

// ─────────────────────────────────────────────────────────────────────────────
// Parse Options
// ─────────────────────────────────────────────────────────────────────────────

/** Opções do parser — estendidas para suportar multi-backend Eject & Sync */
export interface ParseOptions {
  dbConnectionString?: string
  supabaseUrl?: string
  supabaseAnonKey?: string
  /** Stack de backend do projeto ejetado. Default: 'nodejs'. */
  backendStack?: BackendStack
  /** Versão do JDK quando backendStack = 'java-spring'. Default: 21. */
  javaVersion?: JavaVersion
  /** Maven groupId (ex: 'com.empresa'). Default: 'com.app'. */
  javaGroupId?: string
  /** Maven artifactId (ex: 'crm-backend'). Derivado do projectSlug se ausente. */
  javaArtifactId?: string
  /** Porta do Spring Boot. Default: 8080. */
  javaPort?: number
  /** Exportação de workspace: conexão (tipo + string) de cada projeto, pelo id do projeto. Vem do metabuilder.config.json local. */
  connections?: Record<string, { type?: string; connectionString?: string }>

  // Eject Options - Seguranca
  jwtEnabled?: boolean
  passwordHashAlgorithm?: 'bcrypt' | 'sha256'

  // Eject Options - Migrations
  generateMigrations?: boolean
  migrationEngine?: 'flyway' | 'liquibase'

  // Eject Options - Testes
  generateServiceTests?: boolean
  generateControllerTests?: boolean

  // Eject Options - DevOps
  generateDockerfile?: boolean
  generateDockerCompose?: boolean
  generateEnvExample?: boolean
  generateOpenApi?: boolean
  generateReadme?: boolean

  // Idioma de geração do código fonte
  targetLanguage?: 'pt' | 'en' | 'es'
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Esquema enxuto (tabelas, colunas e relações) que o planejador de BI do app exportado precisa.
 * Mantém o formato do projeto para que o mesmo código rode no painel e no app gerado.
 */
function buildBiSchema(rawModels: any[], rawFields: any[], rawRelations: any[]): { models: any[]; relations: any[] } {
  const models = rawModels.map((m: any) => {
    const fields = (Array.isArray(m.fields) && m.fields.length > 0 ? m.fields : rawFields.filter((f: any) => f.model_id === m.id))
    return {
      id: m.id,
      db_table_name: m.db_table_name,
      db_schema_name: m.db_schema_name,
      fields: fields.map((f: any) => ({
        id: f.id,
        db_column_name: f.db_column_name,
        data_type: f.data_type,
        db_data_type: f.db_data_type,
        is_primary_key: f.is_primary_key,
      })),
    }
  })
  const relations = rawRelations.map((r: any) => ({
    id: r.id,
    from_model_id: r.from_model_id,
    to_model_id: r.to_model_id,
    from_field_id: r.from_field_id,
    to_field_id: r.to_field_id,
    master_model_id: r.master_model_id,
    detail_model_id: r.detail_model_id,
    relation_type: r.relation_type,
    source: r.source,
    relation_table: r.relation_table,
    from_table: r.from_table,
    to_table: r.to_table,
    from_field: r.from_field,
    to_field: r.to_field,
    foreign_key_table: r.foreign_key_table,
    foreign_key_column: r.foreign_key_column,
    foreign_column_id: r.foreign_column_id,
    referenced_column_id: r.referenced_column_id,
  }))
  return { models, relations }
}

export function parseMetaBuilderJSON(
  rawJson: any,
  dbStack: DbType,
  options?: ParseOptions
): AppAST {
  const rawModels: any[] = rawJson.models || []
  const rawViews: any[] = rawJson.views || rawJson.ui_views || []
  const rawFields: any[] = rawJson.fields || rawModels.flatMap((m: any) => m.fields || [])
  const rawRelations: any[] = rawJson.relations || []

  // Garante que components de dentro das views sejam incluídos
  // (o JSON pode vir com ui_components já dentro de cada view)
  const rawComponents: any[] = rawJson.components || rawJson.ui_components || []
  rawViews.forEach((v: any) => {
    if (v.ui_components && Array.isArray(v.ui_components)) {
      v.ui_components.forEach((c: any) => {
        if (!rawComponents.find((rc: any) => rc.id === c.id)) {
          rawComponents.push({ ...c, view_id: c.view_id || v.id })
        }
      })
    }
    // Garante que cada componente tenha view_id
    if (Array.isArray(v.ui_components)) {
      v.ui_components = v.ui_components.map((c: any) => ({
        ...c,
        view_id: c.view_id || v.id,
      }))
    }
  })

  // BYOC map (nome do componente → código compilado)
  const byocMap: Record<string, string> = {}
  rawComponents.forEach((c: any) => {
    const name = c.name || c.component_name || c.id
    const code = c.code || c.compiled_code || c.source_code || c.component_code
    if (name && code) {
      byocMap[name] = code
      byocMap[toPascalCase(name)] = code
    }
  })

  // Enumerations map para lookup de options de enums
  const rawEnums: any[] = rawJson.enumerations || rawJson.project_enumerations || []
  const enumsMap: Record<string, Array<{ label: string; value: string }>> = {}
  rawEnums.forEach((e: any) => {
    const formatted = (e.values || []).map((v: any) => {
      if (typeof v === 'string') return { label: v, value: v }
      return {
        label: v.description || v.label || v.value || '',
        value: v.value !== undefined ? String(v.value) : String(v.description || '')
      }
    })
    if (e.id) enumsMap[e.id] = formatted
    if (e.name) {
      enumsMap[e.name] = formatted
      enumsMap[e.name.toLowerCase()] = formatted
    }
  })

  // ── Etapa 1: Constrói Models & Fields ──
  const models: ModelNode[] = rawModels.map((rm: any) => {
    const mFields = rawFields.filter((f: any) => f.model_id === rm.id)
    const fields: FieldNode[] = mFields.map((f: any): FieldNode => {
      const explicitRel = (rawJson.relations || []).find((r: any) => r.from_field_id === f.id)
      const targetModelObj = explicitRel ? rawModels.find((rm: any) => rm.id === explicitRel.to_model_id) : undefined
      const relationData = explicitRel && targetModelObj
        ? { targetModel: toPascalCase(targetModelObj.display_name || targetModelObj.db_table_name), foreignKey: f.db_column_name }
        : (f.is_foreign_key
          ? { targetModel: f.foreign_key_target_model, foreignKey: f.foreign_key_column }
          : undefined)

      return {
        id: f.id,
      name: f.display_name || f.db_column_name,
      dbColumn: f.db_column_name,
      type: mapFieldType(f.data_type, f.ui_widget),
      dataType: f.data_type || 'varchar',
      isPrimary: f.is_primary_key || false,
      isRequired: f.is_required || false,
      hasDefault: f.default_value != null && String(f.default_value).trim() !== '',
      notNull: isRequiredColumn(f),
      isVisibleInList: f.is_visible_in_list !== false,
      isVisibleInForm: f.is_visible_in_form !== false,
      isSearchable: f.is_searchable !== false,
      isSortable: f.is_sortable !== false,
      config: f.config || {},
        relation: relationData,
      }
    })

    return {
      id: rm.id,
      name: toPascalCase(rm.display_name || rm.db_table_name),
      dbTable: rm.db_table_name,
      dbSchema: rm.db_schema_name || 'public',
      fields,
      canCreate: rm.can_create !== false,
      canUpdate: rm.can_update !== false,
      canDelete: rm.can_delete !== false,
      rowPolicy: cleanRowPolicy(rm.row_policy),
      audit: effectiveAudit(cleanAuditConfig(rm.audit_config), fields.map(f => f.dbColumn)),
    }
  })

  // ── Navigation ──
  const rawNav = rawJson.project?.navigation || rawJson.navigation || []
  const navigation: NavigationItem[] = (rawNav as NavigationItem[]).map((item: any) => {
    let icon = item.icon
    if (!icon) {
      const matchView = rawViews.find((v: any) =>
        v.id === item.view_id ||
        v.id === item.id ||
        v.slug === item.target?.replace(/^\//, '') ||
        (v.name && item.label && v.name.toLowerCase() === item.label.toLowerCase())
      )
      if (matchView) {
        icon = findNavIcon([], matchView)
      }
    }
    return {
      ...item,
      icon: icon || 'Layout'
    }
  })

  // ── Etapa 1→5: Constrói Routes a partir das Views ──
  const routes: RouteNode[] = []

  for (const rv of rawViews) {
    // Garante que os ui_components estejam dentro da view (normalização)
    if (!rv.ui_components || rv.ui_components.length === 0) {
      rv.ui_components = rawComponents.filter((c: any) => c.view_id === rv.id)
    }

    // Suporte a Casos de Uso gerados por IA (AI Builder) com component_code
    const isAiGenerated =
      rv.view_type === 'advanced_use_case' ||
      rv.layout_config?.generated_by_ai === true ||
      Boolean(rv.layout_config?.component_code || rv.draft_config?.component_code)

    if (isAiGenerated && (rv.layout_config?.component_code || rv.draft_config?.component_code)) {
      const code = rv.layout_config?.component_code || rv.draft_config?.component_code || ''
      const navIcon = findNavIcon(navigation, rv) || 'Sparkles'
      routes.push({
        path: `/${rv.slug}`,
        viewSlug: rv.slug,
        logicType: 'personalizado',
        modelId: rv.model_id || '',
        modelTable: '',
        modelName: toPascalCase(rv.slug),
        title: rv.name || toPascalCase(rv.slug),
        description: rv.layout_config?.description || '',
        icon: rv.icon || navIcon,
        primaryKey: 'id',
        gridFields: [],
        formFields: [],
        filterFields: [],
        displayType: 'list',
        buttons: [],
        relationTabs: [],
        isAiGenerated: true,
        componentCode: code,
        rawLayoutConfig: rv.layout_config || rv.draft_config,
      })
      continue
    }

    // Etapa 2: Resolve 'personalizado'
    const resolvedView =
      rv.logic_type === 'personalizado' ? resolvePersonalizadoView(rv, rawViews) : rv

    const targetModelId = resolvedView.model_id || resolvedView.layout_config?.master_model_id || resolvedView.layout_config?.model_id
    if (!resolvedView.model_id && targetModelId) {
      resolvedView.model_id = targetModelId
    }
    const model = models.find((m) => m.id === targetModelId)
    if (!model) continue

    // Etapas 3, 4 e 5: resolve campos por zona
    const { gridFields: rawGridFields, formFields: rawFormFields, filterFields: rawFilterFields, primaryKey } = resolveViewZones(
      resolvedView,
      rawModels,
      rawFields,
      byocMap,
      enumsMap
    )

    // Fallback: Se a view não configurou campos na zona form (ex: blueprint, kanban, galeria, etc.),
    // herda os form_fields de outra view do mesmo modelo ou usa os campos do grid / modelo.
    let effectiveRawFormFields = rawFormFields
    if (effectiveRawFormFields.length === 0) {
      const siblingWithForm = rawViews.find((v: any) =>
        v.id !== resolvedView.id &&
        (v.model_id === model.id || v.layout_config?.model_id === model.id) &&
        (v.layout_config?.form_fields?.length || 0) > 0
      )
      if (siblingWithForm) {
        const siblingZones = resolveViewZones(siblingWithForm, rawModels, rawFields, byocMap, enumsMap)
        if (siblingZones.formFields.length > 0) {
          effectiveRawFormFields = siblingZones.formFields
        }
      }
      if (effectiveRawFormFields.length === 0 && rawGridFields.length > 0) {
        effectiveRawFormFields = rawGridFields
      }
      if (effectiveRawFormFields.length === 0) {
        const modelFields = rawFields.filter((f: any) => f.model_id === model.id && f.is_visible_in_form !== false)
        effectiveRawFormFields = modelFields.map((f: any) => {
          const dummyComp = { id: `form_${f.id}`, field_id: f.id, config: {} }
          return buildResolvedField(dummyComp, f, 'form', model.id, rawModels, {}, enumsMap)
        })
      }
    }

    // Enriquece campos relacionais nas 3 zonas usando catálogo dinâmico de relações
    const gridFields = enrichFieldsWithRelations(rawGridFields, model, rawRelations, rawModels, rawFields)
    const formFields = enrichFieldsWithRelations(effectiveRawFormFields, model, rawRelations, rawModels, rawFields)
    const filterFields = enrichFieldsWithRelations(rawFilterFields, model, rawRelations, rawModels, rawFields)

    // Buttons (padrão de interface + custom_actions configuradas pelo dev)
    const stdButtons: ViewButton[] = parseButtons(resolvedView.buttons_config || [])
    const customButtons: ViewButton[] = parseCustomActions(resolvedView.layout_config?.custom_actions || [], rawViews)
    const buttons: ViewButton[] = [...stdButtons, ...customButtons]

    // Relation Tabs
    const relationTabs: RelationTab[] = resolveRelationTabs(
      resolvedView,
      rawViews,
      rawRelations,
      rawModels,
      rawFields,
      byocMap,
      enumsMap
    )

    // Ações customizadas do formulário mestre, de campos e das abas (a pesquisa já vai em 'buttons')
    const actionPlacements = resolveActionPlacements(resolvedView.layout_config?.custom_actions || [], rawViews, relationTabs)

    // Encontra ícone do nav item correspondente
    const navIcon = findNavIcon(navigation, resolvedView)

    // Configurações específicas de Kanban
    let kanbanGroupField: string | undefined = undefined
    const rawKanbanGroup = resolvedView.layout_config?.kanban_group_field
    if (rawKanbanGroup) {
      if (typeof rawKanbanGroup === 'string') {
        const foundField = rawFields.find((f: any) => f.id === rawKanbanGroup || f.db_column_name === rawKanbanGroup)
        kanbanGroupField = foundField ? foundField.db_column_name : rawKanbanGroup
      } else if (typeof rawKanbanGroup === 'object') {
        const targetId = rawKanbanGroup.target_field_id || (rawKanbanGroup.relation_path?.[0]?.foreign_column_id)
        const foundField = rawFields.find((f: any) => f.id === targetId)
        kanbanGroupField = foundField ? foundField.db_column_name : undefined
      }
    }
    if (!kanbanGroupField && resolvedView.logic_type === 'kanban') {
      const statusField = rawFields.find((f: any) => f.model_id === model.id && (f.db_column_name === 'status' || f.db_column_name.toLowerCase().includes('status')))
      kanbanGroupField = statusField ? statusField.db_column_name : 'status'
    }

    const kanbanGroupDisplayField = resolvedView.layout_config?.kanban_group_display_field || undefined

    const rawCardFields = resolvedView.layout_config?.kanban_card_fields || resolvedView.layout_config?.kanban_cards_fields
    let kanbanCardFields: string[] | undefined = undefined
    if (Array.isArray(rawCardFields) && rawCardFields.length > 0) {
      kanbanCardFields = rawCardFields.map((cf: any) => {
        if (typeof cf === 'string') {
          const f = rawFields.find((rf: any) => rf.id === cf || rf.db_column_name === cf)
          return f ? f.dbColumn || f.db_column_name : cf
        } else if (cf && typeof cf === 'object') {
          const f = rawFields.find((rf: any) => rf.id === cf.target_field_id || rf.id === cf.id)
          return f ? f.dbColumn || f.db_column_name : null
        }
        return null
      }).filter(Boolean)
    }

    let timelineConfig: TimelineConfig | undefined = undefined
    if (resolvedView.logic_type === 'timeline' && resolvedView.layout_config?.timeline_config) {
      const tc = resolvedView.layout_config.timeline_config
      const resolveColumnName = (fieldIdOrName?: string): string => {
        if (!fieldIdOrName) return ''

        // 1. Suporte a JSON de configuração (ex: com relation_path ou target_field_id)
        let rawTarget: string = fieldIdOrName
        if (typeof rawTarget === 'string' && rawTarget.startsWith('{')) {
          try {
            const parsed = JSON.parse(rawTarget)
            if (parsed.relation_path && parsed.relation_path.length > 0 && parsed.relation_path[0].foreign_column_id) {
              rawTarget = parsed.relation_path[0].foreign_column_id
            } else if (parsed.target_field_id) {
              rawTarget = parsed.target_field_id
            } else if (parsed.display_label) {
              rawTarget = parsed.display_label
            }
          } catch (_) {}
        }

        const targetLower = String(rawTarget).toLowerCase().trim()
        const colOnly = targetLower.includes('.') ? targetLower.split('.').pop()! : targetLower

        // Se o próprio modelo da view já possui a coluna correspondente (ex: CLIENTE_ID ou cliente_id)
        const directModelField = rawFields.find((f: any) =>
          f.model_id === model.id && (
            f.id === rawTarget ||
            (f.db_column_name && (f.db_column_name.toLowerCase() === targetLower || f.db_column_name.toLowerCase() === colOnly)) ||
            (f.dbColumn && (f.dbColumn.toLowerCase() === targetLower || f.dbColumn.toLowerCase() === colOnly))
          )
        )
        if (directModelField) {
          return directModelField.db_column_name || directModelField.dbColumn
        }

        const found = rawFields.find((f: any) =>
          f.id === rawTarget ||
          (f.db_column_name && f.db_column_name.toLowerCase() === targetLower) ||
          (f.db_column_name && f.db_column_name.toLowerCase() === colOnly) ||
          (f.dbColumn && f.dbColumn.toLowerCase() === targetLower) ||
          (f.dbColumn && f.dbColumn.toLowerCase() === colOnly) ||
          f.display_name === rawTarget
        )
        if (!found) return rawTarget

        // Se o campo pertence diretamente à tabela da view (ex: pedidos), usa sua própria coluna
        if (!found.model_id || found.model_id === model.id) {
          return found.db_column_name || found.dbColumn || rawTarget
        }

        // Se pertence a uma tabela relacionada (ex: clientes, funcionarios),
        // busca qual campo FK no modelo atual aponta para essa tabela relacionada

        // 1. Procura primeiro no catálogo dinâmico de relações do projeto (rawRelations)
        const directRel = rawRelations.find((r: any) =>
          (r.from_model_id === model.id && r.to_model_id === found.model_id) ||
          (r.detail_model_id === model.id && r.master_model_id === found.model_id)
        )
        if (directRel) {
          const fkId = directRel.from_field_id || directRel.foreign_column_id
          const fkF = rawFields.find((f: any) => f.model_id === model.id && (f.id === fkId || f.db_column_name === fkId))
          if (fkF) return fkF.db_column_name || fkF.dbColumn
        }

        // 2. Busca o modelo alvo para saber o nome exato da tabela
        const foundModel = rawModels.find((rm: any) => rm.id === found.model_id)
        const foundTargetTable = (foundModel?.db_table_name || found.model_table || '').toLowerCase()
        const fkField = rawFields.find((f: any) =>
          f.model_id === model.id && (
            f.foreign_key_target_model === found.model_id ||
            f.config?.relation?.targetModel === found.model_id ||
            (foundTargetTable && f.config?.relation?.targetTable?.toLowerCase() === foundTargetTable) ||
            (foundTargetTable && f.config?.component?.rel_table?.toLowerCase() === foundTargetTable) ||
            (foundTargetTable && (f.db_column_name || '').toLowerCase().startsWith(foundTargetTable)) ||
            (foundTargetTable && (f.dbColumn || '').toLowerCase().startsWith(foundTargetTable))
          )
        )
        if (fkField) {
          return fkField.db_column_name || fkField.dbColumn
        }

        // Fallback por convenção de nome de FK (ex: tabela clientes -> cliente_id, funcionarios -> funcionario_id)
        // Comparação case-insensitive para compatibilidade com Oracle (CLIENTE_ID) e Postgres (cliente_id)
        const targetModel = models.find((m: any) => m.id === found.model_id)
        if (targetModel) {
          const table = targetModel.dbTable.toLowerCase()
          const singular = table.endsWith('s') ? table.slice(0, -1) : table
          const candidateFk = rawFields.find((f: any) =>
            f.model_id === model.id && (
              (f.db_column_name || '').toLowerCase() === `${singular}_id` ||
              (f.db_column_name || '').toLowerCase() === `${table}_id` ||
              (f.dbColumn || '').toLowerCase() === `${singular}_id` ||
              (f.dbColumn || '').toLowerCase() === `${table}_id`
            )
          )
          if (candidateFk) {
            return candidateFk.db_column_name || candidateFk.dbColumn
          }
        }

        return found.db_column_name || found.dbColumn || rawTarget
      }

      const dateField = resolveColumnName(tc.date_field)
      const titleField = resolveColumnName(tc.title_field)
      const descField = tc.desc_field ? resolveColumnName(tc.desc_field) : undefined
      const iconField = tc.icon_field ? resolveColumnName(tc.icon_field) : undefined

      timelineConfig = {
        dateField: dateField || 'created_at',
        titleField: titleField || 'id',
        descField: descField || undefined,
        iconField: iconField || undefined,
        layoutStyle: tc.layout_style || 'infographic',
        layoutDirection: tc.layout_direction || 'horizontal',
        layoutMode: tc.layout_mode || 'alternating',
        timelineOrderHorizontal: tc.timeline_order_horizontal || 'asc',
        timelineOrderVertical: tc.timeline_order_vertical || 'asc',
        animated: tc.animated !== false,
        cardScale: typeof tc.card_scale === 'number' ? tc.card_scale : 1.0,
      }
    }

    // ─────────────────────────────────────────────────
    // Configurações específicas de Scheduler / Agenda
    // ─────────────────────────────────────────────────
    let schedulerConfig: SchedulerConfig | undefined = undefined
    if (resolvedView.logic_type === 'scheduler' && resolvedView.layout_config?.scheduler_config) {
      const sc = resolvedView.layout_config.scheduler_config

      const resolveSchedulerColumn = (fieldIdOrName?: string | any): string => {
        if (!fieldIdOrName) return ''
        let rawId = fieldIdOrName
        if (typeof rawId === 'string' && rawId.startsWith('{')) {
          try {
            const parsed = JSON.parse(rawId)
            rawId = parsed.target_field_id || parsed.relation_path?.[0]?.foreign_column_id || rawId
          } catch (e) {}
        } else if (typeof rawId === 'object' && rawId !== null) {
          rawId = rawId.target_field_id || rawId.relation_path?.[0]?.foreign_column_id || rawId.id || fieldIdOrName
        }

        const found = rawFields.find(
          (f: any) => f.id === rawId
                   || f.db_column_name === rawId
                   || f.display_name === rawId
                   || f.name === rawId
        )
        if (!found) return typeof rawId === 'string' ? rawId : ''
        if (!found.model_id || found.model_id === model.id) {
          return found.db_column_name || found.dbColumn || rawId
        }

        const targetModel = models.find((m: any) => m.id === found.model_id) || rawModels.find((m: any) => m.id === found.model_id)
        const foundTargetTable = (targetModel?.dbTable || targetModel?.db_table_name || targetModel?.name || found.model_table || '').toLowerCase()
        const singularTarget = foundTargetTable.endsWith('s') ? foundTargetTable.slice(0, -1) : foundTargetTable

        const fkField = rawFields.find((f: any) =>
          f.model_id === model.id && (
            f.foreign_key_target_model === found.model_id ||
            f.config?.relation?.targetModel === found.model_id ||
            f.config?.relation?.targetModel === targetModel?.name ||
            (foundTargetTable && f.config?.relation?.targetTable?.toLowerCase() === foundTargetTable) ||
            (foundTargetTable && f.config?.component?.rel_table?.toLowerCase() === foundTargetTable) ||
            (f.db_column_name && foundTargetTable && (
              f.db_column_name.toLowerCase() === `${foundTargetTable}_id` ||
              f.db_column_name.toLowerCase() === `${singularTarget}_id` ||
              f.db_column_name.toLowerCase() === `id_${foundTargetTable}` ||
              f.db_column_name.toLowerCase() === `id_${singularTarget}` ||
              f.db_column_name.toLowerCase() === foundTargetTable ||
              f.db_column_name.toLowerCase() === singularTarget ||
              f.db_column_name.toLowerCase().startsWith(foundTargetTable) ||
              f.db_column_name.toLowerCase().startsWith(singularTarget)
            ))
          )
        )
        if (fkField) return fkField.db_column_name || fkField.dbColumn

        // Fallback por convenção de nome de FK
        if (foundTargetTable) {
          const candidateFk = rawFields.find((f: any) =>
            f.model_id === model.id && (
              f.db_column_name?.toLowerCase() === `${singularTarget}_id` ||
              f.db_column_name?.toLowerCase() === `${foundTargetTable}_id` ||
              f.db_column_name?.toLowerCase() === `id_${singularTarget}` ||
              f.db_column_name?.toLowerCase() === `id_${foundTargetTable}` ||
              f.db_column_name?.toLowerCase() === singularTarget ||
              f.db_column_name?.toLowerCase() === foundTargetTable
            )
          )
          if (candidateFk) return candidateFk.db_column_name || candidateFk.dbColumn

          const col = found.db_column_name || found.dbColumn || found.name
          if (col) return `${foundTargetTable}.${col}`
        }

        return found.db_column_name || found.dbColumn || rawId
      }

      schedulerConfig = {
        titleField:     resolveSchedulerColumn(sc.title_field)      || 'id',
        startDateField: resolveSchedulerColumn(sc.start_date_field) || 'created_at',
        endDateField:   sc.end_date_field ? resolveSchedulerColumn(sc.end_date_field) : undefined,
        colorField:     sc.color_field    ? resolveSchedulerColumn(sc.color_field)    : undefined,
      }
    }

    // ─────────────────────────────────────────────────
    // Configurações específicas de Galeria / Vitrine
    // ─────────────────────────────────────────────────
    let galleryConfig: GalleryConfig | undefined = undefined
    if (resolvedView.logic_type === 'galeria') {
      const gc = resolvedView.layout_config?.gallery_config || {}

      const resolveGalleryColumn = (fieldIdOrName?: string | any): string => {
        if (!fieldIdOrName) return ''
        let rawId = fieldIdOrName
        if (typeof rawId === 'string' && rawId.startsWith('{')) {
          try {
            const parsed = JSON.parse(rawId)
            rawId = parsed.target_field_id || parsed.relation_path?.[0]?.foreign_column_id || rawId
          } catch (e) {}
        } else if (typeof rawId === 'object' && rawId !== null) {
          rawId = rawId.target_field_id || rawId.relation_path?.[0]?.foreign_column_id || rawId.id || fieldIdOrName
        }

        const found = rawFields.find(
          (f: any) => f.id === rawId
                   || f.db_column_name === rawId
                   || f.display_name === rawId
                   || f.name === rawId
        )
        if (!found) return typeof rawId === 'string' ? rawId : ''
        if (!found.model_id || found.model_id === model.id) {
          return found.db_column_name || found.dbColumn || rawId
        }

        const targetModel = models.find((m: any) => m.id === found.model_id) || rawModels.find((m: any) => m.id === found.model_id)
        const foundTargetTable = (targetModel?.dbTable || targetModel?.db_table_name || targetModel?.name || found.model_table || '').toLowerCase()
        const singularTarget = foundTargetTable.endsWith('s') ? foundTargetTable.slice(0, -1) : foundTargetTable

        const fkField = rawFields.find((f: any) =>
          f.model_id === model.id && (
            f.foreign_key_target_model === found.model_id ||
            f.config?.relation?.targetModel === found.model_id ||
            f.config?.relation?.targetModel === targetModel?.name ||
            (foundTargetTable && f.config?.relation?.targetTable?.toLowerCase() === foundTargetTable) ||
            (foundTargetTable && f.config?.component?.rel_table?.toLowerCase() === foundTargetTable) ||
            (f.db_column_name && foundTargetTable && (
              f.db_column_name.toLowerCase() === `${foundTargetTable}_id` ||
              f.db_column_name.toLowerCase() === `${singularTarget}_id` ||
              f.db_column_name.toLowerCase() === `id_${foundTargetTable}` ||
              f.db_column_name.toLowerCase() === `id_${singularTarget}` ||
              f.db_column_name.toLowerCase() === foundTargetTable ||
              f.db_column_name.toLowerCase() === singularTarget ||
              f.db_column_name.toLowerCase().startsWith(foundTargetTable) ||
              f.db_column_name.toLowerCase().startsWith(singularTarget)
            ))
          )
        )
        if (fkField) return fkField.db_column_name || fkField.dbColumn

        if (foundTargetTable) {
          const candidateFk = rawFields.find((f: any) =>
            f.model_id === model.id && (
              f.db_column_name?.toLowerCase() === `${singularTarget}_id` ||
              f.db_column_name?.toLowerCase() === `${foundTargetTable}_id` ||
              f.db_column_name?.toLowerCase() === `id_${singularTarget}` ||
              f.db_column_name?.toLowerCase() === `id_${foundTargetTable}` ||
              f.db_column_name?.toLowerCase() === singularTarget ||
              f.db_column_name?.toLowerCase() === foundTargetTable
            )
          )
          if (candidateFk) return candidateFk.db_column_name || candidateFk.dbColumn

          const col = found.db_column_name || found.dbColumn || found.name
          if (col) return `${foundTargetTable}.${col}`
        }

        return found.db_column_name || found.dbColumn || rawId
      }

      // Auto-detecção de campo de imagem se não configurado
      let autoImageField = gc.image_field ? resolveGalleryColumn(gc.image_field) : undefined
      if (!autoImageField) {
        const allCandidates = [
          ...gridFields,
          ...formFields,
          ...(model.fields || []).map(f => ({
            id: f.id,
            dbColumn: f.dbColumn,
            dataType: f.dataType,
          })),
          ...rawFields.map((f: any) => ({
            id: f.id,
            dbColumn: f.db_column_name || f.dbColumn,
            dataType: f.data_type || f.dataType,
          }))
        ]
        const candidateImg = allCandidates.find(f =>
          f.dataType === 'image' ||
          f.dataType === 'file' ||
          (f.dbColumn && (
            f.dbColumn.toLowerCase().includes('foto') ||
            f.dbColumn.toLowerCase().includes('imagem') ||
            f.dbColumn.toLowerCase().includes('image') ||
            f.dbColumn.toLowerCase().includes('avatar') ||
            f.dbColumn.toLowerCase().includes('capa') ||
            f.dbColumn.toLowerCase().includes('thumb') ||
            (f.dbColumn.toLowerCase().includes('url') && !f.dbColumn.toLowerCase().includes('id'))
          ))
        )
        if (candidateImg) autoImageField = candidateImg.dbColumn
      }

      // Auto-detecção de campo de título se não configurado
      let autoTitleField = gc.title_field ? resolveGalleryColumn(gc.title_field) : undefined
      if (!autoTitleField) {
        const candidateTitle = gridFields.find(f =>
          !f.isPrimaryKey &&
          (f.dbColumn.toLowerCase().includes('nome') ||
           f.dbColumn.toLowerCase().includes('name') ||
           f.dbColumn.toLowerCase().includes('titulo') ||
           f.dbColumn.toLowerCase().includes('title') ||
           f.dbColumn.toLowerCase().includes('descricao') ||
           f.dbColumn.toLowerCase().includes('description') ||
           f.dataType === 'string')
        )
        if (candidateTitle) autoTitleField = candidateTitle.dbColumn
        else autoTitleField = primaryKey
      }

      const rawCardFields: string[] = Array.isArray(gc.card_fields) ? gc.card_fields : []
      const resolvedCardFields = rawCardFields.map((cf: string) => {
        const found = rawFields.find((f: any) => f.id === cf || f.db_column_name === cf || f.name === cf)
        return found ? (found.db_column_name || cf) : cf
      }).filter(Boolean)

      galleryConfig = {
        imageField:       autoImageField,
        titleField:       autoTitleField,
        cardFields:       resolvedCardFields.length > 0 ? resolvedCardFields : undefined,
        cardFieldsLabels: gc.card_fields_labels || undefined,
        clickBehavior:    resolvedView.layout_config?.gallery_click_behavior || gc.gallery_click_behavior || 'fullscreen',
      }
    }

    // ─────────────────────────────────────────────────
    // Configurações específicas de Gantt / Cronograma
    // ─────────────────────────────────────────────────
    let ganttConfig: GanttConfig | undefined = undefined
    if (resolvedView.logic_type === 'gantt') {
      const gc = resolvedView.layout_config?.gantt_config || {}

      const resolveGanttColumn = (fieldIdOrName?: string): string => {
        if (!fieldIdOrName) return ''
        const found = rawFields.find(
          (f: any) => f.id === fieldIdOrName
                   || f.db_column_name === fieldIdOrName
                   || f.display_name === fieldIdOrName
                   || f.name === fieldIdOrName
        )
        if (!found) return fieldIdOrName
        if (!found.model_id || found.model_id === model.id) {
          return found.db_column_name || found.dbColumn || fieldIdOrName
        }
        const foundTargetTable = (found.model_table || '').toLowerCase()
        const fkField = rawFields.find((f: any) =>
          f.model_id === model.id && (
            f.foreign_key_target_model === found.model_id ||
            (foundTargetTable && f.config?.relation?.targetTable?.toLowerCase() === foundTargetTable) ||
            (foundTargetTable && f.config?.component?.rel_table?.toLowerCase() === foundTargetTable) ||
            (f.db_column_name && foundTargetTable && f.db_column_name.toLowerCase().startsWith(foundTargetTable))
          )
        )
        if (fkField) return fkField.db_column_name || fkField.dbColumn
        return found.db_column_name || found.dbColumn || fieldIdOrName
      }

      // Auto-detecção de campo de título se não configurado
      let autoTitleField = gc.title_field ? resolveGanttColumn(gc.title_field) : undefined
      if (!autoTitleField) {
        const candidateTitle = gridFields.find(f =>
          !f.isPrimaryKey &&
          (f.dbColumn.toLowerCase().includes('titulo') ||
           f.dbColumn.toLowerCase().includes('title') ||
           f.dbColumn.toLowerCase().includes('nome') ||
           f.dbColumn.toLowerCase().includes('name') ||
           f.dbColumn.toLowerCase().includes('descricao') ||
           f.dbColumn.toLowerCase().includes('description') ||
           f.dataType === 'string')
        )
        autoTitleField = candidateTitle ? candidateTitle.dbColumn : primaryKey
      }

      // Auto-detecção de data de início
      let autoStartDateField = gc.start_date_field ? resolveGanttColumn(gc.start_date_field) : undefined
      if (!autoStartDateField) {
        const candidateStart = gridFields.find(f =>
          f.dbColumn.toLowerCase().includes('inicio') ||
          f.dbColumn.toLowerCase().includes('start') ||
          f.dbColumn.toLowerCase().includes('abertura') ||
          f.dataType === 'date' ||
          f.dataType === 'timestamp'
        )
        autoStartDateField = candidateStart ? candidateStart.dbColumn : 'created_at'
      }

      // Auto-detecção de data de término
      let autoEndDateField = gc.end_date_field ? resolveGanttColumn(gc.end_date_field) : undefined
      if (!autoEndDateField) {
        const candidateEnd = gridFields.find(f =>
          f.dbColumn !== autoStartDateField &&
          (f.dbColumn.toLowerCase().includes('fim') ||
           f.dbColumn.toLowerCase().includes('end') ||
           f.dbColumn.toLowerCase().includes('termino') ||
           f.dbColumn.toLowerCase().includes('conclusao') ||
           f.dbColumn.toLowerCase().includes('limite') ||
           f.dataType === 'date' ||
           f.dataType === 'timestamp')
        )
        autoEndDateField = candidateEnd ? candidateEnd.dbColumn : autoStartDateField
      }

      // Auto-detecção de campo de progresso (opcional)
      let autoProgressField = gc.progress_field ? resolveGanttColumn(gc.progress_field) : undefined
      if (!autoProgressField) {
        const candidateProg = gridFields.find(f =>
          f.dbColumn.toLowerCase().includes('progresso') ||
          f.dbColumn.toLowerCase().includes('progress') ||
          f.dbColumn.toLowerCase().includes('porcentagem') ||
          f.dbColumn.toLowerCase().includes('percentual') ||
          f.dbColumn.toLowerCase().includes('percent')
        )
        if (candidateProg) autoProgressField = candidateProg.dbColumn
      }

      ganttConfig = {
        titleField:     autoTitleField,
        startDateField: autoStartDateField,
        endDateField:   autoEndDateField,
        progressField:  autoProgressField,
      }
    }

    // ─────────────────────────────────────────────────
    // Configurações específicas de Mapa / Visão Geoespacial
    // ─────────────────────────────────────────────────
    let mapConfig: MapConfig | undefined = undefined
    if (resolvedView.logic_type === 'map' || resolvedView.logic_type === 'mapa' || resolvedView.layout_config?.map_config) {
      const mc = resolvedView.layout_config?.map_config || {}

      const resolveMapColumn = (fieldIdOrName?: string): string => {
        if (!fieldIdOrName) return ''
        const found = rawFields.find(
          (f: any) => f.id === fieldIdOrName
                   || f.db_column_name === fieldIdOrName
                   || f.display_name === fieldIdOrName
                   || f.name === fieldIdOrName
        )
        if (!found) return fieldIdOrName
        if (!found.model_id || found.model_id === model.id) {
          return found.db_column_name || found.dbColumn || fieldIdOrName
        }
        const foundTargetTable = (found.model_table || '').toLowerCase()
        const fkField = rawFields.find((f: any) =>
          f.model_id === model.id && (
            f.foreign_key_target_model === found.model_id ||
            (foundTargetTable && f.config?.relation?.targetTable?.toLowerCase() === foundTargetTable) ||
            (foundTargetTable && f.config?.component?.rel_table?.toLowerCase() === foundTargetTable) ||
            (f.db_column_name && foundTargetTable && f.db_column_name.toLowerCase().startsWith(foundTargetTable))
          )
        )
        if (fkField) return fkField.db_column_name || fkField.dbColumn
        return found.db_column_name || found.dbColumn || fieldIdOrName
      }

      // Auto-detecção de Latitude
      let autoLatField = mc.lat_field ? resolveMapColumn(mc.lat_field) : undefined
      if (!autoLatField) {
        const candidateLat = gridFields.find(f => {
          const col = f.dbColumn.toLowerCase()
          return col === 'latitude' || col === 'lat' || col === 'lat_atual' || col.startsWith('lat_') || col.endsWith('_lat') || col.includes('latitude')
        })
        autoLatField = candidateLat ? candidateLat.dbColumn : 'latitude'
      }

      // Auto-detecção de Longitude
      let autoLngField = mc.lng_field ? resolveMapColumn(mc.lng_field) : undefined
      if (!autoLngField) {
        const candidateLng = gridFields.find(f => {
          const col = f.dbColumn.toLowerCase()
          return col === 'longitude' || col === 'lng' || col === 'lon' || col === 'long' || col === 'lng_atual' || col.startsWith('lng_') || col.endsWith('_lng') || col.includes('longitude')
        })
        autoLngField = candidateLng ? candidateLng.dbColumn : 'longitude'
      }

      // Auto-detecção de Título
      let autoTitleField = mc.title_field ? resolveMapColumn(mc.title_field) : undefined
      if (!autoTitleField) {
        const candidateTitle = gridFields.find(f =>
          !f.isPrimaryKey &&
          (f.dbColumn.toLowerCase().includes('nome') ||
           f.dbColumn.toLowerCase().includes('name') ||
           f.dbColumn.toLowerCase().includes('titulo') ||
           f.dbColumn.toLowerCase().includes('title') ||
           f.dbColumn.toLowerCase().includes('descricao') ||
           f.dbColumn.toLowerCase().includes('razao_social') ||
           f.dataType === 'string')
        )
        autoTitleField = candidateTitle ? candidateTitle.dbColumn : primaryKey
      }

      // Auto-detecção de Descrição (opcional)
      let autoDescField = mc.desc_field ? resolveMapColumn(mc.desc_field) : undefined
      if (!autoDescField) {
        const candidateDesc = gridFields.find(f =>
          f.dbColumn !== autoTitleField &&
          (f.dbColumn.toLowerCase().includes('endereco') ||
           f.dbColumn.toLowerCase().includes('address') ||
           f.dbColumn.toLowerCase().includes('cidade') ||
           f.dbColumn.toLowerCase().includes('city') ||
           f.dbColumn.toLowerCase().includes('bairro') ||
           f.dbColumn.toLowerCase().includes('rua') ||
           f.dbColumn.toLowerCase().includes('descricao') ||
           f.dbColumn.toLowerCase().includes('status'))
        )
        if (candidateDesc) autoDescField = candidateDesc.dbColumn
      }

      mapConfig = {
        latField:   autoLatField,
        lngField:   autoLngField,
        titleField: autoTitleField,
        descField:  autoDescField,
        zoom:       typeof mc.zoom === 'number' ? mc.zoom : 13,
      }
    }

    // ─────────────────────────────────────────────────
    // Configurações específicas de Blueprint / Fluxograma
    // ─────────────────────────────────────────────────
    let blueprintConfig: BlueprintConfig | undefined = undefined
    if (resolvedView.logic_type === 'blueprint' || resolvedView.layout_config?.blueprint_config) {
      const bc = resolvedView.layout_config?.blueprint_config || {}

      const resolveBlueprintColumn = (fieldIdOrName?: string): string => {
        if (!fieldIdOrName) return ''
        const found = rawFields.find(
          (f: any) => f.id === fieldIdOrName
                   || f.db_column_name === fieldIdOrName
                   || f.display_name === fieldIdOrName
                   || f.name === fieldIdOrName
        )
        if (!found) return fieldIdOrName
        if (!found.model_id || found.model_id === model.id) {
          return found.db_column_name || found.dbColumn || fieldIdOrName
        }
        const foundTargetTable = (found.model_table || '').toLowerCase()
        const fkField = rawFields.find((f: any) =>
          f.model_id === model.id && (
            f.foreign_key_target_model === found.model_id ||
            (foundTargetTable && f.config?.relation?.targetTable?.toLowerCase() === foundTargetTable) ||
            (foundTargetTable && f.config?.component?.rel_table?.toLowerCase() === foundTargetTable) ||
            (f.db_column_name && foundTargetTable && f.db_column_name.toLowerCase().startsWith(foundTargetTable))
          )
        )
        if (fkField) return fkField.db_column_name || fkField.dbColumn
        return found.db_column_name || found.dbColumn || fieldIdOrName
      }

      // Auto-detecção de Título
      let autoTitleField = bc.title_field ? resolveBlueprintColumn(bc.title_field) : undefined
      if (!autoTitleField) {
        const candidateTitle = gridFields.find(f =>
          !f.isPrimaryKey &&
          (f.dbColumn.toLowerCase().includes('nome') ||
           f.dbColumn.toLowerCase().includes('name') ||
           f.dbColumn.toLowerCase().includes('titulo') ||
           f.dbColumn.toLowerCase().includes('title') ||
           f.dbColumn.toLowerCase().includes('etapa') ||
           f.dbColumn.toLowerCase().includes('tarefa') ||
           f.dbColumn.toLowerCase().includes('descricao') ||
           f.dataType === 'string')
        )
        autoTitleField = candidateTitle ? candidateTitle.dbColumn : primaryKey
      }

      // Auto-detecção de Predecessor / Nó Pai
      let autoPredField = bc.predecessor_field ? resolveBlueprintColumn(bc.predecessor_field) : undefined
      if (!autoPredField) {
        const candidatePred = gridFields.find(f => {
          const col = f.dbColumn.toLowerCase()
          return col.includes('predecessor') ||
                 col.includes('parent') ||
                 col.includes('pai') ||
                 col.includes('anterior') ||
                 col.includes('depende') ||
                 col.includes('origem') ||
                 col === 'prev_id' ||
                 col === 'source_id'
        })
        autoPredField = candidatePred ? candidatePred.dbColumn : 'predecessor_id'
      }

      // Auto-detecção de Descrição
      let autoDescField = bc.desc_field ? resolveBlueprintColumn(bc.desc_field) : undefined
      if (!autoDescField) {
        const candidateDesc = gridFields.find(f =>
          f.dbColumn !== autoTitleField &&
          f.dbColumn !== autoPredField &&
          (f.dbColumn.toLowerCase().includes('descricao') ||
           f.dbColumn.toLowerCase().includes('description') ||
           f.dbColumn.toLowerCase().includes('detalhe') ||
           f.dbColumn.toLowerCase().includes('obs') ||
           f.dbColumn.toLowerCase().includes('resumo'))
        )
        if (candidateDesc) autoDescField = candidateDesc.dbColumn
      }

      // Auto-detecção de Status
      let autoStatusField = bc.status_field ? resolveBlueprintColumn(bc.status_field) : undefined
      if (!autoStatusField) {
        const candidateStatus = gridFields.find(f => {
          const col = f.dbColumn.toLowerCase()
          return col.includes('status') || col.includes('situacao') || col.includes('estado') || col.includes('fase')
        })
        if (candidateStatus) autoStatusField = candidateStatus.dbColumn
      }

      blueprintConfig = {
        titleField:       autoTitleField,
        predecessorField: autoPredField,
        descField:        autoDescField,
        statusField:      autoStatusField,
        scale:            typeof bc.scale === 'number' ? bc.scale : 1,
        direction:        bc.direction || 'TB',
        animatedEdges:    bc.animated_edges !== false,
      }
    }

    // ─────────────────────────────────────────────────
    // Configurações específicas de Mapa Mental / Níveis
    // ─────────────────────────────────────────────────
    let mindmapConfig: MindmapConfig | undefined = undefined
    if (resolvedView.logic_type === 'mapa_mental' || resolvedView.layout_config?.mindmap_levels?.length) {
      const ml = resolvedView.layout_config?.mindmap_levels || []
      const levels: MindmapLevel[] = []

      for (const lvl of ml) {
        const lvlModel = models.find((m: any) => m.id === lvl.model_id)
        const lvlFields = rawFields.filter((f: any) => f.model_id === lvl.model_id)

        const resolveLvlCol = (val?: string): string => {
          if (!val) return ''
          const found = lvlFields.find((f: any) => f.id === val || f.db_column_name === val || f.name === val)
          return found?.db_column_name || val
        }

        let titleField = resolveLvlCol(lvl.title_field)
        if (!titleField) {
          titleField = findDisplayColumn(lvlFields) || lvlFields.find((f: any) => f.is_primary_key)?.db_column_name || lvlFields[0]?.db_column_name || ''
        }

        let foreignKey = lvl.foreign_key ? resolveLvlCol(lvl.foreign_key) : undefined
        if (!foreignKey && levels.length > 0 && lvl.relation_type !== 'multilevel' && lvl.relation_type !== 'indirect') {
          const prevLevel = levels[levels.length - 1]
          const prevModel = models.find((m: any) => m.id === prevLevel.modelId)
          const prevTable = (prevModel?.dbTable || prevModel?.name || '').toLowerCase()
          const prevTableSingular = prevTable.endsWith('s') ? prevTable.slice(0, -1) : prevTable
          const candFk = lvlFields.find((f: any) => {
            const col = (f.db_column_name || '').toLowerCase()
            return col === `${prevTable}_id` || col === `${prevTableSingular}_id` || f.foreign_key_target_model === prevLevel.modelId
          })
          if (candFk) foreignKey = candFk.db_column_name
        }

        const lvlPascal = toPascalCase(lvlModel?.name || lvlModel?.dbTable || '')
        levels.push({
          modelId: lvl.model_id,
          modelTable: (lvlModel?.dbTable || lvlModel?.name || '').toLowerCase(),
          modelName: lvlPascal,
          titleField,
          descField: lvl.desc_field ? resolveLvlCol(lvl.desc_field) : undefined,
          relationType: lvl.relation_type || 'direct',
          foreignKey,
          throughTable: lvl.through_table,
          throughLocalFk: lvl.through_local_fk,
          throughTargetFk: lvl.through_target_fk,
          relationPath: lvl.relation_path,
          editUsecaseSlug: lvl.edit_usecase_slug,
          editUsecaseOpenMode: lvl.edit_usecase_open_mode,
        })
      }

      if (levels.length === 0 && relationTabs && relationTabs.length > 0) {
        levels.push({
          modelId: model.id,
          modelTable: model.dbTable.toLowerCase(),
          modelName: model.name,
          titleField: findDisplayColumn(gridFields),
          relationType: 'direct',
        })
        relationTabs.forEach(tab => {
          levels.push({
            modelTable: tab.relatedTable.toLowerCase(),
            modelName: tab.relatedModelName,
            titleField: findDisplayColumn(tab.gridFields || tab.formFields || []),
            foreignKey: tab.foreignKey,
            relationType: 'direct',
          })
        })
      }

      // Hierarchy fields para modo pivot / agrupamento por campos
      const hierarchyFields = gridFields
        .filter(f => !f.isPrimaryKey && !f.isVirtual && !f.isByoc)
        .map(f => f.dbColumn)

      mindmapConfig = {
        centralFieldId: resolvedView.layout_config?.central_field_id,
        levels: levels.length > 0 ? levels : undefined,
        hierarchyFields: hierarchyFields.length > 0 ? hierarchyFields : [primaryKey],
      }
    }

    let analyticsConfig: AnalyticsConfig | undefined = undefined
    if (
      (resolvedView.logic_type === 'analytics' || resolvedView.logic_type === 'dashboard_bi' || resolvedView.layout_config?.analytics_config) &&
      resolvedView.layout_config?.analytics_config
    ) {
      const ac = resolvedView.layout_config.analytics_config
      const resolveWidgetColumn = (val?: string): string => {
        if (!val) return ''
        if (val.includes('.') || val.includes('*') || val.includes('+') || val.includes('/') || val.includes('-') || val.includes(' ')) {
          return val
        }
        const found = rawFields.find((f: any) => f.id === val || f.db_column_name === val || f.name === val)
        if (found) {
          const colName = found.db_column_name || found.dbColumn || val
          if (found.model_id && found.model_id !== model.id) {
            const refModel = rawModels.find((m: any) => m.id === found.model_id)
            if (refModel) {
              return `${refModel.db_table_name}.${colName}`
            }
          }
          return colName
        }
        return val
      }

      analyticsConfig = {
        groups: Array.isArray(ac.groups) ? ac.groups : [],
        widgets: (ac.widgets || []).map((w: any) => ({
          // esquema único: o widget original com os campos resolvidos para "tabela.coluna"
          spec: { ...w, id: w.id, model_id: w.model_id || resolvedView.model_id || model.id, field: resolveWidgetColumn(w.field), group_by: resolveWidgetColumn(w.group_by) },
          id: w.id || `widget_${Math.random().toString(36).substr(2, 9)}`,
          title: w.title || 'Widget',
          type: w.type || 'bar',
          modelId: w.model_id || resolvedView.model_id || model.id,
          field: resolveWidgetColumn(w.field),
          calc: (w.calc || 'COUNT').toUpperCase(),
          groupBy: resolveWidgetColumn(w.group_by),
          width: w.width || 'third',
          dateGranularity: w.date_granularity || '',
          sortBy: w.sort_by || 'value_desc',
          limitTopN: w.limit_top_n ? Number(w.limit_top_n) : undefined,
          gaugeMin: w.gauge_min !== undefined ? Number(w.gauge_min) : undefined,
          gaugeMax: w.gauge_max !== undefined ? Number(w.gauge_max) : undefined,
          gaugeTarget: w.gauge_target !== undefined ? Number(w.gauge_target) : undefined,
          gaugeStart: w.gauge_start !== undefined ? Number(w.gauge_start) : undefined,
          gaugeEnd: w.gauge_end !== undefined ? Number(w.gauge_end) : undefined,
          useFormula: !!w.use_formula,
          formulaTokens: w.formula_tokens || [],
          color: w.color || 'indigo',
          format: w.format || undefined,
          decimals: w.decimals !== undefined && w.decimals !== null && w.decimals !== '' ? Number(w.decimals) : undefined,
          currency: w.currency || undefined,
          showLabels: !!w.show_labels,
          highlightMax: !!w.highlight_max,
          orientation: w.orientation || undefined,
        })),
        allowRuntimeEdit: ac.allow_runtime_edit !== false,
        // Fase 5: acesso por linha, cache, atualização automática e tempo limite
        rls: cleanRlsRules(ac.rls),
        ...(() => { const p = perfSettings(ac); return { cacheSeconds: p.cacheSeconds, refreshSeconds: p.refreshSeconds, timeoutSeconds: p.timeoutSeconds } })(),
        // Pushdown: campo de data para filtro no banco (ex: 'data_pedido', 'created_at')
        dateFilterField: ac.date_filter_field || undefined,
      }
      // o widget original (spec) e o do gerador antigo precisam ter o mesmo id
      analyticsConfig.widgets.forEach(wd => { if (wd.spec) wd.spec.id = wd.id })
    }

    // Auto-descobre todos os joins necessários usando o resolvedor BFS do Santo Graal
    const referencedTableNames = new Set<string>()
    if (analyticsConfig?.widgets) {
      analyticsConfig.widgets.forEach(w => {
        if (w.modelId && w.modelId !== model.id) {
          const m = rawModels.find((rm: any) => rm.id === w.modelId)
          if (m) referencedTableNames.add(m.db_table_name.toLowerCase())
        }
        if (typeof w.field === 'string') {
          const matches = w.field.match(/[a-zA-Z0-9_]+\.[a-zA-Z0-9_]+/g)
          if (matches) {
            matches.forEach(m => referencedTableNames.add(m.split('.')[0].toLowerCase()))
          } else if (w.field.includes('.')) {
            referencedTableNames.add(w.field.split('.')[0].toLowerCase())
          }
        }
        if (typeof w.groupBy === 'string') {
          if (w.groupBy.includes('.')) {
            referencedTableNames.add(w.groupBy.split('.')[0].toLowerCase())
          } else {
            const fld = rawFields.find((rf: any) => rf.model_id === model.id && (rf.db_column_name === w.groupBy || rf.id === w.groupBy))
            if (fld) {
              const rel = rawRelations.find((r: any) => r.from_model_id === model.id && (r.from_field_id === fld.id || r.from_column === fld.db_column_name))
              if (rel) {
                const targetModel = rawModels.find((m: any) => m.id === rel.to_model_id)
                if (targetModel) referencedTableNames.add(targetModel.db_table_name.toLowerCase())
              }
            }
          }
        }
      })
    }
    const getFieldRelTable = (f: ResolvedField): string | null => {
      if (f.config?.component?.options_type === 'enumeration' || f.config?.options_type === 'enumeration') {
        return null
      }
      const raw = f.config?.relation?.targetTable || f.config?.component?.rel_table || f.config?.rel_table
      if (raw) {
        const m = rawModels.find((rm: any) => rm.id === raw || rm.db_table_name.toLowerCase() === raw.toLowerCase())
        if (m) return m.db_table_name.toLowerCase()
        if (!raw.includes('-') && raw.length < 50) return raw.toLowerCase()
        return null
      }
      if (f.dbColumn.endsWith('_id') && !f.isPrimaryKey) {
        const base = f.dbColumn.slice(0, -3)
        const tbl = base.endsWith('s') ? base : `${base}s`
        return tbl.toLowerCase()
      }
      return null
    }

    gridFields.forEach(f => {
      const relTable = getFieldRelTable(f)
      if (relTable) referencedTableNames.add(relTable)
    })
    filterFields.forEach(f => {
      const relTable = getFieldRelTable(f)
      if (relTable) referencedTableNames.add(relTable)
    })

    if (schedulerConfig?.titleField && schedulerConfig.titleField.includes('.')) {
      referencedTableNames.add(schedulerConfig.titleField.split('.')[0].toLowerCase())
    }
    if (schedulerConfig?.startDateField && schedulerConfig.startDateField.includes('.')) {
      referencedTableNames.add(schedulerConfig.startDateField.split('.')[0].toLowerCase())
    }
    if (schedulerConfig?.colorField && schedulerConfig.colorField.includes('.')) {
      referencedTableNames.add(schedulerConfig.colorField.split('.')[0].toLowerCase())
    }
    if (galleryConfig?.imageField && galleryConfig.imageField.includes('.')) {
      referencedTableNames.add(galleryConfig.imageField.split('.')[0].toLowerCase())
    }
    if (galleryConfig?.titleField && galleryConfig.titleField.includes('.')) {
      referencedTableNames.add(galleryConfig.titleField.split('.')[0].toLowerCase())
    }

    const resolvedProjectRelations = resolveRelations(rawRelations, rawModels)
    const masterTbl = model.dbTable.toLowerCase()
    referencedTableNames.delete(masterTbl)

    const autoJoinSteps = resolveAllJoins(
      resolvedProjectRelations,
      masterTbl,
      Array.from(referencedTableNames)
    )

    const existingJoins: Array<{ from: string; localKey?: string; to: string; foreignKey?: string }> =
      resolvedView.layout_config?.joins || []

    const combinedJoins = [...existingJoins]
    for (const step of autoJoinSteps) {
      const exists = combinedJoins.some(
        j => j.from.toLowerCase() === step.fromTable.toLowerCase() &&
             j.to.toLowerCase() === step.toTable.toLowerCase() &&
             j.localKey === step.fromField &&
             j.foreignKey === step.toField
      )
      if (!exists) {
        combinedJoins.push({
          from: step.fromTable,
          localKey: step.fromField,
          to: step.toTable,
          foreignKey: step.toField,
        })
      }
    }
    resolvedView.layout_config = {
      ...(resolvedView.layout_config || {}),
      joins: combinedJoins,
    }

    // ── Custom Slots (para logic_type === 'personalizado' ou views com layout_config.custom_slots configurado no Studio) ──
    const rawSlotsDeclared = resolvedView.layout_config?.custom_slots || rv.layout_config?.custom_slots
    // Grupos (subabas/quadros) ainda não existem no app exportado: seus casos de uso viram abas comuns
    const rawSlots = Array.isArray(rawSlotsDeclared)
      ? rawSlotsDeclared.flatMap((sl: any) => (sl?.type === 'group' ? flattenGroupChildren(sl) : [sl]))
      : rawSlotsDeclared
    let customSlots: CustomSlotTab[] | undefined = undefined

    if (Array.isArray(rawSlots) && rawSlots.length > 0) {
      customSlots = rawSlots.map((slot: any) => {
        const targetView = rawViews.find((v: any) => v.slug === slot.use_case_slug)
        const targetModel = targetView ? (models.find((m: any) => m.id === targetView.model_id) || rawModels.find((m: any) => m.id === targetView.model_id)) : undefined

        let fk = ''
        if (targetModel && model) {
          const mTableName = (model.dbTable || model.name || '').toLowerCase()
          const mSingular = mTableName.endsWith('s') ? mTableName.slice(0, -1) : mTableName
          const fkField = rawFields.find((f: any) => {
            if (f.model_id !== targetModel.id) return false
            const col = (f.db_column_name || f.dbColumn || '').toLowerCase()
            const fkt = (f.foreign_key_table || '').toLowerCase()
            return (
              (fkt && fkt === mTableName) ||
              col === `${mTableName}_id` ||
              col === `${mSingular}_id` ||
              col === `id_${mTableName}` ||
              col === `id_${mSingular}` ||
              (f.config?.relation?.targetTable && f.config.relation.targetTable.toLowerCase() === mTableName)
            )
          })
          if (fkField) {
            fk = fkField.db_column_name || fkField.dbColumn
          } else {
            fk = `${mTableName}.${primaryKey || 'id'}`
          }
        }

        return {
          id: slot.id,
          title: slot.title || targetView?.name || slot.use_case_slug,
          icon: slot.icon || targetView?.icon,
          useCaseSlug: slot.use_case_slug,
          widgetType: slot.type || targetView?.logic_type || 'form',
          targetModelId: targetModel?.id,
          targetModelTable: targetModel?.dbTable || (targetModel as any)?.db_table_name,
          targetModelName: targetModel?.name,
          foreignKey: fk,
          relationPath: slot.relation_path,
          canView: slot.can_view !== false,
          canAdd: slot.can_add !== false,
          canEdit: slot.can_edit !== false,
          canDelete: slot.can_delete !== false,
          renderMode: slot.render_mode || 'tab',
        }
      })
    }

    routes.push({
      path: `/${rv.slug || rv.name?.toLowerCase() || model.dbTable}`,
      viewSlug: rv.slug || '',
      viewId: typeof rv.id === 'string' ? rv.id : undefined,
      logicType: resolvedView.logic_type || 'pesquisa_cadastro',
      modelId: model.id,
      modelTable: model.dbTable,
      modelName: model.name,
      title: rv.name || model.name,
      description: rv.description || resolvedView.description || resolvedView.layout_config?.description || '',
      screenHelp: resolvedView.layout_config?.screen_help_hidden === true ? undefined : resolvedView.layout_config?.screen_help,
      icon: navIcon,
      primaryKey,
      gridFields,
      formFields,
      filterFields,
      displayType: resolvedView.layout_config?.display_type || 'list',
      kanbanGroupField,
      kanbanGroupDisplayField,
      kanbanCardFields,
      timelineConfig,
      schedulerConfig,
      galleryConfig,
      ganttConfig,
      mapConfig,
      blueprintConfig,
      mindmapConfig,
      analyticsConfig,
      buttons,
      masterActions: actionPlacements.masterActions,
      fieldActions: actionPlacements.fieldActions,
      relationTabs,
      customSlots,
      actionInterfaceType: resolvedView.layout_config?.action_interface_type || resolvedView.layout_config?.mindmap_levels?.[0]?.edit_usecase_open_mode || (resolvedView.logic_type === 'mapa_mental' || resolvedView.logic_type === 'timeline' ? 'modal' : 'page'),
      rawLayoutConfig: resolvedView.layout_config,
    })
  }

  // ── Actions (CRUD padrão para cada modelo) ──
  const actions: ActionNode[] = []
  for (const m of models) {
    actions.push({ id: `create_${m.id}`, name: `create${m.name}`, modelId: m.id, type: 'insert', params: ['data'] })
    actions.push({ id: `update_${m.id}`, name: `update${m.name}`, modelId: m.id, type: 'update', params: ['id', 'data'] })
    actions.push({ id: `delete_${m.id}`, name: `delete${m.name}`, modelId: m.id, type: 'delete', params: ['id'] })
    actions.push({ id: `list_${m.id}`, name: `get${m.name}List`, modelId: m.id, type: 'custom', params: [] })
    actions.push({ id: `byid_${m.id}`, name: `get${m.name}ById`, modelId: m.id, type: 'custom', params: ['id'] })
    actions.push({ id: `byfield_${m.id}`, name: `get${m.name}ByField`, modelId: m.id, type: 'custom', params: ['field', 'value'] })
  }

  // ── Auth Config ──
  let authConfig: AuthConfig | undefined
  if (rawJson.auth_config) {
    const ac = rawJson.auth_config
    authConfig = {
      authType: ac.auth_type ?? 'database',
      tableName: ac.table_name || ac.db_table_name,
      emailColumn: ac.email_column || ac.db_email_column || 'email',
      passwordColumn: ac.password_column || ac.db_password_column || 'hash_senha',
      hashFormat: ac.hash_format || ac.db_password_hash_type || 'bcrypt',
      tableAccess: cleanTableAccessMode(ac.table_access),
    }
  }

  const projectDesc =
    rawJson.project?.description ||
    rawJson.description ||
    rawJson.project?.subtitle ||
    'CRM COMPLETO'

  // Sanitizar javaGroupId: apenas letras minúsculas, números e pontos
  const rawGroupId = (options?.javaGroupId ?? 'com.app').toLowerCase().replace(/[^a-z0-9.]/g, '.')

  // Derivar javaArtifactId do projectSlug se não fornecido
  const projectSlugSanitized = (rawJson.project?.slug || rawJson.slug || 'app').replace(/[^a-z0-9-]/g, '-')
  const resolvedArtifactId = options?.javaArtifactId ?? `${projectSlugSanitized}-backend`

  // ── Gestão de acesso (opcional): Usuários, Grupos e Permissões de Telas no app exportado ──
  let accessAdmin: AppAST['accessAdmin']
  if (rawJson.access_admin?.enabled) {
    const built = buildAccessAdmin({ raw: rawJson.access_admin, dbStack, models, routes, rawViews, authConfig, lang: options?.targetLanguage })
    accessAdmin = built.config
    models.push(...built.models)
    // sem menu configurado o app monta o menu a partir das rotas: mantém isso, agora com a pasta de gestão junto
    if (navigation.length === 0) {
      navigation.push(...routes.map(r => ({ id: r.viewSlug, label: r.title, icon: r.icon || 'Layout', type: 'view' as const, target: r.viewSlug })))
    }
    navigation.push(built.navigation)
    // "bloquear por padrão": as tabelas auxiliares são do próprio app, não ficam fechadas
    if (authConfig?.tableAccess?.closed) {
      authConfig.tableAccess = { ...authConfig.tableAccess, open: [...authConfig.tableAccess.open, ...[...built.models.map(m => m.dbTable), ...(built.config.groups.synthetic ? [built.config.groups.table] : []), built.config.perms.table, ...(built.config.link.kind === 'table' && built.config.link.synthetic ? [built.config.link.table] : [])].map(t => String(t).toLowerCase())] }
    }
  }

  return {
    accessAdmin,
    projectId: rawJson.project?.id || rawJson.id,
    downloadRetentionHours: rawJson.project?.download_retention_hours === null ? null : (Number.isFinite(Number(rawJson.project?.download_retention_hours)) && rawJson.project?.download_retention_hours !== undefined ? Number(rawJson.project.download_retention_hours) : undefined),
    projectName: rawJson.project?.name || rawJson.name || 'CRM',
    projectSlug: rawJson.project?.slug || rawJson.slug || 'app',
    projectDescription: projectDesc,
    projectIcon: rawJson.project?.icon || rawJson.icon || 'Layers',
    dbStack,
    dbConnectionString: options?.dbConnectionString,
    supabaseUrl: options?.supabaseUrl,
    supabaseAnonKey: options?.supabaseAnonKey,
    authConfig,
    biSchema: buildBiSchema(rawModels, rawFields, rawRelations),
    bpm: buildBpmExport(rawJson.bpm_workflows, models, dbStack, options?.backendStack),
    navigation,
    models,
    routes,
    actions,
    // Multi-Backend Eject & Sync
    backendStack: options?.backendStack ?? 'nodejs',
    javaVersion: options?.javaVersion ?? 21,
    javaGroupId: rawGroupId,
    javaArtifactId: resolvedArtifactId,
    javaPort: options?.javaPort ?? 8080,
    jwtEnabled: options?.jwtEnabled ?? false,
    passwordHashAlgorithm: options?.passwordHashAlgorithm ?? 'bcrypt',
    generateMigrations: options?.generateMigrations ?? false,
    migrationEngine: options?.migrationEngine ?? 'flyway',
    generateServiceTests: options?.generateServiceTests ?? false,
    generateControllerTests: options?.generateControllerTests ?? false,
    generateDockerfile: options?.generateDockerfile ?? false,
    generateDockerCompose: options?.generateDockerCompose ?? false,
    generateEnvExample: options?.generateEnvExample ?? false,
    generateOpenApi: options?.generateOpenApi ?? true,
    generateReadme: options?.generateReadme ?? true,
    targetLanguage: options?.targetLanguage ?? 'pt',
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Workspace Parser
// ─────────────────────────────────────────────────────────────────────────────

export function parseWorkspaceJSON(
  rawWorkspace: any,
  rawProjects: any[],
  dbStack: DbType | 'auto',
  options?: ParseOptions
): WorkspaceAST {
  const KNOWN: DbType[] = ['postgres', 'oracle', 'mysql', 'sqlserver', 'supabase']
  const canon = (t: unknown): DbType | undefined => {
    const v = String(t ?? '').toLowerCase()
    const mapped = v === 'postgresql' ? 'postgres' : v === 'mssql' ? 'sqlserver' : v
    return KNOWN.includes(mapped as DbType) ? (mapped as DbType) : undefined
  }
  // Cada projeto do workspace é um app independente: tem o banco e a conexão dele (a escolha única de banco só vale se não for "auto")
  const projects: WorkspaceProjectNode[] = rawProjects.map((p, i) => {
    const conn = options?.connections?.[String(p.id)]
    const stack: DbType = dbStack === 'auto' ? (canon(conn?.type) || canon(p.db_type) || 'postgres') : dbStack
    return {
      slug: p.slug || p.id,
      name: p.display_name || p.name || p.slug,
      description: p.description || '',
      app: parseMetaBuilderJSON(p, stack, {
        ...options,
        dbConnectionString: conn?.connectionString || options?.dbConnectionString,
        // cada backend Java escuta numa porta própria
        javaPort: (options?.javaPort ?? 8080) + i,
      }),
    }
  })

  return {
    workspaceName: rawWorkspace.name || rawWorkspace.slug,
    workspaceSlug: rawWorkspace.slug,
    dbStack: dbStack === 'auto' ? 'postgres' : dbStack,
    dbConnectionString: options?.dbConnectionString,
    supabaseUrl: options?.supabaseUrl,
    supabaseAnonKey: options?.supabaseAnonKey,
    projects,
    backendStack: options?.backendStack ?? 'nodejs',
    targetLanguage: options?.targetLanguage ?? 'pt',
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper — encontra ícone de um nav item pelo slug
// ─────────────────────────────────────────────────────────────────────────────

function findNavIcon(navigation: NavigationItem[], view: any): string | undefined {
  if (!view) return 'Layout'
  const slug = (typeof view === 'string' ? view : (view.slug || '')).toLowerCase().replace(/^\//, '')
  const viewId = typeof view === 'object' ? view.id : null
  const viewName = typeof view === 'object' ? (view.name || '').toLowerCase() : ''

  function search(items: NavigationItem[]): string | undefined {
    for (const item of items) {
      const target = (item.target || '').toLowerCase().replace(/^\//, '')
      const isMatch =
        (slug && target === slug) ||
        (viewId && item.view_id === viewId) ||
        (viewId && item.id === viewId) ||
        (viewName && item.label && item.label.toLowerCase() === viewName)

      if (isMatch && item.icon) {
        return item.icon
      }
      if (item.type === 'folder' && item.children) {
        const found = search(item.children)
        if (found) return found
      }
    }
    return undefined
  }

  const fromNav = search(navigation)
  if (fromNav) return fromNav

  if (typeof view === 'object') {
    if (view.icon) return view.icon
    if (view.layout_config?.icon) return view.layout_config.icon
  }

  // Fallbacks inteligentes por semântica do caso de uso
  if (slug.includes('cliente') || viewName.includes('cliente')) return 'Users'
  if (slug.includes('pedido') || viewName.includes('pedido')) return 'ShoppingCart'
  if (slug.includes('produto') || viewName.includes('produto')) return 'Package'
  if (slug.includes('empresa') || viewName.includes('empresa')) return 'Building2'
  if (slug.includes('entrega') || viewName.includes('entrega')) return 'Truck'
  if (slug.includes('projeto') || viewName.includes('projeto')) return 'FolderKanban'
  if (slug.includes('download') || viewName.includes('download')) return 'Download'
  if (slug.includes('funciona') || viewName.includes('funciona')) return 'UserCheck'
  if (slug.includes('task') || viewName.includes('task')) return 'CheckSquare'
  if (slug.includes('dash') || viewName.includes('dash')) return 'BarChart3'

  return 'Layout'
}
