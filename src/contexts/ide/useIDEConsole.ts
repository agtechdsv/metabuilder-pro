import { useState, useRef, useEffect } from 'react'

export interface ConsoleLog {
  ts: string
  text: string
  type: 'info' | 'error' | 'warn' | 'stdout'
  isDb?: boolean
}

export function stripAnsiCodes(str: string): string {
  if (!str) return ''
  return str
    // Standard ANSI escape sequences (with ESC byte \x1b or \u001b)
    .replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '')
    // Orphaned ANSI SGR color sequences where ESC was stripped (e.g. [34m, [0m, [35m, [36m, [1m, [90m)
    .replace(/\[\d{1,3}(?:;\d{1,3})*m/g, '')
}

export function isDatabaseLog(text: string): boolean {
  if (!text) return false
  const t = stripAnsiCodes(text).trim()

  // Spring Boot / Hibernate / HikariCP / JDBC logs
  if (
    t.includes('Hibernate:') ||
    t.includes('[Hibernate]') ||
    t.includes('org.hibernate.SQL') ||
    t.includes('org.hibernate.orm.jdbc.bind') ||
    t.includes('org.hibernate.type.descriptor') ||
    t.includes('org.hibernate.engine') ||
    t.includes('com.zaxxer.hikari') ||
    t.includes('HikariPool') ||
    t.includes('HikariDataSource') ||
    t.includes('HikariConfig') ||
    t.includes('binding parameter')
  ) {
    return true
  }

  // Node.js database clients (pg, oracledb, actions)
  if (
    t.includes('Executed query') ||
    t.includes('[DB SQL]') ||
    t.includes('[DB]') ||
    t.includes('[SQL]') ||
    t.includes('Database query error')
  ) {
    return true
  }

  // Raw SQL statement fragments
  if (
    /^\s*(select|insert\s+into|update|delete\s+from|alter\s+table|create\s+table|drop\s+table)\b/i.test(t) ||
    /^\s*(from|where|order\s+by|group\s+by|left\s+join|inner\s+join|right\s+join|values)\b/i.test(t)
  ) {
    return true
  }

  return false
}

const NO_LOGS: ConsoleLog[] = []
/** linhas guardadas por sessão (cada servidor de teste tem o seu console; passar de tantas descarta as mais antigas) */
const MAX_LOGS_PER_SESSION = 5000

/**
 * Console da IDE: um por sessão (aba de projeto + pasta). `activeKey` é a sessão da tela; quem escreve pode dizer a sessão dona do texto
 * (o log de um servidor que roda em outra aba não aparece nesta).
 */
export function useIDEConsole(activeKey: string = '') {
  const [logsByKey, setLogsByKey] = useState<Record<string, ConsoleLog[]>>({})
  const activeKeyRef = useRef(activeKey)
  activeKeyRef.current = activeKey
  const consoleLogs = logsByKey[activeKey] ?? NO_LOGS
  const [showConsole, setShowConsole] = useState(true)
  const [isDetailedConsole, setIsDetailedConsoleState] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('ide_console_detailed') === 'true'
    }
    return false
  })
  const consoleEndRef = useRef<HTMLDivElement>(null)

  const setIsDetailedConsole = (val: boolean | ((prev: boolean) => boolean)) => {
    setIsDetailedConsoleState(prev => {
      const nextVal = typeof val === 'function' ? val(prev) : val
      if (typeof window !== 'undefined') {
        localStorage.setItem('ide_console_detailed', String(nextVal))
      }
      return nextVal
    })
  }

  const addConsoleLog = (text: string, type: 'info' | 'error' | 'warn' | 'stdout' = 'stdout', key?: string) => {
    const clean = stripAnsiCodes(text)
    const isDb = isDatabaseLog(clean)
    const k = key ?? activeKeyRef.current
    setLogsByKey(prev => {
      const list = [...(prev[k] ?? NO_LOGS), {
        ts: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        text: clean,
        type,
        isDb
      }]
      return { ...prev, [k]: list.length > MAX_LOGS_PER_SESSION ? list.slice(-MAX_LOGS_PER_SESSION) : list }
    })
  }

  /** Limpa o console da sessão ativa (botão da lixeira). */
  const clearConsole = () => {
    const k = activeKeyRef.current
    setLogsByKey(prev => (k in prev ? { ...prev, [k]: NO_LOGS } : prev))
  }
  /** Descarta o console de uma sessão que acabou (aba fechada). */
  const dropConsole = (key: string) => setLogsByKey(prev => {
    if (!(key in prev)) return prev
    const { [key]: _gone, ...rest } = prev
    return rest
  })
  /** Descarta todos (IDE fechada). */
  const clearAllConsoles = () => setLogsByKey(prev => (Object.keys(prev).length === 0 ? prev : {}))

  // Auto-scroll console to bottom on new logs
  useEffect(() => {
    consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [consoleLogs])

  return {
    consoleLogs,
    showConsole,
    setShowConsole,
    consoleEndRef,
    addConsoleLog,
    clearConsole,
    dropConsole,
    clearAllConsoles,
    isDetailedConsole,
    setIsDetailedConsole
  }
}

