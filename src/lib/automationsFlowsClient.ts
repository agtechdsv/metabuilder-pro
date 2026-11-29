import type { FlowRequest } from '@/lib/automationsFlows'

export type FlowsBody = Omit<FlowRequest, 'projectId'>

/** Chama a rota de fluxos. Devolve `{ data, notified }`; lança Error com a mensagem do servidor quando falha. */
export async function flowsCall(projectId: string, body: FlowsBody): Promise<{ data: any; notified?: boolean }> {
  const res = await fetch('/api/automations/flows', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, ...body }),
  })
  let json: any = null
  try { json = await res.json() } catch { /* corpo vazio */ }
  if (!res.ok || !json?.success) throw new Error(json?.error || `Não foi possível concluir (HTTP ${res.status}).`)
  return { data: json.data ?? null, notified: json.notified }
}
