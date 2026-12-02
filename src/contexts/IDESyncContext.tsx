'use client'

import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isTauri } from '@/utils/tauriUtils'
import { LocalSyncManager } from '@/utils/localSyncManager'
import { GitConfigManager } from '@/utils/gitConfigManager'
import { useToast } from '@/components/ui/Toast'
import { useI18n } from '@/i18n'
import { useIDEConsole } from './ide/useIDEConsole'
import { useIDETabs } from './ide/useIDETabs'
import { useIDEFileSystem, FileNode, UndoAction } from './ide/useIDEFileSystem'
import { useIDEFileOperations } from './ide/useIDEFileOperations'
import { useIDEGit } from './ide/useIDEGit'
import { useIDEServer } from './ide/useIDEServer'
import { handleMonacoBeforeMount, updateJavaClasses, updateJavaClassSource } from '@/components/ide/ideUtils'
import { registerEntityPath, updateEntityCache, parseEntitySource } from '@/components/ide/entityParser'
import * as tauriFs from '@tauri-apps/plugin-fs'
import { BaseDirectory } from '@tauri-apps/api/path'
import { IDEModal } from '@/components/ide/IDEModal'
import { folderKeyOf } from '@/utils/folderKey'
import { claimFolder, currentDevIdentity, resolveFolderKey } from '@/utils/projectIdentity'
import { askChoice, askDialog } from '@/utils/askDialog'
import { planSwitch } from '@/lib/ideTargets'
import { nextAfterClose, reorderKeys } from '@/lib/ideTabSets'
import { anyRunning, opsOf } from '@/lib/ideOps'
import { BACKUP_DEBOUNCE_MS, backupToSession } from '@/lib/sessionBackup'
import { clearSessionBackup, readSessionBackup, writeSessionBackup } from '@/utils/sessionBackupIO'
import { applyConflictChoice, captureSession, dirtyCount, mergeSessionWithDisk, planSessionSave, sessionChars, sessionKey, SESSION_SOFT_LIMIT_CHARS, type IdeSession } from '@/lib/ideSession'
import { ensureFolder, setPickedFolder, writeProjectMarker } from '@/utils/projectFolders'

export interface IDETarget {
  type: 'project' | 'workspace'
  id: string
  name: string
  slug: string
  /** pasta do projeto na IDE Local quando não é o slug (pasta própria do dev; veja utils/projectIdentity) */
  folderKey?: string
}

export type { FileNode, UndoAction }

interface IDESyncContextData {
  /** Abre a IDE Local em janela própria (desktop); se não der, abre dentro da página atual */
  openIDE: (target: IDETarget) => void
  /** Abre a IDE dentro da página atual (usado pela própria janela da IDE: detached=true) */
  openIDEHere: (target: IDETarget, opts?: { detached?: boolean }) => void
}

const IDESyncContext = createContext<IDESyncContextData>({
  openIDE: () => {},
  openIDEHere: () => {}
})

export function useIDE() {
  return useContext(IDESyncContext)
}

