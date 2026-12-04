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
  /** o documento ficou retido para aprovação: nada foi gravado ainda */
  held?: boolean
  /** código estável do erro do banco (ex.: not_null) e seus parâmetros: a tela traduz no idioma do usuário */
  errorCode?: string
  errorParams?: { field?: string; max?: number }
  results?: { ref: string; action: string; table: string; row: any }[]
}

/** Projetos cujo Agente respondeu "Ação não suportada" (vale até recarregar a página). */
const unsupportedProjects = new Set<string>()
export const documentSaveUnsupported = (projectId: string) => unsupportedProjects.has(projectId)
export const markDocumentSaveUnsupported = (projectId: string) => { unsupportedProjects.add(projectId) }
export const resetDocumentSaveSupport = () => unsupportedProjects.clear()

/** A resposta do Agente é "este comando não existe"? (Agente anterior à gravação de documento) */
export const isUnsupportedActionError = (error: unknown) => /a[çc][ãa]o n[ãa]o suportada/i.test(String(error ?? ''))

/** Códigos que o Agente envia (cli/dbErrorMessage.js). Cada um tem a chave runtime.db_error.<codigo> nos três idiomas. */
export const DB_ERROR_CODES = ['not_null', 'too_long', 'overflow', 'duplicate', 'bad_format', 'fk_missing', 'fk_children', 'check', 'bad_date', 'locked'] as const
/** Os que citam o campo: têm também a variante `<codigo>_nofield` (erro sem a coluna) */
const CODES_WITH_FIELD = new Set(['not_null', 'too_long', 'overflow', 'duplicate', 'bad_format'])

/**
 * Mensagem do erro de gravação no idioma do usuário. `t(chave, padrao)` é o do I18nContext.
 * Sem código (Agente antigo, erro desconhecido ou do app): mantém o texto que veio.
 */
export function documentErrorMessage(res: Pick<DocumentSaveResult, 'error' | 'errorCode' | 'errorParams'>, t: (key: string, fallback?: string) => string): string {
  const code = res.errorCode
  if (!code || !(DB_ERROR_CODES as readonly string[]).includes(code)) return res.error || t('runtime.db_error.generic', 'Erro ao salvar. Nada foi gravado.')
  const field = res.errorParams?.field
  const key = CODES_WITH_FIELD.has(code) && !field ? `runtime.db_error.${code}_nofield` : `runtime.db_error.${code}`
  let text = t(key, res.error)
  text = text.replace('{field}', field || '')
  if (code === 'too_long' && res.errorParams?.max) text += t('runtime.db_error.max_suffix', ' (máx. {max})').replace('{max}', String(res.errorParams.max))
  return `${text} ${t('runtime.db_error.nothing_saved', 'Nada foi salvo.')}`
}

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
      if (p.success === false) {
        done({
          success: false,
          error: String(p.error || 'Erro ao salvar o documento.'),
          unsupported: isUnsupportedActionError(p.error),
          ...(typeof p.errorCode === 'string' ? { errorCode: p.errorCode, errorParams: p.errorParams || {} } : {}),
        })
      }
      else {
        const results = Array.isArray(p.data) ? p.data : []
        // "Só gravar após aprovar": o Agente guardou o documento na tarefa e NÃO gravou nada (a linha de retorno traz a marca no lugar do registro)
        const heldMark = results.find((r: any) => r && typeof r === 'object' && (r._bpmHeld || r.row?._bpmHeld))
        done(heldMark ? { success: true, held: true, results: [] } : { success: true, results })
      }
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
