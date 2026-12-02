import { folderKeyOf, projectRelDir } from '@/utils/folderKey'
import { useRef, useState } from 'react'
import { sessionKey } from '@/lib/ideSession'
import { addOp, isOpRunning, opsOf, outcomeLeavesMerge, removeOp, syncOutcome, withProject, operationOwnsScreen, type OpKind, type RunningOps } from '@/lib/ideOps'
import { createClient } from '@/utils/supabase/client'
import { LocalSyncManager } from '@/utils/localSyncManager'
import { GitConfigManager } from '@/utils/gitConfigManager'
import * as tauriFs from '@tauri-apps/plugin-fs'
import { BaseDirectory } from '@tauri-apps/api/path'
import { useToast } from '@/components/ui/Toast'
import { useI18n } from '@/i18n/I18nContext'

/** Opções extras da sincronização (além da linguagem, do grupo e da porta): gestão de acesso e opções reais do Java. */
export interface SyncExtra {
  accessAdmin?: boolean
  javaOptions?: Record<string, unknown>
  /** login do app gerado, quando o dev escolhe outro que não o do projeto */
  authStrategy?: 'none' | 'ldap'
}

export interface UseIDEGitProps {
  target: any
  syncManager: LocalSyncManager | null
  loadFileTree: () => Promise<void>
  resetTabs: () => void
  fileContents?: Record<string, string>
  setDiffActiveFile?: (path: string | null) => void
  setDiffOriginalContent?: (content: string) => void
  setDiffLocalContent?: (content: string) => void
  /** uma operação em segundo plano terminou num projeto que NÃO está na tela: o provedor guarda o selo "merge pendente" da aba dele */
  onBackgroundResult?: (key: string, result: { mergePending: boolean }) => void
}

