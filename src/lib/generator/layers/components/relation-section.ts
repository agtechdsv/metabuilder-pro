import { getGeneratorDictionary } from '../../i18n'

export function generateRelationSectionComponent(files: Map<string, string>, targetLang?: string) {
    const dict = getGeneratorDictionary(targetLang)
    files.set('components/DetailRelationSection.tsx', `'use client'

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { CustomActionButton } from '@/components/ui/custom-action-button'
import { AutocompleteInput } from '@/components/AutocompleteInput'
import { saveDocument } from '@/app/actions/document'
import { DOCUMENT_SAVE, activeBatch, beginBatch, endBatch, wrapCreate, wrapUpdate, type DocBatch } from '@/lib/document-batch'
import {
  ChevronDown,
  ChevronUp,
  Pencil,
  Trash2,
  Plus,
  Maximize2,
  Minimize2,
  X,
  Save,
  AlertTriangle,
  ExternalLink,
  Layers,
  CheckCircle,
  Eye,
  Loader2
} from 'lucide-react'

export interface DetailFieldConfig {
  id: string
  label: string
  dbColumn: string
  dataType?: string
  isPrimaryKey?: boolean
  config?: any
}

export interface SubRelationConfig {
  relatedTable: string
  relatedModelName: string
  foreignKey: string
  label: string
  itemTitleField?: string
  fields: DetailFieldConfig[]
}

export interface DetailRelationSectionProps {
  label: string
  relatedTable: string
  foreignKey: string
  parentId: string
  items: any[]
  fields: DetailFieldConfig[]
  subDetails?: SubRelationConfig[]
  itemTitleField?: string
  backPath?: string
  hideFooter?: boolean
  readOnly?: boolean
  isView?: boolean
  createAction: (formData: FormData | Record<string, any>) => Promise<any>
  updateAction: (id: string, formData: FormData | Record<string, any>) => Promise<any>
  deleteAction: (id: string) => Promise<any>
  createSubAction?: (formData: FormData | Record<string, any>) => Promise<any>
  updateSubAction?: (id: string, formData: FormData | Record<string, any>) => Promise<any>
  deleteSubAction?: (id: string) => Promise<any>
  relationalOptions?: Record<string, Array<{ value: string; label: string }>>
  /** registro mestre aberto (origem dos parâmetros das ações do topo da aba) */
  parentItem?: any
  /** o registro mestre ainda não foi criado (cadastro): detalhes e subdetalhes ficam na tela e são gravados junto com o mestre */
  parentPending?: boolean
  /** ações customizadas configuradas pelo dev para esta aba: no topo e em cada linha */
  actionsTop?: any[]
  actionsRow?: any[]
}

function parseAnyNumber(val: any): number {
  if (val === null || val === undefined || val === '') return 0
  if (typeof val === 'number') return isNaN(val) ? 0 : val
  const s = String(val).trim()
  if (!s) return 0
  if (s.includes(',')) {
    return Number(s.replace(/\\./g, '').replace(',', '.')) || 0
  }
  return Number(s) || 0
}

function formatMaskRealtime(val: string, mask?: string): string {
  if (!val || !mask) return val || ''
  const numbers = String(val).replace(/\\D/g, '')
  if (!numbers) return ''

  if (mask === '0.000,00' || mask === 'currency' || mask === 'moeda') {
    const num = parseInt(numbers, 10) / 100
    return num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }

  if (mask === '0.000') {
    const num = parseInt(numbers, 10)
    return num.toLocaleString('pt-BR')
  }

  if (mask === '000.000.000-00') {
    const d = numbers.slice(0, 11)
    if (d.length <= 3) return d
    if (d.length <= 6) return \`\${d.slice(0, 3)}.\${d.slice(3)}\`
    if (d.length <= 9) return \`\${d.slice(0, 3)}.\${d.slice(3, 6)}.\${d.slice(6)}\`
    return \`\${d.slice(0, 3)}.\${d.slice(3, 6)}.\${d.slice(6, 9)}-\${d.slice(9, 11)}\`
  }

  if (mask === '00.000.000/0000-00') {
    const d = numbers.slice(0, 14)
    if (d.length <= 2) return d
    if (d.length <= 5) return \`\${d.slice(0, 2)}.\${d.slice(2)}\`
    if (d.length <= 8) return \`\${d.slice(0, 2)}.\${d.slice(2, 5)}.\${d.slice(5)}\`
    if (d.length <= 12) return \`\${d.slice(0, 2)}.\${d.slice(2, 5)}.\${d.slice(5, 8)}/\${d.slice(8)}\`
    return \`\${d.slice(0, 2)}.\${d.slice(2, 5)}.\${d.slice(5, 8)}/\${d.slice(8, 12)}-\${d.slice(12, 14)}\`
  }

  if (mask === '00000-000') {
    const d = numbers.slice(0, 8)
    if (d.length <= 5) return d
    return \`\${d.slice(0, 5)}-\${d.slice(5, 8)}\`
  }

  if (mask === '(00) 00000-0000' || mask === '(00) 0000-0000') {
    const d = numbers.slice(0, 11)
    if (d.length <= 2) return \`(\${d}\`
    if (d.length <= 6) return \`(\${d.slice(0, 2)}) \${d.slice(2)}\`
    if (d.length <= 10) return \`(\${d.slice(0, 2)}) \${d.slice(2, 6)}-\${d.slice(6)}\`
    return \`(\${d.slice(0, 2)}) \${d.slice(2, 7)}-\${d.slice(7, 11)}\`
  }

  if (mask === '00/00/0000') {
    const d = numbers.slice(0, 8)
    if (d.length <= 2) return d
    if (d.length <= 4) return \`\${d.slice(0, 2)}/\${d.slice(2)}\`
    return \`\${d.slice(0, 2)}/\${d.slice(2, 4)}/\${d.slice(4, 8)}\`
  }

  return val
}

function applyFieldMask(val: any, mask?: string): string {
  if (val === null || val === undefined || val === '') return ''
  if (!mask) return String(val)

  if (mask === '0.000,00' || mask === 'currency' || mask === 'moeda') {
    const num = parseAnyNumber(val)
    return num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }

  if (mask === '0.000') {
    const num = parseAnyNumber(val)
    return num.toLocaleString('pt-BR')
  }

  return formatMaskRealtime(String(val), mask)
}

function getFieldValue(obj: any, dbCol: string): any {
  if (!obj || !dbCol) return ''
  if (obj[dbCol] !== undefined && obj[dbCol] !== null) return obj[dbCol]
  const under = dbCol.replace(/\\./g, '_')
  if (obj[under] !== undefined && obj[under] !== null) return obj[under]
  const colOnly = dbCol.includes('.') ? dbCol.split('.').pop()! : dbCol
  if (obj[colOnly] !== undefined && obj[colOnly] !== null) return obj[colOnly]

  const altId = colOnly.endsWith('_id') ? colOnly.slice(0, -3) : (colOnly + '_id')
  const stripped = colOnly.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()

  const targetKeys = new Set([
    dbCol.toLowerCase(),
    under.toLowerCase(),
    colOnly.toLowerCase(),
    altId.toLowerCase(),
    stripped,
  ])

  for (const k of Object.keys(obj)) {
    const kLower = k.toLowerCase()
    const kStripped = kLower.replace(/[^a-zA-Z0-9]/g, '')
    if (targetKeys.has(kLower) || targetKeys.has(kStripped)) {
      if (obj[k] !== undefined && obj[k] !== null) {
        return obj[k]
      }
    }
  }

  return ''
}

function parseOptions(raw: any): any[] {
  if (!raw) return []
  if (Array.isArray(raw)) {
    return raw.map((item: any) => {
      if (typeof item === 'object' && item !== null) {
        const val = item.value ?? item.id ?? item.val ?? item.name ?? ''
        const lbl = item.label ?? item.title ?? item.name ?? val
        return { label: String(lbl), value: String(val) }
      }
      return { label: String(item), value: String(item) }
    })
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parseOptions(parsed)
    } catch (_) {}
    return raw
      .split(/[\\n,]+/)
      .map((s: string) => s.trim())
      .filter(Boolean)
      .map((s: string) => {
        if (s.includes(':')) {
          const [l, v] = s.split(':').map((p: string) => p.trim())
          return { label: l || v, value: v || l }
        }
        return { label: s, value: s }
      })
  }
  return []
}

function formatDateForInput(v: any): string {
  if (v === null || v === undefined || v === '') return ''
  if (v instanceof Date && !isNaN(v.getTime())) {
    const y = v.getFullYear()
    const m = String(v.getMonth() + 1).padStart(2, '0')
    const d = String(v.getDate()).padStart(2, '0')
    return \`\${y}-\${m}-\${d}\`
  }
  const s = String(v).trim().replace(/^["']|["']$/g, '')
  if (/^\\d{4}-\\d{2}-\\d{2}$/.test(s)) return s
  if (/^\\d{4}-\\d{2}-\\d{2}[T\\s]/.test(s)) return s.slice(0, 10)
  if (/^\\d{4}-\\d{2}-\\d{2}/.test(s)) return s.slice(0, 10)
  if (s.includes('/')) {
    const parts = s.split('/')
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        return \`\${parts[0]}-\${parts[1].padStart(2, '0')}-\${parts[2].padStart(2, '0')}\`
      }
      return \`\${parts[2].slice(0, 4)}-\${parts[1].padStart(2, '0')}-\${parts[0].padStart(2, '0')}\`
    }
  }
  const timestamp = Number(s)
  if (!isNaN(timestamp) && timestamp > 100000000000) {
    const d = new Date(timestamp)
    if (!isNaN(d.getTime())) {
      const y = d.getFullYear()
      const m = String(d.getMonth() + 1).padStart(2, '0')
      const day = String(d.getDate()).padStart(2, '0')
      return \`\${y}-\${m}-\${day}\`
    }
  }
  try {
    const d = new Date(s)
    if (!isNaN(d.getTime())) {
      if (s.includes('Z')) {
        const y = d.getUTCFullYear()
        const m = String(d.getUTCMonth() + 1).padStart(2, '0')
        const day = String(d.getUTCDate()).padStart(2, '0')
        return \`\${y}-\${m}-\${day}\`
      } else {
        const y = d.getFullYear()
        const m = String(d.getMonth() + 1).padStart(2, '0')
        const day = String(d.getDate()).padStart(2, '0')
        return \`\${y}-\${m}-\${day}\`
      }
    }
  } catch (e) {}
  return s.slice(0, 10)
}

/** Coluna com data E hora (timestamp/datetime): o campo precisa guardar a hora, não só o dia. */
function isDateTimeField(f: any): boolean {
  if (!f) return false
  const dt = (f.dataType || '').toLowerCase()
  const comp = f.config?.component || f.config?.form_config?.component || (f as any).component || {}
  const compType = String(comp.type || f.config?.type || '').toLowerCase()
  // o tipo escolhido no Studio manda: "date" mostra só a data (como na plataforma), mesmo em coluna timestamp
  if (compType === 'date') return false
  return dt.includes('timestamp') || dt.includes('datetime') || compType === 'datetime' || compType === 'datetime-local'
}

function formatDateTimeForInput(v: any): string {
  if (v === null || v === undefined || v === '') return ''
  if (v instanceof Date && !isNaN(v.getTime())) {
    const p = (n: number) => String(n).padStart(2, '0')
    return \`\${v.getFullYear()}-\${p(v.getMonth() + 1)}-\${p(v.getDate())}T\${p(v.getHours())}:\${p(v.getMinutes())}\`
  }
  const s = String(v).trim().replace(' ', 'T')
  return s.length >= 16 ? s.slice(0, 16) : formatDateForInput(v)
}

function isDateField(f: any): boolean {
  if (!f) return false
  const dt = (f.dataType || '').toLowerCase()
  const comp = f.config?.component || f.config?.form_config?.component || (f as any).component || {}
  const compType = String(comp.type || f.config?.type || f.config?.content?.type || '').toLowerCase()
  const mask = f.config?.content?.mask || f.config?.mask || comp.mask || ''
  const format = String(f.config?.format || f.format || '').toLowerCase()

  return (
    dt.includes('date') ||
    dt.includes('time') ||
    dt.includes('timestamp') ||
    compType === 'date' ||
    compType === 'datetime' ||
    compType === 'datetime-local' ||
    compType === 'time' ||
    format === 'date' ||
    format === 'datetime' ||
    mask === '00/00/0000'
  )
}

function getFieldFormulaTokens(f: any): any[] {
  if (!f) return []
  const comp = f.config?.component || f.config?.form_config?.component || (f as any).component || {}
  const tokens = f.config?.content?.formula_tokens || f.config?.formula_tokens || f.config?.formulaTokens || comp.formula_tokens || comp.formulaTokens || (f as any).formulaTokens || []
  return Array.isArray(tokens) ? tokens : []
}

function getFieldMask(f: any, isComputed: boolean = false): string {
  if (!f) return ''
  if (isDateField(f)) return ''

  const comp = f.config?.component || f.config?.form_config?.component || (f as any).component || {}
  const explicitMask = f.config?.content?.mask || f.config?.mask || comp.mask || f.config?.form_config?.content?.mask || ''
  if (explicitMask) return explicitMask

  const dt = (f.dataType || '').toLowerCase()
  const compType = String(comp.type || f.config?.type || f.config?.content?.type || '').toLowerCase()
  const format = String(f.config?.format || f.format || '').toLowerCase()
  const hasFormula = isComputed || getFieldFormulaTokens(f).length > 0

  const isNumericDecimal =
    dt.includes('float') ||
    dt.includes('decimal') ||
    dt.includes('double') ||
    dt.includes('numeric') ||
    dt.includes('real') ||
    dt.includes('money') ||
    dt.includes('currency') ||
    format === 'currency' ||
    compType === 'currency'

  if (hasFormula || isNumericDecimal) {
    return '0.000,00'
  }

  return ''
}

/** Campo configurado no Studio como Autocomplete (Busca Dinâmica): tabela, colunas, mínimo de caracteres, espera, limite e texto de busca. */
function getAutocompleteConfig(f: any): { table: string; labelCol: string; valueCol: string; minChars: number; debounceMs: number; limit: number; placeholder?: string } | null {
  if (!f || f.isPrimaryKey) return null
  const comp = f.config?.form_config?.component || f.config?.component || (f as any).component || {}
  const t = String(comp.type || f.config?.type || '').toLowerCase()
  if (!['autocomplete', 'autocomplete (busca dinâmica)', 'autocomplete (busca dinamica)'].includes(t)) return null
  const rel = f.config?.relation || {}
  const rawTable = String(comp.rel_table || rel.targetTable || f.config?.rel_table || (String(f.dbColumn || '').endsWith('_id') ? String(f.dbColumn).slice(0, -3) + 's' : ''))
  return {
    table: (rawTable.split('.').pop() || '').toLowerCase(),
    labelCol: String(comp.rel_label || rel.displayColumn || f.config?.rel_label || ''),
    valueCol: String(comp.rel_value || rel.valueColumn || f.config?.rel_value || 'id'),
    minChars: Number(comp.min_chars ?? 2) || 2,
    debounceMs: Number(comp.debounce_ms ?? 300) || 300,
    limit: Number(comp.limit) > 0 ? Number(comp.limit) : 20,
    placeholder: comp.search_placeholder || undefined,
  }
}

function isSelectField(f: any, options: any[] = [], isComputed: boolean = false): boolean {
  if (!f) return false
  if (isComputed) return false
  if (isDateField(f)) return false
  if (getFieldFormulaTokens(f).length > 0) return false
  if (getAutocompleteConfig(f)) return true

  const comp = f.config?.component || f.config?.form_config?.component || (f as any).component || {}
  const compType = String(comp.type || f.config?.type || '').toLowerCase()

  const isExplicitSelectComp = ['select', 'combo', 'combobox', 'combo (select)', 'dropdown', 'radio', 'radio buttons', 'radiobutton'].includes(compType)
  const isRelationalField = Boolean(
    (f.config?.relation?.targetTable && String(f.config.relation.targetTable).trim() !== '') ||
    (comp.rel_table && String(comp.rel_table).trim() !== '') ||
    (f.config?.rel_table && String(f.config.rel_table).trim() !== '') ||
    (f.config?.relation_table && String(f.config.relation_table).trim() !== '') ||
    (f.dbColumn && f.dbColumn.endsWith('_id') && !f.isPrimaryKey)
  )

  const rawFixedOpts = f.config?.options || comp.options || f.config?.fixed_options || comp.fixed_options || f.config?.enum_values || comp.enum_values
  const parsedFixedOpts = parseOptions(rawFixedOpts)
  const hasExplicitFixedOpts = parsedFixedOpts.length > 0

  return (
    options.length > 0 ||
    isExplicitSelectComp ||
    isRelationalField ||
    hasExplicitFixedOpts
  )
}

function getRelationalOptionsForField(f: any, relatedTable: string, relationalOptions?: Record<string, any[]>): any[] {
  if (!f) return []
  const comp = f?.config?.form_config?.component || f?.config?.component || (f as any)?.component || {}
  const isDate = isDateField(f)
  const hasFormula = getFieldFormulaTokens(f).length > 0
  if (isDate || hasFormula) return []

  const rawOpts = f?.config?.options || comp.options || f?.options || f?.config?.form_config?.options
  const parsedOpts = parseOptions(rawOpts)
  if (parsedOpts.length > 0) return parsedOpts

  const rawFixed = f?.config?.fixed_options || comp.fixed_options || f?.config?.form_config?.fixed_options || (f as any)?.fixed_options || comp.enum_values || f?.config?.enum_values
  const parsedFixed = parseOptions(rawFixed)
  if (parsedFixed.length > 0) return parsedFixed

  if (!relationalOptions) return []
  const colOnly = f?.dbColumn?.includes('.') ? f.dbColumn.split('.').pop()! : (f?.dbColumn || '')
  const targetTable = f?.config?.relation?.targetTable || comp.rel_table || f?.config?.rel_table || comp.relation_table || ''
  const targetModel = f?.config?.relation?.targetModel || comp.rel_model || ''
  
  const isSelfTable = Boolean(targetTable && relatedTable && targetTable.toLowerCase() === relatedTable.toLowerCase() && !f?.dbColumn?.endsWith('_id'))

  const candidateKeys = [
    f?.dbColumn,
    colOnly,
    f?.id,
    relatedTable + '.' + f?.dbColumn,
    relatedTable + '.' + colOnly,
    !isSelfTable ? targetTable : null,
    !isSelfTable ? targetTable.toLowerCase() : null,
    !isSelfTable ? (targetTable.endsWith('s') ? targetTable.slice(0, -1) : (targetTable + 's')) : null,
    targetModel,
    targetModel.toLowerCase(),
  ].filter(Boolean) as string[]

  for (const k of candidateKeys) {
    if (relationalOptions[k] && Array.isArray(relationalOptions[k]) && relationalOptions[k].length > 0) {
      return relationalOptions[k]
    }
  }

  const lowerCandidateKeys = candidateKeys.map(k => k.toLowerCase())
  for (const [k, v] of Object.entries(relationalOptions)) {
    if (lowerCandidateKeys.includes(k.toLowerCase()) && Array.isArray(v) && v.length > 0) {
      return v
    }
  }

  return []
}

function resolveReverseDependencies(
  row: Record<string, any>,
  fields: DetailFieldConfig[],
  relatedTable: string,
  relationalOptions?: Record<string, any[]>
): Record<string, any> {
  if (!row || !fields || !Array.isArray(fields)) return row || {}
  const enriched = { ...row }

  for (const field of fields) {
    const comp = field.config?.component || field.config?.form_config?.component || (field as any).widget_options?.component
    if (comp?.depends_on && comp?.filter_column) {
      const depName = comp.depends_on
      const depBase = depName.includes('.') ? depName.split('.').pop()! : depName
      const fieldBase = field.dbColumn.includes('.') ? field.dbColumn.split('.').pop()! : field.dbColumn

      const rowVal = getFieldValue(enriched, field.dbColumn) || getFieldValue(enriched, fieldBase)
      if (rowVal !== undefined && rowVal !== null && rowVal !== '') {
        const currentDep = getFieldValue(enriched, depName) || getFieldValue(enriched, depBase)
        if (currentDep === undefined || currentDep === null || currentDep === '') {
          const opts = getRelationalOptionsForField(field, relatedTable, relationalOptions)
          const opt = opts.find((o: any) => String(o.value ?? o.id) === String(rowVal))
          if (opt) {
            const filterVal = opt.filter_value ?? opt[comp.filter_column]
            if (filterVal !== undefined && filterVal !== null && filterVal !== '') {
              enriched[depName] = filterVal
              enriched[depBase] = filterVal
            }
          }
        }
      }
    }
  }
  return enriched
}

function evaluateFormula(
  tokens: any[],
  currentRow: Record<string, any>,
  currentTableName?: string,
  childRecords: any[] = [],
  subFields: DetailFieldConfig[] = []
): any {
  if (!tokens || !Array.isArray(tokens) || tokens.length === 0) return null
  let expression = ''
  const context: Record<string, any> = {}
  let contextIdx = 0

  const sumFn = (...args: any[]) => {
    const flat = args.flat(Infinity)
    return flat.reduce((acc, v) => acc + (Number(parseAnyNumber(v)) || 0), 0)
  }
  const avgFn = (...args: any[]) => {
    const flat = args.flat(Infinity)
    return flat.length ? sumFn(flat) / flat.length : 0
  }
  const countFn = (...args: any[]) => {
    const flat = args.flat(Infinity)
    return flat.length
  }
  const maxFn = (...args: any[]) => {
    const flat = args.flat(Infinity).map(v => Number(parseAnyNumber(v)) || 0)
    return flat.length ? Math.max(...flat) : 0
  }
  const minFn = (...args: any[]) => {
    const flat = args.flat(Infinity).map(v => Number(parseAnyNumber(v)) || 0)
    return flat.length ? Math.min(...flat) : 0
  }
  const roundFn = (val: any, decimals = 0) => {
    const num = Number(parseAnyNumber(val)) || 0
    const factor = Math.pow(10, decimals)
    return Math.round(num * factor) / factor
  }
  const absFn = (val: any) => Math.abs(Number(parseAnyNumber(val)) || 0)
  const ifFn = (cond: boolean, trueVal: any, falseVal: any) => cond ? trueVal : falseVal

  context['SOMA'] = sumFn
  context['SUM'] = sumFn
  context['MEDIA'] = avgFn
  context['AVG'] = avgFn
  context['PROMEDIO'] = avgFn
  context['COUNT'] = countFn
  context['CONTAGEM'] = countFn
  context['MAXIMO'] = maxFn
  context['MAX'] = maxFn
  context['MINIMO'] = minFn
  context['MIN'] = minFn
  context['ARREDONDAR'] = roundFn
  context['ROUND'] = roundFn
  context['ABS'] = absFn
  context['SE'] = ifFn
  context['IF'] = ifFn
  context['SI'] = ifFn

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) continue
    if (token.type === 'operator' || token.type === 'number') {
      expression += ' ' + token.value + ' '
    } else if (token.type === 'string') {
      expression += ' "' + String(token.value).replace(/"/g, '\\"') + '" '
    } else if (token.type === 'function') {
      expression += ' ' + token.value
    } else if (token.type === 'field') {
      const fieldPath = String(token.value || '')
      const varName = 'var_' + (contextIdx++)
      expression += ' ' + varName + ' '

      const colOnly = fieldPath.includes('.') ? fieldPath.split('.').pop()! : fieldPath

      const isChildField = (fieldPath.includes('.') && childRecords && childRecords.length > 0) ||
        (childRecords && childRecords.length > 0 && (
          getFieldValue(currentRow, fieldPath) === '' &&
          (childRecords.some(r => getFieldValue(r, colOnly) !== '') || (subFields && subFields.some(sf => sf.dbColumn === colOnly || sf.dbColumn.endsWith('.' + colOnly))))
        ))

      if (isChildField && childRecords && childRecords.length > 0) {
        if (subFields && subFields.length > 0) {
          childRecords.forEach((r: any) => {
            subFields.forEach((sf: any) => {
              const sfTokens = getFieldFormulaTokens(sf)
              if (Array.isArray(sfTokens) && sfTokens.length > 0) {
                const sfVal = evaluateFormula(sfTokens, r, '', [], [])
                if (sfVal !== null && !isNaN(Number(sfVal))) {
                  const num = Number(sfVal)
                  r[sf.dbColumn] = num
                  if (sf.id) r[sf.id] = num
                  const sfCol = sf.dbColumn.includes('.') ? sf.dbColumn.split('.').pop()! : sf.dbColumn
                  r[sfCol] = num
                  if (sf.label) {
                    const slug = sf.label.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
                    r[slug] = num
                  }
                }
              }
            })
          })
        }

        context[varName] = childRecords.map((row: any) => {
          let val = getFieldValue(row, colOnly) || getFieldValue(row, fieldPath)
          if ((val === '' || val === null || val === undefined || val === 0) && subFields && subFields.length > 0) {
            const matchingSf = subFields.find(sf =>
              sf.dbColumn === colOnly ||
              sf.dbColumn === fieldPath ||
              sf.dbColumn?.toLowerCase() === colOnly.toLowerCase() ||
              sf.id === colOnly ||
              sf.id === fieldPath ||
              sf.dbColumn?.endsWith('.' + colOnly) ||
              fieldPath.endsWith('.' + sf.dbColumn) ||
              (sf.label && colOnly && sf.label.toLowerCase().replace(/[^a-z0-9]/g, '') === colOnly.toLowerCase().replace(/[^a-z0-9]/g, ''))
            )
            if (matchingSf) {
              val = row[matchingSf.dbColumn] ?? (matchingSf.id ? row[matchingSf.id] : undefined) ?? getFieldValue(row, matchingSf.dbColumn)
              if (val === '' || val === null || val === undefined || val === 0) {
                const subTokens = getFieldFormulaTokens(matchingSf)
                if (Array.isArray(subTokens) && subTokens.length > 0) {
                  val = evaluateFormula(subTokens, row, '', [], [])
                }
              }
            }
          }
          const numVal = parseAnyNumber(val)
          return isNaN(numVal) ? 0 : numVal
        })
      } else {
        let val: any = getFieldValue(currentRow, fieldPath) || getFieldValue(currentRow, colOnly)
        if (val === '' || val === null || val === undefined) {
          const targetKeys = [fieldPath.toLowerCase(), colOnly.toLowerCase()]
          for (const k of Object.keys(currentRow || {})) {
            if (targetKeys.includes(k.toLowerCase())) {
              val = currentRow[k]
              break
            }
          }
        }

        const numVal = parseAnyNumber(val)
        context[varName] = (val === '' || val === null || val === undefined) ? 0 : (isNaN(numVal) ? val : numVal)
      }
    }
  }

  expression = expression.replace(/ , /g, ',')
  expression = expression.replace(/([^<>=!])=([^=])/g, '$1===$2')

  try {
    const fn = new Function(...Object.keys(context), 'return ' + expression)
    const res = fn(...Object.values(context))
    return (res === undefined || isNaN(res)) ? null : res
  } catch (err) {
    return null
  }
}

function computeFieldValue(
  f: DetailFieldConfig,
  row: Record<string, any>,
  childRecords: any[] = [],
  relatedTable?: string,
  subFields: DetailFieldConfig[] = []
): { displayVal: string; rawVal: any; isComputed: boolean } {
  if (!row) return { displayVal: '', rawVal: '', isComputed: false }
  const tokens = getFieldFormulaTokens(f)
  const hasFormula = Array.isArray(tokens) && tokens.length > 0
  const dt = (f.dataType || '').toLowerCase()
  const isNumber = dt.includes('int') || dt.includes('num') || dt.includes('float') || dt.includes('decimal') || dt.includes('double') || dt.includes('money') || dt.includes('currency')
  const mask = getFieldMask(f, hasFormula)

  let computedNum: number | null = null

  if (hasFormula) {
    const res = evaluateFormula(tokens, row, relatedTable, childRecords, subFields)
    if (res !== null && !isNaN(Number(res))) {
      computedNum = Number(res)
    }
  }

  const existingVal = getFieldValue(row, f.dbColumn)

  if (computedNum !== null) {
    const formatted = mask ? applyFieldMask(computedNum, mask) : computedNum.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    return { displayVal: formatted, rawVal: computedNum, isComputed: true }
  }

  if (existingVal !== undefined && existingVal !== null && existingVal !== '') {
    let formatted: string
    if (mask) {
      formatted = applyFieldMask(existingVal, mask)
    } else if (typeof existingVal === 'number') {
      formatted = (isNumber && (dt.includes('float') || dt.includes('decimal')))
        ? existingVal.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : String(existingVal)
    } else {
      formatted = String(existingVal)
    }
    return { displayVal: formatted, rawVal: existingVal, isComputed: false }
  }

  return { displayVal: hasFormula ? (mask ? applyFieldMask(0, mask) : '0,00') : '', rawVal: hasFormula ? 0 : '', isComputed: hasFormula }
}

const SubItemAccordion = React.forwardRef(({
  subItem,
  sIdx,
  subKey,
  subTable,
  isSubExpanded,
  subFields,
  itemTitleField,
  relationalOptions,
  toggleSubItem,
  formatDateForInput,
  onSubItemChange,
  onEditSubItem,
  onDeleteSubItem,
  isReadOnlyMode = false,
}: {
  subItem: any
  sIdx: number
  subKey: string
  subTable?: string
  isSubExpanded: boolean
  subFields: DetailFieldConfig[]
  itemTitleField?: string
  relationalOptions?: Record<string, any[]>
  toggleSubItem: (k: string) => void
  formatDateForInput: (v: any) => string
  onSubItemChange?: (field: string, val: any) => void
  onEditSubItem?: (item: any, sIdx: number) => void
  onDeleteSubItem?: (item: any, sIdx: number) => void
  isReadOnlyMode?: boolean
}, ref: any) => {
  const getSubVal = (col: string) => {
    if (!subItem) return ''
    if (subItem[col] !== undefined && subItem[col] !== null) return subItem[col]
    const colOnly = col.includes('.') ? col.split('.').pop()! : col
    if (subItem[colOnly] !== undefined && subItem[colOnly] !== null) return subItem[colOnly]
    const targetKeys = [col.toLowerCase(), colOnly.toLowerCase()]
    for (const k of Object.keys(subItem)) {
      if (targetKeys.includes(k.toLowerCase())) return subItem[k]
    }
    return ''
  }

  let subTitle = ''
  if (itemTitleField) {
    const targetField = subFields.find(f =>
      f.dbColumn === itemTitleField ||
      f.dbColumn?.toLowerCase() === itemTitleField.toLowerCase() ||
      f.id === itemTitleField ||
      f.label?.toLowerCase() === itemTitleField.toLowerCase()
    )
    if (targetField) {
      const val = getSubVal(targetField.dbColumn)
      if (val !== undefined && val !== null && val !== '') {
        const opts = getRelationalOptionsForField(targetField, '', relationalOptions)
        let opt = opts?.find((o: any) => String(o.value ?? o.id ?? o) === String(val))
        if (!opt && relationalOptions) {
          for (const key of Object.keys(relationalOptions)) {
            opt = relationalOptions[key]?.find((o: any) => String(o.value ?? o.id ?? o) === String(val))
            if (opt) break
          }
        }
        if (opt) {
          subTitle = String(typeof opt === 'object' ? (opt.label || opt.value) : opt)
        } else {
          subTitle = String(val)
        }
      }
    }
    if (!subTitle) {
      const directVal = getSubVal(itemTitleField)
      if (directVal !== undefined && directVal !== null && directVal !== '') {
        let opt = null
        if (relationalOptions) {
          for (const key of Object.keys(relationalOptions)) {
            opt = relationalOptions[key]?.find((o: any) => String(o.value ?? o.id ?? o) === String(directVal))
            if (opt) break
          }
        }
        subTitle = opt ? String(typeof opt === 'object' ? (opt.label || opt.value) : opt) : String(directVal)
      }
    }
  }

  if (!subTitle) {
    const sortedSubFields = [...subFields].sort((a, b) => {
      const aComp = a.config?.component || a.config || {}
      const bComp = b.config?.component || b.config || {}
      const aIsDep = Boolean(aComp.depends_on || aComp.filter_column)
      const bIsDep = Boolean(bComp.depends_on || bComp.filter_column)
      if (aIsDep && !bIsDep) return -1
      if (!aIsDep && bIsDep) return 1
      return 0
    })

    for (const sf of sortedSubFields) {
      const val = getSubVal(sf.dbColumn)
      if (val !== undefined && val !== null && val !== '') {
        const opts = getRelationalOptionsForField(sf, '', relationalOptions)
        if (opts && Array.isArray(opts) && opts.length > 0) {
          const opt = opts.find((o: any) => String(o.value ?? o.id ?? o) === String(val))
          if (opt) {
            subTitle = String(typeof opt === 'object' ? (opt.label || opt.value) : opt)
            break
          }
        }
      }
    }
  }

  if (!subTitle) {
    subTitle = String(subItem.display_label || subItem.nome || subItem.descricao || subItem.name || subItem.titulo || subItem.title || subItem.codigo || subItem.id || \`Item #\${sIdx + 1}\`)
  }

  return (
    <div data-sub-item={subKey} className="border border-neutral-200 dark:border-neutral-800 rounded-2xl overflow-hidden bg-white dark:bg-neutral-900 shadow-sm transition-all">
      {/* Barra do Cabeçalho do Sub-Item */}
      <div className="py-2.5 px-4 flex items-center justify-between bg-neutral-50/60 dark:bg-neutral-800/40">
        <span className="text-xs font-bold text-neutral-800 dark:text-neutral-200">
          {subTitle}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => toggleSubItem(subKey)}
            className="w-7 h-7 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center transition-colors shadow-sm"
          >
            {isSubExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {isReadOnlyMode ? (
            <button
              type="button"
              onClick={() => onEditSubItem && onEditSubItem(subItem, sIdx)}
              className="p-1.5 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-lg transition-colors"
              title="Visualizar Item"
            >
              <Eye className="w-3.5 h-3.5" />
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onEditSubItem && onEditSubItem(subItem, sIdx)}
                className="p-1.5 text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-900/30 rounded-lg transition-colors"
                title="Editar Item"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onDeleteSubItem && onDeleteSubItem(subItem, sIdx)}
                className="p-1.5 text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-lg transition-colors"
                title="Excluir Item"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Campos do Sub-Item Expandido */}
      {isSubExpanded && subFields.length > 0 && (
        <fieldset disabled={isReadOnlyMode} className="p-5 border-t border-neutral-100 dark:border-neutral-800 grid grid-cols-12 gap-4 animate-in slide-in-from-top-2 duration-200 bg-white dark:bg-neutral-900 border-0 m-0">
          {subFields.map((sf: any) => {
            const val = getSubVal(sf.dbColumn)
            const sfComp = sf.config?.component || sf.config?.form_config?.component || {}
            const dt = (sf.dataType || '').toLowerCase()
            const isDate = isDateField(sf)
            const isDateTime = isDate && isDateTimeField(sf)
            const isNumber = dt.includes('int') || dt.includes('num') || dt.includes('float') || dt.includes('decimal') || dt.includes('double')
            const dynamicOptions = getRelationalOptionsForField(sf, subTable || '', relationalOptions || {})
            const rawFixedOpts = sf.config?.options || sfComp.options || sf.config?.fixed_options || sfComp.fixed_options || sf.config?.enum_values || sfComp.enum_values
            const parsedFixedOpts = parseOptions(rawFixedOpts)
            const finalOptions = dynamicOptions.length > 0 ? dynamicOptions : parsedFixedOpts

            const childRecords = Object.values(subItem || {}).filter(Array.isArray).flat()
            const comp = computeFieldValue(sf, subItem, childRecords, '')
            const isSelect = isSelectField(sf, finalOptions, comp.isComputed)

            const rawCols = sf.config?.gridSpan ?? sf.config?.modalGridSpan ?? sf.config?.columns ?? sf.config?.col_span ?? sf.config?.component?.gridSpan ?? sf.config?.component?.modalGridSpan ?? sf.config?.component?.columns ?? sf.config?.component?.col_span ?? sf.config?.colSpan
            const numCols = typeof rawCols === 'number' ? rawCols : (typeof rawCols === 'string' && rawCols.match(/\d+/) ? parseInt(rawCols.match(/\d+/)![0], 10) : null)
            const widthVal = sf.config?.width || sf.config?.component?.width || ''
            
            let colSpanClass = 'col-span-12'
            if (numCols) {
              if (numCols >= 12) colSpanClass = 'col-span-12'
              else if (numCols === 9) colSpanClass = 'col-span-12 md:col-span-9'
              else if (numCols === 8) colSpanClass = 'col-span-12 md:col-span-8'
              else if (numCols === 7) colSpanClass = 'col-span-12 md:col-span-7'
              else if (numCols === 6) colSpanClass = 'col-span-12 md:col-span-6'
              else if (numCols === 5) colSpanClass = 'col-span-12 md:col-span-5'
              else if (numCols === 4) colSpanClass = 'col-span-12 md:col-span-4'
              else if (numCols === 3) colSpanClass = 'col-span-12 md:col-span-3'
              else if (numCols === 2) colSpanClass = 'col-span-12 md:col-span-2'
              else if (numCols === 1) colSpanClass = 'col-span-12 md:col-span-1'
            } else if (widthVal === '75%') {
              colSpanClass = 'col-span-12 md:col-span-9'
            } else if (widthVal.includes('66')) {
              colSpanClass = 'col-span-12 md:col-span-8'
            } else if (widthVal === '50%' || widthVal === 'w-1/2') {
              colSpanClass = 'col-span-12 md:col-span-6'
            } else if (widthVal === '33%' || widthVal === '33.33%') {
              colSpanClass = 'col-span-12 md:col-span-4'
            } else if (widthVal === '25%' || widthVal === 'w-1/4') {
              colSpanClass = 'col-span-12 md:col-span-3'
            } else if (widthVal.includes('16')) {
              colSpanClass = 'col-span-12 md:col-span-2'
            }

            if (isSelect) {
              const selectedOpt = finalOptions.find((o: any) => {
                const oV = typeof o === 'object' ? String(o.value ?? o.id) : String(o)
                const oL = typeof o === 'object' ? String(o.label) : String(o)
                return oV === String(val) || oL === String(val)
              })
              const defVal = selectedOpt ? (typeof selectedOpt === 'object' ? String(selectedOpt.value ?? selectedOpt.id) : String(selectedOpt)) : String(val ?? '')
              const onSelectChange1 = (e: any) => onSubItemChange?.(sf.dbColumn, e.target.value)

              return (
                <div key={sf.dbColumn} className={\`space-y-1.5 \${colSpanClass}\`}>
                  <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300">
                    {sf.label}
                  </label>
                  {getAutocompleteConfig(sf) ? (
<AutocompleteInput name={sf.dbColumn} value={defVal} disabled={false} {...(getAutocompleteConfig(sf) as any)} placeholder={getAutocompleteConfig(sf)?.placeholder || 'Digite para buscar...'} options={finalOptions} onChange={(v: string) => onSelectChange1({ target: { value: v } } as any)} />
) : (
<select
                    key={\`\${sf.dbColumn}-\${defVal}-\${finalOptions.length}\`}
                    name={sf.dbColumn}
                    value={defVal}
                    onChange={onSelectChange1}
                    className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 text-slate-900 dark:text-neutral-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all cursor-pointer"
                  >
                    <option value="">Selecione...</option>
                    {val && !finalOptions.some((o: any) => String(o.value ?? o.id ?? o) === String(val) || String(o.label ?? o) === String(val)) && (
                      <option value={String(val)}>{String(val)}</option>
                    )}
                    {finalOptions.map((opt: any, oIdx: number) => {
                      const optVal = typeof opt === 'object' ? (opt.value ?? opt.id) : opt
                      const optLabel = typeof opt === 'object' ? (opt.label || opt.value) : opt
                      return <option key={oIdx} value={String(optVal)}>{String(optLabel)}</option>
                    })}
                  </select>
)}
                </div>
              )
            }

            if (comp.isComputed) {
              return (
                <div key={sf.dbColumn} className={\`space-y-1.5 \${colSpanClass}\`}>
                  <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300">
                    {sf.label}
                  </label>
                  <input
                    name={sf.dbColumn}
                    type="text"
                    readOnly
                    value={comp.displayVal || '0,00'}
                    className="w-full bg-neutral-100/80 dark:bg-neutral-800/80 border border-neutral-200 dark:border-neutral-700 text-slate-900 dark:text-neutral-200 font-semibold rounded-xl px-4 py-2.5 text-sm outline-none cursor-not-allowed"
                  />
                </div>
              )
            }

            const mask = getFieldMask(sf, comp.isComputed)
            let initialFormatted = isDate ? (isDateTime ? formatDateTimeForInput(val) : formatDateForInput(val)) : String(val ?? '')
            if (mask) {
              initialFormatted = applyFieldMask(val, mask)
            }

            return (
              <div key={sf.dbColumn} className={\`space-y-1.5 \${colSpanClass}\`}>
                <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300">
                  {sf.label}
                </label>
                <input
                  key={sf.dbColumn}
                  name={sf.dbColumn}
                  data-mask={mask}
                  type={isDate ? (isDateTime ? 'datetime-local' : 'date') : (isNumber && !mask) ? 'number' : 'text'}
                  step={isNumber && !dt.includes('int') ? 'any' : undefined}
                  value={initialFormatted || ''}
                  onChange={(e) => {
                    if (mask) {
                      e.target.value = formatMaskRealtime(e.target.value, mask)
                    }
                    let newVal: any = e.target.value
                    if (isNumber || mask === '0.000,00' || mask === 'currency' || mask === 'moeda') {
                      newVal = parseAnyNumber(e.target.value)
                    }
                    onSubItemChange?.(sf.dbColumn, newVal)
                  }}
                  placeholder={sf.config?.placeholder || \`Digite o valor para \${sf.label}...\`}
                  className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 text-slate-900 dark:text-neutral-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all"
                />
              </div>
            )
          })}
        </fieldset>
      )}
    </div>
  )
})

export function DetailRelationSection({
  label,
  relatedTable,
  foreignKey,
  parentId,
  items = [],
  fields = [],
  subDetails = [],
  itemTitleField,
  backPath,
  hideFooter = false,
  readOnly = false,
  isView = false,
  createAction: createActionProp,
  updateAction: updateActionProp,
  deleteAction,
  createSubAction: createSubActionProp,
  updateSubAction: updateSubActionProp,
  deleteSubAction,
  relationalOptions,
  parentItem,
  parentPending = false,
  actionsTop = [],
  actionsRow = [],
}: DetailRelationSectionProps) {
  const isReadOnlyMode = Boolean(readOnly || isView)
  const sectionRef = useRef<HTMLDivElement>(null)
  const subConfig = useMemo(() => (subDetails && subDetails[0]) || null, [subDetails])
  const subTable = subConfig?.relatedTable || ''
  // gravação do documento: com um lote aberto (o salvar do mestre ou o desta aba), criar/editar só entra na fila e grava junto, numa transação
  const createAction = useMemo(() => wrapCreate(relatedTable, createActionProp), [relatedTable, createActionProp])
  const updateAction = useMemo(() => wrapUpdate(relatedTable, updateActionProp), [relatedTable, updateActionProp])
  const createSubAction = useMemo(() => (createSubActionProp && subTable ? wrapCreate(subTable, createSubActionProp) : createSubActionProp), [subTable, createSubActionProp])
  const updateSubAction = useMemo(() => (updateSubActionProp && subTable ? wrapUpdate(subTable, updateSubActionProp) : updateSubActionProp), [subTable, updateSubActionProp])
  const editableFields = useMemo(() => fields.filter(f => !f.isPrimaryKey && f.dbColumn !== foreignKey), [fields, foreignKey])
  const detailSingular = label.endsWith('s') ? label.slice(0, -1) : label
  const subFields = useMemo(() => {
    const raw = subConfig?.fields || (subConfig as any)?.formFields || (subConfig as any)?.gridFields || []
    return raw.filter((f: any) => !f.isPrimaryKey && f.dbColumn !== subConfig?.foreignKey)
  }, [subConfig])
  const hasSubDetails = Boolean(subConfig && subFields.length > 0)

  const getSubRecords = useCallback((item: any): any[] => {
    if (!item) return []
    if (Array.isArray(item.items)) return item.items
    if (subTable && Array.isArray(item[subTable])) return item[subTable]
    if (Array.isArray(item._details)) return item._details
    for (const key of Object.keys(item)) {
      if (Array.isArray(item[key]) && key !== 'items') return item[key]
    }
    return []
  }, [subTable])

  const enrichItems = useCallback((rawList: any[]) => {
    if (!rawList || !Array.isArray(rawList)) return []
    return rawList.map((it: any) => {
      const copy = resolveReverseDependencies({ ...it }, fields, relatedTable, relationalOptions)
      const children = getSubRecords(copy)
      if (hasSubDetails && children.length > 0) {
        const enrichedChildren = children.map((sub: any) => {
          const updatedSub = { ...sub }
          subFields.forEach((sf: any) => {
            const subTokens = getFieldFormulaTokens(sf)
            if (Array.isArray(subTokens) && subTokens.length > 0) {
              const res = evaluateFormula(subTokens, updatedSub, '', [], [])
              if (res !== null && !isNaN(Number(res))) {
                updatedSub[sf.dbColumn] = Number(res)
              }
            }
          })
          return updatedSub
        })
        copy.items = enrichedChildren
        if (subTable) { copy[subTable] = enrichedChildren }
      }
      fields.forEach((f: any) => {
        const fTokens = getFieldFormulaTokens(f)
        if (Array.isArray(fTokens) && fTokens.length > 0) {
          const res = evaluateFormula(fTokens, copy, relatedTable, getSubRecords(copy), subFields)
          if (res !== null && !isNaN(Number(res))) {
            copy[f.dbColumn] = Number(res)
          }
        }
      })
      return copy
    })
  }, [fields, relatedTable, relationalOptions, hasSubDetails, subFields, subTable, getSubRecords])

  const [localItems, setLocalItems] = useState<any[]>(() => enrichItems(items))
  const prevItemsRef = useRef(items)
  const [mounted, setMounted] = useState(false)
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({})
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [modalActiveTab, setModalActiveTab] = useState<'master' | 'items'>('master')
  const [editingItem, setEditingItem] = useState<any | null>(null)
  const [deletingItem, setDeletingItem] = useState<any | null>(null)
  const [editingSubItem, setEditingSubItem] = useState<{ subItem: any; sIdx: number; parentId: string; subFields: DetailFieldConfig[] } | null>(null)
  const [deletingSubItem, setDeletingSubItem] = useState<{ subItem: any; sIdx: number; parentId: string } | null>(null)
  const [isMaximized, setIsMaximized] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [expandedSubItems, setExpandedSubItems] = useState<Record<string, boolean>>({})
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  const [toastType, setToastType] = useState<'success' | 'error'>('success')

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    if (toastMessage) {
      const timer = setTimeout(() => setToastMessage(null), 4000)
      return () => clearTimeout(timer)
    }
  }, [toastMessage])

  const toggleSubItem = (key: string) => {
    setExpandedSubItems(prev => ({ ...prev, [key]: !prev[key] }))
  }

  const handleSubItemFieldChange = (parentIdx: number, subIdx: number, field: string, val: any) => {
    setLocalItems(prev => {
      const next = [...prev]
      const parent = { ...next[parentIdx] }
      const children = [...getSubRecords(parent)]
      if (children[subIdx]) {
        let updatedSub = { ...children[subIdx], [field]: val }
        updatedSub = resolveReverseDependencies(updatedSub, subFields, subTable || '', relationalOptions)
        subFields.forEach((sf: any) => {
          const tokens = getFieldFormulaTokens(sf)
          if (Array.isArray(tokens) && tokens.length > 0) {
            const res = evaluateFormula(tokens, updatedSub, '', [], [])
            if (res !== null && !isNaN(Number(res))) {
              updatedSub[sf.dbColumn] = Number(res)
            }
          }
        })
        children[subIdx] = updatedSub
        parent.items = children
        if (subTable) { parent[subTable] = children }

        fields.forEach((f: any) => {
          const fTokens = getFieldFormulaTokens(f)
          if (Array.isArray(fTokens) && fTokens.length > 0) {
            const res = evaluateFormula(fTokens, parent, relatedTable, children, subFields)
            if (res !== null && !isNaN(Number(res))) {
              parent[f.dbColumn] = Number(res)
            }
          }
        })

        next[parentIdx] = parent
      }
      return next
    })
  }

  const handleModalSubItemFieldChange = (subIdx: number, field: string, val: any) => {
    setEditingItem((prev: any) => {
      if (!prev) return prev
      const children = [...getSubRecords(prev)]
      if (children[subIdx]) {
        let updatedSub = { ...children[subIdx], [field]: val }
        updatedSub = resolveReverseDependencies(updatedSub, subFields, subTable || '', relationalOptions)
        subFields.forEach((sf: any) => {
          const tokens = getFieldFormulaTokens(sf)
          if (Array.isArray(tokens) && tokens.length > 0) {
            const res = evaluateFormula(tokens, updatedSub, '', [], [])
            if (res !== null && !isNaN(Number(res))) {
              updatedSub[sf.dbColumn] = Number(res)
            }
          }
        })
        children[subIdx] = updatedSub
      }
      const updatedParent = {
        ...prev,
        items: children,
        ...(subTable ? { [subTable]: children } : {})
      }

      fields.forEach((f: any) => {
        const fTokens = getFieldFormulaTokens(f)
        if (Array.isArray(fTokens) && fTokens.length > 0) {
          const res = evaluateFormula(fTokens, updatedParent, relatedTable, children, subFields)
          if (res !== null && !isNaN(Number(res))) {
            updatedParent[f.dbColumn] = Number(res)
          }
        }
      })

      return updatedParent
    })
  }

  const handleItemFieldChange = (itemIdx: number, fieldName: string, val: any) => {
    setLocalItems(prev => {
      const next = [...prev]
      if (!next[itemIdx]) return next
      const item = { ...next[itemIdx], [fieldName]: val, _dirty: true }

      // 1. Auto-fill reverse dependencies (parent lookup from chosen child option)
      const fieldConfig = fields.find(f => f.dbColumn === fieldName || (f.dbColumn.includes('.') && f.dbColumn.split('.').pop() === fieldName))
      const comp = fieldConfig?.config?.component || fieldConfig?.config?.form_config?.component
      if (comp?.depends_on && comp?.filter_column) {
        const depName = comp.depends_on
        const depBase = depName.includes('.') ? depName.split('.').pop()! : depName
        const opts = getRelationalOptionsForField(fieldConfig, relatedTable, relationalOptions)
        const chosen = opts.find((o: any) => String(o.value ?? o.id) === String(val) || String(o.label) === String(val))
        if (chosen) {
          const filterVal = chosen.filter_value ?? chosen[comp.filter_column]
          if (filterVal !== undefined && filterVal !== null && filterVal !== '') {
            item[depName] = filterVal
            item[depBase] = filterVal
          }
          for (const f of fields) {
            if (f.dbColumn === fieldName || f.dbColumn === depName || f.dbColumn === depBase) continue
            const fCol = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
            const recordVal = chosen[f.dbColumn] ?? chosen[fCol]
            if (recordVal !== undefined && recordVal !== null) {
              item[f.dbColumn] = recordVal
            }
          }
        }
      }

      // 2. Reset dependent children when parent changes
      for (const otherField of fields) {
        const otherComp = otherField.config?.component || otherField.config?.form_config?.component
        if (otherComp?.depends_on && otherComp?.filter_column) {
          const otherDepBase = otherComp.depends_on.includes('.') ? otherComp.depends_on.split('.').pop()! : otherComp.depends_on
          const fieldBase = fieldName.includes('.') ? fieldName.split('.').pop()! : fieldName
          if (otherComp.depends_on === fieldName || otherDepBase === fieldBase) {
            const currentChildVal = getFieldValue(item, otherField.dbColumn)
            if (currentChildVal) {
              const childOpts = getRelationalOptionsForField(otherField, relatedTable, relationalOptions)
              const chosenChild = childOpts.find((o: any) => String(o.value ?? o.id) === String(currentChildVal))
              const childFilterVal = chosenChild ? (chosenChild.filter_value ?? chosenChild[otherComp.filter_column]) : ''
              if (val && childFilterVal && String(childFilterVal) !== String(val)) {
                item[otherField.dbColumn] = ''
              }
            }
          }
        }
      }

      // 3. Evaluate formulas
      for (const f of fields) {
        const tokens = getFieldFormulaTokens(f)
        if (Array.isArray(tokens) && tokens.length > 0) {
          const res = evaluateFormula(tokens, item, relatedTable, getSubRecords(item), subFields)
          if (res !== null && !isNaN(Number(res))) {
            item[f.dbColumn] = Number(res)
          }
        }
      }

      next[itemIdx] = item
      return next
    })
  }

  const handleModalFieldChange = (fieldName: string, val: any) => {
    setEditingItem((prev: any) => {
      if (!prev) return prev
      const item = { ...prev, [fieldName]: val, _dirty: true }

      // 1. Auto-fill reverse dependencies
      const fieldConfig = fields.find(f => f.dbColumn === fieldName || (f.dbColumn.includes('.') && f.dbColumn.split('.').pop() === fieldName))
      const comp = fieldConfig?.config?.component || fieldConfig?.config?.form_config?.component
      if (comp?.depends_on && comp?.filter_column) {
        const depName = comp.depends_on
        const depBase = depName.includes('.') ? depName.split('.').pop()! : depName
        const opts = getRelationalOptionsForField(fieldConfig, relatedTable, relationalOptions)
        const chosen = opts.find((o: any) => String(o.value ?? o.id) === String(val) || String(o.label) === String(val))
        if (chosen) {
          const filterVal = chosen.filter_value ?? chosen[comp.filter_column]
          if (filterVal !== undefined && filterVal !== null && filterVal !== '') {
            item[depName] = filterVal
            item[depBase] = filterVal
          }
          for (const f of fields) {
            if (f.dbColumn === fieldName || f.dbColumn === depName || f.dbColumn === depBase) continue
            const fCol = f.dbColumn.includes('.') ? f.dbColumn.split('.').pop()! : f.dbColumn
            const recordVal = chosen[f.dbColumn] ?? chosen[fCol]
            if (recordVal !== undefined && recordVal !== null) {
              item[f.dbColumn] = recordVal
            }
          }
        }
      }

      // 2. Reset dependent children
      for (const otherField of fields) {
        const otherComp = otherField.config?.component || otherField.config?.form_config?.component
        if (otherComp?.depends_on && otherComp?.filter_column) {
          const otherDepBase = otherComp.depends_on.includes('.') ? otherComp.depends_on.split('.').pop()! : otherComp.depends_on
          const fieldBase = fieldName.includes('.') ? fieldName.split('.').pop()! : fieldName
          if (otherComp.depends_on === fieldName || otherDepBase === fieldBase) {
            const currentChildVal = getFieldValue(item, otherField.dbColumn)
            if (currentChildVal) {
              const childOpts = getRelationalOptionsForField(otherField, relatedTable, relationalOptions)
              const chosenChild = childOpts.find((o: any) => String(o.value ?? o.id) === String(currentChildVal))
              const childFilterVal = chosenChild ? (chosenChild.filter_value ?? chosenChild[otherComp.filter_column]) : ''
              if (val && childFilterVal && String(childFilterVal) !== String(val)) {
                item[otherField.dbColumn] = ''
              }
            }
          }
        }
      }

      // 3. Evaluate formulas
      for (const f of fields) {
        const tokens = getFieldFormulaTokens(f)
        if (Array.isArray(tokens) && tokens.length > 0) {
          const res = evaluateFormula(tokens, item, relatedTable, getSubRecords(item), subFields)
          if (res !== null && !isNaN(Number(res))) {
            item[f.dbColumn] = Number(res)
          }
        }
      }

      return item
    })
  }

  useEffect(() => {
    if (prevItemsRef.current !== items) {
      prevItemsRef.current = items
      setLocalItems(enrichItems(items))
    }
  }, [items, enrichItems])

  const allExpanded = localItems.length > 0 && localItems.every((_, idx) => expandedRows[idx])

  const toggleExpandAll = () => {
    if (allExpanded) {
      setExpandedRows({})
    } else {
      const next: Record<string, boolean> = {}
      localItems.forEach((_, idx) => { next[idx] = true })
      setExpandedRows(next)
    }
  }

  const toggleRow = (idx: number) => {
    setExpandedRows(prev => ({ ...prev, [idx]: !prev[idx] }))
  }

  const handleAddInline = () => {
    const tempItem: any = {
      _isNew: true,
      _dirty: true,
      id: \`temp-\${Date.now()}\`,
    }
    editableFields.forEach(f => {
      tempItem[f.dbColumn] = ''
    })
    setLocalItems([tempItem, ...localItems])
    setExpandedRows(prev => ({ ...prev, 0: true }))
  }

  const handleOpenAddModal = () => {
    setEditingItem({ id: \`temp-\${Date.now()}\`, _isNew: true, items: [] })
    setModalActiveTab('master')
    setIsModalOpen(true)
  }

  const handleOpenEditModal = (item: any) => {
    const copy = resolveReverseDependencies({ ...item }, fields, relatedTable, relationalOptions)
    const children = getSubRecords(copy)
    if (hasSubDetails && children.length > 0) {
      const enrichedChildren = children.map((sub: any) => {
        const updatedSub = { ...sub }
        subFields.forEach((sf: any) => {
          const subTokens = getFieldFormulaTokens(sf)
          if (Array.isArray(subTokens) && subTokens.length > 0) {
            const res = evaluateFormula(subTokens, updatedSub, '', [], [])
            if (res !== null && !isNaN(Number(res))) {
              updatedSub[sf.dbColumn] = Number(res)
            }
          }
        })
        return updatedSub
      })
      copy.items = enrichedChildren
      if (subTable) { copy[subTable] = enrichedChildren }
    }
    fields.forEach((f: any) => {
      const fTokens = getFieldFormulaTokens(f)
      if (Array.isArray(fTokens) && fTokens.length > 0) {
        const res = evaluateFormula(fTokens, copy, relatedTable, getSubRecords(copy), subFields)
        if (res !== null && !isNaN(Number(res))) {
          copy[f.dbColumn] = Number(res)
        }
      }
    })
    setEditingItem(copy)
    setModalActiveTab('master')
    setIsModalOpen(true)
  }

  useEffect(() => {
    const handleExternalRelationSave = (e: any) => {
       if (!isSubmitting) {
         const targetPid = e?.detail?.parentId || parentId
         const p = handleSaveAll(true, targetPid)
         if (e && e.detail && Array.isArray(e.detail.promises)) {
           e.detail.promises.push(p)
         }
       }
    }
    window.addEventListener('save-all-relations', handleExternalRelationSave)
    return () => window.removeEventListener('save-all-relations', handleExternalRelationSave)
  }, [isSubmitting, localItems, parentId])

  const handleSaveAll = async (silent = false, customParentId?: string) => {
    setIsSubmitting(true)
    if (silent !== true) window.dispatchEvent(new CustomEvent('page-progress-start'))
    let ownBatch: DocBatch | null = null
    try {
      // o salvar desta aba (sem o mestre junto) também grava detalhes e subdetalhes numa transação só
      if (DOCUMENT_SAVE && silent !== true && !activeBatch()) ownBatch = beginBatch(saveDocument)
      const targetParentId = customParentId || parentId
      const sectionEl = sectionRef.current || document.querySelector('.relation-section-container')

      for (let idx = 0; idx < localItems.length; idx++) {
        const item = localItems[idx]
        const rowKey = String(item.id || item.codigo || \`item-\${idx}\`)
        const rowContainer = sectionEl?.querySelector(\`[data-relation-row="\${rowKey}"]\`) || document.querySelector(\`[data-relation-row="\${rowKey}"]\`)

        const rowData: Record<string, any> = { [foreignKey]: targetParentId }

        // 1. Sempre inicializa com os campos do item existentes no estado
        editableFields.forEach(f => {
          if (item[f.dbColumn] !== undefined) {
            rowData[f.dbColumn] = item[f.dbColumn]
          }
        })

        // 2. Se a linha estiver expandida com inputs ativos no DOM, atualiza com valores do formulário
        let hasActiveInputs = false
        if (rowContainer) {
          const parentInputs = rowContainer.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.relation-parent-fields input, .relation-parent-fields select')
          if (parentInputs.length > 0) {
            hasActiveInputs = true
            parentInputs.forEach(inp => {
              if (inp.name && !inp.name.startsWith('$') && !inp.name.startsWith('_')) {
                const m = inp.getAttribute('data-mask')
                const isNum = inp.getAttribute('data-type') === 'number' || inp.type === 'number'
                if (m === '0.000,00' || m === 'currency' || m === 'moeda') {
                  rowData[inp.name] = parseAnyNumber(inp.value)
                } else if (m === '0.000') {
                  rowData[inp.name] = parseInt(inp.value.replace(/\D/g, ''), 10) || 0
                } else if (isNum) {
                  rowData[inp.name] = parseAnyNumber(inp.value)
                } else {
                  rowData[inp.name] = inp.value
                }
              }
            })
          }
        }

        const fullItem = resolveReverseDependencies({ ...item, ...rowData }, fields, relatedTable, relationalOptions)
        editableFields.forEach(f => {
          if (rowData[f.dbColumn] === undefined || rowData[f.dbColumn] === '') {
            if (fullItem[f.dbColumn] !== undefined && fullItem[f.dbColumn] !== '') {
              rowData[f.dbColumn] = fullItem[f.dbColumn]
            }
          }
        })

        editableFields.forEach(f => {
          const comp = computeFieldValue(f, fullItem, getSubRecords(item), relatedTable)
          if (comp.isComputed && comp.rawVal !== '') {
            rowData[f.dbColumn] = comp.rawVal
          }
        })

        let savedParentId = item.id || item.codigo
        const isNewParent = !savedParentId || String(savedParentId).startsWith('temp-')
        if (isNewParent) {
          const created = await createAction(rowData)
          if (created?.id || created?.codigo) {
            savedParentId = created.id || created.codigo
          }
        } else if (item._dirty || hasActiveInputs || Object.keys(rowData).length > 1) {
          await updateAction(savedParentId, rowData)
        }

        if (subConfig && (updateSubAction || createSubAction)) {
          const itemChildRecords: any[] = getSubRecords(item)
          for (let sIdx = 0; sIdx < itemChildRecords.length; sIdx++) {
            const subItem = itemChildRecords[sIdx]
            const subKey = \`\${item.id || item.codigo || idx}-\${sIdx}\`
            const subContainer = rowContainer?.querySelector(\`[data-sub-item="\${subKey}"]\`)

            const subData: Record<string, any> = {}
            if (subConfig.foreignKey) {
              subData[subConfig.foreignKey] = savedParentId
            }

            subFields.forEach((sf: any) => {
              if (subItem[sf.dbColumn] !== undefined) subData[sf.dbColumn] = subItem[sf.dbColumn]
            })

            let hasSubInputs = false
            if (subContainer) {
              const subInputs = subContainer.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')
              if (subInputs.length > 0) {
                hasSubInputs = true
                subInputs.forEach(inp => {
                  if (inp.name && !inp.name.startsWith('$') && !inp.name.startsWith('_')) {
                    const m = inp.getAttribute('data-mask')
                    const isNum = inp.getAttribute('data-type') === 'number' || inp.type === 'number'
                    if (m === '0.000,00' || m === 'currency' || m === 'moeda') {
                      subData[inp.name] = parseAnyNumber(inp.value)
                    } else if (m === '0.000') {
                      subData[inp.name] = parseInt(inp.value.replace(/\D/g, ''), 10) || 0
                    } else if (isNum) {
                      subData[inp.name] = parseAnyNumber(inp.value)
                    } else {
                      subData[inp.name] = inp.value
                    }
                  }
                })
              }
            }

            const isNewSub = !subItem.id || String(subItem.id).startsWith('temp-')
            if (isNewSub && createSubAction) {
              await createSubAction(subData)
            } else if (!isNewSub && updateSubAction && subItem.id && (subItem._dirty || hasSubInputs || subContainer)) {
              await updateSubAction(subItem.id, subData)
            }
          }
        }
      }

      if (ownBatch) await ownBatch.flush()

      if (silent !== true) {
        setToastType('success')
        setToastMessage('${dict.feedback.changes_saved}')
        window.dispatchEvent(new CustomEvent('save-master-form'))
      }
    } catch (err: any) {
      console.error('Erro ao salvar alterações:', err)
      if (silent !== true) {
        setToastType('error')
        setToastMessage(err?.message || '${dict.feedback.err_saving_changes}')
      }
    } finally {
      if (ownBatch) endBatch(ownBatch)
      setIsSubmitting(false)
      if (silent !== true) window.dispatchEvent(new CustomEvent('page-progress-complete'))
    }
  }

  const handleFormSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setIsSubmitting(true)
    window.dispatchEvent(new CustomEvent('page-progress-start'))
    let ownBatch: DocBatch | null = null
    try {
      // o item e os subitens do modal são gravados numa transação só (tudo ou nada)
      if (DOCUMENT_SAVE && !parentPending && !activeBatch()) ownBatch = beginBatch(saveDocument)
      const modalEl = document.getElementById('modal-master-form')
      const formData = new FormData(e.currentTarget)
      if (!formData.get(foreignKey)) {
        formData.set(foreignKey, parentId)
      }

      const masterData: Record<string, any> = { [foreignKey]: parentId }
      editableFields.forEach(f => {
        const inp = modalEl?.querySelector<HTMLInputElement | HTMLSelectElement>(\`[name="\${f.dbColumn}"]\`)
        if (inp) {
          const m = inp.getAttribute('data-mask')
          const isNum = f.dataType === 'integer' || f.dataType === 'numeric' || f.dataType === 'float' || f.dataType === 'decimal' || inp.getAttribute('data-type') === 'number' || inp.type === 'number'
          if (m === '0.000,00' || m === 'currency' || m === 'moeda') {
            masterData[f.dbColumn] = parseAnyNumber(inp.value)
          } else if (m === '0.000' || f.dataType === 'integer') {
            masterData[f.dbColumn] = parseInt(inp.value.replace(/\\D/g, ''), 10) || 0
          } else if (isNum) {
            masterData[f.dbColumn] = parseAnyNumber(inp.value)
          } else {
            masterData[f.dbColumn] = inp.value
          }
        } else if (formData.has(f.dbColumn)) {
          masterData[f.dbColumn] = formData.get(f.dbColumn)
        }
      })

      const fullItem = resolveReverseDependencies({ ...(editingItem || {}), ...masterData }, fields, relatedTable, relationalOptions)
      editableFields.forEach(f => {
        if (masterData[f.dbColumn] === undefined || masterData[f.dbColumn] === '') {
          if (fullItem[f.dbColumn] !== undefined && fullItem[f.dbColumn] !== '') {
            masterData[f.dbColumn] = fullItem[f.dbColumn]
          }
        }
      })

      editableFields.forEach(f => {
        const comp = computeFieldValue(f, fullItem, getSubRecords(editingItem), relatedTable)
        if (comp.isComputed && comp.rawVal !== '') {
          masterData[f.dbColumn] = comp.rawVal
        }
      })

      let savedParentId = editingItem?.id || editingItem?.codigo
      const isNewParent = !savedParentId || String(savedParentId).startsWith('temp-')

      if (parentPending) {
        // mestre ainda não criado: o item continua só na tela (id temporário) e é gravado quando o mestre for salvo
        if (isNewParent) savedParentId = editingItem?.id || \`temp-\${Date.now()}\`
      } else if (isNewParent) {
        const created = await createAction(masterData)
        savedParentId = created?.id || created?.codigo || \`item-\${Date.now()}\`
      } else {
        await updateAction(savedParentId, masterData)
      }

      const currentChildRecords = getSubRecords(editingItem)
      const updatedChildRecords = [...currentChildRecords]

      if (subConfig && (updateSubAction || createSubAction)) {
        for (let sIdx = 0; sIdx < currentChildRecords.length; sIdx++) {
          const subItem = currentChildRecords[sIdx]
          const subKey = \`modal-\${editingItem?.id || 'edit'}-\${sIdx}\`
          const subContainer = modalEl?.querySelector(\`[data-sub-item="\${subKey}"]\`)

          const subData: Record<string, any> = {}
          if (subConfig.foreignKey) {
            subData[subConfig.foreignKey] = savedParentId
          }

          subFields.forEach((sf: any) => {
            if (subItem[sf.dbColumn] !== undefined) subData[sf.dbColumn] = subItem[sf.dbColumn]
          })

          if (subContainer) {
            const subInputs = subContainer.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')
            subInputs.forEach(inp => {
              if (inp.name && !inp.name.startsWith('$') && !inp.name.startsWith('_')) {
                const m = inp.getAttribute('data-mask')
                const isNum = inp.getAttribute('data-type') === 'number' || inp.type === 'number'
                if (m === '0.000,00' || m === 'currency' || m === 'moeda') {
                  subData[inp.name] = parseAnyNumber(inp.value)
                } else if (m === '0.000') {
                  subData[inp.name] = parseInt(inp.value.replace(/\D/g, ''), 10) || 0
                } else if (isNum) {
                  subData[inp.name] = parseAnyNumber(inp.value)
                } else {
                  subData[inp.name] = inp.value
                }
              }
            })
          }

          const isNewSub = !subItem.id || String(subItem.id).startsWith('temp-')
          if (parentPending) {
            updatedChildRecords[sIdx] = { ...subItem, ...subData, id: subItem.id || \`temp-\${Date.now()}-\${sIdx}\`, _dirty: true }
          } else if (isNewSub && createSubAction) {
            const createdSub = await createSubAction(subData)
            if (createdSub?.id) {
              updatedChildRecords[sIdx] = { ...subItem, ...subData, id: createdSub.id }
            } else {
              updatedChildRecords[sIdx] = { ...subItem, ...subData }
            }
          } else if (!isNewSub && updateSubAction && subItem.id) {
            await updateSubAction(subItem.id, subData)
            updatedChildRecords[sIdx] = { ...subItem, ...subData }
          }
        }
      }

      if (ownBatch) {
        const flushed = await ownBatch.flush()
        if (flushed.held) {
          // gravação só após aprovação: o registro retido não aparece. Se parte do documento foi gravada (o pai e outros itens, por exemplo), a lista recarrega para mostrá-la
          setToastType('success')
          if (flushed.saved && flushed.saved > 0) {
            setToastMessage(flushed.held + ' O restante foi gravado; a lista será atualizada.')
            setTimeout(() => window.location.reload(), 2500)
          } else {
            setToastMessage(flushed.held)
          }
          setIsModalOpen(false)
          setEditingItem(null)
          return
        }
        // troca os ids provisórios da fila pelos ids que o banco gerou
        const realId = (v: any) => (typeof v === 'string' && flushed.ids[v] !== undefined ? flushed.ids[v] : v)
        savedParentId = realId(savedParentId)
        for (let i = 0; i < updatedChildRecords.length; i++) {
          if (updatedChildRecords[i] && updatedChildRecords[i].id !== undefined) updatedChildRecords[i] = { ...updatedChildRecords[i], id: realId(updatedChildRecords[i].id) }
        }
      }

      if (isNewParent) {
        setLocalItems(prev => {
          const filtered = prev.filter(it => it.id !== editingItem?.id && it.codigo !== editingItem?.codigo)
          return [{
            ...masterData,
            id: savedParentId,
            items: updatedChildRecords,
            ...(subTable ? { [subTable]: updatedChildRecords } : {}),
            __v: 1
          }, ...filtered]
        })
      } else {
        setLocalItems(prev => prev.map(it => {
          const isMatch = (it.id && it.id === savedParentId) || (it.codigo && it.codigo === savedParentId)
          if (isMatch) {
            return {
              ...it,
              ...masterData,
              items: updatedChildRecords,
              ...(subTable ? { [subTable]: updatedChildRecords } : {}),
              __v: (it.__v || 0) + 1
            }
          }
          return it
        }))
      }

      setToastType('success')
      setToastMessage(\`\${detailSingular} ${dict.feedback.saved_successfully}\`)
      setIsModalOpen(false)
      setEditingItem(null)
    } catch (err: any) {
      console.error('Erro ao salvar:', err)
      setToastType('error')
      setToastMessage(err?.message || \`${dict.feedback.error_saving} \${detailSingular.toLowerCase()}.\`)
    } finally {
      if (ownBatch) endBatch(ownBatch)
      setIsSubmitting(false)
      window.dispatchEvent(new CustomEvent('page-progress-complete'))
    }
  }

  const handleConfirmDelete = async () => {
    if (!deletingItem) return
    setIsSubmitting(true)
    window.dispatchEvent(new CustomEvent('page-progress-start'))
    try {
      if (String(deletingItem.id).startsWith('temp-')) {
        setLocalItems(localItems.filter(i => i.id !== deletingItem.id))
      } else {
        const delRes: any = await deleteAction(deletingItem.id || deletingItem.codigo)
        // exclusão recusada (acesso, vínculo, automação): vira erro, nunca "excluído"
        if (delRes && (delRes.success === false || delRes.__bpmError)) throw new Error(delRes.error || delRes.__bpmError || 'Não foi possível excluir.')
        setLocalItems(localItems.filter(i => (i.id || i.codigo) !== (deletingItem.id || deletingItem.codigo)))
      }
      setToastType('success')
      setToastMessage(\`\${detailSingular} ${dict.feedback.deleted_successfully}\`)
      setDeletingItem(null)
    } catch (err: any) {
      console.error('Erro ao excluir:', err)
      setToastType('error')
      setToastMessage(err?.message || \`${dict.feedback.error_deleting} \${detailSingular.toLowerCase()}.\`)
    } finally {
      setIsSubmitting(false)
      window.dispatchEvent(new CustomEvent('page-progress-complete'))
    }
  }

  const handleSubItemFormSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!editingSubItem) return
    setIsSubmitting(true)
    window.dispatchEvent(new CustomEvent('page-progress-start'))
    try {
      const formData = new FormData(e.currentTarget)
      const updatedSub: Record<string, any> = { ...editingSubItem.subItem }
      formData.forEach((v, k) => {
        const matchedField = editingSubItem.subFields.find((f: any) => f.dbColumn === k)
        const m = matchedField?.config?.content?.mask || matchedField?.config?.mask || ''
        const isNum = matchedField?.dataType === 'integer' || matchedField?.dataType === 'numeric' || matchedField?.dataType === 'float' || matchedField?.dataType === 'decimal'
        if (m === '0.000,00' || m === 'currency' || m === 'moeda') {
          const parsed = parseAnyNumber(v)
          updatedSub[k] = parsed
          formData.set(k, String(parsed))
        } else if (m === '0.000' || matchedField?.dataType === 'integer') {
          const parsed = parseInt(String(v).replace(/\\D/g, ''), 10) || 0
          updatedSub[k] = parsed
          formData.set(k, String(parsed))
        } else if (isNum) {
          const parsed = parseAnyNumber(v)
          updatedSub[k] = parsed
          formData.set(k, String(parsed))
        } else {
          updatedSub[k] = v
        }
        const fieldOpts = matchedField ? getRelationalOptionsForField(matchedField, subTable || '', relationalOptions || {}) : []
        if (fieldOpts && fieldOpts.length > 0) {
          const selectedOpt = fieldOpts.find((o: any) => String(o.value ?? o.id) === String(v) || String(o.label) === String(v))
          if (selectedOpt?.label) {
            updatedSub[k + '_nome'] = selectedOpt.label
            updatedSub[k + '_label'] = selectedOpt.label
            const displayCol = matchedField?.config?.component?.rel_label || matchedField?.config?.displayColumn
            if (displayCol) {
              updatedSub[displayCol] = selectedOpt.label
            }
          }
        }
      })
      const resolvedSub = resolveReverseDependencies(updatedSub, editingSubItem.subFields, subTable || '', relationalOptions)
      Object.assign(updatedSub, resolvedSub)
      const parentIdStr = String(editingSubItem.parentId || '')
      const isParentPersisted = Boolean(
        editingSubItem.parentId &&
        parentIdStr !== '' &&
        parentIdStr !== 'edit' &&
        !parentIdStr.startsWith('temp-') &&
        !parentIdStr.startsWith('item-')
      )

      if (subConfig?.foreignKey) {
        if (!updatedSub[subConfig.foreignKey]) {
          updatedSub[subConfig.foreignKey] = editingSubItem.parentId
        }
        if (!formData.get(subConfig.foreignKey)) {
          formData.set(subConfig.foreignKey, String(editingSubItem.parentId))
        }
      }

      if (isParentPersisted) {
        if (updateSubAction && updatedSub.id && !String(updatedSub.id).startsWith('temp-')) {
          await updateSubAction(updatedSub.id, formData)
        } else if (createSubAction && (!updatedSub.id || String(updatedSub.id).startsWith('temp-'))) {
          const created = await createSubAction(formData)
          if (created?.id) updatedSub.id = created.id
        }
      } else {
        if (!updatedSub.id) {
          updatedSub.id = \`temp-\${Date.now()}\`
        }
        updatedSub._dirty = true
      }

      setLocalItems(prev => prev.map((it, itIdx) => {
        const itId = it.id || it.codigo
        const isParent = itId === editingSubItem.parentId || String(itIdx) === String(editingSubItem.parentId) || String(it.id) === String(editingSubItem.parentId)
        if (isParent) {
          const children = getSubRecords(it)
          const nextChildren = editingSubItem.sIdx < children.length
            ? children.map((sub: any, idx: number) => idx === editingSubItem.sIdx ? updatedSub : sub)
            : [...children, updatedSub]
          const updatedParent = {
            ...it,
            items: nextChildren,
            ...(subTable ? { [subTable]: nextChildren } : {}),
            __v: (it.__v || 0) + 1
          }
          fields.forEach((f: any) => {
            const fTokens = getFieldFormulaTokens(f)
            if (Array.isArray(fTokens) && fTokens.length > 0) {
              const res = evaluateFormula(fTokens, updatedParent, relatedTable, nextChildren, subFields)
              if (res !== null && !isNaN(Number(res))) {
                updatedParent[f.dbColumn] = Number(res)
              }
            }
          })
          return updatedParent
        }
        return it
      }))

      if (editingItem || String(editingSubItem.parentId) === 'edit') {
        const it = editingItem || { id: \`temp-\${Date.now()}\`, _isNew: true, items: [] }
        const itId = it.id || it.codigo
        const isParent = !editingItem || itId === editingSubItem.parentId || String(editingSubItem.parentId) === 'edit' || (editingSubItem.subItem && itId === editingSubItem.subItem[subConfig?.foreignKey || ''])
        if (isParent) {
          const children = getSubRecords(it)
          const nextChildren = editingSubItem.sIdx < children.length
            ? children.map((sub: any, idx: number) => idx === editingSubItem.sIdx ? updatedSub : sub)
            : [...children, updatedSub]
          const updatedParent = {
            ...it,
            items: nextChildren,
            ...(subTable ? { [subTable]: nextChildren } : {})
          }
          fields.forEach((f: any) => {
            const fTokens = getFieldFormulaTokens(f)
            if (Array.isArray(fTokens) && fTokens.length > 0) {
              const res = evaluateFormula(fTokens, updatedParent, relatedTable, nextChildren, subFields)
              if (res !== null && !isNaN(Number(res))) {
                updatedParent[f.dbColumn] = Number(res)
              }
            }
          })
          setEditingItem(updatedParent)
        }
      }
      setToastType('success')
      setToastMessage('${dict.feedback.item_saved}')
      setEditingSubItem(null)
    } catch (err: any) {
      console.error(err)
      setToastType('error')
      setToastMessage(err?.message || '${dict.feedback.err_saving_item}')
    } finally {
      setIsSubmitting(false)
      window.dispatchEvent(new CustomEvent('page-progress-complete'))
    }
  }

  const handleConfirmDeleteSubItem = async () => {
    if (!deletingSubItem) return
    setIsSubmitting(true)
    window.dispatchEvent(new CustomEvent('page-progress-start'))
    try {
      const parentIdStr = String(deletingSubItem.parentId || '')
      const isParentPersisted = Boolean(
        deletingSubItem.parentId &&
        parentIdStr !== '' &&
        parentIdStr !== 'edit' &&
        !parentIdStr.startsWith('temp-') &&
        !parentIdStr.startsWith('item-')
      )

      if (isParentPersisted && deleteSubAction && deletingSubItem.subItem.id && !String(deletingSubItem.subItem.id).startsWith('temp-')) {
        const delSubRes: any = await deleteSubAction(deletingSubItem.subItem.id)
        if (delSubRes && (delSubRes.success === false || delSubRes.__bpmError)) throw new Error(delSubRes.error || delSubRes.__bpmError || 'Não foi possível excluir.')
      }

      setLocalItems(prev => prev.map((it, itIdx) => {
        const itId = it.id || it.codigo
        const isParent = itId === deletingSubItem.parentId || String(itIdx) === String(deletingSubItem.parentId) || String(it.id) === String(deletingSubItem.parentId)
        if (isParent) {
          const children = getSubRecords(it)
          const nextChildren = children.filter((_: any, idx: number) => idx !== deletingSubItem.sIdx)
          const updatedParent = {
            ...it,
            items: nextChildren,
            ...(subTable ? { [subTable]: nextChildren } : {}),
            __v: (it.__v || 0) + 1
          }
          fields.forEach((f: any) => {
            const fTokens = getFieldFormulaTokens(f)
            if (Array.isArray(fTokens) && fTokens.length > 0) {
              const res = evaluateFormula(fTokens, updatedParent, relatedTable, nextChildren, subFields)
              if (res !== null && !isNaN(Number(res))) {
                updatedParent[f.dbColumn] = Number(res)
              }
            }
          })
          return updatedParent
        }
        return it
      }))
      if (editingItem) {
        const itId = editingItem.id || editingItem.codigo
        const isParent = itId === deletingSubItem.parentId || String(deletingSubItem.parentId) === 'edit'
        if (isParent) {
          const children = getSubRecords(editingItem)
          const nextChildren = children.filter((_: any, idx: number) => idx !== deletingSubItem.sIdx)
          const updatedParent = {
            ...editingItem,
            items: nextChildren,
            ...(subTable ? { [subTable]: nextChildren } : {})
          }
          fields.forEach((f: any) => {
            const fTokens = getFieldFormulaTokens(f)
            if (Array.isArray(fTokens) && fTokens.length > 0) {
              const res = evaluateFormula(fTokens, updatedParent, relatedTable, nextChildren, subFields)
              if (res !== null && !isNaN(Number(res))) {
                updatedParent[f.dbColumn] = Number(res)
              }
            }
          })
          setEditingItem(updatedParent)
        }
      }
      setToastType('success')
      setToastMessage('${dict.feedback.item_deleted}')
      setDeletingSubItem(null)
    } catch (err: any) {
      console.error(err)
      setToastType('error')
      setToastMessage(err?.message || '${dict.feedback.err_deleting_item}')
    } finally {
      setIsSubmitting(false)
      window.dispatchEvent(new CustomEvent('page-progress-complete'))
    }
  }

  return (
    <div ref={sectionRef} className={\`relation-section-container relative z-10 transition-all \${isMaximized ? 'fixed inset-4 z-50 bg-white dark:bg-neutral-900 p-8 rounded-[2rem] shadow-2xl overflow-y-auto' : 'space-y-4'}\`}>
      {/* Barra Superior de Ações da Aba */}
      <div className="flex items-center justify-between pb-2 border-b border-neutral-100 dark:border-neutral-800">
        <div>
          <h3 className="text-sm font-bold text-neutral-800 dark:text-neutral-200 capitalize">{label}</h3>
          <p className="text-xs text-neutral-400">Total de {localItems.length} {localItems.length === 1 ? 'registro' : 'registros'}</p>
        </div>

        {/* Toolbar no Topo à Direita: Expandir/Recolher, Adicionar, Abrir Modal */}
        <div className="flex items-center gap-2">
          {/* Pill de Expandir/Recolher Tudo */}
          <div className="flex items-center gap-0.5 bg-neutral-100 dark:bg-neutral-800/80 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => {
                const next: Record<string, boolean> = {}
                localItems.forEach((_, idx) => { next[idx] = true })
                setExpandedRows(next)
              }}
              className="p-1 rounded-lg text-neutral-400 hover:text-indigo-600 hover:bg-white dark:hover:bg-neutral-700 transition-all"
              title="Expandir Todos"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setExpandedRows({})}
              className="p-1 rounded-lg text-neutral-400 hover:text-indigo-600 hover:bg-white dark:hover:bg-neutral-700 transition-all"
              title="Recolher Todos"
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Ações customizadas do topo da aba (configuradas pelo dev) */}
          {actionsTop.map((a: any) => (
            <CustomActionButton key={a.id} action={a} item={parentItem} variant="icon" />
          ))}

          {/* Adicionar Registro (+) */}
          {!isReadOnlyMode && (
            <button
              type="button"
              onClick={handleAddInline}
              className="p-2 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-indigo-600 dark:text-indigo-400 rounded-xl transition-all active:scale-95 shadow-sm flex items-center justify-center"
              title={\`Adicionar \${label}\`}
            >
              <Plus className="w-4 h-4" />
            </button>
          )}

          {/* Abrir Modal (ExternalLink / Visualizar) */}
          <button
            type="button"
            onClick={handleOpenAddModal}
            className="p-2 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 rounded-xl transition-all active:scale-95 flex items-center justify-center"
            title={isReadOnlyMode ? 'Visualizar em Modal' : 'Abrir em Modal'}
          >
            <ExternalLink className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Lista de Registros Filhos */}
      {localItems.length === 0 ? (
        <div className="bg-neutral-50/50 dark:bg-neutral-800/30 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-8 text-center">
          <p className="text-sm text-neutral-400 dark:text-neutral-500 py-4">
            Nenhum registro de <strong>{label}</strong> vinculado a este registro.
          </p>
          {!isReadOnlyMode && (
            <div className="flex items-center justify-center gap-3 mt-2">
              <button
                type="button"
                onClick={handleAddInline}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl text-xs transition-colors shadow-sm"
              >
                <Plus className="w-3.5 h-3.5" /> Adicionar na Lista
              </button>
              <button
                type="button"
                onClick={handleOpenAddModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 border border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 font-bold rounded-xl text-xs hover:bg-neutral-50 transition-colors shadow-sm"
              >
                <ExternalLink className="w-3.5 h-3.5" /> Abrir Modal
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-1.5">
          {localItems.map((item, idx) => {
            const isExpanded = !!expandedRows[idx]
            const isNew = item._isNew || String(item.id || '').startsWith('temp-')
            const itemId = String(item.id || item.codigo || \`idx-\${idx}\`)
            let itemTitle = isNew ? 'Novo Registro' : ''
            if (!itemTitle && itemTitleField) {
              const targetField = fields.find(f =>
                f.dbColumn === itemTitleField ||
                f.dbColumn?.toLowerCase() === itemTitleField.toLowerCase() ||
                f.id === itemTitleField ||
                f.label?.toLowerCase() === itemTitleField.toLowerCase()
              )
              if (targetField) {
                const val = getFieldValue(item, targetField.dbColumn)
                if (val !== undefined && val !== null && val !== '') {
                  const opts = getRelationalOptionsForField(targetField, relatedTable, relationalOptions)
                  let opt = opts && Array.isArray(opts) ? opts.find((o: any) => String(o.value ?? o.id ?? o) === String(val)) : null
                  if (!opt && relationalOptions) {
                    for (const key of Object.keys(relationalOptions)) {
                      opt = relationalOptions[key]?.find((o: any) => String(o.value ?? o.id ?? o) === String(val))
                      if (opt) break
                    }
                  }
                  if (opt) {
                    itemTitle = String(typeof opt === 'object' ? (opt.label || opt.value) : opt)
                  } else {
                    itemTitle = String(val)
                  }
                }
              }
              if (!itemTitle) {
                const directVal = getFieldValue(item, itemTitleField)
                if (directVal !== undefined && directVal !== null && directVal !== '') {
                  let opt = null
                  if (relationalOptions) {
                    for (const key of Object.keys(relationalOptions)) {
                      opt = relationalOptions[key]?.find((o: any) => String(o.value ?? o.id ?? o) === String(directVal))
                      if (opt) break
                    }
                  }
                  itemTitle = opt ? String(typeof opt === 'object' ? (opt.label || opt.value) : opt) : String(directVal)
                }
              }
            }
            if (!itemTitle) {
              const sortedFields = [...fields].sort((a, b) => {
                const aComp = a.config?.component || a.config || {}
                const bComp = b.config?.component || b.config || {}
                const aIsDep = Boolean(aComp.depends_on || aComp.filter_column)
                const bIsDep = Boolean(bComp.depends_on || bComp.filter_column)
                if (aIsDep && !bIsDep) return -1
                if (!aIsDep && bIsDep) return 1
                return 0
              })

              for (const f of sortedFields) {
                const val = getFieldValue(item, f.dbColumn)
                if (val !== undefined && val !== null && val !== '') {
                  const opts = getRelationalOptionsForField(f, relatedTable, relationalOptions)
                  if (opts && Array.isArray(opts) && opts.length > 0) {
                    const opt = opts.find((o: any) => String(o.value ?? o.id ?? o) === String(val))
                    if (opt) {
                      itemTitle = String(typeof opt === 'object' ? (opt.label || opt.value) : opt)
                      break
                    }
                  }
                }
              }
            }
            if (!itemTitle) {
              itemTitle = String(
                item.display_label ||
                item.descricao ||
                item.description ||
                item.nome ||
                item.name ||
                item.titulo ||
                item.title ||
                item.codigo ||
                item.id ||
                \`Registro #\${idx + 1}\`
              )
            }
            const itemChildRecords: any[] = getSubRecords(item)

            return (
              <div key={\`\${itemId}-\${item.__v || 0}\`} data-relation-row={itemId} className="relation-row-container flex flex-col rounded-2xl transition-all duration-300">
                {/* Linha do Registro (Pill) */}
                <div className={\`py-2.5 px-4 rounded-xl border flex items-center justify-between transition-all \${
                  isExpanded
                    ? 'bg-white dark:bg-neutral-900 border-indigo-200 dark:border-indigo-800 shadow-md ring-1 ring-indigo-500/10'
                    : 'bg-white dark:bg-neutral-900/60 border-neutral-200 dark:border-neutral-800 hover:border-neutral-300 dark:hover:border-neutral-700 shadow-sm'
                }\`}>
                  <div className="flex items-center gap-3">
                    <span className={\`text-xs font-mono transition-colors \${
                      isNew
                        ? 'text-indigo-600 dark:text-indigo-400 font-bold'
                        : isExpanded
                          ? 'text-indigo-600 dark:text-indigo-400 font-bold'
                          : 'text-neutral-700 dark:text-neutral-300 font-semibold'
                    }\`}>
                      {itemTitle}
                    </span>
                  </div>

                  {/* Ações da Linha: Expandir, Editar/Visualizar na Modal, Excluir */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => toggleRow(idx)}
                      className={\`p-1.5 rounded-lg shadow-sm transition-all \${
                        isExpanded
                          ? 'bg-indigo-600 text-white'
                          : 'bg-indigo-50 dark:bg-indigo-900/20 text-indigo-500 hover:text-indigo-600 hover:bg-indigo-100 dark:hover:bg-indigo-900/40'
                      }\`}
                      title="Expandir / Recolher"
                    >
                      <ChevronDown className={\`w-3.5 h-3.5 transition-transform duration-300 \${isExpanded ? 'rotate-180' : ''}\`} />
                    </button>
                    {actionsRow.map((a: any) => (
                      <CustomActionButton key={a.id} action={a} item={item} variant="icon" />
                    ))}
                    {isReadOnlyMode ? (
                      <button
                        type="button"
                        onClick={() => handleOpenEditModal(item)}
                        className="p-1.5 bg-neutral-50 dark:bg-neutral-800/50 rounded-lg text-neutral-500 hover:text-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-700 shadow-sm transition-all"
                        title="Visualizar na Modal"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => handleOpenEditModal(item)}
                          className="p-1.5 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-blue-500 hover:text-blue-600 hover:bg-blue-100 dark:hover:bg-blue-900/40 shadow-sm transition-all"
                          title="Editar na Modal (Mestre/Detalhe)"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingItem(item)}
                          className="p-1.5 bg-red-50 dark:bg-red-900/20 rounded-lg text-red-400 hover:text-red-600 hover:bg-red-100 dark:hover:bg-red-900/40 shadow-sm transition-all"
                          title="Excluir"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Efeito Cortina (Expansão In-place) */}
                {isExpanded && (
                  <div className="p-6 bg-slate-50/60 dark:bg-neutral-950/60 rounded-2xl border border-indigo-100 dark:border-indigo-900/30 animate-in slide-in-from-top-2 duration-300 space-y-6 shadow-inner mt-1 mb-2">
                    <div className="relation-parent-fields grid grid-cols-12 gap-4">
                      {editableFields.map(f => {
                        const resolvedItem = resolveReverseDependencies(item, fields, relatedTable, relationalOptions)
                        let val = getFieldValue(item, f.dbColumn)
                        if (val === undefined || val === null || val === '') {
                          val = getFieldValue(resolvedItem, f.dbColumn)
                        }

                        const compConfig = f.config?.component || f.config?.form_config?.component || {}
                        const dt = (f.dataType || '').toLowerCase()
                        const isDate = isDateField(f)
                        const isDateTime = isDate && isDateTimeField(f)
                        const isNumber = dt.includes('int') || dt.includes('num') || dt.includes('float') || dt.includes('decimal') || dt.includes('double')
                        const allOptions = getRelationalOptionsForField(f, relatedTable, relationalOptions)
                        const rawFixedOpts = f.config?.options || compConfig.options || f.config?.fixed_options || compConfig.fixed_options || f.config?.enum_values || compConfig.enum_values
                        const parsedFixedOpts = parseOptions(rawFixedOpts)

                        const depName = compConfig?.depends_on || f.config?.depends_on || f.config?.dependsOn
                        const filterCol = compConfig?.filter_column || f.config?.filter_column || f.config?.filterColumn
                        let displayedOptions = allOptions.length > 0 ? allOptions : parsedFixedOpts
                        if (depName && filterCol) {
                          const depBase = depName.includes('.') ? depName.split('.').pop()! : depName
                          const depVal = getFieldValue(item, depName) || getFieldValue(item, depBase) || getFieldValue(resolvedItem, depName) || getFieldValue(resolvedItem, depBase)
                          if (depVal !== undefined && depVal !== null && depVal !== '') {
                            displayedOptions = allOptions.filter((o: any) => {
                              const fVal = o.filter_value ?? o[filterCol]
                              return String(fVal) === String(depVal)
                            })
                          } else {
                            displayedOptions = []
                          }
                        }
                        const computed = computeFieldValue(f, item, itemChildRecords, relatedTable, subFields)
                        const isSelect = isSelectField(f, displayedOptions, computed.isComputed)
                        const isReadOnly = Boolean(f.config?.readOnly || f.config?.content?.readonly || f.config?.readonly || computed.isComputed)
                        const mask = isDate ? '' : getFieldMask(f, computed.isComputed)
                        const displayVal = computed.displayVal

                        const widthVal = f.config?.width || f.config?.component?.width || ''
                        const rawCols = f.config?.gridSpan ?? f.config?.modalGridSpan ?? f.config?.component?.gridSpan ?? f.config?.component?.modalGridSpan ?? f.config?.columns ?? f.config?.col_span ?? f.config?.component?.columns ?? f.config?.component?.col_span ?? f.config?.colSpan
                        const numCols = typeof rawCols === 'number' ? rawCols : (typeof rawCols === 'string' && rawCols.match(/\d+/) ? parseInt(rawCols.match(/\d+/)![0], 10) : null)
                        let colSpanClass = 'col-span-12'
                        if (numCols) {
                          if (numCols >= 12) colSpanClass = 'col-span-12'
                          else if (numCols === 9) colSpanClass = 'col-span-12 md:col-span-9'
                          else if (numCols === 8) colSpanClass = 'col-span-12 md:col-span-8'
                          else if (numCols === 7) colSpanClass = 'col-span-12 md:col-span-7'
                          else if (numCols === 6) colSpanClass = 'col-span-12 md:col-span-6'
                          else if (numCols === 5) colSpanClass = 'col-span-12 md:col-span-5'
                          else if (numCols === 4) colSpanClass = 'col-span-12 md:col-span-4'
                          else if (numCols === 3) colSpanClass = 'col-span-12 md:col-span-3'
                          else if (numCols === 2) colSpanClass = 'col-span-12 md:col-span-2'
                          else if (numCols === 1) colSpanClass = 'col-span-12 md:col-span-1'
                        } else if (f.config?.multiline || f.config?.component?.type === 'textarea') {
                          colSpanClass = 'col-span-12'
                        } else if (widthVal === '75%') {
                          colSpanClass = 'col-span-12 md:col-span-9'
                        } else if (widthVal.includes('66')) {
                          colSpanClass = 'col-span-12 md:col-span-8'
                        } else if (widthVal === '50%' || widthVal === 'w-1/2') {
                          colSpanClass = 'col-span-12 md:col-span-6'
                        } else if (widthVal === '33%' || widthVal === '33.33%') {
                          colSpanClass = 'col-span-12 md:col-span-4'
                        } else if (widthVal === '25%' || widthVal === 'w-1/4') {
                          colSpanClass = 'col-span-12 md:col-span-3'
                        } else if (widthVal.includes('16')) {
                          colSpanClass = 'col-span-12 md:col-span-2'
                        }

                        if (isSelect) {
                          const selectedOpt = displayedOptions.find((o: any) => {
                            const oV = typeof o === 'object' ? String(o.value ?? o.id) : String(o)
                            const oL = typeof o === 'object' ? String(o.label) : String(o)
                            return oV === String(val) || oL === String(val)
                          })
                          const defVal = selectedOpt ? (typeof selectedOpt === 'object' ? String(selectedOpt.value ?? selectedOpt.id) : String(selectedOpt)) : String(val || '')

                          const onSelectChange2 = (e: any) => handleItemFieldChange(idx, f.dbColumn, e.target.value)

                          return (
                            <div key={f.dbColumn} className={\`space-y-1.5 \${colSpanClass}\`}>
                              <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
                                {f.label}
                              </label>
                              {getAutocompleteConfig(f) ? (
<AutocompleteInput name={f.dbColumn} value={defVal} disabled={isReadOnly} {...(getAutocompleteConfig(f) as any)} placeholder={getAutocompleteConfig(f)?.placeholder || 'Digite para buscar...'} options={displayedOptions} onChange={(v: string) => onSelectChange2({ target: { value: v } } as any)} />
) : (
<select
                                key={\`\${f.dbColumn}-\${defVal}-\${displayedOptions.length}\`}
                                name={f.dbColumn}
                                value={defVal}
                                disabled={isReadOnly}
                                onChange={onSelectChange2}
                                className={\`w-full \${isReadOnly ? 'bg-neutral-100/80 dark:bg-neutral-800/80 cursor-not-allowed opacity-90' : 'bg-white dark:bg-neutral-900'} border border-neutral-200 dark:border-neutral-700 text-slate-900 dark:text-neutral-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all\`}
                              >
                                <option value="">Selecione...</option>
                                {val && !displayedOptions.some((o: any) => String(o.value ?? o.id ?? o) === String(val) || String(o.label ?? o) === String(val)) && (
                                  <option value={String(val)}>{String(val)}</option>
                                )}
                                {displayedOptions.map((opt: any, oIdx: number) => {
                                  const optVal = typeof opt === 'object' ? (opt.value ?? opt.id) : opt
                                  const optLabel = typeof opt === 'object' ? (opt.label || opt.value) : opt
                                  return <option key={oIdx} value={String(optVal)}>{String(optLabel)}</option>
                                })}
                              </select>
)}
                            </div>
                          )
                        }

                        const dateInputVal = isDate ? (isDateTime ? formatDateTimeForInput(val ?? displayVal) : formatDateForInput(val ?? displayVal)) : ''

                        return (
                          <div key={f.dbColumn} className={\`space-y-1.5 \${colSpanClass}\`}>
                            <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
                              {f.label}
                            </label>
                            <input
                              key={f.dbColumn}
                              name={f.dbColumn}
                              data-mask={mask || undefined}
                              data-type={isNumber ? 'number' : undefined}
                              type={isDate ? (isDateTime ? 'datetime-local' : 'date') : (isNumber && !mask && !computed.isComputed) ? 'number' : 'text'}
                  step={isNumber && !dt.includes('int') ? 'any' : undefined}
                              readOnly={isReadOnly}
                              placeholder={f.config?.placeholder || \`Digite o valor para \${f.label}...\`}
                              {...(computed.isComputed ? { value: displayVal } : isDate ? { value: dateInputVal } : { defaultValue: displayVal })}
                              onChange={(e) => {
                                let v: any = e.target.value
                                if (isDate) {
                                  handleItemFieldChange(idx, f.dbColumn, v)
                                  return
                                }
                                if (mask) {
                                  e.target.value = formatMaskRealtime(e.target.value, mask)
                                  v = e.target.value
                                }
                                if (mask === '0.000,00' || mask === 'currency' || mask === 'moeda') {
                                  v = parseAnyNumber(e.target.value)
                                } else if (mask === '0.000' || f.dataType === 'integer') {
                                  v = parseInt(e.target.value.replace(/\\D/g, ''), 10) || 0
                                } else if (isNumber) {
                                  v = parseAnyNumber(e.target.value)
                                }
                                handleItemFieldChange(idx, f.dbColumn, v)
                              }}
                              className={\`w-full \${isReadOnly ? 'bg-neutral-100/80 dark:bg-neutral-800/80 font-semibold cursor-not-allowed text-neutral-800 dark:text-neutral-200 opacity-90' : 'bg-white dark:bg-neutral-900 text-slate-900 dark:text-neutral-200'} border border-neutral-200 dark:border-neutral-700 rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all\`}
                            />
                          </div>
                        )
                      })}
                    </div>
                    {/* Sub-detalhes inline (ex: ITENS DO DETALHE) */}
                    {hasSubDetails && (
                      <div className="pt-4 border-t border-neutral-200/60 dark:border-neutral-800 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-indigo-600" />
                            <span className="text-xs font-black uppercase tracking-widest text-neutral-700 dark:text-neutral-300">
                              {subConfig?.label ? subConfig.label.toUpperCase() : \`ITENS DE \${detailSingular.toUpperCase()}\`}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {/* Pill de Expandir/Recolher Todos os Sub-itens */}
                            {itemChildRecords.length > 0 && (
                              <div className="flex items-center gap-0.5 bg-neutral-100 dark:bg-neutral-800/80 p-0.5 rounded-lg border border-neutral-200 dark:border-neutral-700">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const next = { ...expandedSubItems }
                                    itemChildRecords.forEach((_, sIdx) => { next[\`\${item.id || idx}-\${sIdx}\`] = true })
                                    setExpandedSubItems(next)
                                  }}
                                  className="p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 rounded transition-colors"
                                  title="Expandir Todos"
                                >
                                  <ChevronDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const next = { ...expandedSubItems }
                                    itemChildRecords.forEach((_, sIdx) => { next[\`\${item.id || idx}-\${sIdx}\`] = false })
                                    setExpandedSubItems(next)
                                  }}
                                  className="p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 rounded transition-colors"
                                  title="Recolher Todos"
                                >
                                  <ChevronUp className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                            {!isReadOnlyMode && (
                              <button
                                type="button"
                                onClick={() => {
                                  // nova linha na própria lista, já aberta para preencher (gravada junto com o registro)
                                  const newSub: any = { id: \`temp-\${Date.now()}\`, _isNew: true, _dirty: true }
                                  subFields.forEach((sf: any) => { newSub[sf.dbColumn] = '' })
                                  const parentRef = item.id || idx
                                  const nextIndex = itemChildRecords.length
                                  setLocalItems(prev => prev.map((it, itIdx) => {
                                    const isParent = (it.id || it.codigo) === parentRef || String(itIdx) === String(parentRef) || String(it.id) === String(parentRef)
                                    if (!isParent) return it
                                    const kids = [...getSubRecords(it), newSub]
                                    return { ...it, items: kids, ...(subTable ? { [subTable]: kids } : {}), _dirty: true }
                                  }))
                                  setExpandedSubItems(prev => ({ ...prev, [\`\${parentRef}-\${nextIndex}\`]: true }))
                                }}
                                className="p-1.5 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 rounded-lg hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-colors shadow-sm"
                                title="Adicionar"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                // modal do registro do subdetalhe (um item novo)
                                const newSub: any = { id: \`temp-\${Date.now()}\` }
                                setEditingSubItem({ subItem: newSub, sIdx: itemChildRecords.length, parentId: item.id || idx, subFields })
                              }}
                              className="p-1.5 bg-neutral-100 dark:bg-neutral-800 text-neutral-400 hover:text-indigo-600 rounded-lg transition-colors"
                              title="Abrir Modal"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {itemChildRecords.length === 0 ? (
                          <div className="border border-dashed border-neutral-200 dark:border-neutral-800 rounded-2xl p-8 text-center bg-neutral-50/20 dark:bg-neutral-900/10">
                            <p className="text-xs italic text-neutral-400 dark:text-neutral-500">
                              Nenhum registro de Itens encontrado.
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-3">
                            {itemChildRecords.map((subItem: any, sIdx: number) => {
                              const subKey = \`\${item.id || idx}-\${sIdx}\`
                              const isSubExpanded = !!expandedSubItems[subKey]

                              return (
                                <SubItemAccordion
                                  key={sIdx}
                                  subItem={subItem}
                                  sIdx={sIdx}
                                  subKey={subKey}
                                  subTable={subTable}
                                  isSubExpanded={isSubExpanded}
                                  subFields={subFields}
                                  itemTitleField={subConfig?.itemTitleField}
                                  relationalOptions={relationalOptions}
                                  toggleSubItem={toggleSubItem}
                                  formatDateForInput={formatDateForInput}
                                  isReadOnlyMode={isReadOnlyMode}
                                  onSubItemChange={(field, val) => handleSubItemFieldChange(idx, sIdx, field, val)}
                                  onEditSubItem={(sub, sIndex) => setEditingSubItem({ subItem: sub, sIdx: sIndex, parentId: item.id || idx, subFields })}
                                  onDeleteSubItem={(sub, sIndex) => setDeletingSubItem({ subItem: sub, sIdx: sIndex, parentId: item.id || idx })}
                                />
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Footer Global Persistente com Botões Cancelar e Salvar Alterações */}
      {!hideFooter && (
        <div className="flex items-center justify-end gap-3 pt-6 border-t border-neutral-200 dark:border-neutral-800 mt-8">
          <Link
            href={backPath || '#'}
            className="px-6 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-bold text-neutral-600 dark:text-neutral-400 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors"
          >
            {isReadOnlyMode ? '${dict.form.back}' : '${dict.form.cancel}'}
          </Link>
          {!isReadOnlyMode && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => (parentPending ? window.dispatchEvent(new CustomEvent('save-master-form')) : handleSaveAll())}
              className="inline-flex items-center gap-2 px-8 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold rounded-xl text-xs tracking-wide transition-colors shadow-lg shadow-indigo-500/20 active:scale-95"
            >
              {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {isSubmitting ? '${dict.form.saving}' : '${dict.form.save_changes}'}
            </button>
          )}
        </div>
      )}

      {/* Modal Mestre-Detalhe de Criação / Edição (com Abas) */}
      {mounted && isModalOpen && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-4 sm:p-6 animate-in fade-in">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-[2.5rem] p-8 sm:p-10 max-w-6xl w-full shadow-2xl relative space-y-6 animate-in zoom-in-95">
            {/* Header da Modal */}
            <div className="flex items-center justify-between pb-2 border-b border-neutral-100 dark:border-neutral-800">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 flex items-center justify-center">
                  {isReadOnlyMode ? <Eye className="w-5 h-5" /> : ((editingItem && !editingItem._isNew && !String(editingItem.id || '').startsWith('temp-')) ? <Pencil className="w-5 h-5" /> : <Plus className="w-5 h-5" />)}
                </div>
                <div>
                  <h3 className="text-lg font-bold text-neutral-900 dark:text-white">
                    {isReadOnlyMode ? 'Visualizar Registro' : ((editingItem && !editingItem._isNew && !String(editingItem.id || '').startsWith('temp-')) ? 'Editar Registro' : 'Novo Registro')}
                  </h3>
                  <p className="text-xs text-neutral-400 font-mono">
                    {(editingItem && !editingItem._isNew && !String(editingItem.id || '').startsWith('temp-')) ? \`Registro #\${editingItem.id || editingItem.codigo || ''}\` : 'Novo Registro'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsModalOpen(false)
                  setEditingItem(null)
                }}
                className="p-2 rounded-xl text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Abas da Modal: [Mestre] e [Itens do Mestre] */}
            {hasSubDetails && (
              <div className="flex items-center gap-6 border-b border-neutral-100 dark:border-neutral-800 pb-2">
                <button
                  type="button"
                  onClick={() => setModalActiveTab('master')}
                  className={\`text-xs font-bold pb-2 -mb-2.5 transition-all \${
                    modalActiveTab === 'master'
                      ? 'text-indigo-600 border-b-2 border-indigo-600'
                      : 'text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300'
                  }\`}
                >
                  {label}
                </button>
                <button
                  type="button"
                  onClick={() => setModalActiveTab('items')}
                  className={\`text-xs font-bold pb-2 -mb-2.5 transition-all \${
                    modalActiveTab === 'items'
                      ? 'text-indigo-600 border-b-2 border-indigo-600'
                      : 'text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300'
                  }\`}
                >
                  {subConfig?.label || \`Itens de \${detailSingular}\`}
                </button>
              </div>
            )}

<form id="modal-master-form" onSubmit={isReadOnlyMode ? (e) => e.preventDefault() : handleFormSubmit} className="space-y-4">
              <input type="hidden" name={foreignKey} value={parentId} />
              <fieldset disabled={isReadOnlyMode} className="contents border-0 p-0 m-0 min-w-0">

              {/* Conteúdo da Aba Mestre na Modal */}
              <div className={(!hasSubDetails || modalActiveTab === 'master') ? 'block' : 'hidden'}>
                <div className="grid grid-cols-12 gap-5 max-h-[55vh] overflow-y-auto px-1 py-1">
                  {editableFields.map(f => {
                    const resolvedItem = resolveReverseDependencies(editingItem || {}, fields, relatedTable, relationalOptions)
                    let val = getFieldValue(editingItem, f.dbColumn)
                    if (val === undefined || val === null || val === '') {
                      val = getFieldValue(resolvedItem, f.dbColumn)
                    }

                    const compConfig = f.config?.component || f.config?.form_config?.component || {}
                    const compType = String(compConfig.type || f.config?.type || '').toLowerCase()
                    const optsType = String(compConfig.options_type || f.config?.options_type || f.config?.optionsType || '').toLowerCase()
                    const dt = (f.dataType || '').toLowerCase()
                    const isDate = isDateField(f)
                    const isDateTime = isDate && isDateTimeField(f)
                    const isNumber = dt.includes('int') || dt.includes('num') || dt.includes('float') || dt.includes('decimal') || dt.includes('double')
                    const allOptions = getRelationalOptionsForField(f, relatedTable, relationalOptions)
                    const rawFixedOpts = f.config?.options || compConfig.options || f.config?.fixed_options || compConfig.fixed_options || f.config?.enum_values || compConfig.enum_values
                    const parsedFixedOpts = parseOptions(rawFixedOpts)

                    const depName = compConfig?.depends_on || f.config?.depends_on || f.config?.dependsOn
                    const filterCol = compConfig?.filter_column || f.config?.filter_column || f.config?.filterColumn
                    let displayedOptions = allOptions.length > 0 ? allOptions : parsedFixedOpts
                    if (depName && filterCol) {
                      const depBase = depName.includes('.') ? depName.split('.').pop()! : depName
                      const depVal = getFieldValue(editingItem, depName) || getFieldValue(editingItem, depBase) || getFieldValue(resolvedItem, depName) || getFieldValue(resolvedItem, depBase)
                      if (depVal !== undefined && depVal !== null && depVal !== '') {
                        displayedOptions = allOptions.filter((o: any) => {
                          const fVal = o.filter_value ?? o[filterCol]
                          return String(fVal) === String(depVal)
                        })
                      } else {
                        displayedOptions = []
                      }
                    }
                    const editChildRecords = editingItem ? getSubRecords(editingItem) : []
                    const computed = computeFieldValue(f, editingItem, editChildRecords, relatedTable, subFields)
                    const isSelect = isSelectField(f, displayedOptions, computed.isComputed)
                    const isReadOnly = Boolean(f.config?.readOnly || f.config?.content?.readonly || f.config?.readonly || computed.isComputed)
                    const mask = isDate ? '' : getFieldMask(f, computed.isComputed)
                    const displayVal = computed.displayVal

                    const comp = f.config?.component || {}
                    const formCfg = f.config?.form_config || {}
                    const formComp = formCfg.component || {}
                    const rawCols = f.config?.modalGridSpan ?? comp.modalGridSpan ?? formCfg.modalGridSpan ?? formComp.modalGridSpan ??
                                    f.config?.gridSpan ?? comp.gridSpan ?? formCfg.gridSpan ?? formComp.gridSpan ??
                                    f.config?.columns ?? comp.columns ?? f.config?.col_span ?? comp.col_span ?? f.config?.colSpan
                    const numCols = typeof rawCols === 'number' ? rawCols : (typeof rawCols === 'string' && rawCols.match(/\d+/) ? parseInt(rawCols.match(/\d+/)![0], 10) : null)
                    const rawWidth = String(f.config?.modalWidth || comp.modalWidth || formCfg.modalWidth || formComp.modalWidth ||
                                            f.config?.width || comp.width || formCfg.width || formComp.width || '')

                    let colSpanClass = 'col-span-12'
                    if (numCols) {
                      if (numCols >= 12) colSpanClass = 'col-span-12'
                      else if (numCols === 9) colSpanClass = 'col-span-12 md:col-span-9'
                      else if (numCols === 8) colSpanClass = 'col-span-12 md:col-span-8'
                      else if (numCols === 7) colSpanClass = 'col-span-12 md:col-span-7'
                      else if (numCols === 6) colSpanClass = 'col-span-12 md:col-span-6'
                      else if (numCols === 5) colSpanClass = 'col-span-12 md:col-span-5'
                      else if (numCols === 4) colSpanClass = 'col-span-12 md:col-span-4'
                      else if (numCols === 3) colSpanClass = 'col-span-12 md:col-span-3'
                      else if (numCols === 2) colSpanClass = 'col-span-12 md:col-span-2'
                      else if (numCols === 1) colSpanClass = 'col-span-12 md:col-span-1'
                    } else if (f.config?.multiline || comp.type === 'textarea') {
                      colSpanClass = 'col-span-12'
                    } else if (rawWidth.includes('75')) {
                      colSpanClass = 'col-span-12 md:col-span-9'
                    } else if (rawWidth.includes('66')) {
                      colSpanClass = 'col-span-12 md:col-span-8'
                    } else if (rawWidth.includes('50') || rawWidth === 'w-1/2') {
                      colSpanClass = 'col-span-12 md:col-span-6'
                    } else if (rawWidth.includes('33')) {
                      colSpanClass = 'col-span-12 md:col-span-4'
                    } else if (rawWidth.includes('25') || rawWidth === 'w-1/4' || (isDate && !numCols)) {
                      colSpanClass = 'col-span-12 md:col-span-3'
                    } else if (rawWidth.includes('16')) {
                      colSpanClass = 'col-span-12 md:col-span-2'
                    }

                    if (isSelect) {
                      const selectedOpt = displayedOptions.find((o: any) => {
                        const oV = typeof o === 'object' ? String(o.value ?? o.id) : String(o)
                        const oL = typeof o === 'object' ? String(o.label) : String(o)
                        return oV === String(val) || oL === String(val)
                      })
                      const defVal = selectedOpt ? (typeof selectedOpt === 'object' ? String(selectedOpt.value ?? selectedOpt.id) : String(selectedOpt)) : String(val || '')

                      const onSelectChange3 = (e: any) => handleModalFieldChange(f.dbColumn, e.target.value)

                      return (
                        <div key={f.dbColumn} className={\`space-y-1.5 \${colSpanClass}\`}>
                          <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
                            {f.label}
                          </label>
                          {getAutocompleteConfig(f) ? (
<AutocompleteInput name={f.dbColumn} value={defVal} disabled={isReadOnly} {...(getAutocompleteConfig(f) as any)} placeholder={getAutocompleteConfig(f)?.placeholder || \`Digite o valor para \${f.label}...\`} options={displayedOptions} onChange={(v: string) => onSelectChange3({ target: { value: v } } as any)} />
) : (
<select
                            key={\`\${f.dbColumn}-\${defVal}-\${displayedOptions.length}\`}
                            name={f.dbColumn}
                            value={defVal}
                            disabled={isReadOnly}
                            onChange={onSelectChange3}
                            className={\`w-full \${isReadOnly ? 'bg-neutral-100/80 dark:bg-neutral-800/80 cursor-not-allowed opacity-90' : 'bg-slate-50 dark:bg-neutral-800'} border border-slate-200 dark:border-neutral-700 text-slate-900 dark:text-neutral-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all\`}
                          >
                            <option value="">Selecione...</option>
                            {val && !displayedOptions.some((o: any) => String(o.value ?? o.id ?? o) === String(val) || String(o.label ?? o) === String(val)) && (
                              <option value={String(val)}>{String(val)}</option>
                            )}
                            {displayedOptions.map((opt: any, oIdx: number) => {
                              const optVal = typeof opt === 'object' ? (opt.value ?? opt.id) : opt
                              const optLabel = typeof opt === 'object' ? (opt.label || opt.value) : opt
                              return <option key={oIdx} value={String(optVal)}>{String(optLabel)}</option>
                            })}
                          </select>
)}
                        </div>
                      )
                    }

                    const dateInputVal = isDate ? (isDateTime ? formatDateTimeForInput(val ?? displayVal) : formatDateForInput(val ?? displayVal)) : ''

                    return (
                      <div key={f.dbColumn} className={\`space-y-1.5 \${colSpanClass}\`}>
                        <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
                          {f.label}
                        </label>
                        <input
                          key={f.dbColumn}
                          name={f.dbColumn}
                          data-mask={mask || undefined}
                          data-type={isNumber ? 'number' : undefined}
                          type={isDate ? (isDateTime ? 'datetime-local' : 'date') : (isNumber && !mask && !computed.isComputed) ? 'number' : 'text'}
                  step={isNumber && !dt.includes('int') ? 'any' : undefined}
                          readOnly={isReadOnly}
                          placeholder={f.config?.placeholder || \`Digite o valor para \${f.label}...\`}
                          {...(computed.isComputed ? { value: displayVal } : isDate ? { value: dateInputVal } : { defaultValue: displayVal })}
                          onChange={(e) => {
                            let v: any = e.target.value
                            if (isDate) {
                              handleModalFieldChange(f.dbColumn, v)
                              return
                            }
                            if (mask) {
                              e.target.value = formatMaskRealtime(e.target.value, mask)
                              v = e.target.value
                            }
                            if (mask === '0.000,00' || mask === 'currency' || mask === 'moeda') {
                              v = parseAnyNumber(e.target.value)
                            } else if (mask === '0.000' || f.dataType === 'integer') {
                              v = parseInt(e.target.value.replace(/\\D/g, ''), 10) || 0
                            } else if (isNumber) {
                              v = parseAnyNumber(e.target.value)
                            }
                            handleModalFieldChange(f.dbColumn, v)
                          }}
                          className={\`w-full \${isReadOnly ? 'bg-neutral-100/80 dark:bg-neutral-800/80 font-semibold cursor-not-allowed text-neutral-800 dark:text-neutral-200 opacity-90' : 'bg-slate-50 dark:bg-neutral-800'} border border-slate-200 dark:border-neutral-700 text-slate-900 dark:text-neutral-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all\`}
                        />
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Conteúdo da Aba Itens do Detalhe na Modal */}
              {hasSubDetails && (
                <div className={modalActiveTab === 'items' ? 'block space-y-4 max-h-[55vh] overflow-y-auto px-1' : 'hidden'}>
                  <div className="flex items-center justify-between pb-2 border-b border-neutral-100 dark:border-neutral-800">
                    <span className="text-xs font-bold text-neutral-500">Lista de Itens</span>
                    <div className="flex items-center gap-1.5">
                      {editingItem && getSubRecords(editingItem).length > 0 && (
                        <div className="flex items-center gap-0.5 bg-neutral-100 dark:bg-neutral-800/80 p-0.5 rounded-lg border border-neutral-200 dark:border-neutral-700">
                          <button
                            type="button"
                            onClick={() => {
                              const next = { ...expandedSubItems }
                              ;getSubRecords(editingItem).forEach((_: any, sIdx: number) => {
                                next[\`modal-\${editingItem.id || 'edit'}-\${sIdx}\`] = true
                              })
                              setExpandedSubItems(next)
                            }}
                            className="p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 rounded transition-colors"
                            title="Expandir Todos"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const next = { ...expandedSubItems }
                              ;getSubRecords(editingItem).forEach((_: any, sIdx: number) => {
                                next[\`modal-\${editingItem.id || 'edit'}-\${sIdx}\`] = false
                              })
                              setExpandedSubItems(next)
                            }}
                            className="p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 rounded transition-colors"
                            title="Recolher Todos"
                          >
                            <ChevronUp className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                      {!isReadOnlyMode && (
                        <button
                          type="button"
                          onClick={() => {
                            const newSub: any = { id: \`temp-\${Date.now()}\` }
                            const curItems = getSubRecords(editingItem)
                            setEditingSubItem({ subItem: newSub, sIdx: curItems.length, parentId: editingItem?.id || editingItem?.codigo || 'edit', subFields })
                          }}
                          className="p-1 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 rounded-lg hover:bg-indigo-100 transition-colors"
                          title="Adicionar Item"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {!editingItem || getSubRecords(editingItem).length === 0 ? (
                    <div className="border border-dashed border-neutral-200 dark:border-neutral-800 rounded-2xl p-10 text-center bg-neutral-50/20 dark:bg-neutral-900/10">
                      <p className="text-xs italic text-neutral-400 dark:text-neutral-500">
                        Nenhum registro de Itens encontrado.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {getSubRecords(editingItem).map((sub: any, sIdx: number) => {
                        const subKey = \`modal-\${editingItem.id || 'edit'}-\${sIdx}\`
                        const isSubExpanded = !!expandedSubItems[subKey]

                        return (
                          <SubItemAccordion
                            key={sIdx}
                            subItem={sub}
                            sIdx={sIdx}
                            subKey={subKey}
                            subTable={subTable}
                            isSubExpanded={isSubExpanded}
                            subFields={subFields}
                            itemTitleField={subConfig?.itemTitleField}
                            relationalOptions={relationalOptions}
                            toggleSubItem={toggleSubItem}
                            formatDateForInput={formatDateForInput}
                            isReadOnlyMode={isReadOnlyMode}
                            onSubItemChange={(field, val) => handleModalSubItemFieldChange(sIdx, field, val)}
                            onEditSubItem={(sub, sIndex) => setEditingSubItem({ subItem: sub, sIdx: sIndex, parentId: editingItem.id || editingItem.codigo || 'edit', subFields })}
                            onDeleteSubItem={(sub, sIndex) => setDeletingSubItem({ subItem: sub, sIdx: sIndex, parentId: editingItem.id || editingItem.codigo || 'edit' })}
                          />
                        )
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Footer Único da Modal */}
              </fieldset>
              <div className="flex items-center justify-end gap-3 pt-4 border-t border-neutral-100 dark:border-neutral-800">
                <button
                  type="button"
                  onClick={() => {
                    setIsModalOpen(false)
                    setEditingItem(null)
                  }}
                  className="px-5 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-bold text-neutral-600 dark:text-neutral-400 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors"
                >
                  {isReadOnlyMode ? '${dict.nav.close}' : '${dict.form.cancel}'}
                </button>
                {!isReadOnlyMode && (
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="inline-flex items-center gap-2 px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold rounded-xl text-xs tracking-wide transition-colors shadow-lg shadow-indigo-500/20"
                  >
                    <Save className="w-4 h-4" /> {isSubmitting ? '${dict.form.saving}' : '${dict.form.save_changes}'}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Modal de Confirmação de Exclusão do Item Principal fiel à Web Produção (Imagem 3) */}
      {mounted && deletingItem && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="relative w-full max-w-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-[2rem] p-8 shadow-2xl space-y-6 animate-in zoom-in-95 duration-200 text-left">
            <div className="flex items-start justify-between pb-3 border-b border-neutral-100 dark:border-neutral-800">
              <div>
                <h3 className="text-xl font-bold text-neutral-900 dark:text-white">
                  ${dict.delete_modal.title}
                </h3>
                <p className="text-xs text-neutral-400 mt-1">
                  ${dict.delete_modal.warning}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeletingItem(null)}
                className="p-2 rounded-xl text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-4 p-4 bg-red-500/10 border border-red-500/20 rounded-2xl text-red-600 dark:text-red-400">
              <div className="p-2 bg-red-500/20 rounded-xl shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <p className="text-sm font-bold">${dict.delete_modal.are_you_sure}</p>
                <p className="text-xs opacity-80 mt-0.5">
                  ${dict.delete_modal.about_to_delete} "\${String(deletingItem.display_label || deletingItem.id || deletingItem.codigo || deletingItem.nome || deletingItem.descricao || '${dict.delete_modal.this_record}')}".
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDeletingItem(null)}
                className="px-6 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-bold uppercase tracking-widest text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-all"
              >
                ${dict.form.cancel.toUpperCase()}
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-2 px-6 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold rounded-xl text-xs uppercase tracking-widest transition-colors shadow-lg shadow-red-500/20"
              >
                <Trash2 className="w-4 h-4" /> {isSubmitting ? '${dict.delete_modal.deleting}' : '${dict.delete_modal.confirm_delete}'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Modal de Edição de Sub-Item (Imagem 3 topo) */}
      {mounted && editingSubItem && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-4 sm:p-6 animate-in fade-in">
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-[2.5rem] p-8 sm:p-10 max-w-6xl w-full shadow-2xl relative space-y-6 animate-in zoom-in-95">
            <div className="flex items-center justify-between pb-2 border-b border-neutral-100 dark:border-neutral-800">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 flex items-center justify-center">
                  {(editingSubItem.subItem.id && !String(editingSubItem.subItem.id).startsWith('temp-')) ? <Pencil className="w-5 h-5" /> : <Plus className="w-5 h-5" />}
                </div>
                <div>
                  <h3 className="text-lg font-bold text-neutral-900 dark:text-white">
                    {(editingSubItem.subItem.id && !String(editingSubItem.subItem.id).startsWith('temp-')) ? 'Editar Registro' : 'Novo Registro'}
                  </h3>
                  <p className="text-xs text-neutral-400 font-mono">
                    {(editingSubItem.subItem.id && !String(editingSubItem.subItem.id).startsWith('temp-')) ? \`Registro #\${editingSubItem.subItem.id || editingSubItem.subItem.codigo || ''}\` : 'Novo Item'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingSubItem(null)}
                className="p-2 rounded-xl text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubItemFormSubmit} className="space-y-4">
              <div className="grid grid-cols-12 gap-4 max-h-[50vh] overflow-y-auto px-1 py-1">
                {editingSubItem.subFields.map(sf => {
                  const val = editingSubItem.subItem[sf.dbColumn] ?? editingSubItem.subItem[sf.dbColumn.split('.').pop()!]
                  const dt = (sf.dataType || '').toLowerCase()
                  const sfComp = sf.config?.component || sf.config?.form_config?.component || {}
                  const isDate = isDateField(sf)
                  const isDateTime = isDate && isDateTimeField(sf)
                  const isNumber = dt.includes('int') || dt.includes('num') || dt.includes('float') || dt.includes('decimal') || dt.includes('double')
                  const dynamicOptions = getRelationalOptionsForField(sf, subTable || '', relationalOptions || {})
                  const rawFixedOpts = sf.config?.options || sfComp.options || sf.config?.fixed_options || sfComp.fixed_options || sf.config?.enum_values || sfComp.enum_values
                  const parsedFixedOpts = parseOptions(rawFixedOpts)
                  const finalOptions = dynamicOptions.length > 0 ? dynamicOptions : parsedFixedOpts

                  const childRecords = Object.values(editingSubItem.subItem || {}).filter(Array.isArray).flat()
                  const computed = computeFieldValue(sf, editingSubItem.subItem, childRecords, '')
                  const isSelect = isSelectField(sf, finalOptions, computed.isComputed)
                  const isReadOnly = Boolean(sf.config?.readOnly || sf.config?.content?.readonly || sf.config?.readonly || computed.isComputed)
                  const mask = isDate ? '' : getFieldMask(sf, computed.isComputed)

                  const rawCols = sf.config?.modalGridSpan ?? sf.config?.gridSpan ?? sf.config?.columns ?? sf.config?.col_span ?? sf.config?.component?.modalGridSpan ?? sf.config?.component?.gridSpan ?? sf.config?.component?.columns ?? sf.config?.component?.col_span ?? sf.config?.colSpan
                  const numCols = typeof rawCols === 'number' ? rawCols : (typeof rawCols === 'string' && rawCols.match(/\d+/) ? parseInt(rawCols.match(/\d+/)![0], 10) : null)
                  const widthVal = sf.config?.width || sf.config?.component?.width || ''
                  
                  let colSpanClass = 'col-span-12'
                  if (numCols) {
                    if (numCols >= 12) colSpanClass = 'col-span-12'
                    else if (numCols === 9) colSpanClass = 'col-span-12 md:col-span-9'
                    else if (numCols === 8) colSpanClass = 'col-span-12 md:col-span-8'
                    else if (numCols === 7) colSpanClass = 'col-span-12 md:col-span-7'
                    else if (numCols === 6) colSpanClass = 'col-span-12 md:col-span-6'
                    else if (numCols === 5) colSpanClass = 'col-span-12 md:col-span-5'
                    else if (numCols === 4) colSpanClass = 'col-span-12 md:col-span-4'
                    else if (numCols === 3) colSpanClass = 'col-span-12 md:col-span-3'
                    else if (numCols === 2) colSpanClass = 'col-span-12 md:col-span-2'
                    else if (numCols === 1) colSpanClass = 'col-span-12 md:col-span-1'
                  } else if (widthVal === '75%') {
                    colSpanClass = 'col-span-12 md:col-span-9'
                  } else if (widthVal.includes('66')) {
                    colSpanClass = 'col-span-12 md:col-span-8'
                  } else if (widthVal === '50%' || widthVal === 'w-1/2') {
                    colSpanClass = 'col-span-12 md:col-span-6'
                  } else if (widthVal === '33%' || widthVal === '33.33%') {
                    colSpanClass = 'col-span-12 md:col-span-4'
                  } else if (widthVal === '25%' || widthVal === 'w-1/4') {
                    colSpanClass = 'col-span-12 md:col-span-3'
                  } else if (widthVal.includes('16')) {
                    colSpanClass = 'col-span-12 md:col-span-2'
                  }

                  if (isSelect) {
                    const selectedOpt = finalOptions.find((o: any) => {
                      const oV = typeof o === 'object' ? String(o.value ?? o.id) : String(o)
                      const oL = typeof o === 'object' ? String(o.label) : String(o)
                      return oV === String(val) || oL === String(val)
                    })
                    const defVal = selectedOpt ? (typeof selectedOpt === 'object' ? String(selectedOpt.value ?? selectedOpt.id) : String(selectedOpt)) : String(val ?? '')

                    const onSelectChange4 = (e: any) => {
                            let newSub = { ...editingSubItem.subItem, [sf.dbColumn]: e.target.value }
                            const chosenOpt = finalOptions.find((o: any) => String(o.value ?? o.id ?? o) === String(e.target.value))
                            if (chosenOpt?.label) {
                              newSub[sf.dbColumn + '_nome'] = chosenOpt.label
                              newSub[sf.dbColumn + '_label'] = chosenOpt.label
                            }
                            newSub = resolveReverseDependencies(newSub, editingSubItem.subFields, subTable || '', relationalOptions)
                            editingSubItem.subFields.forEach((otherSf: any) => {
                              const tokens = getFieldFormulaTokens(otherSf)
                              if (tokens && Array.isArray(tokens) && tokens.length > 0) {
                                const childRecs = Object.values(newSub || {}).filter(Array.isArray).flat()
                                const evaluated = evaluateFormula(tokens, newSub, '', childRecs)
                                if (evaluated !== null && !isNaN(Number(evaluated))) {
                                  newSub[otherSf.dbColumn] = Number(evaluated)
                                }
                              }
                            })
                            setEditingSubItem(prev => prev ? { ...prev, subItem: newSub } : null)
                          }

                    return (
                      <div key={sf.dbColumn} className={\`space-y-1.5 \${colSpanClass}\`}>
                        <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300">
                          {sf.label}
                        </label>
                        {getAutocompleteConfig(sf) ? (
<AutocompleteInput name={sf.dbColumn} value={defVal} disabled={false} {...(getAutocompleteConfig(sf) as any)} placeholder={getAutocompleteConfig(sf)?.placeholder || \`Digite o valor para \${sf.label}...\`} options={finalOptions} onChange={(v: string) => onSelectChange4({ target: { value: v } } as any)} />
) : (
<select
                          key={\`\${sf.dbColumn}-\${defVal}-\${finalOptions.length}\`}
                          name={sf.dbColumn}
                          value={defVal}
                          onChange={onSelectChange4}
                          className="w-full bg-slate-50 dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-slate-900 dark:text-neutral-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all cursor-pointer"
                        >
                          <option value="">Selecione...</option>
                          {val && !finalOptions.some((o: any) => String(o.value ?? o.id ?? o) === String(val) || String(o.label ?? o) === String(val)) && (
                            <option value={String(val)}>{String(val)}</option>
                          )}
                          {finalOptions.map((opt: any, oIdx: number) => {
                            const optVal = typeof opt === 'object' ? (opt.value ?? opt.id) : opt
                            const optLabel = typeof opt === 'object' ? (opt.label || opt.value) : opt
                            return <option key={oIdx} value={String(optVal)}>{String(optLabel)}</option>
                          })}
                        </select>
)}
                      </div>
                    )
                  }

                  if (computed.isComputed) {
                    return (
                      <div key={sf.dbColumn} className={\`space-y-1.5 \${colSpanClass}\`}>
                        <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300">
                          {sf.label}
                        </label>
                        <input
                          name={sf.dbColumn}
                          type="text"
                          readOnly
                          value={computed.displayVal || '0,00'}
                          className="w-full bg-neutral-100/80 dark:bg-neutral-800/80 font-semibold cursor-not-allowed text-neutral-800 dark:text-neutral-200 border border-slate-200 dark:border-neutral-700 rounded-xl px-4 py-2.5 text-sm outline-none"
                        />
                      </div>
                    )
                  }

                  let initialFormatted = isDate ? (isDateTime ? formatDateTimeForInput(val) : formatDateForInput(val)) : String(val ?? '')
                  if (mask) {
                    initialFormatted = applyFieldMask(val, mask)
                  }

                  return (
                    <div key={sf.dbColumn} className={\`space-y-1.5 \${colSpanClass}\`}>
                      <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300">
                        {sf.label}
                      </label>
                      <input
                        name={sf.dbColumn}
                        data-mask={mask || undefined}
                        data-type={isNumber ? 'number' : undefined}
                        type={isDate ? (isDateTime ? 'datetime-local' : 'date') : (isNumber && !mask) ? 'number' : 'text'}
                  step={isNumber && !dt.includes('int') ? 'any' : undefined}
                        value={initialFormatted || ''}
                        onChange={(e) => {
                          if (mask) {
                            e.target.value = formatMaskRealtime(e.target.value, mask)
                          }
                          let cleanVal: any = e.target.value
                          if (mask === '0.000,00' || mask === 'currency' || mask === 'moeda') {
                            cleanVal = parseAnyNumber(e.target.value)
                          } else if (mask === '0.000' || dt.includes('int')) {
                            cleanVal = parseInt(e.target.value.replace(/\D/g, ''), 10) || 0
                          } else if (isNumber) {
                            cleanVal = parseAnyNumber(e.target.value)
                          }
                          const newSub = { ...editingSubItem.subItem, [sf.dbColumn]: cleanVal }
                          editingSubItem.subFields.forEach((otherSf: any) => {
                            const tokens = getFieldFormulaTokens(otherSf)
                            if (tokens && Array.isArray(tokens) && tokens.length > 0) {
                              const childRecs = Object.values(newSub || {}).filter(Array.isArray).flat()
                              const evaluated = evaluateFormula(tokens, newSub, '', childRecs)
                              if (evaluated !== null && !isNaN(Number(evaluated))) {
                                newSub[otherSf.dbColumn] = Number(evaluated)
                              }
                            }
                          })
                          setEditingSubItem(prev => prev ? { ...prev, subItem: newSub } : null)
                        }}
                        placeholder={sf.config?.placeholder || \`Digite o valor para \${sf.label}...\`}
                        className="w-full bg-slate-50 dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-slate-900 dark:text-neutral-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all"
                      />
                    </div>
                  )
                })}
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-neutral-100 dark:border-neutral-800">
                <button
                  type="button"
                  onClick={() => setEditingSubItem(null)}
                  className="px-5 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-bold text-neutral-600 dark:text-neutral-400 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors"
                >
                  ${dict.form.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-2 px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl text-xs tracking-wide transition-colors shadow-lg shadow-indigo-500/20"
                >
                  <Save className="w-4 h-4" /> {isSubmitting ? '${dict.form.saving}' : '${dict.form.save_changes}'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Modal de Confirmação de Exclusão de Sub-Item (Imagem 3 fundo) */}
      {mounted && deletingSubItem && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="relative w-full max-w-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-[2rem] p-8 shadow-2xl space-y-6 animate-in zoom-in-95 duration-200 text-left">
            <div className="flex items-start justify-between pb-3 border-b border-neutral-100 dark:border-neutral-800">
              <div>
                <h3 className="text-xl font-bold text-neutral-900 dark:text-white">
                  ${dict.delete_modal.title}
                </h3>
                <p className="text-xs text-neutral-400 mt-1">
                  ${dict.delete_modal.warning}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeletingSubItem(null)}
                className="p-2 rounded-xl text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-4 p-4 bg-red-500/10 border border-red-500/20 rounded-2xl text-red-600 dark:text-red-400">
              <div className="p-2 bg-red-500/20 rounded-xl shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <p className="text-sm font-bold">${dict.delete_modal.are_you_sure}</p>
                <p className="text-xs opacity-80 mt-0.5">
                  ${dict.delete_modal.about_to_delete} "\${String(deletingSubItem.subItem.display_label || deletingSubItem.subItem.id || deletingSubItem.subItem.codigo || deletingSubItem.subItem.nome || deletingSubItem.subItem.descricao || '${dict.delete_modal.this_record}')}".
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDeletingSubItem(null)}
                className="px-6 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-bold uppercase tracking-widest text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-all"
              >
                ${dict.form.cancel.toUpperCase()}
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleConfirmDeleteSubItem}
                className="inline-flex items-center gap-2 px-6 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold rounded-xl text-xs uppercase tracking-widest transition-colors shadow-lg shadow-red-500/20"
              >
                <Trash2 className="w-4 h-4" /> {isSubmitting ? '${dict.delete_modal.deleting}' : '${dict.delete_modal.confirm_delete}'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Toast Notification */}
      {mounted && toastMessage && createPortal(
        <div className={\`fixed bottom-6 right-6 z-[10000] flex items-center gap-3 px-5 py-3.5 rounded-2xl shadow-2xl backdrop-blur-md border animate-in slide-in-from-bottom-5 duration-300 \${
          toastType === 'success'
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300 bg-white/95 dark:bg-neutral-900/95'
            : 'bg-red-500/10 border-red-500/30 text-red-800 dark:text-red-300 bg-white/95 dark:bg-neutral-900/95'
        }\`}>
          <div className={\`w-7 h-7 rounded-xl flex items-center justify-center \${
            toastType === 'success' ? 'bg-emerald-500 text-white' : 'bg-red-500 text-white'
          }\`}>
            {toastType === 'success' ? <CheckCircle className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
          </div>
          <span className="text-xs font-bold tracking-wide">{toastMessage}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="p-1 hover:bg-neutral-200/50 dark:hover:bg-neutral-800/50 rounded-lg text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 transition-colors ml-2"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>,
        document.body
      )}
    </div>
  )
}
`)
}
