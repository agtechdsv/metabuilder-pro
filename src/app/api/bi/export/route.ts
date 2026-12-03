import { NextResponse, type NextRequest } from 'next/server'
import { RateLimiter } from '@/lib/tunnel/relayPolicy'
import { resolveDownloadOwner } from '@/lib/tunnel/authorize'
import { BI_EXPORT_MAX_BYTES, deliverBiExport } from '@/lib/tunnel/biExportDelivery'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// 10 arquivos por minuto para cada pessoa e projeto: o envio passa pelo Agente do cliente
const limiter = new RateLimiter(10, 60_000)

/**
 * POST /api/bi/export?projectId=...&fileName=...&fileType=xlsx|csv|json|pdf&title=...&count=N — corpo: o arquivo, como bytes.
 * O painel de BI monta o arquivo no navegador; aqui ele vai ao Agente (pasta de exportações) e entra na Central de Downloads de quem pediu.
 * Quem pediu vem da sessão (usuário final do app ou membro do projeto), nunca da URL.
 */
export async function POST(request: NextRequest) {
  const q = request.nextUrl.searchParams
  const projectId = q.get('projectId') || ''
  if (!projectId) return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 })

  const owner = await resolveDownloadOwner(request, projectId)
  if (!owner) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  if ('error' in owner) return NextResponse.json({ error: owner.error }, { status: 400 })
  if (!limiter.allow(`${projectId}:${owner.id}`)) return NextResponse.json({ error: 'Muitas exportações seguidas. Tente em instantes.' }, { status: 429 })

  const declared = Number(request.headers.get('content-length') || 0)
  if (declared > BI_EXPORT_MAX_BYTES) return NextResponse.json({ error: 'Arquivo grande demais para a Central de Downloads.' }, { status: 413 })
  const bytes = new Uint8Array(await request.arrayBuffer())

  const result = await deliverBiExport(projectId, owner.id, { fileName: q.get('fileName'), fileType: q.get('fileType'), title: q.get('title'), count: q.get('count'), bytes })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true, fileName: result.fileName, workspaceSlug: result.workspaceSlug, projectSlug: result.projectSlug })
}
