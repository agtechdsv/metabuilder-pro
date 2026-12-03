import type { SupabaseClient } from '@supabase/supabase-js'
import { cleanFileName, notifyDownloadsScreens } from './automationDownload'
import { getProjectSecretToken, serviceClient, tunnelCall } from './server'

/**
 * Exportação do painel de BI para a Central de Downloads: o NAVEGADOR monta o arquivo (Excel, CSV, JSON ou PDF com a imagem dos gráficos) e
 * o envia a esta rota; o servidor entrega o arquivo ao Agente CLI (que o guarda na pasta de exportações, como as demais exportações) e registra
 * uma linha em `download_jobs` para QUEM PEDIU. Quem pede vem da sessão, nunca do corpo; o Agente só escreve dentro da pasta de exportações.
 *
 * O arquivo viaja por um comando ASSINADO (evento `store_export_file`, só o servidor assina: o navegador não tem como mandá-lo), em pedaços.
 */
export const BI_EXPORT_EVENT = 'store_export_file'
/** Limite do arquivo (o corpo de uma função do servidor aceita até ~4,5 MB). Acima disso o painel baixa direto no navegador. */
export const BI_EXPORT_MAX_BYTES = 4 * 1024 * 1024
export const BI_EXPORT_TYPES = ['xlsx', 'csv', 'json', 'pdf'] as const
export type BiExportType = (typeof BI_EXPORT_TYPES)[number]

export interface BiExportInput { fileName: unknown; fileType: unknown; title?: unknown; count?: unknown; bytes: Uint8Array }
export type BiExportValidation = { ok: true; fileName: string; fileType: BiExportType } | { ok: false; status: number; error: string }

const startsWith = (b: Uint8Array, text: string): boolean => text.split('').every((c, i) => b[i] === c.charCodeAt(0))

/** Confere nome, formato, tamanho e se o conteúdo parece mesmo daquele formato (não se confia só na extensão que o navegador informou). */
export function validateBiExport(input: BiExportInput): BiExportValidation {
  const type = String(input.fileType || '').toLowerCase()
  if (!(BI_EXPORT_TYPES as readonly string[]).includes(type)) return { ok: false, status: 400, error: 'Formato inválido.' }
  const fileType = type as BiExportType
  if (input.bytes.length === 0) return { ok: false, status: 400, error: 'Arquivo vazio.' }
  if (input.bytes.length > BI_EXPORT_MAX_BYTES) return { ok: false, status: 413, error: 'Arquivo grande demais para a Central de Downloads.' }
  let base = cleanFileName(input.fileName).replace(/\.[A-Za-z0-9]+$/, '')
  if (!base) base = 'painel'
  const fileName = `${base.slice(0, 120)}.${fileType}`
  const head = input.bytes.subarray(0, 1000)
  if (fileType === 'xlsx' && !(head[0] === 0x50 && head[1] === 0x4b)) return { ok: false, status: 400, error: 'O arquivo não é um Excel válido.' }
  if (fileType === 'pdf' && !startsWith(head, '%PDF-')) return { ok: false, status: 400, error: 'O arquivo não é um PDF válido.' }
  if ((fileType === 'csv' || fileType === 'json') && head.includes(0)) return { ok: false, status: 400, error: 'O arquivo não é texto.' }
  if (fileType === 'json') {
    try { JSON.parse(new TextDecoder().decode(input.bytes)) } catch { return { ok: false, status: 400, error: 'O arquivo não é um JSON válido.' } }
  }
  return { ok: true, fileName, fileType }
}

export type BiExportResult = { ok: true; fileName: string; workspaceSlug: string; projectSlug: string } | { ok: false; status: number; error: string }

export interface BiExportDeps {
  client?: Pick<SupabaseClient, 'from'>
  token?: (projectId: string) => Promise<string | null>
  call?: (projectId: string, event: string, payload: { queryId: string; [k: string]: any }, opts: { timeoutMs: number; secret: string }) => Promise<any>
  notify?: (projectId: string, userIds: string[]) => Promise<void>
  newId?: () => string
}

export async function deliverBiExport(projectId: string, ownerId: string, input: BiExportInput, deps: BiExportDeps = {}): Promise<BiExportResult> {
  const checked = validateBiExport(input)
  if (!checked.ok) return checked
  const secret = await (deps.token ?? getProjectSecretToken)(projectId)
  if (!secret) return { ok: false, status: 404, error: 'Projeto sem token.' }

  const queryId = (deps.newId ?? (() => crypto.randomUUID()))()
  let reply: any
  try {
    reply = await (deps.call ?? tunnelCall)(projectId, BI_EXPORT_EVENT, {
      queryId,
      fileName: checked.fileName,
      fileType: checked.fileType,
      data: Buffer.from(input.bytes).toString('base64'),
    }, { timeoutMs: 90_000, secret })
  } catch {
    return { ok: false, status: 504, error: 'O Agente não respondeu. Confira se ele está ligado.' }
  }
  if (!reply || reply.success !== true || typeof reply.localPath !== 'string' || !reply.localPath) {
    return { ok: false, status: 502, error: typeof reply?.error === 'string' && reply.error ? reply.error.slice(0, 200) : 'O Agente não conseguiu guardar o arquivo.' }
  }

  const client = deps.client ?? serviceClient()
  const { data: project, error: projectError } = await (client as any).from('projects').select('workspace_id, slug').eq('id', projectId).maybeSingle()
  if (projectError || !project?.workspace_id) return { ok: false, status: 404, error: 'Projeto não encontrado.' }
  const { data: workspace, error: workspaceError } = await (client as any).from('workspaces').select('slug').eq('id', project.workspace_id).maybeSingle()
  if (workspaceError || !workspace?.slug) return { ok: false, status: 404, error: 'Workspace não encontrado.' }

  const count = Number(input.count)
  const row = {
    user_id: ownerId,
    workspace_slug: workspace.slug,
    project_id: projectId,
    view_name: (typeof input.title === 'string' ? input.title.slice(0, 200) : '') || 'BI',
    file_name: checked.fileName,
    file_type: checked.fileType,
    progress: 100,
    status: 'completed',
    record_count: Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0,
    local_path: reply.localPath,
  }
  const { error } = await (client as any).from('download_jobs').insert(row)
  if (error) return { ok: false, status: 502, error: 'Não foi possível registrar o arquivo.' }
  try {
    await (deps.notify ?? notifyDownloadsScreens)(projectId, [ownerId])
  } catch (e: any) {
    console.warn('[biExport] aviso às telas falhou (o arquivo já foi gravado):', e?.message)
  }
  return { ok: true, fileName: checked.fileName, workspaceSlug: workspace.slug, projectSlug: project.slug || '' }
}
