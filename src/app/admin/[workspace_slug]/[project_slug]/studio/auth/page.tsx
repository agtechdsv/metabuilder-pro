'use client'

import { useEffect, useState, useCallback, useMemo } from 'react'
import { createClient } from '@/utils/supabase/client'
import { accessLevelOf, rowForLevel, type AccessLevel } from '@/lib/viewAccess'
import { PROCESSES_VIEW_SLUG } from '@/lib/automationsAccess'
import { projectHasApprovals } from '@/lib/approvalsFlag'
import { useParams, useRouter } from 'next/navigation'
import { useTheme } from 'next-themes'
import { 
  ArrowLeft, 
  ShieldCheck, 
  Shield,
  Database, 
  Users, 
  Save, 
  Network,
  Fingerprint,
  Palette,
  Layout,
  Type,
  Image as ImageIcon,
  Zap,
  Search,
  Mail,
  MoreHorizontal,
  UserPlus,
  Trash2,
  Unlock,
  Pencil,
  Check,
  X,
  RefreshCw
} from 'lucide-react'
import { Navbar } from '@/components/layout/Navbar'
import { Breadcrumbs } from '@/components/layout/Breadcrumbs'
import { Footer } from '@/components/layout/Footer'
import { useI18n } from '@/i18n/I18nContext'
import { effectiveAudit } from '@/lib/rowPolicy/audit'
import { useToast } from '@/components/ui/Toast'
import { Modal } from '@/components/ui/Modal'
import { ProjectSecuritySettings } from '@/components/studio/ProjectSecuritySettings'
import { TableAccessMode } from '@/components/studio/TableAccessMode'
import { cleanTableAccessMode } from '@/lib/rowPolicy/policy'

