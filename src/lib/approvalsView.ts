import { localeOf } from '@/lib/billing/localeFormat'

/** Pequenos formatadores da tela "Minhas tarefas" (puros, para testar sem tela). */

/** `data_pedido` -> "Data pedido"; `clienteId` -> "Cliente id". */
export function prettyKey(key: string): string {
  const spaced = String(key || '')
    .replace(/[_\-.]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : ''
}

/** Iniciais para o avatar: "Maria Silva" -> "MS"; "joao@x.com" -> "J". */
export function initials(name: string): string {
  const base = String(name || '').trim().split('@')[0]
  const parts = base.split(/[\s._-]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase()
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase()
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600], ['month', 30 * 24 * 3600], ['week', 7 * 24 * 3600], ['day', 24 * 3600], ['hour', 3600], ['minute', 60],
]

/** "há 2 horas", "ontem", "há 3 dias" (no idioma da tela); menos de um minuto vira "agora". Data inválida: vazio. */
export function relativeTime(iso: string | null | undefined, language: string, now: Date = new Date()): string {
  if (!iso) return ''
  const then = new Date(iso)
  if (Number.isNaN(then.getTime())) return ''
  const diff = Math.round((then.getTime() - now.getTime()) / 1000) // negativo = passado
  const rtf = new Intl.RelativeTimeFormat(localeOf(language), { numeric: 'auto' })
  for (const [unit, secs] of UNITS) {
    if (Math.abs(diff) >= secs) return rtf.format(Math.trunc(diff / secs), unit)
  }
  return rtf.format(0, 'second')
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface FormattedValue { text: string; kind: 'text' | 'date' | 'id' | 'bool' | 'empty' | 'number' }

/** Valor do registro como a pessoa lê: datas no idioma, sim/não, ids em destaque discreto, objetos como texto. */
export function formatRecordValue(v: unknown, language: string, yes = 'Sim', no = 'Não'): FormattedValue {
  if (v === null || v === undefined || v === '') return { text: '', kind: 'empty' }
  if (typeof v === 'boolean') return { text: v ? yes : no, kind: 'bool' }
  if (typeof v === 'number') return { text: new Intl.NumberFormat(localeOf(language)).format(v), kind: 'number' }
  if (typeof v === 'object') return { text: JSON.stringify(v), kind: 'text' }
  const s = String(v)
  if (UUID.test(s)) return { text: s, kind: 'id' }
  if (ISO_DAY.test(s)) {
    const d = new Date(s + 'T00:00:00Z')
    if (!Number.isNaN(d.getTime())) return { text: new Intl.DateTimeFormat(localeOf(language), { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d), kind: 'date' }
  }
  if (ISO_DATETIME.test(s)) {
    const d = new Date(s)
    if (!Number.isNaN(d.getTime())) return { text: d.toLocaleString(localeOf(language)), kind: 'date' }
  }
  return { text: s, kind: 'text' }
}

/** A tarefa passou do prazo? (só faz sentido enquanto pendente) */
export function isOverdue(dueAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!dueAt) return false
  const d = new Date(dueAt)
  return !Number.isNaN(d.getTime()) && d.getTime() < now.getTime()
}

/** Estado da bolinha do botão "Minhas tarefas": cinza (não sabe), verde (nada pendente), vermelha (há pendência). */
export type DotState = 'unknown' | 'none' | 'some'

/** `null` = ainda não verificou ou a consulta falhou. */
export function dotState(count: number | null | undefined): DotState {
  if (count === null || count === undefined || !Number.isFinite(count) || count < 0) return 'unknown'
  return count > 0 ? 'some' : 'none'
}

/** Intervalo mínimo entre duas consultas automáticas (voltar para a aba dispara mais de um evento). */
export const MIN_RECHECK_MS = 5000

/** Pode consultar agora? (evita rajada quando visibilitychange e focus chegam juntos) */
export function shouldCheckNow(lastCheckAt: number, now: number, minMs: number = MIN_RECHECK_MS): boolean {
  return !Number.isFinite(lastCheckAt) || now - lastCheckAt >= minMs
}

/** A página de Minhas tarefas informa a contagem sozinha: o cabeçalho não precisa consultar nela. */
export function pageReportsCount(pathname: string | null | undefined): boolean {
  return /\/approvals\/?$/.test(String(pathname || ''))
}
