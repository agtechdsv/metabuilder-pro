import { NextRequest, NextResponse } from 'next/server'
import { createClient as createSessionClient } from '@/utils/supabase/server'
import { authorizeProjectActor, authorizeProjectMember, type RelayActor } from '@/lib/tunnel/authorize'
import { RateLimiter } from '@/lib/tunnel/relayPolicy'
import { getProjectSecretToken, serviceClient, tunnelCall } from '@/lib/tunnel/server'
import { endUserMayEditAutomations } from '@/lib/automationsAccess'
import { FLOW_HISTORY_ACTION, duplicateSource, endUserMayDeleteFlow, flowNameTaken, parseFlowRequest } from '@/lib/automationsFlows'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const limiter = new RateLimiter(60, 60_000)
const fail = (status: number, error: string) => NextResponse.json({ success: false, error }, { status })

/** Nome de quem agiu, para o histórico (do login do MetaBuilder ou da sessão do app). */
async function actorLabel(actor: RelayActor): Promise<{ kind: 'member' | 'end_user'; id: string; name: string }> {
  if (actor.kind === 'end_user') {
    const s = actor.session
    return { kind: 'end_user', id: String(s.sub).slice(0, 200), name: String(s.name || s.email || s.sub).slice(0, 200) }
  }
  let name = ''
  try {
    const { data: { user } } = await (await createSessionClient()).auth.getUser()
    name = String(user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email || '')
  } catch { /* sem nome: segue só com o id */ }
  return { kind: 'member', id: actor.userId, name: (name || actor.userId).slice(0, 200) }
}

/**
 * POST /api/automations/flows — cria, edita, publica, renomeia e exclui fluxos de automação.
 * O dono/desenvolvedor (membro do projeto) faz tudo. O usuário final cujo grupo tem a permissão "Automações" cria, edita e publica,
 * e só exclui RASCUNHO (publicado, só o dono ou dev). Quem age vem da SESSÃO (cookie assinado ou login do MetaBuilder), nunca do corpo. Cada ação fica no histórico.
 */
