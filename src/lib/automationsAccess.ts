import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Acesso do USUÁRIO FINAL ao módulo Automações (o editor de fluxos). Regra única, usada pelo botão "Automações" das telas e pela
 * própria página /automations: "negado por padrão". Sem login configurado no projeto, todos entram; com login, só quem tem uma sessão
 * e cujo perfil (grupo) tem `can_read = true` explícito na tela "automations".
 * Falhou ao ler qualquer coisa: nega (falha fechada). O dono do projeto (login do MetaBuilder) é tratado à parte, por quem chama.
 */
export async function endUserMayOpenAutomations(
  supabase: Pick<SupabaseClient, 'from'>,
  args: { projectId: string; viewId: string; sessionCookie?: string | null },
): Promise<boolean> {
  try {
    const { data: rawAuthConfig } = await supabase
      .from('project_auth_config')
      .select('*')
      .eq('project_id', args.projectId)
      .maybeSingle()

    const isNoAuth = !rawAuthConfig || (rawAuthConfig as any).auth_type === 'none'
    if (isNoAuth) return true
    if (!args.sessionCookie) return false

    const uiConfig = ((rawAuthConfig as any)?.ui_config || {}) as any
    const clientUser = JSON.parse(decodeURIComponent(args.sessionCookie))
    if (!clientUser || typeof clientUser !== 'object') return false

    let roleId: any = null
    if (uiConfig.sync_legacy_groups) {
      const roleKey = uiConfig.db_user_role_column || 'role_id'
      roleId = clientUser[roleKey]
    }
    if (!roleId) {
      const { data: userRole } = await supabase
        .from('project_user_roles')
        .select('role_id')
        .eq('project_id', args.projectId)
        .eq('external_user_id', clientUser.id?.toString())
        .maybeSingle()
      roleId = (userRole as any)?.role_id
    }
    if (!roleId) return false

    const { data: allowed } = await supabase
      .from('project_role_permissions')
      .select('id')
      .eq('role_id', roleId)
      .eq('view_id', args.viewId)
      .eq('can_read', true)
      .limit(1)
      .maybeSingle()
    return !!allowed
  } catch {
    return false
  }
}

/**
 * GRAVAR fluxos como usuário final: mesma permissão da tela "Automações" (o interruptor do grupo na matriz), mas conferida com a
 * SESSÃO ASSINADA (nunca o cookie de exibição). Mais rígida que abrir a tela: projeto sem login configurado NÃO grava
 * (só o membro do projeto), e visitante anônimo nunca. Falhou ao ler qualquer coisa: nega.
 */
export async function endUserMayEditAutomations(
  supabase: Pick<SupabaseClient, 'from'>,
  args: { projectId: string; session: { sub: string; row?: Record<string, unknown> } | null | undefined },
): Promise<boolean> {
  return sessionHasViewRead(supabase, args, 'automations')
}

/** Tela de sistema "Processos em andamento" (painel somente leitura das aprovações pendentes): o dono liga por perfil na matriz de permissões. */
export const PROCESSES_VIEW_SLUG = 'processes'

/**
 * VER o painel de processos em andamento como usuário final: o interruptor do perfil na matriz (tela "processes"), PADRÃO NEGADO,
 * conferido com a sessão assinada (projeto sem login configurado e visitante anônimo nunca veem; só o membro do projeto, à parte).
 */
export async function endUserMayViewProcesses(
  supabase: Pick<SupabaseClient, 'from'>,
  args: { projectId: string; session: { sub: string; row?: Record<string, unknown> } | null | undefined },
): Promise<boolean> {
  return sessionHasViewRead(supabase, args, PROCESSES_VIEW_SLUG)
}

/** Algum perfil do usuário (da sessão assinada) tem "pode ler" explícito na tela de sistema `slug`? Falhou ao ler: nega. */
async function sessionHasViewRead(
  supabase: Pick<SupabaseClient, 'from'>,
  args: { projectId: string; session: { sub: string; row?: Record<string, unknown> } | null | undefined },
  slug: string,
): Promise<boolean> {
  try {
    const session = args.session
    if (!session || !session.sub || String(session.sub).startsWith('anon:')) return false
    const { data: cfg } = await supabase.from('project_auth_config').select('auth_type, ui_config').eq('project_id', args.projectId).maybeSingle()
    if (!cfg || (cfg as any).auth_type === 'none' || !(cfg as any).auth_type) return false
    const ui = (((cfg as any).ui_config) || {}) as any

    const roleIds = new Set<string>()
    if (ui.sync_legacy_groups) {
      const v = session.row?.[ui.db_user_role_column || 'role_id']
      if (v !== undefined && v !== null && String(v) !== '') roleIds.add(String(v))
    }
    const { data: links } = await supabase.from('project_user_roles').select('role_id').eq('project_id', args.projectId).eq('external_user_id', String(session.sub))
    for (const l of ((links as any[]) || [])) if (l?.role_id) roleIds.add(String(l.role_id))
    if (roleIds.size === 0) return false

    const { data: view } = await supabase.from('ui_views').select('id').eq('project_id', args.projectId).eq('slug', slug).maybeSingle()
    if (!view) return false
    const { data: allowed } = await supabase
      .from('project_role_permissions')
      .select('id')
      .in('role_id', [...roleIds])
      .eq('view_id', (view as any).id)
      .eq('can_read', true)
      .limit(1)
      .maybeSingle()
    return !!allowed
  } catch {
    return false
  }
}