export default function AuthSettingsPage() {
  const { t } = useI18n()
  const params = useParams()
  const router = useRouter()
  const { workspace_slug, project_slug } = params as any

  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [isSuccess, setIsSuccess] = useState(false)
  const [project, setProject] = useState<any>(null)
  const [workspace, setWorkspace] = useState<any>(null)
  const [models, setModels] = useState<any[]>([])
  const [user, setUser] = useState<any>(null)
  const [profile, setProfile] = useState<any>(null)
  
  const [legacyUsers, setLegacyUsers] = useState<any[]>([])
  const [isLoadingUsers, setIsLoadingUsers] = useState(false)
  const [roles, setRoles] = useState<any[]>([])
  const [userRoles, setUserRoles] = useState<any[]>([])
  const [uiViews, setUiViews] = useState<any[]>([])
  const [rolePermissions, setRolePermissions] = useState<any[]>([])
  const [isCreatingRole, setIsCreatingRole] = useState(false)
  const [newRoleName, setNewRoleName] = useState('')
  
  const [authConfig, setAuthConfig] = useState({
    auth_type: 'none',
    db_table_name: '',
    db_email_column: '',
    db_display_name_column: '',
    db_password_column: '',
    db_password_hash_type: 'bcrypt',
    ldap_server_url: '',
    ldap_base_dn: '',
    allow_signup: false,
    sync_legacy_groups: false,
    db_groups_table: '',
    db_groups_name_column: '',
    db_user_groups_type: '1_to_n',
    db_user_role_column: '',
    db_user_roles_table: '',
    db_user_roles_user_id_column: '',
    db_user_roles_role_id_column: ''
  })
  
  const [visualConfig, setVisualConfig] = useState({
    logo_url: '',
    icon_svg: '', 
    primary_color: '#4f46e5',
    bg_color: '#ffffff',
    welcome_title: t('dashboard.projects.studio.auth.default_welcome_title'),
    welcome_desc: t('dashboard.projects.studio.auth.default_welcome_desc'),
    theme: 'dark',
    button_text: t('dashboard.projects.studio.auth.default_button_text'),
    button_color: '#4f46e5',
    email_label: t('dashboard.projects.studio.auth.default_email_label'),
    password_label: t('dashboard.projects.studio.auth.default_pass_label'),
    email_placeholder: t('dashboard.projects.studio.auth.default_email_placeholder'),
    password_placeholder: t('dashboard.projects.studio.auth.default_pass_placeholder'),
    login_tooltip: t('dashboard.projects.studio.auth.default_tooltip')
  })

  const [activeTab, setActiveTab] = useState<'visual' | 'strategy' | 'users' | 'permissions'>('strategy')
  const [usersSubTab, setUsersSubTab] = useState<'list' | 'groups' | 'permissions'>('list')
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null)
  const [editingRoleName, setEditingRoleName] = useState('')
  const [roleToDelete, setRoleToDelete] = useState<{ id: string, name: string } | null>(null)

  const [isUserModalOpen, setIsUserModalOpen] = useState(false)
  const [userFormData, setUserFormData] = useState<any>({})
  const [editingUserId, setEditingUserId] = useState<any>(null)
  const [userToDelete, setUserToDelete] = useState<any>(null)
  const [userSearch, setUserSearch] = useState('')
  const [isSavingUser, setIsSavingUser] = useState(false)

  const supabase = useMemo(() => createClient(), [])
  const { toast } = useToast()
  const { theme: globalTheme } = useTheme()

  const resolvedPreviewTheme = visualConfig.theme === 'auto' ? globalTheme : visualConfig.theme

  useEffect(() => {
    let isMounted = true

    async function loadData() {
      setIsLoading(true)
      try {
        // Resolve Workspace
        const { data: ws, error: wsError } = await supabase
          .from('workspaces')
          .select('*')
          .eq('slug', workspace_slug)
          .maybeSingle()
        
        if (!isMounted) return

        if (wsError) {
          console.error("Erro ao buscar workspace:", wsError)
        }
        if (ws) setWorkspace(ws)

        // Resolve Project (filtrando também por workspace_id para evitar colisão entre workspaces com mesmo slug)
        let projectQuery = supabase
          .from('projects')
          .select('*')
          .eq('slug', project_slug)

        if (ws?.id) {
          projectQuery = projectQuery.eq('workspace_id', ws.id)
        }

        const { data: proj, error: projError } = await projectQuery.maybeSingle()
        
        if (!isMounted) return

        if (projError) {
          console.error("Erro ao buscar projeto:", projError)
        }
        
        if (proj) {
          setProject(proj)

          // Load existing config usando maybeSingle
          const { data: config, error: configError } = await supabase
            .from('project_auth_config')
            .select('*')
            .eq('project_id', proj.id)
            .maybeSingle()

          if (configError) {
            console.error("Erro ao carregar project_auth_config:", configError)
          }

          if (config && isMounted) {
            setAuthConfig({
              ...config,
              allow_signup: config.ui_config?.allow_signup || false,
              sync_legacy_groups: config.ui_config?.sync_legacy_groups || false,
              db_groups_table: config.ui_config?.db_groups_table || '',
              db_groups_name_column: config.ui_config?.db_groups_name_column || '',
              db_user_groups_type: config.ui_config?.db_user_groups_type || '1_to_n',
              db_user_role_column: config.ui_config?.db_user_role_column || '',
              db_user_roles_table: config.ui_config?.db_user_roles_table || '',
              db_user_roles_user_id_column: config.ui_config?.db_user_roles_user_id_column || '',
              db_user_roles_role_id_column: config.ui_config?.db_user_roles_role_id_column || '',
              db_display_name_column: config.ui_config?.db_display_name_column || ''
            })
            if (config.ui_config) {
              setVisualConfig(prev => ({
                ...prev,
                ...config.ui_config
              }))
            }
          }

          // Load models for the "Database" option dropdowns
          const { data: modelsData, error: modelsError } = await supabase
            .from('models')
            .select('*, fields(*)')
            .eq('project_id', proj.id)
          
          if (modelsError) {
            console.error("Erro ao buscar models:", modelsError)
          }
          if (modelsData && isMounted) setModels(modelsData)

          // Load UI Views for Permissions Mapping
          let viewsData: any[] = []
          const { data: dbViews, error: viewsError } = await supabase
            .from('ui_views')
            .select('id, name, slug')
            .eq('project_id', proj.id)

          if (viewsError) {
            console.error("Error fetching views:", viewsError)
          }

          if (dbViews && isMounted) {
            viewsData = [...dbViews]
            // Verifica se "Central de Downloads" com o slug "downloads" já existe
            const hasDownloads = dbViews.some((v: any) => v.slug === 'downloads')
            if (!hasDownloads) {
              // Cria a view "Central de Downloads" automaticamente para o projeto
              const { data: newView, error: insertError } = await supabase
                .from('ui_views')
                .upsert({
                  project_id: proj.id,
                  model_id: null,
                  name: 'Central de Downloads',
                  slug: 'downloads',
                  logic_type: 'personalizado',
                  view_type: 'advanced_use_case',
                  layout_config: { is_active: true }
                }, { onConflict: 'project_id, slug' })
                .select('id, name, slug')
                .single()
              
              if (newView && !insertError) {
                viewsData.push(newView)
              } else if (insertError) {
                console.error("Error inserting default downloads view:", insertError)
              }
            }
            // "Processos em andamento" (painel somente leitura das aprovações): entra na matriz de permissões como a tela de Automações
            // (padrão NEGADO), só em projeto que tem fluxo ativo com "Aguardar aprovação"
            if (!dbViews.some((v: any) => v.slug === PROCESSES_VIEW_SLUG) && await projectHasApprovals(supabase, proj.id)) {
              const { data: pv, error: pvError } = await supabase
                .from('ui_views')
                .upsert({
                  project_id: proj.id,
                  model_id: null,
                  name: 'Processos em andamento',
                  slug: PROCESSES_VIEW_SLUG,
                  logic_type: 'personalizado',
                  view_type: 'system',
                  layout_config: { is_active: true }
                }, { onConflict: 'project_id, slug' })
                .select('id, name, slug')
                .single()
              if (pv && !pvError) viewsData.push(pv)
              else if (pvError) console.error('Error inserting processes view:', pvError)
            }
            setUiViews(viewsData)
          }
        }

        // Fetch User & Profile for Navbar
        const { data: { user: userData }, error: userError } = await supabase.auth.getUser()
        if (userError) {
          console.error("Erro ao buscar usuário logado:", userError)
        }
        if (userData && isMounted) {
          setUser(userData)
          const { data: profData } = await supabase
            .from('profiles')
            .select('*')
            .eq('id', userData.id)
            .maybeSingle()
          if (profData && isMounted) setProfile(profData)
        } else {
          router.replace('/')
          return
        }

        if (ws && proj && userData) {
          const { data: memberData } = await supabase
            .from('workspace_members')
            .select('role')
            .eq('workspace_id', ws.id)
            .eq('user_id', userData.id)
            .maybeSingle()

          const isOwner = userData.id === ws.owner_id
          const userRole = isOwner ? 'owner' : (memberData?.role || 'guest')

          // Para convidados, verifica o nível de acesso global
          let guestAccessLevel: string | null = null
          if (!isOwner) {
            const { data: guestRecord } = await supabase
              .from('owner_guests')
              .select('access_level')
              .eq('user_id', userData.id)
              .maybeSingle()
            guestAccessLevel = guestRecord?.access_level ?? null
          }

          const isGlobalGuest = guestAccessLevel === 'global'

          let canCreate = false
          if (isOwner || isGlobalGuest || userRole === 'admin') {
            canCreate = true
          } else if (userRole === 'developer') {
            const { data: projPerm } = await supabase
              .from('workspace_member_projects')
              .select('can_create')
              .eq('project_id', proj.id)
              .eq('user_id', userData.id)
              .maybeSingle()
            canCreate = projPerm?.can_create === true
          }

          if (!canCreate) {
            toast('Você não tem permissão para acessar esta configuração.', 'error')
            router.replace(`/admin/${workspace_slug}/${project_slug}/studio`)
            return
          }
        }
      } catch (err: any) {
        console.error("Erro ao carregar dados do projeto em auth/page:", err)
        toast('Erro ao carregar dados: ' + (err?.message || 'Erro inesperado'), 'error')
      } finally {
        if (isMounted) {
          setIsLoading(false)
        }
      }
    }

    loadData()

    return () => {
      isMounted = false
    }
  }, [project_slug, workspace_slug, supabase, router, toast])

  const executeTunnelQuery = useCallback((payload: any): Promise<any> => {
    return new Promise((resolve, reject) => {
      if (!project) return reject(new Error('Projeto não definido'))
      const channelName = `tunnel:${project.id}`
      const queryId = crypto.randomUUID()
      let isFinished = false
      const channel = supabase.channel(channelName)

      const cleanup = () => {
        isFinished = true
        try { supabase.removeChannel(channel) } catch(e){}
      }

      channel.on('broadcast', { event: `query_result_${queryId}` }, (response: any) => {
        if (isFinished) return
        cleanup()
        if (response.payload?.success) {
          resolve(response.payload.data)
        } else {
          reject(new Error(response.payload?.error || 'Erro desconhecido'))
        }
      })

      channel.subscribe(async (status: string) => {
        if (status === 'SUBSCRIBED') {
          await channel.send({
            type: 'broadcast', event: 'sql_query',
            payload: { ...payload, queryId, token: project.secret_token }
          })
        }
      })

      setTimeout(() => {
        if (!isFinished) {
          cleanup()
          reject(new Error('Túnel CLI offline ou banco de dados lento. Ligue o MetaBuilder CLI e verifique a conexão.'))
        }
      }, 15000)
    })
  }, [project, supabase])

  const loadLegacyUsers = useCallback(async () => {
    if (!project || !authConfig.db_table_name) return
    setIsLoadingUsers(true)
    
    try {
      const currentModel = models.find(m => m.db_table_name === authConfig.db_table_name)
      const schemaName = currentModel?.db_schema_name || 'public'
      
      const data = await executeTunnelQuery({
        action: 'get_users',
        config: authConfig,
        limit: 100,
        offset: 0,
        schemaName
      })
      
      setLegacyUsers(data || [])
      
      if (authConfig.sync_legacy_groups && authConfig.db_user_groups_type === '1_to_n') {
        const pkField = currentModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
        const mappedUR = (data || []).map((u: any) => ({
          id: 'virtual_' + crypto.randomUUID(),
          external_user_id: u[pkField]?.toString(),
          role_id: u[authConfig.db_user_role_column]?.toString()
        })).filter((ur: any) => ur.role_id)
        setUserRoles(mappedUR)
      }
    } catch (err: any) {
      toast('Erro ao buscar usuários do banco legado: ' + err.message, 'error')
    } finally {
      setIsLoadingUsers(false)
    }
  }, [project, authConfig, models, executeTunnelQuery, toast])

  const loadRolesAndPermissions = useCallback(async () => {
    if (!project) return
    if (authConfig.sync_legacy_groups && authConfig.db_groups_table) {
      try {
        const currentModel = models.find(m => m.db_table_name === authConfig.db_groups_table)
        const schemaName = currentModel?.db_schema_name || 'public'
        const data = await executeTunnelQuery({ action: 'select', table: authConfig.db_groups_table, schemaName, limit: 1000, offset: 0 })
        
        const pkField = currentModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
        const nameField = authConfig.db_groups_name_column || 'name'
        const mappedRoles = data.map((r: any) => ({
          id: r[pkField]?.toString() || crypto.randomUUID(),
          name: r[nameField] || 'Grupo'
        }))
        setRoles(mappedRoles)

        if (mappedRoles.length > 0) {
          // Sincroniza os papéis legados na tabela project_roles do Supabase para evitar erro de Foreign Key
          await supabase.from('project_roles').upsert(
            mappedRoles.map((r: any) => ({ id: r.id, project_id: project.id, name: r.name })),
            { onConflict: 'id' }
          )

          const { data: dbRolePerms } = await supabase.from('project_role_permissions').select('*').in('role_id', mappedRoles.map((r: any) => r.id))
          if (dbRolePerms) setRolePermissions(dbRolePerms)
        }

        if (authConfig.db_user_groups_type === 'n_to_n' && authConfig.db_user_roles_table) {
          const urModel = models.find(m => m.db_table_name === authConfig.db_user_roles_table)
          const urSchemaName = urModel?.db_schema_name || 'public'
          const urData = await executeTunnelQuery({ action: 'select', table: authConfig.db_user_roles_table, schemaName: urSchemaName, limit: 10000, offset: 0 })
          const urPk = urModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
          const mappedUR = urData.map((ur: any) => ({
            id: ur[urPk]?.toString() || crypto.randomUUID(),
            external_user_id: ur[authConfig.db_user_roles_user_id_column]?.toString(),
            role_id: ur[authConfig.db_user_roles_role_id_column]?.toString()
          }))
          setUserRoles(mappedUR)
        }
      } catch(err: any) {
        toast('Erro ao buscar grupos legados: ' + err.message, 'error')
      }
    } else {
      const { data: dbRoles } = await supabase.from('project_roles').select('*').eq('project_id', project.id)
      if (dbRoles) {
        setRoles(dbRoles)
        if (dbRoles.length > 0) {
          const { data: dbRolePerms } = await supabase.from('project_role_permissions').select('*').in('role_id', dbRoles.map((r: any) => r.id))
          if (dbRolePerms) setRolePermissions(dbRolePerms)
        }
      }
      const { data: dbUserRoles } = await supabase.from('project_user_roles').select('*').eq('project_id', project.id)
      if (dbUserRoles) setUserRoles(dbUserRoles)
    }
  }, [project, authConfig, models, executeTunnelQuery, supabase, toast])

  const [isRefreshing, setIsRefreshing] = useState(false)

  const handleRefreshData = async () => {
    setIsRefreshing(true)
    try {
      if (usersSubTab === 'list') {
        if (authConfig.db_table_name) {
          await loadLegacyUsers()
        }
      } else {
        await loadRolesAndPermissions()
      }
      toast('Dados atualizados com sucesso!', 'success')
    } catch (err: any) {
      toast('Erro ao atualizar dados: ' + err.message, 'error')
    } finally {
      setIsRefreshing(false)
    }
  }

  useEffect(() => {
    if (activeTab === 'users' && project) {
      const initLoad = async () => {
        await loadRolesAndPermissions()
        if (authConfig.db_table_name) {
          await loadLegacyUsers()
        }
      }
      initLoad()
    }
  }, [activeTab, project, authConfig.db_table_name, loadRolesAndPermissions, loadLegacyUsers])

  const handleAssignRole = async (externalUserId: string, roleId: string) => {
    if (authConfig.sync_legacy_groups) {
      try {
        if (authConfig.db_user_groups_type === 'n_to_n') {
          const urModel = models.find(m => m.db_table_name === authConfig.db_user_roles_table)
          const urPk = urModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
          const schemaName = urModel?.db_schema_name || 'public'
          const existingUR = userRoles.find(ur => ur.external_user_id === externalUserId.toString())
          
          if (existingUR) {
            await executeTunnelQuery({
              action: 'update',
              table: authConfig.db_user_roles_table,
              schemaName, 
              idColumn: authConfig.db_user_roles_user_id_column, 
              idValue: externalUserId.toString(),
              data: { [authConfig.db_user_roles_role_id_column]: roleId }
            })
          } else {
            await executeTunnelQuery({
              action: 'insert',
              table: authConfig.db_user_roles_table,
              schemaName,
              data: {
                [authConfig.db_user_roles_user_id_column]: externalUserId,
                [authConfig.db_user_roles_role_id_column]: roleId
              }
            })
          }
        } else {
          const uModel = models.find(m => m.db_table_name === authConfig.db_table_name)
          const schemaName = uModel?.db_schema_name || 'public'
          const pkField = uModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
          await executeTunnelQuery({
            action: 'update',
            table: authConfig.db_table_name,
            schemaName, idColumn: pkField, idValue: externalUserId,
            data: { [authConfig.db_user_role_column]: roleId }
          })
        }
        toast('Grupo atualizado com sucesso no banco legado!', 'success')
        setUserRoles(prev => {
          const arr = prev.filter(ur => ur.external_user_id !== externalUserId.toString())
          return [...arr, { id: crypto.randomUUID(), external_user_id: externalUserId.toString(), role_id: roleId }]
        })
      } catch(err: any) {
        toast('Erro ao atualizar grupo legado: ' + err.message, 'error')
      }
    } else {
      const { error } = await supabase.from('project_user_roles').upsert({
        project_id: project.id, external_user_id: externalUserId.toString(), role_id: roleId
      }, { onConflict: 'project_id, external_user_id' })
      if (!error) {
        toast('Grupo atualizado com sucesso!', 'success')
        const { data: dbUserRoles } = await supabase.from('project_user_roles').select('*').eq('project_id', project.id)
        if (dbUserRoles) setUserRoles(dbUserRoles)
      } else {
        toast('Erro ao atualizar grupo: ' + error.message, 'error')
      }
    }
  }

  const handleTogglePermission = async (roleId: string, viewId: string, isAutomations: boolean = false) => {
    const existing = rolePermissions.find(rp => rp.role_id === roleId && rp.view_id === viewId)
    
    try {
      if (isAutomations) {
        // --- LOGIC FOR AUTOMATIONS (DEFAULT DENY) ---
        if (existing) {
          if (existing.can_read === true) {
            // Toggle off -> Delete the explicit allow record
            const { error } = await supabase.from('project_role_permissions').delete().eq('id', existing.id)
            if (error) throw error
            setRolePermissions(prev => prev.filter(rp => rp.id !== existing.id))
            toast('Permissão removida com sucesso!', 'success')
          } else {
            // Toggle on -> Update existing explicit deny to explicit allow
            const { data, error } = await supabase
              .from('project_role_permissions')
              .update({ can_read: true })
              .eq('id', existing.id)
              .select()
              .single()
            if (error) throw error
            setRolePermissions(prev => prev.map(rp => rp.id === existing.id ? data : rp))
            toast('Permissão concedida com sucesso!', 'success')
          }
        } else {
          // Toggle on -> Insert explicit allow
          const { data, error } = await supabase.from('project_role_permissions').insert({
            role_id: roleId,
            view_id: viewId,
            can_read: true
          }).select().single()
          if (error) throw error
          setRolePermissions(prev => [...prev, data])
          toast('Permissão concedida com sucesso!', 'success')
        }
      } else {
        // --- LOGIC FOR NORMAL VIEWS (DEFAULT ALLOW) ---
        if (existing) {
          if (existing.can_read === false) {
            // Toggle on -> Delete the explicit deny record
            const { error } = await supabase.from('project_role_permissions').delete().eq('id', existing.id)
            if (error) throw error
            setRolePermissions(prev => prev.filter(rp => rp.id !== existing.id))
            toast('Permissão concedida com sucesso!', 'success')
          } else {
            // Toggle off -> Update existing explicit allow to explicit deny
            const { data, error } = await supabase
              .from('project_role_permissions')
              .update({ can_read: false })
              .eq('id', existing.id)
              .select()
              .single()
            if (error) throw error
            setRolePermissions(prev => prev.map(rp => rp.id === existing.id ? data : rp))
            toast('Permissão removida com sucesso!', 'success')
          }
        } else {
          // Toggle off -> Insert explicit deny
          const { data, error } = await supabase.from('project_role_permissions').insert({
            role_id: roleId,
            view_id: viewId,
            can_read: false
          }).select().single()
          if (error) throw error
          setRolePermissions(prev => [...prev, data])
          toast('Permissão removida com sucesso!', 'success')
        }
      }
    } catch (err: any) {
      console.error('Unexpected permission toggle error:', err)
      toast('Erro inesperado: ' + (err?.message || err), 'error')
    }
  }

  // Telas normais: nenhum / leitura / escrita. Escrita = sem linha (padrão liberado); veja lib/viewAccess.ts
  const handleSetPermissionLevel = async (roleId: string, viewId: string, level: AccessLevel) => {
    const existing = rolePermissions.find(rp => rp.role_id === roleId && rp.view_id === viewId)
    try {
      const target = rowForLevel(level)
      if (!target) {
        if (existing) {
          const { error } = await supabase.from('project_role_permissions').delete().eq('id', existing.id)
          if (error) throw error
          setRolePermissions(prev => prev.filter(rp => rp.id !== existing.id))
        }
      } else if (existing) {
        const { data, error } = await supabase.from('project_role_permissions').update(target).eq('id', existing.id).select().single()
        if (error) throw error
        setRolePermissions(prev => prev.map(rp => rp.id === existing.id ? data : rp))
      } else {
        const { data, error } = await supabase.from('project_role_permissions').insert({ role_id: roleId, view_id: viewId, ...target }).select().single()
        if (error) throw error
        setRolePermissions(prev => [...prev, data])
      }
      toast(t('access_admin.perm_updated', 'Permissão atualizada com sucesso!'), 'success')
    } catch (err: any) {
      console.error('Unexpected permission level error:', err)
      toast(t('access_admin.perm_error', 'Erro inesperado: ') + (err?.message || err), 'error')
    }
  }

  const handleCreateRole = async () => {
    if (!newRoleName) return
    if (authConfig.sync_legacy_groups) {
      try {
        const rModel = models.find(m => m.db_table_name === authConfig.db_groups_table)
        const schemaName = rModel?.db_schema_name || 'public'
        await executeTunnelQuery({
          action: 'insert', table: authConfig.db_groups_table, schemaName,
          data: { [authConfig.db_groups_name_column]: newRoleName }
        })
        toast('Grupo criado com sucesso no banco legado!', 'success')
        setNewRoleName('')
        setIsCreatingRole(false)
        const data = await executeTunnelQuery({ action: 'select', table: authConfig.db_groups_table, schemaName, limit: 1000, offset: 0 })
        const pkField = rModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
        const mappedRoles = data.map((r: any) => ({
          id: r[pkField]?.toString() || crypto.randomUUID(),
          name: r[authConfig.db_groups_name_column] || 'Grupo'
        }))
        setRoles(mappedRoles)
      } catch(err: any) {
        toast('Erro ao criar grupo legado: ' + err.message, 'error')
      }
    } else {
      const { error } = await supabase.from('project_roles').insert({
        project_id: project.id, name: newRoleName
      })
      if (!error) {
        toast('Grupo criado com sucesso!', 'success')
        setNewRoleName('')
        setIsCreatingRole(false)
        const { data: dbRoles } = await supabase.from('project_roles').select('*').eq('project_id', project.id)
        if (dbRoles) setRoles(dbRoles)
      } else {
        toast('Erro ao criar grupo: ' + error.message, 'error')
      }
    }
  }

  const handleUpdateRole = async (roleId: string, newName: string) => {
    if (!newName) return
    if (authConfig.sync_legacy_groups) {
      try {
        const rModel = models.find(m => m.db_table_name === authConfig.db_groups_table)
        const schemaName = rModel?.db_schema_name || 'public'
        const pkField = rModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
        
        await executeTunnelQuery({
          action: 'update', table: authConfig.db_groups_table, schemaName,
          idColumn: pkField, idValue: roleId,
          data: { [authConfig.db_groups_name_column]: newName }
        })
        toast('Grupo renomeado com sucesso no banco legado!', 'success')
        setEditingRoleId(null)
        const data = await executeTunnelQuery({ action: 'select', table: authConfig.db_groups_table, schemaName, limit: 1000, offset: 0 })
        const mappedRoles = data.map((r: any) => ({
          id: r[pkField]?.toString() || crypto.randomUUID(),
          name: r[authConfig.db_groups_name_column] || 'Grupo'
        }))
        setRoles(mappedRoles)
      } catch(err: any) {
        toast('Erro ao renomear grupo legado: ' + err.message, 'error')
      }
    } else {
      const { error } = await supabase.from('project_roles').update({ name: newName }).eq('id', roleId)
      if (!error) {
        toast('Grupo renomeado com sucesso!', 'success')
        setEditingRoleId(null)
        const { data: dbRoles } = await supabase.from('project_roles').select('*').eq('project_id', project.id)
        if (dbRoles) setRoles(dbRoles)
      } else {
        toast('Erro ao renomear grupo: ' + error.message, 'error')
      }
    }
  }

  const handleDeleteRole = (roleId: string, roleName: string) => {
    setRoleToDelete({ id: roleId, name: roleName })
  }

  const confirmDeleteRole = async () => {
    if (!roleToDelete) return
    const roleId = roleToDelete.id
    
    if (authConfig.sync_legacy_groups) {
      try {
        const rModel = models.find(m => m.db_table_name === authConfig.db_groups_table)
        const schemaName = rModel?.db_schema_name || 'public'
        const pkField = rModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
        
        await supabase.from('project_role_permissions').delete().eq('role_id', roleId)
        await executeTunnelQuery({
          action: 'delete', table: authConfig.db_groups_table, schemaName,
          idColumn: pkField, idValue: roleId
        })
        toast('Grupo excluído com sucesso do banco legado!', 'success')
        const data = await executeTunnelQuery({ action: 'select', table: authConfig.db_groups_table, schemaName, limit: 1000, offset: 0 })
        const mappedRoles = data.map((r: any) => ({
          id: r[pkField]?.toString() || crypto.randomUUID(),
          name: r[authConfig.db_groups_name_column] || 'Grupo'
        }))
        setRoles(mappedRoles)
      } catch(err: any) {
        toast('Erro ao excluir grupo legado: ' + err.message, 'error')
      }
      setRoleToDelete(null)
    } else {
      await supabase.from('project_role_permissions').delete().eq('role_id', roleId)
      await supabase.from('project_user_roles').delete().eq('role_id', roleId)
      
      const { error } = await supabase.from('project_roles').delete().eq('id', roleId)
      if (!error) {
        toast('Grupo excluído com sucesso!', 'success')
        const { data: dbRoles } = await supabase.from('project_roles').select('*').eq('project_id', project.id)
        if (dbRoles) setRoles(dbRoles)
      } else {
        toast('Erro ao excluir grupo: ' + error.message, 'error')
      }
      setRoleToDelete(null)
    }
  }

  // colunas de auditoria (criado/atualizado em/por) são preenchidas pelo servidor/banco: não aparecem nem seguem no formulário
  const authAuditColumns = (): Set<string> => {
    const m = models.find(x => x.db_table_name === authConfig.db_table_name)
    const eff = effectiveAudit((m as any)?.audit_config, (m?.fields || []).map((f: any) => f.db_column_name))
    return new Set(Object.values(eff?.columns || {}).map(c => String(c).toLowerCase()))
  }

  const openCreateUserModal = () => {
    setEditingUserId(null)
    setUserFormData({})
    setIsUserModalOpen(true)
  }

  const openEditUserModal = (user: any) => {
    const selectedModel = models.find(m => m.db_table_name === authConfig.db_table_name)
    const pkField = selectedModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
    setEditingUserId(user[pkField])
    setUserFormData(user)
    setIsUserModalOpen(true)
  }

  const handleSaveUser = async () => {
    setIsSavingUser(true)
    const selectedModel = models.find(m => m.db_table_name === authConfig.db_table_name)
    const pkField = selectedModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'

    try {
      const dataToSave = { ...userFormData }
      for (const col of Object.keys(dataToSave)) if (authAuditColumns().has(col.toLowerCase())) delete dataToSave[col]

      const passwordField = authConfig.db_password_column
      if (passwordField && dataToSave[passwordField] && (!editingUserId || dataToSave[passwordField] !== legacyUsers.find(u => u[pkField] === editingUserId)?.[passwordField])) {
        const hashRes = await fetch('/api/crypto/hash', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: dataToSave[passwordField], type: authConfig.db_password_hash_type || 'plain' })
        })
        if (hashRes.ok) {
          const { hash } = await hashRes.json()
          dataToSave[passwordField] = hash
        }
      }

      // espera a resposta do banco: o aviso de sucesso só aparece se o comando realmente funcionou
      if (editingUserId) {
        delete dataToSave[pkField]
        await executeTunnelQuery({
          action: 'update',
          table: authConfig.db_table_name,
          schemaName: selectedModel?.db_schema_name || 'public',
          idColumn: pkField,
          idValue: editingUserId,
          data: dataToSave,
        })
      } else {
        await executeTunnelQuery({
          action: 'insert',
          table: authConfig.db_table_name,
          schemaName: selectedModel?.db_schema_name || 'public',
          data: dataToSave,
        })
      }
      toast(t('dashboard.projects.studio.toasts.user_save_success'), 'success')
      setIsUserModalOpen(false)
      loadLegacyUsers()
    } catch (err: any) {
      toast(t('dashboard.projects.studio.toasts.user_save_error') + err.message, 'error')
    } finally {
      setIsSavingUser(false)
    }
  }

  const confirmDeleteLegacyUser = async () => {
    if (!userToDelete) return
    const selectedModel = models.find(m => m.db_table_name === authConfig.db_table_name)
    const pkField = selectedModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
    
    try {
      const schemaName = selectedModel?.db_schema_name || 'public'
      const userId = userToDelete[pkField]

      // perfis atribuídos ao usuário (tabela de ligação): saem junto, senão a chave estrangeira impede a exclusão
      if (authConfig.db_user_groups_type === 'n_to_n' && authConfig.db_user_roles_table && authConfig.db_user_roles_user_id_column) {
        const urModel = models.find(m => m.db_table_name === authConfig.db_user_roles_table)
        await executeTunnelQuery({
          action: 'delete',
          table: authConfig.db_user_roles_table,
          schemaName: urModel?.db_schema_name || schemaName,
          idColumn: authConfig.db_user_roles_user_id_column,
          idValue: userId,
        })
      }

      // espera a resposta do banco: o aviso de sucesso só aparece se o usuário foi mesmo excluído
      await executeTunnelQuery({
        action: 'delete',
        table: authConfig.db_table_name,
        schemaName,
        idColumn: pkField,
        idValue: userId,
      })
      toast(t('dashboard.projects.studio.toasts.user_delete_success'), 'success')
      setUserToDelete(null)
      loadLegacyUsers()
    } catch (err: any) {
      const fk = /chave estrangeira|foreign key|ORA-02292|23503/i.test(String(err?.message))
      toast(fk
        ? t('dashboard.projects.studio.toasts.user_delete_fk').replace('{detail}', String(err.message).replace(/^.*?restrição de chave estrangeira /i, '').slice(0, 160))
        : t('dashboard.projects.studio.toasts.user_delete_error') + err.message, 'error')
    }
  }

  const handleSave = async () => {
    if (!project) return
    setIsSaving(true)
    
    try {
      const { error } = await supabase
        .from('project_auth_config')
        .upsert({
          project_id: project.id,
          auth_type: authConfig.auth_type,
          db_table_name: authConfig.db_table_name,
          db_email_column: authConfig.db_email_column,
          db_password_column: authConfig.db_password_column,
          db_password_hash_type: authConfig.db_password_hash_type,
          ldap_server_url: authConfig.ldap_server_url,
          ldap_base_dn: authConfig.ldap_base_dn,
          ui_config: {
            ...visualConfig,
            allow_signup: authConfig.allow_signup,
            sync_legacy_groups: authConfig.sync_legacy_groups,
            db_groups_table: authConfig.db_groups_table,
            db_groups_name_column: authConfig.db_groups_name_column,
            db_user_groups_type: authConfig.db_user_groups_type,
            db_user_role_column: authConfig.db_user_role_column,
            db_user_roles_table: authConfig.db_user_roles_table,
            db_user_roles_user_id_column: authConfig.db_user_roles_user_id_column,
            db_user_roles_role_id_column: authConfig.db_user_roles_role_id_column,
            db_display_name_column: authConfig.db_display_name_column
          }
        }, { onConflict: 'project_id' })

      if (error) throw error
      setIsSuccess(true)
      toast(t('common.success'), 'success')
      setTimeout(() => setIsSuccess(false), 2500)
    } catch (err: any) {
      console.error(err)
      toast(t('dashboard.projects.studio.toasts.error_status') + err.message, 'error')
    } finally {
      setIsSaving(false)
    }
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#050505] flex items-center justify-center text-neutral-900 dark:text-white">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-4 border-indigo-600/20 border-t-indigo-600 rounded-full animate-spin" />
          <span className="text-sm font-semibold">{t('common.loading') || 'Carregando...'}</span>
        </div>
      </div>
    )
  }

  // Helper to get fields of selected table
  const selectedModel = models.find(m => m.db_table_name === authConfig.db_table_name)
  const fields = selectedModel?.fields || []

  return (
    <>
      <Breadcrumbs 
        workspaceName={workspace?.name} 
        workspaceSlug={workspace_slug}
        projectName={project?.name}
        projectSlug={project_slug}
        viewName="Auth"
      />

      <main className="w-full px-10 pt-4 pb-4 space-y-6 flex-grow">
        
        <div className="sticky top-16 z-30 bg-white/80 dark:bg-[#080808]/80 backdrop-blur-xl -mx-10 px-10 py-4 border-b border-neutral-200 dark:border-neutral-800 space-y-4">
          <section className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-indigo-600 rounded-xl text-white shadow-lg shadow-indigo-500/20">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-xl font-black tracking-tight text-neutral-900 dark:text-white">
                  {activeTab === 'permissions' ? 'Segurança e Acesso' : t('dashboard.projects.studio.auth.title')}
                </h2>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 font-medium">
                  {activeTab === 'permissions' ? 'Gerencie papéis, acessos e políticas de segurança do projeto.' : t('dashboard.projects.studio.auth.strategy_desc')}
                </p>
              </div>
            </div>

            {activeTab !== 'permissions' && (
              <button 
                data-help-id="auth.save"
                onClick={handleSave}
                disabled={isSaving}
                className={`flex items-center gap-2 px-6 h-12 rounded-2xl text-[11px] font-black uppercase tracking-widest transition-all ${
                  isSuccess 
                    ? 'bg-green-500 text-white shadow-lg shadow-green-500/20' 
                    : 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-lg shadow-indigo-500/20 active:scale-95 disabled:opacity-50'
                }`}
              >
                {isSaving ? (
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : isSuccess ? (
                  <ShieldCheck className="w-4 h-4" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                {isSaving ? t('common.saving') : isSuccess ? t('common.saved') : t('common.save')}
              </button>
            )}
          </section>

          {/* Tabs */}
          <div data-help-id="auth.tabs" data-help-state={activeTab} className="flex items-center gap-1 bg-neutral-100 dark:bg-neutral-900/50 p-1 rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 w-fit">
            <button 
              data-help-id="auth.tab_permissions" onClick={() => setActiveTab('permissions')}
              className={`flex items-center gap-2 px-6 py-2 rounded-[1rem] text-[10px] font-black uppercase tracking-widest transition-all ${activeTab === 'permissions' ? 'bg-white dark:bg-neutral-800 text-indigo-600 shadow-xl' : 'text-neutral-400 hover:text-neutral-600'}`}
            >
              <Shield className="w-4 h-4" /> Controle de Acesso
            </button>
            <button 
              data-help-id="auth.tab_strategy" onClick={() => setActiveTab('strategy')}
              className={`flex items-center gap-2 px-6 py-2 rounded-[1rem] text-[10px] font-black uppercase tracking-widest transition-all ${activeTab === 'strategy' ? 'bg-white dark:bg-neutral-800 text-indigo-600 shadow-xl' : 'text-neutral-400 hover:text-neutral-600'}`}
            >
              <Fingerprint className="w-4 h-4" /> {t('dashboard.projects.studio.auth.strategy_tab')}
            </button>
            <button 
              data-help-id="auth.tab_visual" onClick={() => setActiveTab('visual')}
              className={`flex items-center gap-2 px-6 py-2 rounded-[1rem] text-[10px] font-black uppercase tracking-widest transition-all ${activeTab === 'visual' ? 'bg-white dark:bg-neutral-800 text-indigo-600 shadow-xl' : 'text-neutral-400 hover:text-neutral-600'}`}
            >
              <Palette className="w-4 h-4" /> {t('dashboard.projects.studio.auth.visual_tab')}
            </button>
            <button 
              data-help-id="auth.tab_users" onClick={() => setActiveTab('users' as any)}
              className={`flex items-center gap-2 px-6 py-2 rounded-[1rem] text-[10px] font-black uppercase tracking-widest transition-all ${activeTab === 'users' ? 'bg-white dark:bg-neutral-800 text-indigo-600 shadow-xl' : 'text-neutral-400 hover:text-neutral-600'}`}
            >
              <Users className="w-4 h-4" /> {t('dashboard.projects.studio.auth.users_tab') || 'Usuários'}
            </button>
          </div>
        </div>
        {activeTab === 'permissions' ? (
          <div className="bg-white dark:bg-neutral-900/30 p-8 border border-neutral-200 dark:border-neutral-800 rounded-[2rem] shadow-sm animate-in fade-in duration-300 pb-20">
            {project && (
              <ProjectSecuritySettings 
                project={project}
                canEdit={true}
              />
            )}
            <TableAccessMode
              tables={models.map(m => m.db_table_name).filter(Boolean)}
              value={cleanTableAccessMode((visualConfig as any).table_access)}
              onChange={v => setVisualConfig((prev: any) => ({ ...prev, table_access: v }))}
              onSave={handleSave}
              saving={isSaving}
              saved={isSuccess}
            />
          </div>
        ) : activeTab === 'strategy' ? (
          <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div data-help-id="auth.strategies" data-help-state={String(authConfig.auth_type)} className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <button 
                data-help-id="auth.strategy_managed" onClick={() => setAuthConfig({...authConfig, auth_type: 'managed'})}
                className={`p-6 border-2 rounded-[2rem] text-left transition-all group relative overflow-hidden ${authConfig.auth_type === 'managed' ? 'border-indigo-600 bg-indigo-600/5 shadow-2xl shadow-indigo-500/10' : 'bg-white dark:bg-neutral-900/30 border-neutral-100 dark:border-neutral-800/50 hover:border-neutral-200 dark:hover:border-neutral-700'}`}
              >
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center mb-4 transition-all shadow-sm ${authConfig.auth_type === 'managed' ? 'bg-indigo-600 text-white' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-400'}`}>
                  <Users className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-lg mb-2 text-neutral-900 dark:text-white">{t('dashboard.projects.studio.auth.managed_title')}</h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">{t('dashboard.projects.studio.auth.managed_desc')}</p>
              </button>

              <button 
                data-help-id="auth.strategy_database" onClick={() => setAuthConfig({...authConfig, auth_type: 'database'})}
                className={`p-6 border-2 rounded-[2rem] text-left transition-all group relative overflow-hidden ${authConfig.auth_type === 'database' ? 'border-indigo-600 bg-indigo-600/5 shadow-2xl shadow-indigo-500/10' : 'bg-white dark:bg-neutral-900/30 border-neutral-100 dark:border-neutral-800/50 hover:border-neutral-200 dark:hover:border-neutral-700'}`}
              >
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center mb-4 transition-all shadow-sm ${authConfig.auth_type === 'database' ? 'bg-indigo-600 text-white' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-400'}`}>
                  <Database className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-lg mb-2 text-neutral-900 dark:text-white">{t('dashboard.projects.studio.auth.database_title')}</h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">{t('dashboard.projects.studio.auth.database_desc')}</p>
              </button>

              <button 
                data-help-id="auth.strategy_ldap" onClick={() => setAuthConfig({...authConfig, auth_type: 'ldap'})}
                className={`p-6 border-2 rounded-[2rem] text-left transition-all group relative overflow-hidden ${authConfig.auth_type === 'ldap' ? 'border-indigo-600 bg-indigo-600/5 shadow-2xl shadow-indigo-500/10' : 'bg-white dark:bg-neutral-900/30 border-neutral-100 dark:border-neutral-800/50 hover:border-neutral-200 dark:hover:border-neutral-700'}`}
              >
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center mb-4 transition-all shadow-sm ${authConfig.auth_type === 'ldap' ? 'bg-indigo-600 text-white' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-400'}`}>
                  <Network className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-lg mb-2 text-neutral-900 dark:text-white">{t('dashboard.projects.studio.auth.ldap_title')}</h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">{t('dashboard.projects.studio.auth.ldap_desc')}</p>
              </button>

              <button 
                data-help-id="auth.strategy_none" onClick={() => setAuthConfig({...authConfig, auth_type: 'none'})}
                className={`p-6 border-2 rounded-[2rem] text-left transition-all group relative overflow-hidden ${authConfig.auth_type === 'none' ? 'border-indigo-600 bg-indigo-600/5 shadow-2xl shadow-indigo-500/10' : 'bg-white dark:bg-neutral-900/30 border-neutral-100 dark:border-neutral-800/50 hover:border-neutral-200 dark:hover:border-neutral-700'}`}
              >
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center mb-4 transition-all shadow-sm ${authConfig.auth_type === 'none' ? 'bg-indigo-600 text-white' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-400'}`}>
                  <Unlock className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-lg mb-2 text-neutral-900 dark:text-white">{t('dashboard.projects.studio.auth.none_title')}</h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">{t('dashboard.projects.studio.auth.none_desc')}</p>
              </button>
            </div>

            <div className="bg-neutral-50 dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 p-6 rounded-[2rem] space-y-6">
              <div data-help-id="auth.signup" className="flex items-center justify-between p-4 bg-white dark:bg-neutral-900 rounded-2xl border border-neutral-100 dark:border-neutral-800">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-indigo-500/10 rounded-lg text-indigo-600">
                    <UserPlus className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-neutral-900 dark:text-white">{t('dashboard.projects.studio.auth.allow_signup')}</h4>
                    <p className="text-[10px] text-neutral-500 dark:text-neutral-400">{t('dashboard.projects.studio.auth.allow_signup_desc')}</p>
                  </div>
                </div>
                <button 
                  onClick={() => setAuthConfig({...authConfig, allow_signup: !authConfig.allow_signup})}
                  className={`w-12 h-6 rounded-full transition-all relative ${authConfig.allow_signup ? 'bg-indigo-600' : 'bg-neutral-300 dark:bg-neutral-800'}`}
                >
                  <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${authConfig.allow_signup ? 'left-7' : 'left-1'}`} />
                </button>
              </div>

              {authConfig.auth_type === 'managed' && (
                <div data-help-id="auth.managed_panel" className="flex flex-col items-center justify-center text-center space-y-4 py-8">
                  <ShieldCheck className="w-20 h-20 text-indigo-500/30" />
                  <div>
                    <h3 className="text-2xl font-black text-neutral-900 dark:text-white">{t('dashboard.projects.studio.auth.managed_ready')}</h3>
                    <p className="text-neutral-500 dark:text-neutral-400 max-w-md mt-2">{t('dashboard.projects.studio.auth.managed_ready_desc')}</p>
                  </div>
                </div>
              )}

              {authConfig.auth_type === 'none' && (
                <div data-help-id="auth.none_panel" className="flex flex-col items-center justify-center text-center space-y-4 py-8 animate-in fade-in duration-300">
                  <Unlock className="w-20 h-20 text-amber-500/30" />
                  <div>
                    <h3 className="text-2xl font-black text-neutral-900 dark:text-white">{t('dashboard.projects.studio.auth.none_ready')}</h3>
                    <p className="text-neutral-500 dark:text-neutral-400 max-w-md mt-2">{t('dashboard.projects.studio.auth.none_ready_desc')}</p>
                  </div>
                </div>
              )}

              {authConfig.auth_type === 'database' && (
                <div className="space-y-6 animate-in fade-in duration-300">
                  <h3 className="text-lg font-bold border-b border-neutral-200 dark:border-neutral-800 pb-3 text-neutral-900 dark:text-white">{t('dashboard.projects.studio.auth.table_mapping')}</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.user_table')}</label>
                      <select 
                        data-help-id="auth.db_table" value={authConfig.db_table_name || ''}
                        onChange={(e) => setAuthConfig({...authConfig, db_table_name: e.target.value})}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                      >
                        <option value="">{t('dashboard.projects.studio.auth.select_table')}</option>
                        {models.map(m => (
                          <option key={m.id} value={m.db_table_name}>{m.db_table_name}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.email_column')}</label>
                      <select 
                        data-help-id="auth.db_email" value={authConfig.db_email_column || ''}
                        onChange={(e) => setAuthConfig({...authConfig, db_email_column: e.target.value})}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                      >
                        <option value="">Selecione o campo...</option>
                        {fields.map((f: any) => (
                          <option key={f.id} value={f.name || f.db_column_name}>
                            {f.label || f.name || f.db_column_name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">Coluna de Exibição (Opcional)</label>
                      <select 
                        data-help-id="auth.db_display" value={authConfig.db_display_name_column || ''}
                        onChange={(e) => setAuthConfig({...authConfig, db_display_name_column: e.target.value})}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                      >
                        <option value="">(Padrão Automático)</option>
                        {fields.map((f: any) => (
                          <option key={f.id} value={f.name || f.db_column_name}>
                            {f.label || f.name || f.db_column_name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.pass_column')}</label>
                      <select 
                        data-help-id="auth.db_password" value={authConfig.db_password_column || ''}
                        onChange={(e) => setAuthConfig({...authConfig, db_password_column: e.target.value})}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                      >
                        <option value="">Selecione o campo...</option>
                        {fields.map((f: any) => (
                          <option key={f.id} value={f.name || f.db_column_name}>
                            {f.label || f.name || f.db_column_name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.hash_format')}</label>
                      <select 
                        data-help-id="auth.db_hash" value={authConfig.db_password_hash_type || 'bcrypt'}
                        onChange={(e) => setAuthConfig({...authConfig, db_password_hash_type: e.target.value})}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                      >
                        <option value="bcrypt">{t('dashboard.projects.studio.auth.bcrypt')}</option>
                        <option value="md5">{t('dashboard.projects.studio.auth.md5')}</option>
                        <option value="sha256">{t('dashboard.projects.studio.auth.sha256')}</option>
                        <option value="plain">{t('dashboard.projects.studio.auth.plain')}</option>
                      </select>
                    </div>
                  </div>

                  {/* Legacy Groups Sync */}
                  <div className="pt-6 border-t border-neutral-200 dark:border-neutral-800 space-y-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <h4 className="text-sm font-bold text-neutral-900 dark:text-white">Sincronizar Grupos de Acesso Legado</h4>
                        <p className="text-[10px] text-neutral-500 dark:text-neutral-400">Permite gerenciar as roles de usuários vindas do seu banco de dados atual.</p>
                      </div>
                      <button 
                        data-help-id="auth.legacy_sync" onClick={() => setAuthConfig({...authConfig, sync_legacy_groups: !authConfig.sync_legacy_groups})}
                        className={`w-12 h-6 rounded-full transition-all relative ${authConfig.sync_legacy_groups ? 'bg-indigo-600' : 'bg-neutral-300 dark:bg-neutral-800'}`}
                      >
                        <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${authConfig.sync_legacy_groups ? 'left-7' : 'left-1'}`} />
                      </button>
                    </div>

                    {authConfig.sync_legacy_groups && (
                      <div data-help-id="auth.legacy_sync_panel" className="grid grid-cols-1 md:grid-cols-2 gap-8 bg-neutral-100 dark:bg-neutral-900/50 p-6 rounded-2xl border border-neutral-200 dark:border-neutral-800">
                        <div data-help-id="auth.legacy_groups_fields" className="md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-8">
                        <div className="space-y-3">
                          <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">Tabela de Grupos/Roles</label>
                          <select 
                            value={authConfig.db_groups_table || ''}
                            onChange={(e) => setAuthConfig({...authConfig, db_groups_table: e.target.value})}
                            className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                          >
                            <option value="">Selecione a tabela...</option>
                            {models.map(m => (
                              <option key={m.id} value={m.db_table_name}>{m.db_table_name}</option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-3">
                          <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">Coluna de Nome do Grupo</label>
                          <select 
                            value={authConfig.db_groups_name_column || ''}
                            onChange={(e) => setAuthConfig({...authConfig, db_groups_name_column: e.target.value})}
                            className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                          >
                            <option value="">Selecione a coluna...</option>
                            {models.find(m => m.db_table_name === authConfig.db_groups_table)?.fields?.map((f: any) => (
                              <option key={f.id} value={f.name || f.db_column_name}>
                                {f.label || f.name || f.db_column_name}
                              </option>
                            ))}
                          </select>
                        </div>
                        </div>
                        <div className="space-y-3 md:col-span-2">
                          <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">Tipo de Relacionamento (Com Usuário)</label>
                          <select 
                            data-help-id="auth.legacy_rel_type" value={authConfig.db_user_groups_type || '1_to_n'}
                            onChange={(e) => setAuthConfig({...authConfig, db_user_groups_type: e.target.value})}
                            className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                          >
                            <option value="1_to_n">Coluna direta na Tabela de Usuários (Ex: role_id)</option>
                            <option value="n_to_n">Tabela Intermediária (Ex: user_roles) N:N</option>
                          </select>
                        </div>

                        {authConfig.db_user_groups_type === '1_to_n' && (
                          <div data-help-id="auth.legacy_rel_fields" className="space-y-3 md:col-span-2">
                            <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">Coluna de Grupo na Tabela Usuários</label>
                            <select 
                              value={authConfig.db_user_role_column || ''}
                              onChange={(e) => setAuthConfig({...authConfig, db_user_role_column: e.target.value})}
                              className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                            >
                              <option value="">Selecione a coluna...</option>
                              {models.find(m => m.db_table_name === authConfig.db_table_name)?.fields?.map((f: any) => (
                                <option key={f.id} value={f.name || f.db_column_name}>
                                  {f.label || f.name || f.db_column_name}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        {authConfig.db_user_groups_type === 'n_to_n' && (
                          <div data-help-id="auth.legacy_rel_fields" className="md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-8">
                            <div className="space-y-3 md:col-span-2">
                              <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">Tabela de Relacionamento (N:N)</label>
                              <select 
                                value={authConfig.db_user_roles_table || ''}
                                onChange={(e) => setAuthConfig({...authConfig, db_user_roles_table: e.target.value})}
                                className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                              >
                                <option value="">Selecione a tabela...</option>
                                {models.map(m => (
                                  <option key={m.id} value={m.db_table_name}>{m.db_table_name}</option>
                                ))}
                              </select>
                            </div>
                            <div className="space-y-3">
                              <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">Coluna de User ID</label>
                              <select 
                                value={authConfig.db_user_roles_user_id_column || ''}
                                onChange={(e) => setAuthConfig({...authConfig, db_user_roles_user_id_column: e.target.value})}
                                className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                              >
                                <option value="">Selecione a coluna...</option>
                                {models.find(m => m.db_table_name === authConfig.db_user_roles_table)?.fields?.map((f: any) => (
                                  <option key={f.id} value={f.name || f.db_column_name}>
                                    {f.label || f.name || f.db_column_name}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="space-y-3">
                              <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">Coluna de Role ID</label>
                              <select 
                                value={authConfig.db_user_roles_role_id_column || ''}
                                onChange={(e) => setAuthConfig({...authConfig, db_user_roles_role_id_column: e.target.value})}
                                className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none focus:border-indigo-500 text-sm font-bold shadow-sm"
                              >
                                <option value="">Selecione a coluna...</option>
                                {models.find(m => m.db_table_name === authConfig.db_user_roles_table)?.fields?.map((f: any) => (
                                  <option key={f.id} value={f.name || f.db_column_name}>
                                    {f.label || f.name || f.db_column_name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {authConfig.auth_type === 'ldap' && (
                <div className="space-y-6 animate-in fade-in duration-300">
                  <h3 className="text-lg font-bold border-b border-neutral-200 dark:border-neutral-800 pb-3 text-neutral-900 dark:text-white">{t('dashboard.projects.studio.auth.ldap_config')}</h3>
                  <div data-help-id="auth.ldap_info" className="bg-indigo-50 dark:bg-indigo-900/10 border border-indigo-100 dark:border-indigo-800/30 rounded-2xl p-6 flex gap-4">
                    <div className="p-3 bg-indigo-100 dark:bg-indigo-900/50 rounded-xl h-fit text-indigo-600 dark:text-indigo-400 flex-shrink-0">
                      <ShieldCheck className="w-6 h-6" />
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-neutral-900 dark:text-white mb-2">Configuração via metabuilder.config.json</h4>
                      <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                        Por questões de segurança corporativa e proteção de dados sensíveis da sua rede, as credenciais e configurações de conexão do Active Directory / LDAP (como URL e Base DN) não são solicitadas via interface web.
                        <br /><br />
                        Para realizar esta integração com segurança, configure o bloco <code className="font-mono text-[10px] bg-white/50 dark:bg-black/30 border border-indigo-200 dark:border-indigo-800 px-1.5 py-0.5 rounded text-indigo-700 dark:text-indigo-300">ldap</code> no arquivo <code className="font-mono text-[10px] bg-white/50 dark:bg-black/30 border border-indigo-200 dark:border-indigo-800 px-1.5 py-0.5 rounded text-indigo-700 dark:text-indigo-300">metabuilder.config.json</code> do Agente CLI.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : activeTab === 'visual' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
            {/* Coluna de Configurações (8/12) */}
            <div className="lg:col-span-7 space-y-4 pb-20">
              
              {/* Branding e Identidade */}
              <div data-help-id="auth.visual_identity" className="space-y-4 p-6 bg-white dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-[2rem]">
                <div className="flex items-center gap-3 mb-2">
                  <div className="p-1.5 bg-indigo-500/10 rounded-lg text-indigo-600">
                    <Layout className="w-4 h-4" />
                  </div>
                  <h3 className="font-black uppercase tracking-widest text-[10px] text-neutral-400">{t('dashboard.projects.studio.auth.identity_logo')}</h3>
                </div>
                
                <div className="space-y-6">
                  <div className="grid grid-cols-2 gap-6">
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.logo_url')}</label>
                      <input 
                        type="text"
                        value={visualConfig.logo_url || ''}
                        onChange={e => setVisualConfig({...visualConfig, logo_url: e.target.value})}
                        placeholder="https://..."
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none text-sm font-bold"
                      />
                    </div>
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.icon_svg')}</label>
                      <input 
                        type="text"
                        value={visualConfig.icon_svg || ''}
                        onChange={e => setVisualConfig({...visualConfig, icon_svg: e.target.value})}
                        placeholder={t('dashboard.projects.icon_placeholder')}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none text-[10px] font-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-6">
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.primary_color')}</label>
                      <div className="flex items-center gap-3 bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3">
                        <input 
                          type="color"
                          value={visualConfig.primary_color}
                          onChange={e => setVisualConfig({...visualConfig, primary_color: e.target.value})}
                          className="w-6 h-6 rounded-md cursor-pointer bg-transparent"
                        />
                        <span className="text-xs font-mono font-bold uppercase">{visualConfig.primary_color}</span>
                      </div>
                    </div>
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.default_theme')}</label>
                      <select 
                        value={visualConfig.theme || 'dark'}
                        onChange={e => setVisualConfig({...visualConfig, theme: e.target.value})}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 text-sm font-bold outline-none"
                      >
                        <option value="dark">{t('dashboard.projects.studio.auth.dark_mode')}</option>
                        <option value="light">{t('dashboard.projects.studio.auth.light_mode')}</option>
                        <option value="auto">{t('dashboard.projects.studio.auth.auto_mode')}</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              {/* Messaging */}
              <div data-help-id="auth.visual_texts" className="space-y-4 p-6 bg-white dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-[2rem]">
                <div className="flex items-center gap-3 mb-2">
                  <div className="p-1.5 bg-indigo-500/10 rounded-lg text-indigo-600">
                    <Type className="w-4 h-4" />
                  </div>
                  <h3 className="font-black uppercase tracking-widest text-[10px] text-neutral-400">{t('dashboard.projects.studio.auth.welcome_texts')}</h3>
                </div>

                <div className="space-y-6">
                  <div className="space-y-3">
                    <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.title_label')}</label>
                    <input 
                      type="text"
                      value={visualConfig.welcome_title || ''}
                      onChange={e => setVisualConfig({...visualConfig, welcome_title: e.target.value})}
                      className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none text-sm font-bold"
                    />
                  </div>
                  <div className="space-y-3">
                    <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.desc_label')}</label>
                    <textarea 
                      value={visualConfig.welcome_desc || ''}
                      onChange={e => setVisualConfig({...visualConfig, welcome_desc: e.target.value})}
                      className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none text-sm font-bold min-h-[60px] resize-none"
                    />
                  </div>
                </div>
              </div>

              {/* Form Fields & Tooltips */}
              <div data-help-id="auth.visual_fields" className="space-y-4 p-6 bg-white dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-[2rem]">
                <div className="flex items-center gap-3 mb-2">
                  <div className="p-1.5 bg-indigo-500/10 rounded-lg text-indigo-600">
                    <Fingerprint className="w-4 h-4" />
                  </div>
                  <h3 className="font-black uppercase tracking-widest text-[10px] text-neutral-400">{t('dashboard.projects.studio.auth.fields_tooltips')}</h3>
                </div>

                <div className="grid grid-cols-2 gap-8">
                  <div className="space-y-6">
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.email_label')}</label>
                      <input 
                        type="text"
                        value={visualConfig.email_label || ''}
                        onChange={e => setVisualConfig({...visualConfig, email_label: e.target.value})}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none text-sm font-bold"
                      />
                    </div>
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.email_placeholder')}</label>
                      <input 
                        type="text"
                        value={visualConfig.email_placeholder || ''}
                        onChange={e => setVisualConfig({...visualConfig, email_placeholder: e.target.value})}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none text-sm font-bold"
                      />
                    </div>
                  </div>
                  <div className="space-y-6">
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.pass_label')}</label>
                      <input 
                        type="text"
                        value={visualConfig.password_label || ''}
                        onChange={e => setVisualConfig({...visualConfig, password_label: e.target.value})}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none text-sm font-bold"
                      />
                    </div>
                    <div className="space-y-3">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.pass_placeholder')}</label>
                      <input 
                        type="text"
                        value={visualConfig.password_placeholder || ''}
                        onChange={e => setVisualConfig({...visualConfig, password_placeholder: e.target.value})}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none text-sm font-bold"
                      />
                    </div>
                  </div>
                </div>
                <div className="space-y-3">
                  <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.help_message')}</label>
                  <input 
                    type="text"
                    value={visualConfig.login_tooltip || ''}
                    onChange={e => setVisualConfig({...visualConfig, login_tooltip: e.target.value})}
                    className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none text-sm font-bold"
                  />
                </div>
              </div>

              {/* Botão de Ação */}
              <div data-help-id="auth.visual_button" className="space-y-4 p-6 bg-white dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-[2rem]">
                <div className="flex items-center gap-3 mb-2">
                  <div className="p-1.5 bg-indigo-500/10 rounded-lg text-indigo-600">
                    <Zap className="w-4 h-4" />
                  </div>
                  <h3 className="font-black uppercase tracking-widest text-[10px] text-neutral-400">{t('dashboard.projects.studio.auth.main_button')}</h3>
                </div>

                <div className="grid grid-cols-2 gap-8">
                  <div className="space-y-3">
                    <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">Texto do Botão</label>
                    <input 
                      type="text"
                      value={visualConfig.button_text || ''}
                      onChange={e => setVisualConfig({...visualConfig, button_text: e.target.value})}
                      className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 outline-none text-sm font-bold"
                    />
                  </div>
                  <div className="space-y-3">
                    <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">{t('dashboard.projects.studio.auth.button_color')}</label>
                    <div className="flex items-center gap-3 bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3">
                      <input 
                        type="color"
                        value={visualConfig.button_color}
                        onChange={e => setVisualConfig({...visualConfig, button_color: e.target.value})}
                        className="w-6 h-6 rounded-md cursor-pointer bg-transparent"
                      />
                      <span className="text-xs font-mono font-bold uppercase">{visualConfig.button_color}</span>
                    </div>
                  </div>
                </div>
              </div>

            </div>

            {/* Coluna de Preview (5/12) */}
            <div data-help-id="auth.visual_preview" className="lg:col-span-5 relative">
              <div className="sticky top-[180px] space-y-4">
                <div className="flex items-center justify-between px-6">
                  <h3 className="text-[10px] font-black uppercase tracking-widest text-neutral-400">{t('dashboard.projects.studio.auth.live_preview')}</h3>
                  <div className="flex items-center gap-2">
                    <div className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse"></div>
                    <span className="text-[9px] font-bold text-green-500 uppercase tracking-tighter">{t('dashboard.projects.studio.auth.synchronized')}</span>
                  </div>
                </div>

                {/* Card de Preview Simulando a Tela de Login */}
                <div className={`w-full min-h-[500px] rounded-[2.5rem] overflow-hidden border shadow-2xl relative flex flex-col transition-all duration-500 ${
                  resolvedPreviewTheme === 'dark' 
                    ? 'bg-[#050505] text-white border-neutral-800' 
                    : 'bg-white text-black border-neutral-200'
                }`}>
                  {/* Background sutil com gradiente da cor primária */}
                  <div className="absolute inset-0 opacity-[0.05]" style={{ background: `radial-gradient(circle at top right, ${visualConfig.primary_color}, transparent)` }}></div>
                  
                  <div className="relative z-10 p-8 flex-1 flex flex-col">
                    {/* Logo/Icon */}
                    <div className="mb-8 flex justify-center">
                      {visualConfig.logo_url ? (
                        <img src={visualConfig.logo_url} alt="Logo" className="max-h-16 w-auto object-contain" />
                      ) : visualConfig.icon_svg ? (
                        <div 
                          className="w-16 h-16 flex items-center justify-center transition-all" 
                          style={{ color: visualConfig.primary_color }}
                          dangerouslySetInnerHTML={{ __html: visualConfig.icon_svg }} 
                        />
                      ) : (
                        <div 
                          className="w-16 h-16 rounded-2xl flex items-center justify-center text-white shadow-xl"
                          style={{ backgroundColor: visualConfig.primary_color }}
                        >
                          <ShieldCheck className="w-8 h-8" />
                        </div>
                      )}
                    </div>

                    <div className="text-center space-y-2 mb-6">
                      <h4 className="text-2xl font-black tracking-tight">{visualConfig.welcome_title}</h4>
                      <p className={`text-xs leading-relaxed px-4 ${resolvedPreviewTheme === 'dark' ? 'text-neutral-400' : 'text-neutral-500'}`}>{visualConfig.welcome_desc}</p>
                    </div>

                    <div className="w-full space-y-4 text-left">
                      <div className="space-y-1.5">
                        <label className="text-[9px] font-black uppercase tracking-widest text-neutral-400 ml-1">{visualConfig.email_label}</label>
                        <div className={`w-full h-11 border rounded-xl px-4 flex items-center text-xs text-neutral-400 transition-colors ${
                          resolvedPreviewTheme === 'dark' 
                            ? 'bg-neutral-900 border-neutral-800' 
                            : 'bg-neutral-100 border-neutral-200'
                        }`}>
                          {visualConfig.email_placeholder}
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-[9px] font-black uppercase tracking-widest text-neutral-400 ml-1">{visualConfig.password_label}</label>
                        <div className={`w-full h-11 border rounded-xl px-4 flex items-center text-xs text-neutral-400 transition-colors ${
                          resolvedPreviewTheme === 'dark' 
                            ? 'bg-neutral-900 border-neutral-800' 
                            : 'bg-neutral-100 border-neutral-200'
                        }`}>
                          {visualConfig.password_placeholder}
                        </div>
                      </div>
                    </div>

                    <div className="mt-8">
                      <button 
                        className="w-full py-4 rounded-xl text-[10px] font-black uppercase tracking-widest text-white shadow-2xl transition-all hover:brightness-110 active:scale-[0.98]"
                        style={{ 
                          backgroundColor: visualConfig.button_color || visualConfig.primary_color,
                          boxShadow: `0 8px 25px -8px ${visualConfig.button_color || visualConfig.primary_color}66`
                        }}
                      >
                        {visualConfig.button_text}
                      </button>

                      <div className="mt-8 flex justify-center items-center gap-2">
                        <div className={`w-8 h-px ${resolvedPreviewTheme === 'dark' ? 'bg-neutral-800' : 'bg-neutral-200'}`}></div>
                        <p className="text-[10px] font-black uppercase tracking-tighter text-neutral-400">
                          {visualConfig.login_tooltip}
                        </p>
                        <div className={`w-8 h-px ${resolvedPreviewTheme === 'dark' ? 'bg-neutral-800' : 'bg-neutral-200'}`}></div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div data-help-id="auth.users_subtabs" data-help-state={usersSubTab} className="flex items-center gap-2 bg-neutral-100 dark:bg-neutral-900/50 p-1 rounded-2xl border border-neutral-200 dark:border-neutral-800">
                  <button 
                    data-help-id="auth.users_sub_list" onClick={() => setUsersSubTab('list')}
                    className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${usersSubTab === 'list' ? 'bg-white dark:bg-neutral-800 text-indigo-600 shadow-sm' : 'text-neutral-500 hover:text-neutral-700'}`}
                  >
                    Lista de Usuários
                  </button>
                  <button 
                    data-help-id="auth.users_sub_groups" onClick={() => setUsersSubTab('groups')}
                    className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${usersSubTab === 'groups' ? 'bg-white dark:bg-neutral-800 text-indigo-600 shadow-sm' : 'text-neutral-500 hover:text-neutral-700'}`}
                  >
                    Grupos de Acesso
                  </button>
                  <button 
                    data-help-id="auth.users_sub_perms" onClick={() => setUsersSubTab('permissions')}
                    className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${usersSubTab === 'permissions' ? 'bg-white dark:bg-neutral-800 text-indigo-600 shadow-sm' : 'text-neutral-500 hover:text-neutral-700'}`}
                  >
                    Permissões de Telas
                  </button>
                </div>

                <button
                  data-help-id="auth.users_refresh" onClick={handleRefreshData}
                  disabled={isRefreshing}
                  className="p-2.5 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl transition-all flex items-center justify-center group shadow-sm"
                  title={t('dashboard.projects.studio.refresh_tooltip', 'Atualizar')}
                >
                  <RefreshCw className={`w-4 h-4 transition-transform duration-500 ease-out ${isRefreshing ? 'animate-spin' : 'group-hover:rotate-180'}`} />
                </button>
              </div>

              {usersSubTab === 'list' && (
                <div className="flex gap-4 items-center w-full max-w-md justify-end">
                  <div className="relative w-full max-w-[240px]">
                    <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-400" />
                    <input 
                      type="text" 
                      data-help-id="auth.users_search" placeholder="Buscar..." value={userSearch} onChange={e => setUserSearch(e.target.value)}
                      className="w-full h-11 pl-12 pr-4 rounded-xl bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 outline-none focus:border-indigo-500 text-sm font-medium transition-all"
                    />
                  </div>
                  <button data-help-id="auth.user_create" onClick={openCreateUserModal} className="flex items-center gap-2 px-6 h-11 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-500/20 active:scale-95 whitespace-nowrap">
                    <UserPlus className="w-4 h-4" />
                    Criar Usuário
                  </button>
                </div>
              )}

              {usersSubTab === 'groups' && (
                <div className="flex gap-4 items-center w-full max-w-md justify-end">
                  <button data-help-id="auth.group_create" onClick={() => setIsCreatingRole(true)} className="flex items-center gap-2 px-6 h-11 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-500/20 active:scale-95 whitespace-nowrap">
                    <ShieldCheck className="w-4 h-4" />
                    Criar Grupo
                  </button>
                </div>
              )}
            </div>

            {isCreatingRole && (
              <div data-help-id="auth.group_form" className="bg-white dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-[2rem] p-6 flex gap-4 items-end animate-in fade-in slide-in-from-top-4">
                <div className="flex-1 space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 ml-1">Nome do Grupo de Acesso</label>
                  <input 
                    type="text" 
                    value={newRoleName}
                    onChange={(e) => setNewRoleName(e.target.value)}
                    placeholder="Ex: Vendedores, Gerentes, Administradores..."
                    className="w-full h-12 px-4 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 outline-none focus:border-indigo-500 text-sm font-medium"
                  />
                </div>
                <div className="flex gap-2">
                  <button onClick={() => setIsCreatingRole(false)} className="px-6 h-12 bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400 rounded-xl text-xs font-bold hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-all">Cancelar</button>
                  <button onClick={handleCreateRole} className="px-6 h-12 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-500/20">Salvar Grupo</button>
                </div>
              </div>
            )}

            {usersSubTab === 'list' ? (
              <div className="space-y-4 animate-in fade-in duration-300">
                <div data-help-id="auth.users_table" className="bg-white dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-[2rem] overflow-hidden shadow-sm">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-neutral-100 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-800/30">
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-neutral-400">Usuário</th>
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-neutral-400">E-mail</th>
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-neutral-400">Grupo</th>
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-neutral-400 text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                      {isLoadingUsers ? (
                        <tr><td colSpan={4} className="p-8 text-center"><div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" /></td></tr>
                      ) : legacyUsers.length > 0 ? (
                        (() => {
                          const legacyUserModel = models.find(m => m.db_table_name === authConfig.db_table_name)
                          const legacyPkField = legacyUserModel?.fields?.find((f: any) => f.is_primary_key)?.db_column_name || 'id'
                          const term = userSearch.trim().toLowerCase()
                          const visibleUsers = term ? legacyUsers.filter(u => Object.entries(u || {}).some(([k, v]) => !/pass|senha|hash/i.test(k) && String(v ?? '').toLowerCase().includes(term))) : legacyUsers
                          return visibleUsers.map((u, i) => (
                            <tr key={i} className="hover:bg-neutral-50 dark:hover:bg-neutral-800/50 transition-colors group">
                              <td className="px-6 py-4">
                                <div className="flex items-center gap-3">
                                  <div className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-indigo-500/10 flex items-center justify-center text-indigo-600 font-bold uppercase">
                                    {(u[authConfig.db_email_column] || 'US').substring(0, 2)}
                                  </div>
                                  <div>
                                    <p className="text-sm font-bold text-neutral-900 dark:text-white group-hover:text-indigo-600 transition-colors">
                                      {u.full_name || u.nome || u.name || (u[authConfig.db_email_column] ? u[authConfig.db_email_column].split('@')[0] : 'Usuário ' + u[legacyPkField])}
                                    </p>
                                    <p className="text-[10px] text-neutral-500">ID Local: {u[legacyPkField] || '-'}</p>
                                  </div>
                                </div>
                              </td>
                              <td className="px-6 py-4 text-sm font-medium text-neutral-600 dark:text-neutral-400">
                                {u[authConfig.db_email_column]}
                              </td>
                              <td className="px-6 py-4">
                                <select 
                                  data-help-id="auth.user_group"
                                  value={userRoles.find(ur => ur.external_user_id === u[legacyPkField]?.toString())?.role_id || ''}
                                  onChange={(e) => handleAssignRole(u[legacyPkField], e.target.value)}
                                  className="text-[11px] font-bold text-neutral-600 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-800 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 outline-none w-36"
                                >
                                <option value="" disabled>Selecione um grupo</option>
                                {roles.map(r => (
                                  <option key={r.id} value={r.id}>{r.name}</option>
                                ))}
                              </select>
                            </td>
                            <td className="px-6 py-4 text-right">
                              <div data-help-reveal="" className="flex items-center justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button 
                                  data-help-id="auth.user_edit"
                                  onClick={() => openEditUserModal(u)}
                                  className="w-8 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-800 flex items-center justify-center text-neutral-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 transition-colors"
                                >
                                  <Pencil className="w-4 h-4" />
                                </button>
                                <button 
                                  data-help-id="auth.user_delete"
                                  onClick={() => setUserToDelete(u)}
                                  className="w-8 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-800 flex items-center justify-center text-neutral-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                        })()
                      ) : (
                        <tr>
                          <td colSpan={4} className="p-12 text-center">
                            <Users className="w-12 h-12 text-neutral-200 dark:text-neutral-800 mx-auto mb-4" />
                            <p className="text-sm font-medium text-neutral-500">Nenhum usuário encontrado no banco legado ou CLI offline.</p>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : usersSubTab === 'groups' ? (
              <div className="space-y-4 animate-in fade-in duration-300">
                <div data-help-id="auth.groups_table" className="bg-white dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-[2rem] overflow-hidden shadow-sm">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-neutral-100 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-800/30">
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-neutral-400">ID</th>
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-neutral-400">Nome do Grupo</th>
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-neutral-400 text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                      {roles.length > 0 ? (
                        roles.map((role) => (
                          <tr key={role.id} className="hover:bg-neutral-50 dark:hover:bg-neutral-800/50 transition-colors group">
                            <td className="px-6 py-4">
                              <span className="text-xs font-medium text-neutral-400 font-mono">{role.id.substring(0, 8)}</span>
                            </td>
                            <td className="px-6 py-4">
                              {editingRoleId === role.id ? (
                                <div className="flex items-center gap-2">
                                  <input 
                                    autoFocus
                                    type="text" 
                                    value={editingRoleName}
                                    onChange={e => setEditingRoleName(e.target.value)}
                                    className="h-8 px-3 rounded-lg bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 outline-none focus:border-indigo-500 text-sm font-medium w-full max-w-[240px]"
                                    onKeyDown={e => {
                                      if (e.key === 'Enter') handleUpdateRole(role.id, editingRoleName)
                                      if (e.key === 'Escape') setEditingRoleId(null)
                                    }}
                                  />
                                  <button onClick={() => handleUpdateRole(role.id, editingRoleName)} className="p-1.5 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-600 rounded-lg hover:bg-indigo-100 dark:hover:bg-indigo-500/20 transition-colors">
                                    <Check className="w-4 h-4" />
                                  </button>
                                  <button onClick={() => setEditingRoleId(null)} className="p-1.5 bg-neutral-50 dark:bg-neutral-800 text-neutral-500 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors">
                                    <X className="w-4 h-4" />
                                  </button>
                                </div>
                              ) : (
                                <span className="text-sm font-bold text-neutral-900 dark:text-white">{role.name}</span>
                              )}
                            </td>
                            <td className="px-6 py-4 text-right">
                              <div data-help-reveal="" className="flex items-center justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button 
                                  data-help-id="auth.group_edit"
                                  onClick={() => {
                                    setEditingRoleId(role.id)
                                    setEditingRoleName(role.name)
                                  }}
                                  className="w-8 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-800 flex items-center justify-center text-neutral-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 transition-colors"
                                >
                                  <Pencil className="w-4 h-4" />
                                </button>
                                <button 
                                  data-help-id="auth.group_delete"
                                  onClick={() => handleDeleteRole(role.id, role.name)}
                                  className="w-8 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-800 flex items-center justify-center text-neutral-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={3} className="p-12 text-center">
                            <ShieldCheck className="w-12 h-12 text-neutral-200 dark:text-neutral-800 mx-auto mb-4" />
                            <p className="text-sm font-medium text-neutral-500">Nenhum grupo de acesso criado.</p>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="space-y-4 animate-in fade-in duration-300">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-indigo-500/10 rounded-lg text-indigo-600">
                    <ShieldCheck className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 data-help-id="auth.perm_help" className="text-sm font-bold text-neutral-900 dark:text-white">Permissões de Telas por Grupo</h3>
                    <p className="text-[10px] text-neutral-500">{t('access_admin.perms_help', 'Nenhum: some do menu e a rota é bloqueada. Leitura: abre a tela, mas não cria, edita nem exclui. Escrita: faz tudo.')}</p>
                  </div>
                </div>

                <div data-help-id="auth.perm_matrix" className="bg-white dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-[2rem] overflow-x-auto shadow-sm">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-neutral-100 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-800/30">
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-neutral-400 min-w-[200px]">Tela / View</th>
                        {roles.map(role => (
                          <th key={role.id} className="px-6 py-4 text-[10px] font-black uppercase tracking-widest text-neutral-400 text-center min-w-[120px]">
                            {role.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                      {uiViews.length > 0 ? (() => {
                        const SYSTEM_SLUGS = new Set(['login', 'downloads', 'automations', 'logs', PROCESSES_VIEW_SLUG])
                        const systemViews = [...uiViews]
                          .filter(v => SYSTEM_SLUGS.has(v.slug))
                          .sort((a, b) => a.name.localeCompare(b.name))
                        const devViews = [...uiViews]
                          .filter(v => !SYSTEM_SLUGS.has(v.slug))
                          .sort((a, b) => a.name.localeCompare(b.name))

                        const renderRow = (view: any) => {
                          const isProcesses = view.slug === PROCESSES_VIEW_SLUG
                          // telas de sistema com interruptor e padrão NEGADO (Automações e Processos em andamento)
                          const isAutomations = view.slug === 'automations' || isProcesses
                          return (
                            <tr key={view.id} className="hover:bg-neutral-50 dark:hover:bg-neutral-800/50 transition-colors">
                              <td className="px-6 py-4">
                                <p className="text-sm font-bold text-neutral-900 dark:text-white">{isProcesses ? t('approvals.processes_view_name', 'Processos em andamento') : isAutomations ? t('dashboard.projects.studio.automations') : view.name}</p>
                                <p className="text-[10px] text-neutral-500">/{view.slug}</p>
                              </td>
                              {roles.map(role => {
                                const permission = rolePermissions.find(rp => rp.role_id === role.id && rp.view_id === view.id)
                                const hasAccess = isAutomations
                                  ? (permission && permission.can_read === true)
                                  : (!permission || permission.can_read !== false)

                                if (!isAutomations) {
                                  // nenhum (não vê nem acessa) · leitura (vê, não grava) · escrita (faz tudo; marca leitura junto)
                                  const level = accessLevelOf(permission)
                                  const OPTIONS: Array<{ id: AccessLevel; label: string; on: string }> = [
                                    { id: 'none', label: t('access_admin.level_none', 'Nenhum'), on: 'bg-neutral-500 text-white' },
                                    { id: 'read', label: t('access_admin.level_read', 'Leitura'), on: 'bg-amber-500 text-white' },
                                    { id: 'write', label: t('access_admin.level_write', 'Escrita'), on: 'bg-indigo-600 text-white' },
                                  ]
                                  return (
                                    <td key={role.id} className="px-6 py-4 text-center">
                                      <div data-help-id="auth.perm_levels" className="inline-flex rounded-full bg-neutral-100 dark:bg-neutral-800 p-0.5" role="radiogroup" aria-label={`${view.name} — ${role.name}`}>
                                        {OPTIONS.map(o => (
                                          <button
                                            key={o.id}
                                            type="button"
                                            role="radio"
                                            aria-checked={level === o.id}
                                            onClick={() => level !== o.id && handleSetPermissionLevel(role.id, view.id, o.id)}
                                            className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider transition-all ${level === o.id ? o.on : 'text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300'}`}
                                          >
                                            {o.label}
                                          </button>
                                        ))}
                                      </div>
                                    </td>
                                  )
                                }

                                return (
                                  <td key={role.id} className="px-6 py-4 text-center">
                                    <button
                                      onClick={() => handleTogglePermission(role.id, view.id, isAutomations)}
                                      className={`w-12 h-6 rounded-full transition-all relative inline-block align-middle ${hasAccess ? 'bg-indigo-600' : 'bg-neutral-200 dark:bg-neutral-800'}`}
                                    >
                                      <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${hasAccess ? 'left-7' : 'left-1'}`} />
                                    </button>
                                  </td>
                                )
                              })}
                            </tr>
                          )
                        }

                        return (
                          <>
                            {/* Group: Sistema */}
                            {systemViews.length > 0 && (
                              <>
                                <tr>
                                  <td colSpan={roles.length + 1} className="px-6 pt-5 pb-2">
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 text-[9px] font-black uppercase tracking-widest border border-indigo-200 dark:border-indigo-500/20">
                                      Casos de Uso do Sistema
                                    </span>
                                  </td>
                                </tr>
                                {systemViews.map(renderRow)}
                              </>
                            )}

                            {/* Group: DEV */}
                            {devViews.length > 0 && (
                              <>
                                <tr>
                                  <td colSpan={roles.length + 1} className="px-6 pt-6 pb-2">
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-[9px] font-black uppercase tracking-widest border border-emerald-200 dark:border-emerald-500/20">
                                      Casos de Uso do DEV
                                    </span>
                                  </td>
                                </tr>
                                {devViews.map(renderRow)}
                              </>
                            )}
                          </>
                        )
                      })() : (
                        <tr>
                          <td colSpan={roles.length + 1} className="p-8 text-center text-sm font-medium text-neutral-500">
                            Nenhuma tela (UI View) encontrada no projeto.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        <Modal
          isOpen={!!roleToDelete}
          onClose={() => setRoleToDelete(null)}
          title="Excluir Grupo de Acesso"
          description="Tem certeza que deseja excluir este grupo? Todas as permissões vinculadas serão perdidas."
        >
          {roleToDelete && (
            <div className="space-y-6">
              <div className="p-4 bg-rose-50 dark:bg-rose-500/10 rounded-xl flex items-start gap-4 border border-rose-100 dark:border-rose-500/20">
                <Trash2 className="w-5 h-5 text-rose-600 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-rose-900 dark:text-rose-400 mb-1">
                    Excluindo: {roleToDelete.name}
                  </p>
                  <p className="text-xs font-medium text-rose-700 dark:text-rose-300">
                    Esta ação é irreversível. Qualquer usuário atribuído a este grupo perderá imediatamente os acessos associados.
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-end gap-3 pt-4 border-t border-neutral-100 dark:border-neutral-800">
                <button
                  onClick={() => setRoleToDelete(null)}
                  className="px-6 h-11 bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 rounded-xl text-xs font-bold hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-all"
                >
                  Cancelar
                </button>
                <button
                  onClick={confirmDeleteRole}
                  className="px-6 h-11 bg-rose-600 text-white rounded-xl text-xs font-bold hover:bg-rose-700 transition-all shadow-lg shadow-rose-500/20 active:scale-95 flex items-center gap-2"
                >
                  <Trash2 className="w-4 h-4" />
                  Sim, Excluir Grupo
                </button>
              </div>
            </div>
          )}
        </Modal>

        <Modal
          isOpen={isUserModalOpen}
          onClose={() => setIsUserModalOpen(false)}
          title={editingUserId ? "Editar Usuário" : "Criar Usuário"}
          description={editingUserId ? "Edite as informações do usuário legado." : "Preencha as informações para criar um novo usuário legado."}
        >
          <div className="space-y-4">
            {models.find(m => m.db_table_name === authConfig.db_table_name)?.fields?.map((field: any) => {
              const isReadOnly = field.is_primary_key || !!field.default_value
              if (isReadOnly || authAuditColumns().has(String(field.db_column_name).toLowerCase())) return null

              return (
                <div key={field.id} className="space-y-1">
                  <label className="text-[10px] font-black uppercase tracking-widest text-neutral-500">
                    {field.db_column_name} {field.db_column_name === authConfig.db_password_column && editingUserId && '(Deixe em branco para manter a atual)'}
                  </label>
                  <input 
                    type={field.db_column_name === authConfig.db_password_column ? 'password' : 'text'}
                    value={userFormData[field.db_column_name] || ''}
                    onChange={e => setUserFormData({ ...userFormData, [field.db_column_name]: e.target.value })}
                    className="w-full h-11 px-4 rounded-xl bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 outline-none focus:border-indigo-500 text-sm font-medium transition-all"
                  />
                </div>
              )
            })}
            
            <div className="flex items-center justify-end gap-3 pt-4 mt-6 border-t border-neutral-100 dark:border-neutral-800">
              <button
                onClick={() => setIsUserModalOpen(false)}
                className="px-6 h-11 bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 rounded-xl text-xs font-bold hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-all"
              >
                Cancelar
              </button>
              <button
                onClick={handleSaveUser}
                disabled={isSavingUser}
                className="px-6 h-11 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-500/20 active:scale-95 disabled:opacity-50 disabled:pointer-events-none"
              >
                {isSavingUser ? 'Salvando...' : 'Salvar Usuário'}
              </button>
            </div>
          </div>
        </Modal>

        <Modal
          isOpen={!!userToDelete}
          onClose={() => setUserToDelete(null)}
          title="Excluir Usuário"
          description="Tem certeza que deseja excluir este usuário da tabela legada?"
        >
          {userToDelete && (
            <div className="space-y-6">
              <div className="p-4 bg-rose-50 dark:bg-rose-500/10 rounded-xl flex items-start gap-4 border border-rose-100 dark:border-rose-500/20">
                <Trash2 className="w-5 h-5 text-rose-600 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-rose-900 dark:text-rose-400 mb-1">
                    Excluindo: {userToDelete.nome || userToDelete.name || userToDelete[authConfig.db_email_column]}
                  </p>
                  <p className="text-xs font-medium text-rose-700 dark:text-rose-300">
                    Esta ação é irreversível e o registro será apagado do seu banco de dados via CLI.
                  </p>
                </div>
              </div>
              
              <div className="flex items-center justify-end gap-3 pt-4 border-t border-neutral-100 dark:border-neutral-800">
                <button
                  onClick={() => setUserToDelete(null)}
                  className="px-6 h-11 bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 rounded-xl text-xs font-bold hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-all"
                >
                  Cancelar
                </button>
                <button
                  onClick={confirmDeleteLegacyUser}
                  className="px-6 h-11 bg-rose-600 text-white rounded-xl text-xs font-bold hover:bg-rose-700 transition-all shadow-lg shadow-rose-500/20 active:scale-95 flex items-center gap-2"
                >
                  <Trash2 className="w-4 h-4" />
                  Sim, Excluir Usuário
                </button>
              </div>
            </div>
          )}
        </Modal>

      </main>
    </>
  )
}
