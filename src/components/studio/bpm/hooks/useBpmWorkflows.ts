import { useState, useEffect } from 'react'
import { flowsCall } from '@/lib/automationsFlowsClient'

interface UseBpmWorkflowsProps {
  initialWorkflows: any[]
  projectId?: string
  /** legado: fluxos antigos guardam o caso de uso em que foram desenhados; os novos ficam sem (o fluxo é da tabela) */
  useCaseId?: string
  /** abre já neste fluxo (link vindo do painel de escolha) */
  initialWorkflowId?: string
  project?: any
  reactFlowInstance: any
  setNodes: (nodes: any[]) => void
  setEdges: (edges: any[]) => void
  fitView: (options: any) => void
  initialNodes: any[]
  toast: (msg: string, type: 'success' | 'error' | 'info') => void
  t: (key: string, fallback?: string) => string
}

export function useBpmWorkflows({
  initialWorkflows,
  projectId,
  useCaseId,
  initialWorkflowId,
  project,
  reactFlowInstance,
  setNodes,
  setEdges,
  fitView,
  initialNodes,
  toast,
  t
}: UseBpmWorkflowsProps) {
  
  const [workflows, setWorkflows] = useState<any[]>(initialWorkflows)
  const [currentWorkflowId, setCurrentWorkflowId] = useState<string>(initialWorkflowId && initialWorkflows.some(w => w.id === initialWorkflowId) ? initialWorkflowId : 'new')
  const [isSaving, setIsSaving] = useState(false)
  const [isPublishing, setIsPublishing] = useState(false)
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false)
  // Modal de nome do fluxo (substitui o prompt() do navegador): criar rascunho novo ou renomear
  const [nameDialog, setNameDialog] = useState<{ mode: 'create' | 'rename' | 'duplicate'; value: string } | null>(null)

  useEffect(() => {
    if (currentWorkflowId === 'new') {
      setNodes(initialNodes)
      setEdges([])
      setTimeout(() => fitView({ padding: 0.2, duration: 800, maxZoom: 1.5 }), 50)
      return
    }

    const flow = workflows.find(w => w.id === currentWorkflowId)
    if (flow) {
      const activeFlowData = flow.draft_flow_data || flow.flow_data
      if (activeFlowData) {
        const { nodes: savedNodes = [], edges: savedEdges = [] } = activeFlowData
        setNodes(savedNodes.length > 0 ? savedNodes : initialNodes)
        setEdges(savedEdges)
        setTimeout(() => fitView({ padding: 0.2, duration: 800, maxZoom: 1.5 }), 50)
      } else {
        setNodes(initialNodes)
        setEdges([])
        setTimeout(() => fitView({ padding: 0.2, duration: 800, maxZoom: 1.5 }), 50)
      }
    }
  }, [currentWorkflowId, workflows, setNodes, setEdges, fitView, initialNodes])

  const handleSave = async () => {
    if (!reactFlowInstance || !projectId) return

    // Fluxo novo: pede o nome num modal; o salvamento continua em saveNewDraft
    if (currentWorkflowId === 'new') {
      setNameDialog({ mode: 'create', value: t('bpm.canvas.prompts.new_flow_default', 'Novo Fluxo') })
      return
    }

    setIsSaving(true)
    const flow = reactFlowInstance.toObject()

    try {
      // pelo servidor: ele confere a permissão (dono/dev ou grupo com "Automações"), grava e registra quem fez
      await flowsCall(projectId, { op: 'save_draft', workflowId: currentWorkflowId, flow })
      toast(t('bpm.canvas.toasts.draft_updated', 'Rascunho atualizado com sucesso!'), 'success')

      setWorkflows(prev => prev.map(w => w.id === currentWorkflowId ? { ...w, draft_flow_data: flow } : w))
    } catch (err: any) {
      console.error(err)
      toast(err?.message || t('bpm.canvas.toasts.save_draft_error', 'Erro ao salvar o rascunho.'), 'error')
    } finally {
      setIsSaving(false)
    }
  }

  // Cria o rascunho de um fluxo novo com o nome escolhido no modal
  const saveNewDraft = async (name: string) => {
    if (!reactFlowInstance || !projectId) return

    setIsSaving(true)
    const flow = reactFlowInstance.toObject()

    try {
      const { data } = await flowsCall(projectId, { op: 'create', name, flow, useCaseId: useCaseId || null })

      toast(t('bpm.canvas.toasts.draft_created', 'Rascunho criado com sucesso!'), 'success')
      setWorkflows(prev => [data, ...prev])
      setCurrentWorkflowId(data.id)
    } catch (err: any) {
      console.error(err)
      toast(err?.message || t('bpm.canvas.toasts.save_draft_error', 'Erro ao salvar o rascunho.'), 'error')
    } finally {
      setIsSaving(false)
    }
  }

  const handlePublish = async () => {
    if (!reactFlowInstance || !projectId) return
    
    if (currentWorkflowId === 'new') {
      toast(t('bpm.canvas.toasts.save_draft_before_publish', 'Salve o fluxo como rascunho antes de publicar.'), 'error')
      return
    }

    setIsPublishing(true)
    const flow = reactFlowInstance.toObject()

    try {
      // o servidor grava, registra quem publicou e já pede ao Agente CLI que recarregue os fluxos
      const { notified } = await flowsCall(projectId, { op: 'publish', workflowId: currentWorkflowId, flow })
      if (!notified) toast(t('bpm.canvas.toasts.cli_not_notified', 'Fluxo publicado, mas não foi possível avisar o Agente CLI. Reinicie o túnel para ele carregar o fluxo.'), 'info')

      toast(t('bpm.canvas.toasts.flow_published', 'Fluxo publicado e ativado em Produção!'), 'success')
      
      setWorkflows(prev => prev.map(w => w.id === currentWorkflowId ? { ...w, flow_data: flow, draft_flow_data: null, is_active: true } : w))
    } catch (err: any) {
      console.error(err)
      toast(err?.message || t('bpm.canvas.toasts.publish_flow_error', 'Erro ao publicar o fluxo.'), 'error')
    } finally {
      setIsPublishing(false)
    }
  }

  // Desativar: o fluxo deixa de rodar (e de ir no app exportado), mas a versão publicada fica guardada para reativar sem republicar
  const handleSetActive = async (active: boolean) => {
    if (!projectId || currentWorkflowId === 'new') return
    try {
      const { notified } = await flowsCall(projectId, { op: active ? 'activate' : 'deactivate', workflowId: currentWorkflowId })
      if (!notified) toast(t('bpm.canvas.toasts.cli_not_notified_toggle', 'Alteração gravada, mas não foi possível avisar o Agente CLI. Reinicie o túnel para ele atualizar os fluxos.'), 'info')
      toast(active
        ? t('bpm.canvas.toasts.flow_activated', 'Fluxo reativado: ele volta a rodar.')
        : t('bpm.canvas.toasts.flow_deactivated', 'Fluxo desativado: ele deixa de rodar. Aprovações pendentes dele só continuam depois de reativar.'), 'success')
      setWorkflows(prev => prev.map(w => w.id === currentWorkflowId ? { ...w, is_active: active } : w))
    } catch (err: any) {
      console.error(err)
      toast(err?.message || t('bpm.canvas.toasts.toggle_flow_error', 'Erro ao mudar o estado do fluxo.'), 'error')
    }
  }

  // Duplicar: pede o nome; o servidor copia o fluxo salvo (rascunho, senão o publicado) para um RASCUNHO novo. Alterações ainda não salvas na tela não vão.
  const handleDuplicate = () => {
    const wf = workflows.find(w => w.id === currentWorkflowId)
    if (!wf) return
    setNameDialog({ mode: 'duplicate', value: `${t('bpm.canvas.prompts.copy_prefix', 'Cópia de')} ${wf.name}` })
  }

  const duplicateTo = async (name: string) => {
    if (!projectId || currentWorkflowId === 'new') return
    try {
      const { data } = await flowsCall(projectId, { op: 'duplicate', workflowId: currentWorkflowId, name })
      toast(t('bpm.canvas.toasts.flow_duplicated', 'Fluxo duplicado como rascunho. Revise, edite o que precisar e publique.'), 'success')
      setWorkflows(prev => [data, ...prev])
      setCurrentWorkflowId(data.id)
    } catch (err: any) {
      console.error(err)
      toast(err?.message || t('bpm.canvas.toasts.duplicate_flow_error', 'Erro ao duplicar o fluxo.'), 'error')
    }
  }

  const handleRename = async () => {
    const wf = workflows.find(w => w.id === currentWorkflowId)
    if (!wf) return
    
    setNameDialog({ mode: 'rename', value: wf.name })
  }

  const renameTo = async (newName: string) => {
    const wf = workflows.find(w => w.id === currentWorkflowId)
    if (!wf || !newName || newName === wf.name) return

    try {
      if (!projectId) return
      await flowsCall(projectId, { op: 'rename', workflowId: currentWorkflowId, name: newName })

      toast(t('bpm.canvas.toasts.flow_renamed', 'Fluxo renomeado!'), 'success')
      setWorkflows(prev => prev.map(w => w.id === currentWorkflowId ? { ...w, name: newName } : w))
    } catch (err: any) {
      console.error(err)
      toast(err?.message || t('bpm.canvas.toasts.rename_error', 'Erro ao renomear.'), 'error')
    }
  }

  const confirmNameDialog = async () => {
    if (!nameDialog) return
    const name = nameDialog.value.trim()
    if (!name) return
    const mode = nameDialog.mode
    setNameDialog(null)
    if (mode === 'create') await saveNewDraft(name)
    else if (mode === 'duplicate') await duplicateTo(name)
    else await renameTo(name)
  }

  const handleDelete = () => {
    setIsDeleteModalOpen(true)
  }

  const confirmDelete = async () => {
    setIsDeleteModalOpen(false)
    
    try {
      if (!projectId) return
      // só dono/desenvolvedor exclui (o servidor recusa o usuário final); ele também avisa o Agente CLI
      await flowsCall(projectId, { op: 'delete', workflowId: currentWorkflowId })

      toast(t('bpm.canvas.toasts.flow_deleted', 'Fluxo excluído com sucesso!'), 'success')
      setWorkflows(prev => prev.filter(w => w.id !== currentWorkflowId))
      setCurrentWorkflowId('new')
    } catch (err: any) {
      console.error(err)
      toast(err?.message || t('bpm.canvas.toasts.delete_flow_error', 'Erro ao excluir o fluxo.'), 'error')
    }
  }

  return {
    workflows,
    setWorkflows,
    currentWorkflowId,
    setCurrentWorkflowId,
    isSaving,
    isPublishing,
    isDeleteModalOpen,
    setIsDeleteModalOpen,
    nameDialog,
    setNameDialog,
    confirmNameDialog,
    handleSave,
    handlePublish,
    handleSetActive,
    handleRename,
    handleDuplicate,
    handleDelete,
    confirmDelete
  }
}