export async function POST(req: NextRequest) {
  try {
    let body: unknown
    try { body = await req.json() } catch { return fail(400, 'Pedido inválido.') }
    const parsed = parseFlowRequest(body)
    if (!parsed.ok) return fail(400, parsed.error)
    const r = parsed.req

    let actor = await authorizeProjectActor(req, r.projectId)
    if (!actor) return fail(401, 'Sessão inválida.')
    // dono que também entrou no app como usuário final: vale como membro (como no relay do túnel)
    if (actor.kind !== 'member') {
      const member = await authorizeProjectMember(r.projectId)
      if (member) actor = member
    }

    const sb = serviceClient()
    if (actor.kind === 'end_user') {
      if (!(await endUserMayEditAutomations(sb, { projectId: r.projectId, session: actor.session }))) {
        return fail(403, 'O seu grupo não tem permissão para editar as automações.')
      }
    }
    const who = await actorLabel(actor)
    if (!limiter.allow(`${r.projectId}:${who.kind}:${who.id}`)) return fail(429, 'Muitas chamadas. Aguarde um instante.')

    let workflowId = r.workflowId
    let workflowName = r.name || ''
    let data: any = null

    if (r.op === 'create') {
      const ins = await sb.from('bpm_workflows').insert({
        project_id: r.projectId, name: r.name, use_case_id: r.useCaseId || null, draft_flow_data: r.flow, is_active: false,
      }).select().single()
      if (ins.error || !ins.data) return fail(422, 'Não foi possível criar o fluxo.')
      data = ins.data
      workflowId = ins.data.id
    } else if (r.op === 'duplicate') {
      // cópia em rascunho: o original tem de ser deste projeto; o nome não pode repetir outro fluxo do projeto
      const src = await sb.from('bpm_workflows').select('id, name, use_case_id, flow_data, draft_flow_data').eq('id', workflowId!).eq('project_id', r.projectId).maybeSingle()
      if (src.error || !src.data) return fail(404, 'Fluxo não encontrado.')
      const flow = duplicateSource(src.data as any)
      if (!flow) return fail(422, 'Este fluxo está vazio: não há o que duplicar.')
      const names = await sb.from('bpm_workflows').select('name').eq('project_id', r.projectId)
      if (flowNameTaken(r.name!, (names.data as any[]) || [])) return fail(409, 'Já existe um fluxo com este nome. Escolha outro.')
      const ins = await sb.from('bpm_workflows').insert({
        project_id: r.projectId, name: r.name, use_case_id: (src.data as any).use_case_id || null, draft_flow_data: flow, is_active: false,
      }).select().single()
      if (ins.error || !ins.data) return fail(422, 'Não foi possível duplicar o fluxo.')
      data = ins.data
      workflowName = r.name || ''
      workflowId = ins.data.id
    } else {
      // o fluxo tem de ser deste projeto (o id vem do navegador)
      const cur = await sb.from('bpm_workflows').select('id, name, is_active, flow_data').eq('id', workflowId!).eq('project_id', r.projectId).maybeSingle()
      if (cur.error || !cur.data) return fail(404, 'Fluxo não encontrado.')
      // excluir: o usuário final só exclui rascunho; depois de publicado, só o dono ou dev
      if (r.op === 'delete' && actor.kind === 'end_user' && !endUserMayDeleteFlow(cur.data as any)) return fail(403, 'Fluxo publicado: só o dono ou o desenvolvedor do projeto exclui.')
      workflowName = r.name || (cur.data as any).name
      const now = new Date().toISOString()
      // ligar/desligar um botão (ação personalizada) ao fluxo: mexe SÓ em linked_bpm_workflows da ação, no caso de uso deste projeto
      if (r.op === 'link_action') {
        const view = await sb.from('ui_views').select('id, layout_config').eq('id', r.viewId!).eq('project_id', r.projectId).maybeSingle()
        if (view.error || !view.data) return fail(404, 'Caso de uso não encontrado.')
        const layout: any = typeof (view.data as any).layout_config === 'string' ? JSON.parse((view.data as any).layout_config) : ((view.data as any).layout_config || {})
        const actions: any[] = Array.isArray(layout.custom_actions) ? layout.custom_actions : []
        const idx = actions.findIndex((a: any) => (a?.id || a?.label) === r.actionId)
        if (idx < 0) return fail(404, 'Botão não encontrado neste caso de uso.')
        const current: string[] = Array.isArray(actions[idx].linked_bpm_workflows) ? actions[idx].linked_bpm_workflows : []
        const next = r.link ? [...new Set([...current, workflowId!])] : current.filter(id => id !== workflowId)
        const newActions = actions.map((a, i) => (i === idx ? { ...a, linked_bpm_workflows: next } : a))
        const upView = await sb.from('ui_views').update({ layout_config: { ...layout, custom_actions: newActions } }).eq('id', r.viewId!).eq('project_id', r.projectId).select('id')
        if (upView.error || !upView.data || upView.data.length === 0) return fail(422, 'Não foi possível gravar o botão.')
        data = { linked: next }
      }
      let upd: any
      if (r.op === 'link_action') upd = null
      else if (r.op === 'save_draft') upd = sb.from('bpm_workflows').update({ draft_flow_data: r.flow, updated_at: now })
      else if (r.op === 'publish') upd = sb.from('bpm_workflows').update({ flow_data: r.flow, draft_flow_data: null, is_active: true, updated_at: now })
      else if (r.op === 'deactivate') upd = sb.from('bpm_workflows').update({ is_active: false, updated_at: now })
      else if (r.op === 'activate') {
        // reativar liga de novo a versão que já estava publicada (o rascunho, se houver, continua rascunho); fluxo nunca publicado não tem o que ligar
        if (!(cur.data as any).flow_data) return fail(422, 'Este fluxo nunca foi publicado: publique-o em vez de reativar.')
        upd = sb.from('bpm_workflows').update({ is_active: true, updated_at: now })
      }
      else if (r.op === 'rename') upd = sb.from('bpm_workflows').update({ name: r.name, updated_at: now })
      else upd = sb.from('bpm_workflows').delete()
      if (upd) {
        const res = await upd.eq('id', workflowId!).eq('project_id', r.projectId).select('id')
        if (res.error || !res.data || res.data.length === 0) return fail(422, 'Não foi possível gravar o fluxo.')
      }
    }

    // histórico: falha ao gravar (tabela ainda não criada) nunca desfaz a operação
    try {
      await sb.from('bpm_workflow_history').insert({
        project_id: r.projectId, workflow_id: workflowId, workflow_name: workflowName || null,
        action: FLOW_HISTORY_ACTION[r.op], actor_kind: who.kind, actor_id: who.id, actor_name: who.name,
      })
    } catch (e: any) { console.warn('[automations/flows] histórico não gravado:', e?.message) }

    // publicar, desativar, reativar e excluir mudam o que roda: o servidor pede ao Agente CLI que recarregue os fluxos (o navegador não assina comandos)
    let notified: boolean | undefined
    if (r.op === 'publish' || r.op === 'delete' || r.op === 'deactivate' || r.op === 'activate') {
      notified = false
      try {
        const token = await getProjectSecretToken(r.projectId)
        if (token) {
          const proj = await sb.from('projects').select('slug').eq('id', r.projectId).maybeSingle()
          // com tópico de resposta privado: o Agente confirma (e não registra "resposta não enviada"); sem resposta no prazo = não avisado
          const reply = await tunnelCall(
            r.projectId,
            'sql_query',
            { queryId: crypto.randomUUID(), action: 'sync_bpm', schemaName: (proj.data as any)?.slug || 'public' },
            { secret: token, timeoutMs: 8000 },
          )
          notified = reply?.success !== false
        }
      } catch (e: any) { console.warn('[automations/flows] CLI não avisado:', e?.message) }
    }

    return NextResponse.json({ success: true, data, notified })
  } catch (error: any) {
    console.error('[automations/flows] erro:', error?.message)
    return fail(500, 'Erro interno no servidor.')
  }
}
