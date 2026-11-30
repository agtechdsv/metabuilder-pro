/**
 * Cliente da gravação de DOCUMENTO em uma transação (comando `save_document` do Agente CLI; veja cli/documentSave.js).
 *
 * O app monta a lista de operações (mestre + detalhes + subdetalhes, na ordem) e manda TUDO de uma vez. O Agente grava tudo ou nada.
 * Um Agente antigo (sem o comando) responde "Ação não suportada" SEM gravar nada: o chamador então volta ao caminho antigo
 * (mestre e depois cada detalhe) e o projeto fica marcado como "sem suporte" até a página ser recarregada.
 */

export interface DocumentOp {
  ref: string
  action: 'insert' | 'update' | 'delete'
  table: string
  data?: Record<string, any>
  idColumn?: string
  idValue?: any
  /** insert: nome da chave primária (o valor gerado serve de FK para os filhos) */
  pk?: string
  /** insert filho: a coluna que recebe a chave GERADA da operação `parentRef` (que vem antes) */
  fk?: { column: string; parentRef: string }
}

export interface DocumentSaveResult {
  success: boolean
  error?: string
  /** o Agente não conhece o comando (versão antiga): nada foi gravado, use o caminho antigo */
  unsupported?: boolean
  results?: { ref: string; action: string; table: string; row: any }[]
}

/** Projetos cujo Agente respondeu "Ação não suportada" (vale até recarregar a página). */
const unsupportedProjects = new Set<string>()
export const documentSaveUnsupported = (projectId: string) => unsupportedProjects.has(projectId)
export const markDocumentSaveUnsupported = (projectId: string) => { unsupportedProjects.add(projectId) }
export const resetDocumentSaveSupport = () => unsupportedProjects.clear()

/** A resposta do Agente é "este comando não existe"? (Agente anterior à gravação de documento) */
export const isUnsupportedActionError = (error: unknown) => /a[çc][ãa]o n[ãa]o suportada/i.test(String(error ?? ''))

export interface SendDocumentArgs {
  channel: any
  project: any
  ops: DocumentOp[]
  schemaName: string
  tableName: string
  timeoutMs?: number
}

export function sendDocumentSave({ channel, project, ops, schemaName, tableName, timeoutMs = 30000 }: SendDocumentArgs): Promise<DocumentSaveResult> {
  const queryId = crypto.randomUUID()
  return new Promise<DocumentSaveResult>((resolve) => {
    let settled = false

    const done = (r: DocumentSaveResult) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(r)
    }

    const handle = (payload: any) => {
      const p = payload?.payload
      if (!p || p.queryId !== queryId) return
      if (p.success === false) done({ success: false, error: String(p.error || 'Erro ao salvar o documento.'), unsupported: isUnsupportedActionError(p.error) })
      else done({ success: true, results: Array.isArray(p.data) ? p.data : [] })
    }

    const cleanup = () => {
      try {
        const b = channel?.bindings?.broadcast
        if (Array.isArray(b)) channel.bindings.broadcast = b.filter((x: any) => x.callback !== handle)
      } catch { /* sem bindings: nada a limpar */ }
    }

    channel.on('broadcast', { event: `query_result_${queryId}` }, handle)
    channel.on('broadcast', { event: 'sql_result' }, handle)

    channel.send({
      type: 'broadcast',
      event: 'sql_query',
      payload: {
        queryId,
        action: 'save_document',
        ops,
        token: project?.secret_token || '',
        schemaName,
        tableName,
        slug: project?.slug,
      },
    })

    // Sem resposta: NÃO sabemos se gravou (a transação pode ter confirmado). Não repete sozinho: avisa o usuário.
    setTimeout(() => done({ success: false, error: 'O Agente não respondeu a tempo. Confira se o registro foi salvo antes de tentar de novo.' }), timeoutMs)
  })
}