export function useIDEGit({
  target,
  syncManager,
  loadFileTree,
  resetTabs,
  fileContents = {},
  setDiffActiveFile,
  setDiffOriginalContent,
  setDiffLocalContent,
  onBackgroundResult
}: UseIDEGitProps) {
  const { toast } = useToast()
  const { t } = useI18n()
  const supabase = createClient()

  // Sincronizar, push e pull são do PROJETO onde começaram: continuam se o dev trocar de projeto (só a tela do projeto ativo é atualizada ao terminar)
  const [running, setRunning] = useState<RunningOps>({})
  const runningRef = useRef<RunningOps>({})
  const activeKey = target ? sessionKey(target) : ''
  const activeKeyRef = useRef(activeKey)
  activeKeyRef.current = activeKey
  const beginOp = (key: string, kind: OpKind) => { runningRef.current = addOp(runningRef.current, key, kind); setRunning(runningRef.current) }
  const endOp = (key: string, kind: OpKind) => { runningRef.current = removeOp(runningRef.current, key, kind); setRunning(runningRef.current) }
  /** o projeto desta operação ainda é o da tela? (consulta o valor de agora, não o do clique) */
  const onScreen = (key: string) => operationOwnsScreen(key, activeKeyRef.current)
  /** esta chave tem operação em andamento agora? (lê o valor mais recente, para efeitos que rodam fora de um render) */
  const isBusyKey = (key: string) => opsOf(runningRef.current, key).length > 0
  const isSyncing = isOpRunning(running, activeKey, 'sync')
  const isPushing = isOpRunning(running, activeKey, 'push')
  const isPulling = isOpRunning(running, activeKey, 'pull')
  const [isDiscarding, setIsDiscarding] = useState(false)
  const [isConfirming, setIsConfirming] = useState(false)
  const [sandboxMode, setSandboxMode] = useState(false)

  const [gitLogs, setGitLogs] = useState<any[]>([])
  const [branches, setBranches] = useState<string[]>([])
  const [selectedBranch, setSelectedBranch] = useState<string>('local')

  // Git UI Modals
  const [isLogModalOpen, setIsLogModalOpen] = useState(false)
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false)
  const [revertConfirmOid, setRevertConfirmOid] = useState<string | null>(null)
  const [isReverting, setIsReverting] = useState(false)
  const [showGitSettings, setShowGitSettings] = useState(false)

  // Advanced Commit Modal
  const [isCommitModalOpen, setIsCommitModalOpen] = useState(false)
  const [modalMode, setModalMode] = useState<'commit' | 'merge'>('commit')
  const [commitMessage, setCommitMessage] = useState('')
  const [isCommitting, setIsCommitting] = useState(false)
  const [changedFiles, setChangedFiles] = useState<{ filepath: string; status: 'added' | 'modified' | 'deleted' }[]>([])
  const [selectedCommitFiles, setSelectedCommitFiles] = useState<Set<string>>(new Set())
  const [isCommitLoading, setIsCommitLoading] = useState(false)
  const [commitMenu, setCommitMenu] = useState<{ x: number; y: number } | null>(null)
  const [revertLocalConfirm, setRevertLocalConfirm] = useState<string[] | null>(null)
  const [selectedListFiles, setSelectedListFiles] = useState<Set<string>>(new Set())

  const [showNewBranchModal, setShowNewBranchModal] = useState(false)
  const [newBranchName, setNewBranchName] = useState('')
  const [isCreatingBranch, setIsCreatingBranch] = useState(false)

  const handleSyncFromWeb = async (backendStack: string = 'nodejs', javaGroupId?: string, javaPort?: number, targetLanguage: string = 'pt', extra: SyncExtra = {}) => {
    const accessAdmin = extra.accessAdmin === true
    if (!syncManager || !target) return
    const key = sessionKey(target)
    if (isOpRunning(runningRef.current, key, 'sync')) return
    beginOp(key, 'sync')
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const token = session?.access_token || ''

      const apiRoute = target.type === 'project' ? '/api/project-source' : '/api/workspace-source'
      let payload: any = target.type === 'project' ? { projectId: target.id } : { workspaceId: target.id }
      
      payload.backendStack = backendStack
      payload.targetLanguage = targetLanguage
      if (accessAdmin) payload.accessAdmin = true
      if (extra.authStrategy) payload.authStrategy = extra.authStrategy
      if (backendStack === 'java-spring') {
        payload.javaGroupId = javaGroupId
        payload.javaPort = javaPort
        // JWT, migrations, testes, Docker, Swagger, README...: as opções marcadas na tela valem de verdade na geração
        Object.assign(payload, extra.javaOptions || {})
      }

      try {
        const configStr = await tauriFs.readTextFile('metabuilder.config.json', { baseDir: BaseDirectory.AppLocalData })
        if (configStr) {
          const tunnelConfig = JSON.parse(configStr)
          // workspace: cada projeto leva a conexão dele (banco e string do metabuilder.config.json)
          if (target.type === 'workspace') {
            payload.connections = (tunnelConfig?.connections || [])
              .filter((c: any) => c?.projectId && c?.connectionsString?.[0]?.connectionString)
              .map((c: any) => ({ projectId: c.projectId, type: c.connectionsString[0].type, connectionString: c.connectionsString[0].connectionString }))
          }
          const projectConn = tunnelConfig?.connections?.find((c: any) => c.projectId === target.id)
          if (projectConn && projectConn.connectionsString && projectConn.connectionsString.length > 0) {
            const primaryConn = projectConn.connectionsString[0]
            payload.legacyDriver = primaryConn.type || 'postgres'
            payload.dbConfig = { url: primaryConn.connectionString }
          }
        }
      } catch (e) {
        // Ignora caso arquivo não exista
      }

      await syncManager.syncFromWeb(apiRoute, `Bearer ${token}`, payload)
      const mergeResult = await syncManager.startSyncSandbox()

      // Verifica se há alterações reais entre sandbox e local
      const diffFiles = await syncManager.getMergeDiffFiles()
      const outcome = syncOutcome(diffFiles.length, mergeResult.oid)
      if (outcome === 'no_changes') await syncManager.cleanUpSandbox()

      // A tela só é atualizada se o projeto desta sincronização ainda for o aberto; senão o resultado já está na pasta dele (a IDE relê ao voltar)
      // e o dev é avisado pela mensagem (com o nome do projeto) e pelo selo da aba.
      const { branches, currentBranch } = await syncManager.getBranches()
      if (onScreen(key)) {
        setSandboxMode(outcomeLeavesMerge(outcome))
        setBranches(branches)
        setSelectedBranch(currentBranch)
        await loadFileTree()
      } else {
        onBackgroundResult?.(key, { mergePending: outcomeLeavesMerge(outcome) })
      }
      const shown = onScreen(key)
      if (outcome === 'no_changes') {
        toast(withProject(t('workspace_components.ide_local.no_changes_to_merge', 'Nenhuma alteração para o merge.'), target.name, shown), 'info')
      } else if (outcome === 'clean') {
        toast(withProject(t('ide.git.merge_clean', 'Merge limpo! Nenhum conflito encontrado.'), target.name, shown), 'success')
      } else {
        toast(withProject(t('ide.git.merge_conflicts', 'Atenção: Conflitos encontrados. Resolva no editor antes de confirmar.'), target.name, shown), 'info')
      }
    } catch (err: any) {
      const msg = typeof err === 'string' ? err : err.message
      toast(withProject(`${t('ide.git.sync_error', 'Erro ao sincronizar:')} ${msg}`, target.name, onScreen(key)), 'error')
    } finally {
      endOp(key, 'sync')
    }
  }

  const handleConfirmSync = async () => {
    if (!syncManager) return
    setIsCommitting(true)
    try {
      await syncManager.confirmSync()
      setSandboxMode(false)
      setIsCommitModalOpen(false)
      const { branches, currentBranch } = await syncManager.getBranches()
      setBranches(branches)
      setSelectedBranch(currentBranch)
      await loadFileTree()
      resetTabs()
      toast(t('ide.git.sync_confirmed', 'Sincronização Efetivada'), 'success')
    } catch (err: any) {
      toast(`${t('ide.git.error', 'Erro:')} ${err.message}`, 'error')
    } finally {
      setIsCommitting(false)
    }
  }

  const handleAbortSync = async () => {
    if (!syncManager) return
    setIsDiscarding(true)
    try {
      if (typeof window !== 'undefined') {
        const { invoke } = await import('@tauri-apps/api/core')
        await invoke('stopcli').catch(() => {})
      }
      await syncManager.abortSync()
      setSandboxMode(false)
      const { branches, currentBranch } = await syncManager.getBranches()
      setBranches(branches)
      setSelectedBranch(currentBranch)
      await loadFileTree()
      resetTabs()
      setShowDiscardConfirm(false)
      toast(t('ide.git.sync_discarded', 'Sincronização Descartada'), 'info')
    } catch (err: any) {
      toast(`${t('ide.git.error', 'Erro:')} ${err.message}`, 'error')
    } finally {
      setIsDiscarding(false)
    }
  }

  const handleRevertCommit = async () => {
    if (!syncManager || !revertConfirmOid) return
    setIsReverting(true)
    try {
      await syncManager.revertToCommit(revertConfirmOid)
      await loadFileTree()
      resetTabs()
      setIsLogModalOpen(false)
      setRevertConfirmOid(null)
      toast(t('ide.git.revert_success', 'Código revertido com sucesso!'), 'success')
    } catch (err: any) {
      toast(`${t('ide.git.error', 'Erro:')} ${err.message}`, 'error')
    } finally {
      setIsReverting(false)
    }
  }

  const handleShowLogs = async () => {
    if (!syncManager) return
    try {
      const { branches: allBranches, currentBranch } = await syncManager.getBranches()
      setBranches(allBranches)
      setSelectedBranch(currentBranch)
      const logs = await syncManager.getLog(50, currentBranch)
      setGitLogs(logs)
      setIsLogModalOpen(true)
    } catch (err: any) {
      toast(`Erro ao carregar histórico: ${err.message}`, 'error')
    }
  }

  const handleBranchChange = async (branchName: string) => {
    if (!syncManager) return

    if (branchName === '__NEW_BRANCH__') {
      setNewBranchName('')
      setShowNewBranchModal(true)
      setSelectedBranch(selectedBranch)
      return
    }

    setSelectedBranch(branchName)
    try {
      if (isLogModalOpen) {
        const logs = await syncManager.getLog(50, branchName)
        setGitLogs(logs)
      } else {
        await syncManager.checkoutBranch(branchName)
        const { branches, currentBranch } = await syncManager.getBranches()
        setBranches(branches)
        setSelectedBranch(currentBranch)
        if (target) {
          const configManager = new GitConfigManager(folderKeyOf(target))
          const config = await configManager.getConfig()
          const sandboxBranch = config.branchSandbox || 'sync-sandbox'
          setSandboxMode(currentBranch === sandboxBranch)
        }
        await loadFileTree()
        resetTabs()
      }
    } catch (err: any) {
      toast(`Erro ao trocar branch: ${err.message}`, 'error')
    }
  }

  const handleCreateBranchSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newBranchName.trim() || !syncManager) return
    setIsCreatingBranch(true)
    const name = newBranchName.trim()
    try {
      await syncManager.createBranch(name)
      const { branches, currentBranch } = await syncManager.getBranches()
      setBranches(branches)
      setSelectedBranch(currentBranch)
      await loadFileTree()
      toast(`Branch ${name} criada com sucesso!`, 'success')
      setShowNewBranchModal(false)
    } catch (err: any) {
      toast(`Erro ao criar branch: ${err.message}`, 'error')
    } finally {
      setIsCreatingBranch(false)
    }
  }

  const handlePushToRemote = async () => {
    if (!syncManager || !target) return
    const key = sessionKey(target)
    if (isOpRunning(runningRef.current, key, 'push')) return
    beginOp(key, 'push')
    const branch = selectedBranch
    try {
      const configManager = new GitConfigManager(folderKeyOf(target))
      const config = await configManager.getConfig()
      if (!config.remoteUrl || !config.accessToken) {
        toast('Configure a URL e o Token do GitHub nas Configurações Git primeiro.', 'error')
        if (onScreen(key)) setShowGitSettings(true)
        return
      }
      await syncManager.pushToRemote(config.remoteUrl, config.accessToken, branch)
      toast(withProject(`Branch ${branch} enviada para o remoto com sucesso!`, target.name, onScreen(key)), 'success')
    } catch (err: any) {
      toast(withProject(`Erro no Push: ${err.message}`, target.name, onScreen(key)), 'error')
    } finally {
      endOp(key, 'push')
    }
  }

  const handlePullFromRemote = async () => {
    if (!syncManager || !target) return
    const key = sessionKey(target)
    if (isOpRunning(runningRef.current, key, 'pull')) return
    beginOp(key, 'pull')
    const branch = selectedBranch
    try {
      const configManager = new GitConfigManager(folderKeyOf(target))
      const config = await configManager.getConfig()
      if (!config.remoteUrl || !config.accessToken) {
        toast('Configure a URL e o Token do GitHub nas Configurações Git primeiro.', 'error')
        if (onScreen(key)) setShowGitSettings(true)
        return
      }
      await syncManager.pullFromRemote(config.remoteUrl, config.accessToken, branch)
      // a árvore da tela só é relida se o projeto do pull ainda for o aberto (senão a IDE relê do disco ao voltar a ele)
      if (onScreen(key)) await loadFileTree()
      toast(withProject(`Branch ${branch} atualizada com sucesso!`, target.name, onScreen(key)), 'success')
    } catch (err: any) {
      toast(withProject(`Erro no Pull: ${err.message}`, target.name, onScreen(key)), 'error')
    } finally {
      endOp(key, 'pull')
    }
  }

  const handleOpenCommitModal = async (mode: 'commit' | 'merge' = 'commit') => {
    if (!syncManager) return
    setIsCommitLoading(true)
    try {
      const files = mode === 'commit'
        ? await syncManager.getChangedFiles()
        : await syncManager.getMergeDiffFiles()

      if (files.length === 0) {
        toast(
          mode === 'commit'
            ? t('workspace_components.ide_local.no_local_changes', 'Nenhuma alteração local pendente.')
            : t('workspace_components.ide_local.no_changes_to_merge', 'Nenhuma alteração para o merge.'),
          'info'
        )
        if (mode === 'merge') {
          await syncManager.cleanUpSandbox()
          setSandboxMode(false)
          const { branches, currentBranch } = await syncManager.getBranches()
          setBranches(branches)
          setSelectedBranch(currentBranch)
          await loadFileTree()
        }
        return
      }

      setChangedFiles(files)
      const allPaths = new Set(files.map(f => f.filepath))
      setSelectedCommitFiles(allPaths)
      setModalMode(mode)

      // Auto-select the first file for the diff view
      if (files.length > 0 && setDiffActiveFile && setDiffOriginalContent && setDiffLocalContent) {
        const firstFile = files[0].filepath
        setDiffActiveFile(firstFile)
        const targetRef = mode === 'merge' ? 'local' : 'HEAD'
        const originalContent = await syncManager.getFileHeadContent(firstFile, targetRef)
        setDiffOriginalContent(originalContent)

        let localContent = ''
        const fullPath = target ? `${projectRelDir(folderKeyOf(target))}/${firstFile}` : firstFile
        if (fileContents[fullPath] !== undefined) {
          localContent = fileContents[fullPath]
        } else {
          localContent = await syncManager.getFileLocalContent(firstFile)
        }
        setDiffLocalContent(localContent)
      }

      setIsCommitModalOpen(true)
    } catch (err: any) {
      toast(`Erro ao buscar alterações: ${err.message}`, 'error')
    } finally {
      setIsCommitLoading(false)
    }
  }

  const resetGit = () => {
    setSandboxMode(false)
    setGitLogs([])
    setBranches([])
    setSelectedBranch('local')
  }

  return {
    isSyncing,
    isDiscarding,
    isConfirming,
    sandboxMode,
    setSandboxMode,
    gitLogs,
    setGitLogs,
    branches,
    setBranches,
    selectedBranch,
    setSelectedBranch,
    isLogModalOpen,
    setIsLogModalOpen,
    showDiscardConfirm,
    setShowDiscardConfirm,
    revertConfirmOid,
    setRevertConfirmOid,
    isReverting,
    setIsReverting,
    showGitSettings,
    setShowGitSettings,
    isPushing,
    isPulling,
    /** operações em andamento por projeto (chave = sessionKey): a faixa de abas mostra o indicador de cada um */
    running,
    isBusyKey,
    isCommitModalOpen,
    setIsCommitModalOpen,
    modalMode,
    setModalMode,
    commitMessage,
    setCommitMessage,
    isCommitting,
    setIsCommitting,
    changedFiles,
    setChangedFiles,
    selectedCommitFiles,
    setSelectedCommitFiles,
    isCommitLoading,
    setIsCommitLoading,
    commitMenu,
    setCommitMenu,
    revertLocalConfirm,
    setRevertLocalConfirm,
    selectedListFiles,
    setSelectedListFiles,
    showNewBranchModal,
    setShowNewBranchModal,
    newBranchName,
    setNewBranchName,
    isCreatingBranch,
    setIsCreatingBranch,
    handleSyncFromWeb,
    handleConfirmSync,
    handleAbortSync,
    handleRevertCommit,
    handleShowLogs,
    handleBranchChange,
    handleCreateBranchSubmit,
    handlePushToRemote,
    handlePullFromRemote,
    handleOpenCommitModal,
    resetGit
  }
}
