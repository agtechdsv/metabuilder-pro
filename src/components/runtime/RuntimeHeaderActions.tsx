'use client'

import { ThemeToggle } from '@/components/layout/ThemeToggle'
import { LanguageSelector } from '@/components/layout/LanguageSelector'
import { EndUserMenu } from '@/components/auth/EndUserMenu'
import { ReleaseNotes } from '@/components/tauri/ReleaseNotes'
import { IdeZoomToggle } from '@/components/tauri/IdeZoomToggle'
import { ContextAutoUpdater } from '@/components/tauri/ContextAutoUpdater'
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { UserCheck } from 'lucide-react'
import { useI18n } from '@/i18n/I18nContext'
import { APPROVALS_COUNT_EVENT, APPROVALS_RECHECK_EVENT, approvalsCall } from '@/lib/approvalsClient'
import { dotState, pageReportsCount, shouldCheckNow } from '@/lib/approvalsView'

interface RuntimeHeaderActionsProps {
  projectId: string
  project?: any
}

export function RuntimeHeaderActions({ projectId, project }: RuntimeHeaderActionsProps) {
  const { t } = useI18n()
  const [user, setUser] = useState<any>(null)
  // null = ainda não verificou (ou a consulta falhou): bolinha cinza
  const [pending, setPending] = useState<number | null>(null)
  const pathname = usePathname()
  const lastCheckAt = useRef(0)
  const inFlight = useRef(false)
  const hasTasksLink = !!user && !!project?.approvalsHref

  // Bolinha do botão "Minhas tarefas": só nos apps com o bloco "Aguardar aprovação" (os demais nem fazem a chamada). SEM relógio:
  // a contagem é pedida ao abrir o app, ao voltar para a aba, ao trocar de tela e quando algo muda (recheck). Na tela Minhas tarefas
  // o número vem da própria lista (evento), sem consulta extra.
  const check = useCallback(async (force = false) => {
    if (!hasTasksLink || inFlight.current) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (!force && !shouldCheckNow(lastCheckAt.current, Date.now())) return
    inFlight.current = true
    lastCheckAt.current = Date.now()
    try {
      const d = await approvalsCall<{ count: number }>(projectId, { op: 'list', view: 'pending', countOnly: true })
      setPending(Number(d?.count) || 0)
    } catch {
      setPending(null) // CLI desligado ou erro: cinza, sem inventar "nada pendente"
    } finally {
      inFlight.current = false
    }
  }, [hasTasksLink, projectId])

  // ao abrir o app e ao trocar de tela (o cabeçalho fica montado enquanto a pessoa navega)
  useEffect(() => {
    if (!hasTasksLink || pageReportsCount(pathname)) return
    void check()
  }, [hasTasksLink, pathname, check])

  // ao voltar para a aba ou a janela
  useEffect(() => {
    if (!hasTasksLink) return
    const onBack = () => { void check() }
    document.addEventListener('visibilitychange', onBack)
    window.addEventListener('focus', onBack)
    return () => { document.removeEventListener('visibilitychange', onBack); window.removeEventListener('focus', onBack) }
  }, [hasTasksLink, check])

  // avisos da tela Minhas tarefas: o número exato (sem consulta) ou "confira de novo"
  useEffect(() => {
    if (!hasTasksLink) return
    const onCount = (e: Event) => {
      const n = Number((e as CustomEvent).detail?.count)
      if (Number.isFinite(n) && n >= 0) { setPending(n); lastCheckAt.current = Date.now() }
    }
    const onRecheck = () => { void check(true) }
    window.addEventListener(APPROVALS_COUNT_EVENT, onCount)
    window.addEventListener(APPROVALS_RECHECK_EVENT, onRecheck)
    return () => { window.removeEventListener(APPROVALS_COUNT_EVENT, onCount); window.removeEventListener(APPROVALS_RECHECK_EVENT, onRecheck) }
  }, [hasTasksLink, check])

  const dot = dotState(pending)
  const dotLabel = dot === 'unknown'
    ? t('approvals.dot_unknown', 'Verificando as aprovações...')
    : dot === 'none'
      ? t('approvals.dot_none', 'Nenhuma aprovação pendente')
      : pending === 1
        ? t('approvals.dot_one', '1 aprovação aguardando você')
        : t('approvals.dot_many', '{n} aprovações aguardando você').replace('{n}', String(pending))

  useEffect(() => {
    const cookieName = `client_session_${projectId}`
    const cookies = document.cookie.split(';')
    const sessionCookie = cookies.find(c => c.trim().startsWith(`${cookieName}=`))
    
    if (sessionCookie) {
      try {
        const value = sessionCookie.split('=')[1]
        const decoded = JSON.parse(decodeURIComponent(value))
        setUser(decoded)
      } catch (e) {
        console.error('Failed to parse client session', e)
      }
    }
  }, [projectId])

  return (
    <div className="flex items-center gap-3 md:gap-4">
      {/* Auto-update banner for project desktop apps (polls Supabase, no signed server needed) */}
      <ContextAutoUpdater
        contextType="project"
        contextId={projectId}
        appName={project?.name}
      />

      <div className="flex items-center gap-2 pr-2 border-r border-neutral-200 dark:border-neutral-800">
        <ReleaseNotes 
          contextType="project"
          contextId={projectId}
          appName={project?.name}
          icon={project?.icon}
        />
        <ThemeToggle />
        <LanguageSelector />
        {/* lupa de zoom: só no app desktop (Tauri); no navegador o próprio Ctrl +/-/roda já faz o zoom */}
        <IdeZoomToggle />
      </div>

      {user && project?.approvalsHref && (
        <Link
          href={project.approvalsHref}
          title={`${t('approvals.title', 'Minhas tarefas')}: ${dotLabel}`}
          aria-label={`${t('approvals.title', 'Minhas tarefas')}: ${dotLabel}`}
          className="flex items-center gap-1.5 px-3 h-9 rounded-xl text-xs font-bold text-violet-600 dark:text-violet-400 bg-violet-500/10 hover:bg-violet-500/20 transition-colors"
        >
          <UserCheck className="w-4 h-4" />
          <span className="hidden md:inline">{t('approvals.title', 'Minhas tarefas')}</span>
          {/* bolinha: cinza (não sabe), verde (nada pendente), vermelha (há pendência); a cor não é a única pista: veja o título e o aria-label */}
          <span aria-hidden className="relative flex w-2.5 h-2.5" data-dot={dot}>
            {dot === 'some' && <span className="absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-60 animate-ping" />}
            <span className={`relative inline-flex rounded-full w-2.5 h-2.5 ${dot === 'some' ? 'bg-red-500' : dot === 'none' ? 'bg-emerald-500' : 'bg-neutral-400 dark:bg-neutral-500'}`} />
          </span>
        </Link>
      )}

      {user && (
        <EndUserMenu user={user} projectId={projectId} />
      )}
    </div>
  )
}