export function IDESyncProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const { toast } = useToast()

  const [isOpen, setIsOpen] = useState(false)
  const [isMinimized, setIsMinimizedState] = useState(false)
  // true quando esta página É a janela própria da IDE (minimizar/fechar agem na janela do sistema)
  const [isDetached, setIsDetached] = useState(false)
  const [target, setTarget] = useState<IDETarget | null>(null)
  const [syncManager, setSyncManager] = useState<LocalSyncManager | null>(null)
  /** pasta cujo Sync local já terminou de iniciar (a Entrega/Sincronizar que espera a troca de pasta só segue quando isto bate com a pasta aberta) */
  const [syncReadyFolder, setSyncReadyFolder] = useState('')
  // Projetos abertos nesta janela (faixa de abas de projeto) e a sessão guardada de cada um que está em segundo plano
  const [openTargets, setOpenTargets] = useState<IDETarget[]>([])
  const sessionsRef = useRef<Map<string, IdeSession>>(new Map())
  /** quantos arquivos alterados e não salvos cada projeto em segundo plano guarda (para a faixa mostrar o ponto) */
  const [backgroundDirty, setBackgroundDirty] = useState<Record<string, number>>({})
  /** projetos em segundo plano que tinham merge pendente ao sair (selo na aba; o merge em si fica na branch da pasta) */
  const [backgroundMerge, setBackgroundMerge] = useState<Record<string, boolean>>({})
  /** sessão a restaurar quando o projeto novo terminar de carregar */
  const pendingRestore = useRef<string | null>(null)
  /** pastas cuja cópia de segurança (.git/mb-session.json) já foi oferecida nesta abertura da IDE */
  const recoveredFolders = useRef<Set<string>>(new Set())
  /** pasta cuja recuperação terminou: só a partir daí a cópia de segurança é gravada (antes, a tela vazia apagaria a cópia que ainda vai ser oferecida) */
  const [backupReadyFolder, setBackupReadyFolder] = useState('')

  // Injected specialized hooks
  const consoleState = useIDEConsole(target ? sessionKey(target) : '')
  const fsState = useIDEFileSystem({ targetSlug: folderKeyOf(target) || undefined })
  const monacoRef = useRef<any>(null)
  const tabsState = useIDETabs({ targetSlug: folderKeyOf(target) || undefined, monacoRef })

  const gitState = useIDEGit({
    target,
    syncManager,
    loadFileTree: fsState.loadFileTree,
    resetTabs: tabsState.resetTabs,
    fileContents: tabsState.fileContents,
    setDiffActiveFile: tabsState.setDiffActiveFile,
    setDiffOriginalContent: tabsState.setDiffOriginalContent,
    setDiffLocalContent: tabsState.setDiffLocalContent,
    // sincronização que terminou num projeto que não está na tela: o selo "merge pendente" da aba dele acompanha o resultado
    onBackgroundResult: (key, result) => setBackgroundMerge(m => ({ ...m, [key]: result.mergePending })),
  })

  const fileOps = useIDEFileOperations({
    targetSlug: folderKeyOf(target) || undefined,
    fileTree: fsState.fileTree,
    loadFileTree: fsState.loadFileTree,
    setOpenFiles: tabsState.setOpenFiles,
    fileContents: tabsState.fileContents,
    setFileContents: tabsState.setFileContents,
    setOriginalFileContents: tabsState.setOriginalFileContents,
    setActiveFile: tabsState.setActiveFile,
    selectedPaths: fsState.selectedPaths,
    setSelectedPaths: fsState.setSelectedPaths,
    setExpandedFolders: fsState.setExpandedFolders,
    clipboard: fsState.clipboard,
    setClipboard: fsState.setClipboard,
    setUndoStack: fsState.setUndoStack,
    setFileActionLoading: fsState.setFileActionLoading,
    setFileActionModal: fsState.setFileActionModal,
    setDeleteConfirm: fsState.setDeleteConfirm,
    moveToTrash: fsState.moveToTrash
  })

  const isJavaSpringProject = fsState.fileTree.some(f => 
    f.name === 'pom.xml' || 
    (f.name === 'backend' && f.children?.some(c => c.name === 'pom.xml' || c.name === 'mvnw'))
  )

  const serverState = useIDEServer({
    target,
    addConsoleLog: consoleState.addConsoleLog,
    setShowConsole: consoleState.setShowConsole,
    isSyncing: gitState.isSyncing,
    isJavaSpringProject
  })

  // IDE UI State
  const [mounted, setMounted] = useState(false)
  const [consoleHeight, setConsoleHeight] = useState(200)
  const [showNativeExport, setShowNativeExport] = useState(false)
  const [showSidebar, setShowSidebar] = useState(true)
  const [ideLoadingState] = useState<{ isLoading: boolean; message: string }>({ isLoading: false, message: '' })

  const isResizingExplorer = useRef(false)
  const isResizingConsole = useRef(false)
  const tabsContainerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setMounted(true)
  }, [])

  // Extração inteligente de classes Java para auto-import e autocomplete no Monaco Editor
  useEffect(() => {
    const javaClassItems: { name: string; packageName?: string; fullPath?: string }[] = []
    
    const extractJavaClasses = (nodes: FileNode[]) => {
      for (const node of nodes) {
        if (node.name === '.trash') continue
        if (!node.isDirectory && node.name.endsWith('.java')) {
          const className = node.name.replace('.java', '')
          
          let pkg = ''
          const normalizedPath = node.path.replace(/\\/g, '/')
          const javaIdx = normalizedPath.lastIndexOf('/java/')
          if (javaIdx !== -1) {
            const rel = normalizedPath.substring(javaIdx + 6)
            const parts = rel.split('/')
            parts.pop() // remove o nome do arquivo .java
            pkg = parts.join('.')
          } else {
            const parts = normalizedPath.split('/')
            parts.pop()
            const parentFolder = parts[parts.length - 1]
            if (parentFolder && parentFolder !== 'src') {
              pkg = parentFolder
            }
          }
          
          javaClassItems.push({ name: className, packageName: pkg, fullPath: node.path })

          // Registra entidades
          if (normalizedPath.includes('/entities/') || pkg.endsWith('entities')) {
            registerEntityPath(className, node.path)
          }
        } else if (node.isDirectory && node.children) {
          extractJavaClasses(node.children)
        }
      }
    }
    
    if (fsState.fileTree && fsState.fileTree.length > 0) {
      extractJavaClasses(fsState.fileTree)
      // Remove duplicatas pelo nome da classe
      const uniqueItems = Array.from(
        new Map(javaClassItems.map(item => [item.name, item])).values()
      )
      updateJavaClasses(uniqueItems)

      // Carga em background das classes e entidades Java para preencher o cache do Monaco
      if (isTauri() && uniqueItems.length > 0) {
        setTimeout(async () => {
          for (const item of uniqueItems) {
            if (!item.fullPath) continue
            try {
              const src = await tauriFs.readTextFile(item.fullPath, { baseDir: BaseDirectory.Home })
              if (src) {
                updateJavaClassSource(item.name, src)
                const norm = item.fullPath.replace(/\\/g, '/')
                if (norm.includes('/entities/') || (item.packageName && item.packageName.endsWith('entities'))) {
                  updateEntityCache(item.name, parseEntitySource(src, item.name, item.fullPath))
                }
              }
            } catch {
              // Silencioso se der erro na leitura em background
            }
          }
        }, 100)
      }
    }
  }, [fsState.fileTree])

  // Global keyboard shortcuts (ESC, Enter, Ctrl+Z, Delete)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        fsState.setCtxMenu(null)
        fsState.setDeleteConfirm(null)
        fsState.setFileActionModal(null)
        gitState.setShowDiscardConfirm(false)
        tabsState.setUnsavedFilesPrompt(null)
        tabsState.setTabContextMenu(null)
      } else if (e.key === 'Enter') {
        if (fsState.deleteConfirm) {
          e.preventDefault()
          if (fsState.deleteConfirm.mode === 'trash' && fsState.deleteConfirm.nodes) {
            fileOps.handleDeleteNode(fsState.deleteConfirm.nodes)
          }
          if (fsState.deleteConfirm.mode === 'permanent' && fsState.deleteConfirm.nodes) {
            fsState.handlePermanentDelete(fsState.deleteConfirm.nodes)
          }
          if (fsState.deleteConfirm.mode === 'empty') {
            fsState.handleEmptyTrash()
          }
          fsState.setDeleteConfirm(null)
        } else if (gitState.showDiscardConfirm) {
          e.preventDefault()
          gitState.handleAbortSync()
          gitState.setShowDiscardConfirm(false)
        }
      } else if (e.key === 'z' && (e.ctrlKey || e.metaKey)) {
        if (fsState.undoStack.length > 0 && !fsState.fileActionLoading) {
          e.preventDefault()
          fsState.handleUndo()
        }
      } else if (e.key === 'Delete') {
        if (
          !fsState.fileActionModal &&
          !fsState.deleteConfirm &&
          !gitState.showDiscardConfirm &&
          fsState.selectedPaths.size > 0 &&
          !fsState.fileActionLoading
        ) {
          const nodes = fsState.getNodesFromPaths(Array.from(fsState.selectedPaths))
          fsState.setDeleteConfirm({
            mode: fsState.explorerActiveTab === 'trash' ? 'permanent' : 'trash',
            nodes
          })
        }
      }
    }

    const handleMouseMove = (e: MouseEvent) => {
      if (isResizingExplorer.current) {
        let newWidth = e.clientX - 64
        if (newWidth < 150) newWidth = 150
        if (newWidth > 600) newWidth = 600
        fsState.setExplorerWidth(newWidth)
      } else if (isResizingConsole.current) {
        let newHeight = window.innerHeight - e.clientY
        if (newHeight < 100) newHeight = 100
        if (newHeight > 600) newHeight = 600
        setConsoleHeight(newHeight)
      }
    }

    const handleMouseUp = () => {
      isResizingExplorer.current = false
      isResizingConsole.current = false
      document.body.style.cursor = 'default'
      document.body.style.userSelect = 'auto'
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [
    fsState.undoStack,
    fsState.fileActionLoading,
    fsState.selectedPaths,
    fsState.deleteConfirm,
    fsState.fileActionModal,
    fsState.explorerActiveTab,
    gitState.showDiscardConfirm
  ])

  // Local Sync initialization
  useEffect(() => {
    if (isOpen && target && isTauri()) {
      const folder = folderKeyOf(target)
      const manager = new LocalSyncManager(target.id, folder)
      setSyncReadyFolder('')
      setSyncManager(manager)
      // os commits do dev levam o nome e o e-mail do login; a pasta registra de quem é (sem tomar a de outro login)
      const dev = currentDevIdentity()
      dev.then(d => { if (d) manager.setAuthor(d.name, d.email) })
      manager.initLocalProject().then(async () => {
       try {
        const d = await dev
        await writeProjectMarker(folder, target.id, target.slug)
        if (d) await claimFolder(folder, d)
        const { branches, currentBranch } = await manager.getBranches()
        gitState.setBranches(branches)
        gitState.setSelectedBranch(currentBranch)
        const configManager = new GitConfigManager(folder)
        const config = await configManager.getConfig()
        const sandboxBranch = config.branchSandbox || 'sync-sandbox'

        // com sincronização/push/pull deste projeto ainda em andamento a branch pode estar no meio do caminho (sandbox transitório): quem manda é o fim da operação
        if (!gitState.isBusyKey(sessionKey(target))) gitState.setSandboxMode(currentBranch === sandboxBranch)
        await fsState.loadFileTree()
       } finally {
        setSyncReadyFolder(folder)
       }
      })
    }
  }, [isOpen, target])

  // IDE fechada: encerra os servidores de teste que esta janela iniciou (cada servidor é de uma aba; nunca mexe nos de outra janela)
  useEffect(() => {
    if (!isOpen) void serverState.stopAllServers()
  }, [isOpen])

  // Limpa os consoles quando a IDE fecha ou na descarga/fechamento da janela
  useEffect(() => {
    if (!isOpen) {
      consoleState.clearAllConsoles()
    }
  }, [isOpen])

  useEffect(() => {
    const handleBeforeUnload = () => {
      consoleState.clearAllConsoles()
      void serverState.stopAllServers()
    }
    window.addEventListener('beforeunload', handleBeforeUnload)

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [serverState.devProcess, serverState.springProcess])

  // Primeira abertura da IDE nesta execução do app: servidores de teste que ficaram vivos de uma execução anterior (queda ou fechamento forçado)
  const orphansChecked = useRef(false)
  useEffect(() => {
    if (!isOpen || orphansChecked.current || !isTauri()) return
    orphansChecked.current = true
    void (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        const orphans = await invoke<Array<{ pid: number; folder: string }>>('dev_server_orphans')
        if (!orphans || orphans.length === 0) return
        const folders = Array.from(new Set(orphans.map(o => o.folder)))
        const ok = await askDialog(
          t('ide_orphans.body', 'Há servidores de teste de uma sessão anterior ainda rodando nestas pastas:\n\n{folders}\n\nEncerrar agora?').replace('{folders}', folders.map(f => `• ${f}`).join('\n')),
          { title: t('ide_orphans.title', 'Servidores de teste esquecidos'), kind: 'warning', okLabel: t('ide_orphans.kill', 'Encerrar'), cancelLabel: t('ide_orphans.keep', 'Deixar rodando') },
        )
        if (ok) await invoke('dev_server_kill_orphans', { pids: orphans.map(o => o.pid) })
      } catch (e) { console.warn('Varredura de servidores de teste:', e) }
    })()
  }, [isOpen])

  const setIsMinimized = (value: boolean) => {
    if (isDetached && value) {
      // Janela própria: minimiza a janela do sistema (a barra flutuante só faz sentido dentro da página)
      import('@tauri-apps/api/webviewWindow')
        .then(({ getCurrentWebviewWindow }) => getCurrentWebviewWindow().minimize())
        .catch(() => {})
      return
    }
    setIsMinimizedState(value)
  }

  const openIDEHere = async (rawTarget: IDETarget, opts?: { detached?: boolean }) => {
    if (!isTauri()) {
      toast('A IDE Local está disponível apenas no Desktop App', 'error')
      return
    }
    // a pasta do projeto é a do slug, ou a própria do dev quando a padrão já é de outro login do MetaBuilder neste computador
    // Se algo der errado ao descobrir a pasta, a IDE abre do mesmo jeito (na pasta do slug): nunca fica em branco
    let newTarget: IDETarget = rawTarget
    if (rawTarget.type === 'project' && !rawTarget.folderKey) {
      try {
        const folderKey = await resolveFolderKey(rawTarget, await currentDevIdentity(), {
          title: t('ide_folder.title', 'Pasta do projeto em uso'),
          message: email => t('ide_folder.message', 'A pasta deste projeto neste computador foi criada pelo login {email}. Para trabalhar sem misturar com o código dele, use a sua própria pasta. Ela é só sua, com histórico e alterações próprios.').replace('{email}', email),
          own: t('ide_folder.own', 'Usar a minha pasta'),
          shared: t('ide_folder.shared', 'Usar a mesma pasta'),
        })
        newTarget = { ...rawTarget, folderKey }
      } catch (e) { console.warn('Pasta do projeto: usando a padrão', e) }
    }
    // Trocando de projeto com a IDE já aberta: guarda a sessão de quem sai (abas e texto não salvo) e começa limpo
    const newKey = sessionKey(newTarget)
    if (target && sessionKey(target) !== newKey) {
      const leaving = sessionKey(target)
      const session = captureSession({
        openFiles: tabsState.openFiles,
        activeFile: tabsState.activeFile,
        expanded: Array.from(fsState.expandedFolders),
        fileContents: tabsState.fileContents,
        originalFileContents: tabsState.originalFileContents,
        mergePending: gitState.sandboxMode,
      })
      sessionsRef.current.set(leaving, session)
      setBackgroundDirty(d => ({ ...d, [leaving]: dirtyCount(session) }))
      setBackgroundMerge(m => ({ ...m, [leaving]: !!session.mergePending }))
      // a pausa de digitação foi cortada pela troca: grava a cópia de segurança do que está saindo agora
      void writeSessionBackup(folderKeyOf(target), session.dirty)
      const total = Array.from(sessionsRef.current.values()).reduce((n, s) => n + sessionChars(s), 0)
      if (total > SESSION_SOFT_LIMIT_CHARS) toast(t('ide_session.too_big', 'Há muito texto não salvo guardado nos projetos em segundo plano. Salve ou descarte o que não precisa mais para a IDE não ficar pesada.'), 'warning')
    }
    // o projeto que entra faz parte da faixa de abas; se tem sessão guardada, restaura quando terminar de carregar
    setOpenTargets(list => (list.some(x => sessionKey(x) === newKey) ? list.map(x => (sessionKey(x) === newKey ? newTarget : x)) : [...list, newTarget]))
    pendingRestore.current = sessionsRef.current.has(newKey) ? newKey : null
    if (target && folderKeyOf(target) !== folderKeyOf(newTarget)) {
      fsState.resetFileSystem()
      tabsState.resetTabs()
      gitState.resetGit()
    }
    setIsDetached(!!opts?.detached)
    setTarget(newTarget)
    setIsOpen(true)
    setIsMinimizedState(false)
  }

  /** Troca para outra pasta do mesmo projeto (uma por pilha, uma cópia de teste...): guarda a escolha deste login e reabre a IDE nela. */
  const switchFolder = async (name: string) => {
    if (!target) return
    const dev = await currentDevIdentity()
    await ensureFolder(name)
    setPickedFolder(dev?.id ?? 'anon', target.id, name)
    await openIDEHere({ ...target, folderKey: name }, { detached: isDetached })
  }

  const openIDE = async (newTarget: IDETarget) => {
    if (!isTauri()) {
      toast('A IDE Local está disponível apenas no Desktop App', 'error')
      return
    }
    const { openIDELocalWindow } = await import('@/utils/ideLocalWindow')
    const opened = await openIDELocalWindow(newTarget)
    if (!opened) openIDEHere(newTarget)
  }

  const closeIDE = () => {
    const detached = isDetached
    setIsOpen(false)
    setIsMinimizedState(false)
    setTarget(null)
    fsState.resetFileSystem()
    tabsState.resetTabs()
    gitState.resetGit()
    void serverState.stopAllServers()
    consoleState.clearAllConsoles()
    if (detached) {
      import('@tauri-apps/api/webviewWindow')
        .then(({ getCurrentWebviewWindow }) => getCurrentWebviewWindow().close())
        .catch(() => {})
    }
  }

  const handleResetProjectToCleanState = async () => {
    if (!syncManager || !target) return
    try {
      await serverState.stopServerOf(sessionKey(target), true)
      if (serverState.springProcess) {
        try {
          await serverState.springProcess.kill()
        } catch (e) {}
        serverState.setSpringProcess(null)
      }

      // Parada direta via invoke para garantir que o Spring (8080) não fique preso
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        await invoke('stopcli')
        await invoke('stop_spring_boot')
      } catch (_) {}

      tabsState.resetTabs()
      consoleState.clearConsole()
      gitState.setSandboxMode(false)

      await syncManager.resetProjectToCleanState()

      const { branches, currentBranch } = await syncManager.getBranches()
      gitState.setBranches(branches)
      gitState.setSelectedBranch(currentBranch)
      await fsState.loadFileTree()

      toast(t('ide_git_settings.reset_success', 'Projeto local reiniciado do zero com sucesso!'), 'success')
      gitState.setShowGitSettings(false)
    } catch (err: any) {
      toast(`${t('ide_git_settings.reset_error', 'Erro ao reiniciar projeto:')} ${err.message}`, 'error')
    }
  }

  /**
   * Combo do cabeçalho: troca de projeto/workspace sem fechar a IDE. Merge pendente ou operação em andamento BLOQUEIA (com aviso); arquivos não
   * salvos e/ou servidor rodando pedem confirmação (o servidor do projeto de antes é parado); o resto troca direto.
   */
  const requestSwitchTarget = async (next: IDETarget): Promise<boolean> => {
    if (!target) { await openIDEHere(next, { detached: isDetached }); return true }
    const plan = planSwitch({
      // o combo não sabe a pasta (resolve ao abrir); a faixa de abas manda a pasta e distingue duas pastas do mesmo projeto
      sameTarget: next.type === target.type && next.id === target.id && (!next.folderKey || folderKeyOf(next) === folderKeyOf(target)),
      // sincronizar, push e pull NÃO bloqueiam (continuam em segundo plano); commit, confirmação de merge e descarte usam janelas e estado da tela
      busy: gitState.isCommitting || gitState.isConfirming || gitState.isDiscarding,
      serverRunning: !!serverState.springProcess,
    })
    if (plan.kind === 'noop') return false
    if (plan.kind === 'block') {
      await askDialog(
        t('ide_switch.block_busy', 'Há um commit, uma confirmação de merge ou um descarte em andamento em {name}. Espere terminar para trocar de projeto.').replace('{name}', target.name),
        { title: t('ide_switch.block_title', 'Não é possível trocar agora'), kind: 'warning', okLabel: t('ide_switch.block_ok', 'Entendi'), hideCancel: true },
      )
      return false
    }
    if (plan.kind === 'confirm') {
      const lines: string[] = []
      if (plan.warnings.includes('server')) lines.push(`• ${t('ide_switch.warn_server', 'O servidor de {name} será parado.').replace('{name}', target.name)}`)
      const ok = await askDialog(
        `${t('ide_switch.confirm_body', 'Trocar para {next}?').replace('{next}', next.name)}\n\n${lines.join('\n')}`,
        { title: t('ide_switch.confirm_title', 'Trocar de projeto'), kind: 'warning', okLabel: t('ide_switch.confirm_ok', 'Trocar'), cancelLabel: t('ide_switch.confirm_cancel', 'Cancelar') },
      )
      if (!ok) return false
    }
    // o Next.js de cada aba continua rodando em segundo plano (porta própria); só o Spring Boot, que é um só, para
    if (serverState.springProcess) {
      try { await serverState.springProcess.kill() } catch { /* já parado */ }
      serverState.setSpringProcess(null)
    }
    await openIDEHere(next, { detached: isDetached })
    return true
  }

  /** Texto não salvo de cada projeto aberto (o ativo vem das abas; os de segundo plano, da sessão guardada). */
  const dirtyOf = (key: string): number => {
    if (target && sessionKey(target) === key) return tabsState.openFiles.filter(p => tabsState.isDirty(p)).length
    return backgroundDirty[key] || 0
  }

  /** Aplica uma sessão (a guardada em segundo plano ou a cópia de segurança do disco): abas, pastas e texto não salvo; o que mudou no disco nesse meio tempo é perguntado. */
  const applySession = async (session: IdeSession) => {
    const disk: Record<string, string | null> = {}
    for (const p of session.openFiles) {
      try { disk[p] = await tauriFs.readTextFile(p, { baseDir: BaseDirectory.Home }) } catch { disk[p] = null }
    }
    let merged = mergeSessionWithDisk(session, disk)
    if (merged.conflicts.length > 0) {
      const names = merged.conflicts.map(p => `• ${p.split(/[/\\]/).pop()}`).join('\n')
      const keepMine = await askDialog(
        `${t('ide_session.conflict_body', 'Estes arquivos têm alterações suas, mas mudaram no disco enquanto o projeto estava em segundo plano (por exemplo, por uma sincronização):')}\n\n${names}\n\n${t('ide_session.conflict_hint', 'Manter as suas alterações? Ao salvar, elas substituem o que está no disco.')}`,
        { title: t('ide_session.conflict_title', 'Arquivos mudaram no disco'), kind: 'warning', okLabel: t('ide_session.conflict_keep', 'Manter as minhas'), cancelLabel: t('ide_session.conflict_disk', 'Usar a versão do disco') },
      )
      merged = applyConflictChoice(merged, session, keepMine)
    }
    tabsState.setFileContents(merged.contents)
    tabsState.setOriginalFileContents(merged.originals)
    tabsState.setOpenFiles(merged.openFiles)
    tabsState.setActiveFile(merged.activeFile)
    fsState.setExpandedFolders(new Set(session.expanded))
  }

  /** Restaura a sessão guardada do projeto que acabou de carregar. */
  const restoreSession = async (key: string) => {
    const session = sessionsRef.current.get(key)
    if (!session) return
    await applySession(session)
    sessionsRef.current.delete(key)
    setBackgroundDirty(d => { const { [key]: _gone, ...rest } = d; return rest })
    setBackgroundMerge(m => { const { [key]: _gone, ...rest } = m; return rest })
  }

  /** Cópia de segurança de uma sessão anterior que não terminou bem (X do Windows, queda): oferece recuperar o texto não salvo. */
  const recoverBackup = async (tgt: IDETarget) => {
    const folder = folderKeyOf(tgt)
    const backup = await readSessionBackup(folder)
    if (!backup) return
    const n = Object.keys(backup.files).length
    const when = backup.savedAt ? new Date(backup.savedAt).toLocaleString() : ''
    const ok = await askDialog(
      t('ide_session.recover_body', 'Há alterações não salvas da última sessão de {name} ({n} arquivo(s), gravadas em {when}). Recuperar?').replace('{name}', tgt.name).replace('{n}', String(n)).replace('{when}', when),
      { title: t('ide_session.recover_title', 'Recuperar alterações não salvas'), kind: 'info', okLabel: t('ide_session.recover_ok', 'Recuperar'), cancelLabel: t('ide_session.recover_discard', 'Descartar') },
    )
    if (!ok) { await clearSessionBackup(folder); return }
    await applySession(backupToSession(backup))
  }

  // Quando o projeto termina de carregar (árvore pronta): restaura a sessão guardada, ou oferece a cópia de segurança de uma sessão que não terminou bem.
  // Só depois disso a cópia de segurança passa a ser gravada (antes, a tela ainda vazia apagaria a cópia que está para ser oferecida).
  useEffect(() => {
    if (!target || syncReadyFolder !== folderKeyOf(target)) return
    const folder = folderKeyOf(target)
    const key = sessionKey(target)
    if (pendingRestore.current === key) {
      pendingRestore.current = null
      recoveredFolders.current.add(folder)
      void restoreSession(key).finally(() => setBackupReadyFolder(folder))
      return
    }
    if (recoveredFolders.current.has(folder)) return
    recoveredFolders.current.add(folder)
    void recoverBackup(target).finally(() => setBackupReadyFolder(folder))
  }, [syncReadyFolder, target]) // eslint-disable-line react-hooks/exhaustive-deps

  // Cópia de segurança do texto não salvo: grava uns segundos depois que a digitação para (e apaga a cópia quando não há mais alteração)
  useEffect(() => {
    if (!isOpen || !target || backupReadyFolder !== folderKeyOf(target)) return
    const folder = folderKeyOf(target)
    const timer = setTimeout(() => {
      const { dirty } = captureSession({
        openFiles: tabsState.openFiles, activeFile: tabsState.activeFile, expanded: [],
        fileContents: tabsState.fileContents, originalFileContents: tabsState.originalFileContents,
      })
      void writeSessionBackup(folder, dirty)
    }, BACKUP_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [isOpen, target, backupReadyFolder, tabsState.openFiles, tabsState.fileContents, tabsState.originalFileContents]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Salvar e fechar / Fechar e descartar / Cancelar (null = cancelou). */
  const askSaveOrDiscard = (message: string, title: string): Promise<'save' | 'discard' | null> =>
    askChoice(message, {
      title,
      kind: 'warning',
      choices: [
        { id: 'cancel', label: t('ide_switch.confirm_cancel', 'Cancelar') },
        { id: 'discard', label: t('ide_session.close_ok', 'Fechar e descartar'), tone: 'danger' },
        { id: 'save', label: t('ide_session.save_close', 'Salvar e fechar'), tone: 'primary' },
      ],
    }).then(id => (id === 'save' || id === 'discard' ? id : null))

  /** Avisa quais arquivos não puderam ser salvos (erro ao gravar, ou o arquivo mudou no disco e não foi sobrescrito). Nada é fechado. */
  const showSaveProblems = (files: string[]) =>
    askDialog(
      `${t('ide_session.save_failed', 'Não foi possível salvar estes arquivos (erro ao gravar ou o arquivo mudou no disco e não foi sobrescrito). Nada foi fechado:')}\n\n${files.map(p => `• ${p.split(/[/\\]/).pop()}`).join('\n')}`,
      { title: t('ide_session.save_failed_title', 'Alterações não salvas'), kind: 'warning', okLabel: t('ide_switch.block_ok', 'Entendi'), hideCancel: true },
    )

  /**
   * Grava no disco o texto não salvo de um projeto aberto: o ativo, a partir das abas; os de segundo plano, da sessão guardada, SEM pisar no que mudou
   * no disco desde então. Devolve os arquivos que NÃO deu para salvar (erro de gravação ou conflito).
   */
  const saveProjectFiles = async (key: string): Promise<string[]> => {
    const writeAll = async (files: Record<string, string>): Promise<string[]> => {
      const failed: string[] = []
      for (const [path, content] of Object.entries(files)) {
        try { await tauriFs.writeTextFile(path, content, { baseDir: BaseDirectory.Home }) } catch { failed.push(path) }
      }
      return failed
    }
    if (target && sessionKey(target) === key) {
      const { dirty } = captureSession({
        openFiles: tabsState.openFiles, activeFile: tabsState.activeFile, expanded: [],
        fileContents: tabsState.fileContents, originalFileContents: tabsState.originalFileContents,
      })
      const files = Object.fromEntries(Object.entries(dirty).map(([p, f]) => [p, f.content]))
      const failed = await writeAll(files)
      const saved = Object.keys(files).filter(p => !failed.includes(p))
      if (saved.length > 0) tabsState.setOriginalFileContents(prev => ({ ...prev, ...Object.fromEntries(saved.map(p => [p, files[p]])) }))
      return failed
    }
    const session = sessionsRef.current.get(key)
    if (!session || dirtyCount(session) === 0) return []
    const disk: Record<string, string | null> = {}
    for (const p of Object.keys(session.dirty)) {
      try { disk[p] = await tauriFs.readTextFile(p, { baseDir: BaseDirectory.Home }) } catch { disk[p] = null }
    }
    const plan = planSessionSave(session, disk)
    return [...(await writeAll(plan.toWrite)), ...plan.conflicts]
  }

  /** Há servidor de teste rodando nestes projetos? Avisa que ele será encerrado e pergunta; false = o dev desistiu. */
  const confirmStopServers = async (items: IDETarget[]): Promise<boolean> => {
    const running = items.filter(x => serverState.runningServerKeys.includes(sessionKey(x)))
    if (running.length === 0) return true
    return askDialog(
      `${t('ide_servers.body', 'O servidor de teste destes projetos será encerrado:')}\n\n${running.map(x => `• ${x.name}`).join('\n')}`,
      { title: t('ide_servers.title', 'Servidor de teste em execução'), kind: 'warning', okLabel: t('ide_servers.ok', 'Encerrar e fechar'), cancelLabel: t('ide_switch.confirm_cancel', 'Cancelar') },
    )
  }

  /** ✕ da aba de projeto: fecha o projeto da faixa (pergunta se há texto não salvo). Fechar o último fecha a IDE. */
  const closeProjectTab = (key: string) => closeProjectTabs([key])

  /** Algum destes projetos tem sincronização, push ou pull em andamento? Avisa quais e devolve true (quem chama NÃO fecha nada). */
  const blockIfRunning = async (items: IDETarget[]): Promise<boolean> => {
    const busy = items.filter(x => anyRunning(gitState.running, [sessionKey(x)]))
    if (busy.length === 0) return false
    await askDialog(
      `${t('ide_session.busy_close', 'Estes projetos têm uma sincronização, um push ou um pull em andamento. Fechar agora interromperia a operação. Espere terminar:')}\n\n${busy.map(x => `• ${x.name}`).join('\n')}`,
      { title: t('ide_switch.block_title', 'Não é possível trocar agora'), kind: 'warning', okLabel: t('ide_switch.block_ok', 'Entendi'), hideCancel: true },
    )
    return true
  }

  /**
   * Fecha várias abas de projeto de uma vez (menu de contexto: Fechar Todos, Salvos, à Direita, à Esquerda, Outros). Um aviso só para todas as que têm
   * texto não salvo (Salvar e fechar / Fechar e descartar / Cancelar). Se alguma não puder ser salva, NADA é fechado. Fechar a que está ativa leva à
   * vizinha mais próxima que continua aberta; se não sobra nenhuma, fecha a IDE.
   */
  const closeProjectTabs = async (keys: string[]) => {
    const items = openTargets.filter(x => keys.includes(sessionKey(x)))
    if (items.length === 0) return
    // fechar no meio de uma sincronização, push ou pull interromperia a operação: espera terminar
    if (await blockIfRunning(items)) return
    if (!(await confirmStopServers(items))) return
    const lines = items.map(x => ({ name: x.name, n: dirtyOf(sessionKey(x)) })).filter(l => l.n > 0)
    if (lines.length > 0) {
      const message = items.length === 1
        ? t('ide_session.close_dirty', '{name} tem {n} arquivo(s) com alterações não salvas. Salvar antes de fechar o projeto, ou descartar?').replace('{name}', lines[0].name).replace('{n}', String(lines[0].n))
        : `${t('ide_session.exit_body', 'Há alterações não salvas nestes projetos:')}\n\n${lines.map(l => `• ${l.name}: ${l.n}`).join('\n')}`
      const choice = await askSaveOrDiscard(message, items.length === 1 ? t('ide_session.close_title', 'Fechar projeto') : t('ide_session.close_many_title', 'Fechar projetos'))
      if (!choice) return
      if (choice === 'save') {
        const problems: string[] = []
        for (const x of items) problems.push(...(await saveProjectFiles(sessionKey(x))))
        if (problems.length > 0) { await showSaveProblems(problems); return }
      }
    }
    const closing = items.map(x => sessionKey(x))
    const order = openTargets.map(x => sessionKey(x))
    if (order.every(k => closing.includes(k))) { forgetSessions(); closeIDE(); return }
    if (target && closing.includes(sessionKey(target))) {
      // vai para a vizinha que continua aberta; se a troca for bloqueada (operação em andamento) nada é fechado
      const nextKey = nextAfterClose(order, sessionKey(target), closing)
      const neighbor = openTargets.find(x => sessionKey(x) === nextKey)
      if (!neighbor) return
      const switched = await requestSwitchTarget(neighbor)
      if (!switched) return
      // a troca guardou a sessão de quem saiu; ao fechar o projeto ela é descartada abaixo
    }
    // o servidor de teste de cada aba fechada é encerrado junto, e o console dela descartado
    for (const key of closing) { await serverState.stopServerOf(key, true); consoleState.dropConsole(key) }
    for (const key of closing) sessionsRef.current.delete(key)
    setBackgroundDirty(d => Object.fromEntries(Object.entries(d).filter(([k]) => !closing.includes(k))))
    setBackgroundMerge(m => Object.fromEntries(Object.entries(m).filter(([k]) => !closing.includes(k))))
    setOpenTargets(list => list.filter(x => !closing.includes(sessionKey(x))))
    // o dev fechou o projeto e descartou (ou salvou) o que estava aberto: a cópia de segurança também vai embora
    for (const item of items) {
      recoveredFolders.current.delete(folderKeyOf(item))
      void clearSessionBackup(folderKeyOf(item))
    }
  }

  const forgetSessions = () => {
    const folders = openTargets.map(x => folderKeyOf(x))
    sessionsRef.current.clear()
    pendingRestore.current = null
    recoveredFolders.current.clear()
    setBackgroundDirty({})
    setBackgroundMerge({})
    setBackupReadyFolder('')
    setOpenTargets([])
    // fechou a IDE de propósito (e descartou o que não estava salvo): sem cópia de segurança para oferecer na próxima abertura
    folders.forEach(f => { void clearSessionBackup(f) })
  }

  /** merge pendente do projeto: o ativo vem do Git da tela; os de segundo plano, do selo guardado ao sair */
  const mergeOf = (key: string): boolean => (target && sessionKey(target) === key ? gitState.sandboxMode : !!backgroundMerge[key])

  /** Fechar a IDE: avisa se QUALQUER projeto aberto tem texto não salvo (não só o que está na tela). */
  const requestCloseIDE = async () => {
    if (await blockIfRunning(openTargets)) return
    if (!(await confirmStopServers(openTargets))) return
    const lines = openTargets.map(x => ({ name: x.name, n: dirtyOf(sessionKey(x)) })).filter(x => x.n > 0)
    if (lines.length > 0) {
      const choice = await askSaveOrDiscard(
        `${t('ide_session.exit_body', 'Há alterações não salvas nestes projetos:')}\n\n${lines.map(l => `• ${l.name}: ${l.n}`).join('\n')}`,
        t('ide_session.exit_title', 'Fechar a IDE Local'),
      )
      if (!choice) return
      if (choice === 'save') {
        // grava projeto por projeto; se algum arquivo não puder ser salvo, NADA é fechado (o dev resolve e tenta de novo)
        const problems: string[] = []
        for (const x of openTargets) problems.push(...(await saveProjectFiles(sessionKey(x))))
        if (problems.length > 0) { await showSaveProblems(problems); return }
      }
    }
    forgetSessions()
    closeIDE()
  }

  /** projeto/workspace (id) -> arquivos não salvos somando as pastas abertas dele (a marca do combo) */
  const dirtyByTarget: Record<string, number> = {}
  for (const x of openTargets) dirtyByTarget[x.id] = (dirtyByTarget[x.id] || 0) + dirtyOf(sessionKey(x))

  // A barra de título da janela própria acompanha o projeto aberto (antes ficava com o nome do primeiro)
  useEffect(() => {
    if (!isDetached || !target) return
    import('@tauri-apps/api/webviewWindow')
      .then(({ getCurrentWebviewWindow }) => getCurrentWebviewWindow().setTitle(`IDE Local - ${target.name} - MetaBuilder PRO`))
      .catch(() => {})
  }, [isDetached, target?.id, target?.name])

  return (
    <IDESyncContext.Provider value={{ openIDE, openIDEHere }}>
      {children}
      {mounted &&
        createPortal(
          <IDEModal
            isOpen={isOpen}
            isMinimized={isMinimized}
            setIsMinimized={setIsMinimized}
            closeIDE={() => { void requestCloseIDE() }}
            target={target}
            syncManager={syncManager}
            showSidebar={showSidebar}
            setShowSidebar={setShowSidebar}
            showNativeExport={showNativeExport}
            setShowNativeExport={setShowNativeExport}
            consoleHeight={consoleHeight}
            ideLoadingState={ideLoadingState}
            isResizingExplorer={isResizingExplorer}
            isResizingConsole={isResizingConsole}
            tabsContainerRef={tabsContainerRef}
            monacoRef={monacoRef}
            handleMonacoBeforeMount={handleMonacoBeforeMount}
            handleResetProjectToCleanState={handleResetProjectToCleanState}
            onSwitchFolder={switchFolder}
            onSwitchTarget={async next => { await requestSwitchTarget(next) }}
            projectTabs={openTargets.map(x => ({ key: sessionKey(x), target: x, name: x.name, folder: folderKeyOf(x) !== x.slug ? folderKeyOf(x) : '', dirty: dirtyOf(sessionKey(x)), merge: mergeOf(sessionKey(x)), busy: opsOf(gitState.running, sessionKey(x))[0] || '', active: !!target && sessionKey(target) === sessionKey(x) }))}
            onSelectProjectTab={key => { const item = openTargets.find(x => sessionKey(x) === key); if (item) void requestSwitchTarget(item) }}
            onCloseProjectTab={key => { void closeProjectTab(key) }}
            onCloseProjectTabs={keys => { void closeProjectTabs(keys) }}
            onReorderProjectTab={(from, to, side) => setOpenTargets(list => {
              const order = list.map(x => sessionKey(x))
              const next = reorderKeys(order, from, to, side)
              return next === order ? list : next.map(k => list.find(x => sessionKey(x) === k)!)
            })}
            dirtyByTarget={dirtyByTarget}
            syncReadyFolder={syncReadyFolder}
            fs={fsState}
            fileOps={fileOps}
            tabs={tabsState}
            git={gitState}
            server={serverState}
            consoleState={consoleState}
          />,
          document.body
        )}
    </IDESyncContext.Provider>
  )
}
