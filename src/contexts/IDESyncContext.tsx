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
import { askDialog } from '@/utils/askDialog'
import { planSwitch } from '@/lib/ideTargets'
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

  // Injected specialized hooks
  const consoleState = useIDEConsole()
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
    setDiffLocalContent: tabsState.setDiffLocalContent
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

        gitState.setSandboxMode(currentBranch === sandboxBranch)
        await fsState.loadFileTree()
       } finally {
        setSyncReadyFolder(folder)
       }
      })
    }
  }, [isOpen, target])

  // Cleanup npm dev server process when IDE modal is fully closed
  useEffect(() => {
    if (!isOpen && serverState.devProcess) {
      serverState.devProcess.kill()
      serverState.setDevProcess(null)
    }
  }, [isOpen, serverState.devProcess])

  // Limpa o console quando a IDE fecha ou na descarga/fechamento da janela
  useEffect(() => {
    if (!isOpen) {
      consoleState.clearConsole()
    }
  }, [isOpen])

  useEffect(() => {
    const handleBeforeUnload = () => {
      consoleState.clearConsole()
      if (serverState.devProcess) {
        serverState.devProcess.kill()
        serverState.setDevProcess(null)
      }
    }
    window.addEventListener('beforeunload', handleBeforeUnload)

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [serverState.devProcess])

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
    // Trocando de projeto com a IDE já aberta: começa limpo
    if (target && folderKeyOf(target) !== folderKeyOf(newTarget)) {
      fsState.resetFileSystem()
      tabsState.resetTabs()
      gitState.resetGit()
    }
    consoleState.clearConsole()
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
    consoleState.clearConsole()
    if (detached) {
      import('@tauri-apps/api/webviewWindow')
        .then(({ getCurrentWebviewWindow }) => getCurrentWebviewWindow().close())
        .catch(() => {})
    }
  }

  const handleResetProjectToCleanState = async () => {
    if (!syncManager || !target) return
    try {
      if (serverState.devProcess) {
        try {
          await serverState.devProcess.kill()
        } catch (e) {}
        serverState.setDevProcess(null)
      }
      if (serverState.springProcess) {
        try {
          await serverState.springProcess.kill()
        } catch (e) {}
        serverState.setSpringProcess(null)
      }

      // Parada direta via invoke para garantir que nenhuma porta (3000/8080) fique presa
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
  const requestSwitchTarget = async (next: IDETarget) => {
    if (!target) { await openIDEHere(next, { detached: isDetached }); return }
    const dirty = tabsState.openFiles.filter(p => tabsState.isDirty(p))
    const plan = planSwitch({
      sameTarget: next.type === target.type && next.id === target.id,
      mergePending: gitState.sandboxMode,
      busy: gitState.isSyncing || gitState.isCommitting || gitState.isPushing || gitState.isPulling || gitState.isConfirming || gitState.isDiscarding,
      unsavedCount: dirty.length,
      serverRunning: !!(serverState.devProcess || serverState.springProcess),
    })
    if (plan.kind === 'noop') return
    if (plan.kind === 'block') {
      await askDialog(
        plan.reason === 'merge'
          ? t('ide_switch.block_merge', 'Há um merge pendente em {name}. Confirme o merge ou descarte a sincronização antes de trocar de projeto.').replace('{name}', target.name)
          : t('ide_switch.block_busy', 'Há uma operação em andamento em {name} (sincronização, commit, push, pull ou descarte). Espere terminar para trocar de projeto.').replace('{name}', target.name),
        { title: t('ide_switch.block_title', 'Não é possível trocar agora'), kind: 'warning', okLabel: t('ide_switch.block_ok', 'Entendi'), hideCancel: true },
      )
      return
    }
    if (plan.kind === 'confirm') {
      const lines: string[] = []
      if (plan.warnings.includes('unsaved')) lines.push(`• ${t('ide_switch.warn_unsaved', '{n} arquivo(s) com alterações não salvas serão descartados.').replace('{n}', String(dirty.length))}`)
      if (plan.warnings.includes('server')) lines.push(`• ${t('ide_switch.warn_server', 'O servidor de {name} será parado.').replace('{name}', target.name)}`)
      const ok = await askDialog(
        `${t('ide_switch.confirm_body', 'Trocar para {next}?').replace('{next}', next.name)}\n\n${lines.join('\n')}`,
        { title: t('ide_switch.confirm_title', 'Trocar de projeto'), kind: 'warning', okLabel: t('ide_switch.confirm_ok', 'Trocar'), cancelLabel: t('ide_switch.confirm_cancel', 'Cancelar') },
      )
      if (!ok) return
    }
    // para o servidor do projeto de antes (o kill de cada um já pede ao desktop para encerrar o processo)
    if (serverState.devProcess) {
      try { await serverState.devProcess.kill() } catch { /* já parado */ }
      serverState.setDevProcess(null)
    }
    if (serverState.springProcess) {
      try { await serverState.springProcess.kill() } catch { /* já parado */ }
      serverState.setSpringProcess(null)
    }
    await openIDEHere(next, { detached: isDetached })
  }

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
            closeIDE={closeIDE}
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
            onSwitchTarget={requestSwitchTarget}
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
