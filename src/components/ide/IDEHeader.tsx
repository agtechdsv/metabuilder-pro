'use client'

import React, { useState, useRef, useEffect } from 'react'
import {
  FolderGit2, XCircle, Loader2, CheckCircle2, DownloadCloud,
  Save, UploadCloud, Download, History, Settings, Package,
  PanelBottomOpen, PanelLeftOpen, Minimize2, X,
  Server, Coffee, Lock, Clock, ChevronRight, ChevronDown,
  Database, ShieldCheck, FileCode2, FlaskConical, Box, FileText, Check
} from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { useI18n } from '@/i18n'
import { IdeHelpMenu } from './IdeHelpMenu'
import { IdeZoomToggle } from '@/components/tauri/IdeZoomToggle'
import { createClient } from '@/utils/supabase/client'
import type { SyncExtra } from '@/contexts/ide/useIDEGit'
import { IdeThemeLanguage } from './IdeThemeLanguage'
import { IDEFolderSwitcher, NewFolderDialog, StackMismatchDialog } from './IDEFolderSwitcher'
import { IDETargetSwitcher } from './IDETargetSwitcher'
import { askDialog } from '@/utils/askDialog'
import { useToast } from '@/components/ui/Toast'
import { folderKeyOf } from '@/utils/folderKey'
import { hasSyncedAppFolder } from '@/utils/deliveryIO'
import { mergeJavaPrefs, pickInitialTab, pickJavaPrefs, readSyncPrefs, saveSyncPrefs, type FolderStack } from '@/lib/syncPrefs'
import { detectFolderStack, listProjectFolders, renameProjectFolder, stackOfName, suggestFolderName, type Pilha } from '@/utils/projectFolders'
import type { ExportDefaults } from '@/components/workspace/project-manager/types'

const GEN_LANGUAGES = [
  { code: 'pt', label: 'Português', flag: 'https://flagcdn.com/w80/br.png', short: 'PT' },
  { code: 'en', label: 'English', flag: 'https://flagcdn.com/w80/us.png', short: 'EN' },
  { code: 'es', label: 'Español', flag: 'https://flagcdn.com/w80/es.png', short: 'ES' },
] as const

export interface IDEHeaderProps {
  target: { type: 'project' | 'workspace'; id: string; name: string; slug: string }
  sandboxMode: boolean
  setShowDiscardConfirm: (show: boolean) => void
  isDiscarding: boolean
  isConfirming: boolean
  handleOpenCommitModal: (mode: 'commit' | 'merge') => void
  handleSyncFromWeb: (backendStack?: string, javaGroupId?: string, javaPort?: number, targetLanguage?: string, extra?: SyncExtra) => void
  isSyncing: boolean
  selectedBranch: string
  handleBranchChange: (branch: string) => void
  branches: string[]
  isCommitLoading: boolean
  isCommitting: boolean
  handlePushToRemote: () => void
  isPushing: boolean
  handlePullFromRemote: () => void
  isPulling: boolean
  handleShowLogs: () => void
  setShowGitSettings: (show: boolean) => void
  /** abre o Ejetar (gerar uma vez numa pasta) já com o que foi escolhido na tela de sincronização */
  /** onFinished: chamado quando a exportação termina (a tela de sincronização então se fecha; ao cancelar ela continua aberta) */
  /** Entrega: cópia limpa do projeto sincronizado (sem Git nem segredos), em pasta ou ZIP */
  onDelivery: () => void
  /** troca para outra pasta do mesmo projeto (uma por pilha, uma cópia de teste...) */
  onSwitchFolder: (name: string) => void | Promise<void>
  /** arquivos não salvos por projeto/workspace (id): o combo marca quem tem alterações guardadas */
  dirtyByTarget?: Record<string, number>
  /** combo de projetos e workspaces do usuário: troca de alvo sem fechar a IDE */
  onSwitchTarget?: (next: { type: 'project' | 'workspace'; id: string; name: string; slug: string }) => void | Promise<void>
  /** pasta cujo Sync local já está pronto: a sincronização que espera uma troca de pasta segue quando bate com a aberta */
  syncReadyFolder: string
  /** apaga os arquivos e o histórico Git local da pasta atual */
  onResetProject: () => Promise<void>
  /** o projeto já foi sincronizado (a pasta tem o código)? Sem isso a Entrega fica desabilitada */
  deliveryReady: boolean
  /** abre o Ambiente de Testes (testes gerados a partir do que o dev configurou no Studio) */
  onOpenTests?: () => void
  showConsole: boolean
  setShowConsole: React.Dispatch<React.SetStateAction<boolean>>
  showSidebar: boolean
  setShowSidebar: React.Dispatch<React.SetStateAction<boolean>>
  setIsMinimized: (minimized: boolean) => void
  closeIDE: () => void
}

// ─── Tab definitions ──────────────────────────────────────────────────────────
type StackTab = 'nodejs' | 'nestjs' | 'java' | 'python' | 'csharp' | 'php' | 'go' | 'rails'

interface TabDef {
  id: StackTab
  label: string
  icon: string
  status: 'available' | 'soon' | 'roadmap'
  beta?: boolean
}

const TABS: TabDef[] = [
  { id: 'nodejs',  label: 'Node.js',  icon: '🟢', status: 'available' },
  { id: 'java',    label: 'Java',     icon: '☕', status: 'available', beta: true },
  { id: 'csharp',  label: 'C#',       icon: '💜', status: 'soon'      },
  { id: 'nestjs',  label: 'NestJS',   icon: '🦅', status: 'soon'      },
  { id: 'python',  label: 'Python',   icon: '🐍', status: 'roadmap'   },
  { id: 'php',     label: 'PHP',      icon: '🐘', status: 'roadmap'   },
  { id: 'go',      label: 'Go',       icon: '🐹', status: 'roadmap'   },
  { id: 'rails',   label: 'Rails',    icon: '💎', status: 'roadmap'   },
]

// ─── Small reusable primitives ────────────────────────────────────────────────
function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h4 className="text-xs font-bold text-neutral-400 uppercase tracking-wider mb-3 flex items-center gap-1.5">
      {children}
    </h4>
  )
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return <label className="block text-xs font-semibold text-neutral-300 mb-1.5">{children}</label>
}

function TextInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <input
      type="text"
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full bg-[#141414] border border-neutral-800 focus:border-indigo-500 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all placeholder-neutral-600"
    />
  )
}

function SelectInput({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      className="w-full bg-[#141414] border border-neutral-800 focus:border-indigo-500 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all"
    >
      {options.map(o => <option key={o.value} value={o.value} className="bg-neutral-900">{o.label}</option>)}
    </select>
  )
}

function CheckboxRow({
  label,
  description,
  checked,
  onChange,
  badge,
  children
}: {
  label: string
  description?: string
  checked: boolean
  onChange: (v: boolean) => void
  badge?: string
  children?: React.ReactNode
}) {
  return (
    <div className="space-y-3">
      <label className={`flex items-start gap-3.5 p-3.5 rounded-xl border transition-all cursor-pointer group select-none ${
        checked
          ? 'bg-indigo-500/5 border-indigo-500/30'
          : 'bg-neutral-900/40 border-neutral-800 hover:border-neutral-700 hover:bg-neutral-800/40'
      }`}>
        <div className="pt-0.5">
          <input
            type="checkbox"
            checked={checked}
            onChange={e => onChange(e.target.checked)}
            className="w-4 h-4 rounded border-neutral-700 bg-neutral-900 text-indigo-600 focus:ring-indigo-500 focus:ring-offset-0 focus:ring-offset-transparent cursor-pointer accent-indigo-600 shrink-0"
          />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className={`text-sm font-semibold transition-colors ${checked ? 'text-white' : 'text-neutral-300 group-hover:text-white'}`}>
              {label}
            </span>
            {badge && (
              <span className="px-1.5 py-0.5 text-[9px] font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 rounded-full">
                {badge}
              </span>
            )}
          </div>
          {description && (
            <p className="text-xs text-neutral-400 group-hover:text-neutral-300 mt-1 font-mono">
              {description}
            </p>
          )}
        </div>
      </label>
      {checked && children && (
        <div className="ml-7 pl-3 border-l-2 border-indigo-500/40 space-y-2 animate-in fade-in slide-in-from-top-1 duration-150">
          {children}
        </div>
      )}
    </div>
  )
}

function ToggleRow({ label, description, checked, onChange, children }: {
  label: string; description?: string; checked: boolean; onChange: (v: boolean) => void; children?: React.ReactNode
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm text-neutral-200 font-medium">{label}</p>
          {description && <p className="text-xs text-neutral-500 mt-0.5">{description}</p>}
        </div>
        <button
          onClick={() => onChange(!checked)}
          className={`relative shrink-0 w-9 h-5 rounded-full transition-colors ${checked ? 'bg-indigo-600' : 'bg-neutral-700'}`}
        >
          <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${checked ? 'translate-x-4' : ''}`} />
        </button>
      </div>
      {checked && children && (
        <div className="ml-3 pl-3 border-l border-neutral-700 space-y-2 animate-in fade-in slide-in-from-top-1 duration-150">
          {children}
        </div>
      )}
    </div>
  )
}

function RadioGroup({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <div className="flex flex-wrap gap-4">
      {options.map(o => (
        <label key={o.value} className="flex items-center gap-2 cursor-pointer text-xs font-medium text-neutral-300 hover:text-white transition-colors">
          <input type="radio" checked={value === o.value} onChange={() => onChange(o.value)} className="accent-indigo-500 w-3.5 h-3.5" />
          {o.label}
        </label>
      ))}
    </div>
  )
}

// ─── O que o projeto já tem configurado (banco e login), mostrado só para conferência ─────────────────
interface DetectedSetup {
  dbType?: string
  /** conexão do metabuilder.config.json local, sem a senha */
  connection?: string
  auth?: { type: string; table?: string; emailColumn?: string; passwordColumn?: string; hash?: string }
}

type LoginMode = 'project' | 'none' | 'ldap'

const DB_LABELS: Record<string, string> = { postgres: 'PostgreSQL', oracle: 'Oracle', mysql: 'MySQL', sqlserver: 'SQL Server', supabase: 'Supabase' }
const AUTH_LABELS: Record<string, string> = { database: 'Banco de dados', managed: 'Gerenciada (Supabase)', ldap: 'LDAP', none: 'Nenhuma' }

function useDetectedSetup(target: IDEHeaderProps['target'], enabled: boolean): DetectedSetup | null {
  const [detected, setDetected] = useState<DetectedSetup | null>(null)
  useEffect(() => {
    if (!enabled || target.type !== 'project') return
    let cancelled = false
    ;(async () => {
      try {
        const supabase = createClient()
        const [{ data: proj }, { data: auth }] = await Promise.all([
          supabase.from('projects').select('db_type').eq('id', target.id).maybeSingle(),
          supabase.from('project_auth_config').select('auth_type, db_table_name, db_email_column, db_password_column, db_password_hash_type').eq('project_id', target.id).maybeSingle(),
        ])
        const dbType = String((proj as any)?.db_type || '').toLowerCase() || undefined
        let connection: string | undefined
        try {
          const { getProjectDbConnection } = await import('@/utils/tunnelConfigFile')
          const c = await getProjectDbConnection(target.id, dbType)
          if (c) connection = `${c.user}@${c.host}${c.port ? ':' + c.port : ''}/${c.database}`
        } catch { /* fora do desktop ou sem arquivo: só o tipo do banco */ }
        if (cancelled) return
        setDetected({
          dbType,
          connection,
          auth: auth ? {
            type: String((auth as any).auth_type || 'none'),
            table: (auth as any).db_table_name || undefined,
            emailColumn: (auth as any).db_email_column || undefined,
            passwordColumn: (auth as any).db_password_column || undefined,
            hash: (auth as any).db_password_hash_type || undefined,
          } : { type: 'none' },
        })
      } catch { /* sem o resumo: o modal segue como antes */ }
    })()
    return () => { cancelled = true }
  }, [target.id, target.type, enabled])
  return detected
}

function DetectedDbLine({ detected }: { detected: DetectedSetup | null }) {
  if (!detected?.dbType && !detected?.connection) return null
  return (
    <p className="text-[11px] font-mono text-emerald-300/90 mt-1.5 break-all">
      {DB_LABELS[detected.dbType || ''] || detected.dbType}{detected.connection ? ` · ${detected.connection}` : ''}
    </p>
  )
}

/** Login que o projeto já tem (somente leitura) e a opção de exportar a gestão de acesso. */
function AuthSummaryCard({ detected, accessAdmin, setAccessAdmin, workspace, loginMode, setLoginMode }: { detected: DetectedSetup | null; accessAdmin: boolean; setAccessAdmin: (v: boolean) => void; workspace?: boolean; loginMode: LoginMode; setLoginMode: (m: LoginMode) => void }) {
  const { t } = useI18n()
  const auth = detected?.auth
  const rows: Array<[string, string]> = auth ? [
    [t('workspace_components.eject_modal.node.auth_type', 'Tipo de Autenticação'), AUTH_LABELS[auth.type] || auth.type],
    ...(auth.type === 'database' ? ([
      [t('access_admin.summary_users_table', 'Tabela de usuários'), auth.table || '—'],
      [t('access_admin.summary_columns', 'Colunas (e-mail / senha)'), `${auth.emailColumn || '—'} / ${auth.passwordColumn || '—'}`],
      [t('workspace_components.eject_modal.node.password_hash', 'Hash de Senha'), auth.hash || 'bcrypt'],
    ] as Array<[string, string]>) : []),
  ] : []
  return (
    <div className="bg-neutral-900/50 p-5 rounded-xl border border-neutral-800 space-y-4">
      <div className="flex items-center gap-2 text-white font-bold text-sm">
        <ShieldCheck className="w-4 h-4 text-indigo-400" />
        <span>{t('workspace_components.eject_modal.node.auth_title', 'Autenticação')}</span>
        <span className="px-2 py-0.5 text-[10px] font-semibold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-full">
          {t('workspace_components.eject_modal.node.auto_detected', 'Auto-detectado')}
        </span>
      </div>
      {rows.length > 0 ? (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs">
          {rows.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-neutral-500">{k}</dt>
              <dd className="font-mono text-neutral-200 truncate">{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-xs text-neutral-500">{t('access_admin.summary_auto', 'O login do projeto é aplicado automaticamente na sincronização.')}</p>
      )}
      {!workspace && (
        <div>
          <FieldLabel>{t('access_admin.login_mode', "Login do app gerado")}</FieldLabel>
          <SelectInput
            value={loginMode}
            onChange={v => setLoginMode(v as LoginMode)}
            options={[
              { value: 'project', label: t('access_admin.login_project', "O do projeto") },
              { value: 'none', label: t('access_admin.login_none', "Sem autenticação") },
              { value: 'ldap', label: t('access_admin.login_ldap', "LDAP / Active Directory") },
            ]}
          />
        </div>
      )}
      {(workspace || (auth?.type === 'database' && loginMode === 'project')) && (
        <ToggleRow
          label={t('access_admin.toggle_title', 'Exportar gestão de acesso')}
          description={(workspace ? t('access_admin.workspace_note', 'Aplicada aos projetos do workspace que usam o login por banco de dados. ') : '') + t('access_admin.toggle_desc', 'Gera as telas Usuários, Grupos de Acesso e Permissões de Telas num menu próprio e aplica o acesso de cada grupo (nenhum, leitura ou escrita). Cria as tabelas de acesso: o script SQL vai em db/access-control.sql.')}
          checked={accessAdmin}
          onChange={setAccessAdmin}
        />
      )}
    </div>
  )
}

// ─── Node.js config panel ─────────────────────────────────────────────────────
function NodeJsPanel({ config, onChange, detected, accessAdmin, setAccessAdmin, workspace, loginMode, setLoginMode }: { config: NodeConfig; onChange: (c: NodeConfig) => void; detected: DetectedSetup | null; accessAdmin: boolean; setAccessAdmin: (v: boolean) => void; workspace?: boolean; loginMode: LoginMode; setLoginMode: (m: LoginMode) => void }) {
  const { t } = useI18n()
  const set = <K extends keyof NodeConfig>(k: K, v: NodeConfig[K]) => onChange({ ...config, [k]: v })
  const setAuth = <K extends keyof NodeConfig['auth']>(k: K, v: NodeConfig['auth'][K]) =>
    onChange({ ...config, auth: { ...config.auth, [k]: v } })

  return (
    <div className="space-y-6">
      {/* Informative Database Card */}
      <div className="bg-neutral-900/50 p-4 rounded-xl border border-neutral-800 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h4 className="text-sm font-bold text-white">
                {t('workspace_components.eject_modal.node.db_title', 'Banco de Dados Vinculado')}
              </h4>
              <span className="px-2 py-0.5 text-[10px] font-semibold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-full">
                {t('workspace_components.eject_modal.node.auto_detected', 'Auto-detectado')}
              </span>
            </div>
            <p className="text-xs text-neutral-400 mt-0.5">
              {t('workspace_components.eject_modal.node.db_desc', 'O driver e a connection string configurados no projeto são injetados diretamente no código gerado durante a sincronização.')}
            </p>
            <DetectedDbLine detected={detected} />
          </div>
        </div>
      </div>

      {/* Autenticação (o que o projeto já tem; a sincronização usa isso) + gestão de acesso */}
      <AuthSummaryCard detected={detected} accessAdmin={accessAdmin} setAccessAdmin={setAccessAdmin} workspace={workspace} loginMode={loginMode} setLoginMode={setLoginMode} />

      {/* Projeto */}
      <div className="bg-neutral-900/50 p-5 rounded-xl border border-neutral-800 space-y-4">
        <div className="flex items-center gap-2 text-white font-bold text-sm">
          <Package className="w-4 h-4 text-sky-400" />
          <span>{t('workspace_components.eject_modal.node.project_metadata', 'Metadados do Projeto')}</span>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <FieldLabel>{t('workspace_components.eject_modal.node.project_name', 'Nome do Projeto')}</FieldLabel>
            <TextInput value={config.projectName} onChange={v => set('projectName', v)} placeholder="Meu CRM" />
          </div>
          <div>
            <FieldLabel>{t('workspace_components.eject_modal.node.project_slug', 'Slug do Projeto')}</FieldLabel>
            <TextInput value={config.projectSlug} onChange={v => set('projectSlug', v)} placeholder="meu-crm" />
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Java config panel ────────────────────────────────────────────────────────
function JavaPanel({ config, onChange, detected, accessAdmin, setAccessAdmin, workspace, loginMode, setLoginMode }: { config: JavaConfig; onChange: (c: JavaConfig) => void; detected: DetectedSetup | null; accessAdmin: boolean; setAccessAdmin: (v: boolean) => void; workspace?: boolean; loginMode: LoginMode; setLoginMode: (m: LoginMode) => void }) {
  const { t } = useI18n()
  const set = <K extends keyof JavaConfig>(k: K, v: JavaConfig[K]) => onChange({ ...config, [k]: v })

  return (
    <div className="space-y-6">
      {/* Informative Database Card */}
      <div className="bg-neutral-900/50 p-4 rounded-xl border border-neutral-800 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h4 className="text-sm font-bold text-white">
                {t('workspace_components.eject_modal.java.db_title', 'Banco de Dados & Conexão do Projeto')}
              </h4>
              <span className="px-2 py-0.5 text-[10px] font-semibold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-full">
                {t('workspace_components.eject_modal.java.synced', 'Sincronizado')}
              </span>
            </div>
            <p className="text-xs text-neutral-400 mt-0.5">
              {t('workspace_components.eject_modal.java.db_desc', 'O driver e a connection string configurados no projeto são injetados automaticamente no src/main/resources/application.properties durante o Eject.')}
            </p>
            <DetectedDbLine detected={detected} />
          </div>
        </div>
      </div>

      {/* Autenticação do projeto + gestão de acesso */}
      <AuthSummaryCard detected={detected} accessAdmin={accessAdmin} setAccessAdmin={setAccessAdmin} workspace={workspace} loginMode={loginMode} setLoginMode={setLoginMode} />

      {/* Configurações Base */}
      <div className="bg-neutral-900/50 p-5 rounded-xl border border-neutral-800 space-y-4">
        <div className="flex items-center gap-2 text-white font-bold text-sm">
          <Coffee className="w-4 h-4 text-amber-400" />
          <span>{t('workspace_components.eject_modal.java.base_config', 'Configurações Base (Spring Boot)')}</span>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <FieldLabel>{t('workspace_components.eject_modal.java.jdk_version', 'Versão do JDK')}</FieldLabel>
            <RadioGroup
              value={config.jdkVersion}
              onChange={v => set('jdkVersion', v)}
              options={[
                { value: '17', label: 'Java 17 (LTS)' },
                { value: '21', label: 'Java 21 (LTS)' }
              ]}
            />
          </div>
          <div>
            <FieldLabel>{t('workspace_components.eject_modal.java.server_port', 'Porta do Servidor')}</FieldLabel>
            <input
              type="number"
              value={config.port}
              onChange={e => set('port', Number(e.target.value))}
              className="w-full bg-[#141414] border border-neutral-800 focus:border-indigo-500 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all"
            />
          </div>
          <div>
            <FieldLabel>Group ID</FieldLabel>
            <TextInput value={config.groupId} onChange={v => set('groupId', v)} placeholder="com.empresa" />
          </div>
          <div>
            <FieldLabel>Artifact ID</FieldLabel>
            <TextInput value={config.artifactId} onChange={v => set('artifactId', v)} placeholder="crm-backend" />
          </div>
        </div>
      </div>

      {/* Segurança */}
      <div className="bg-neutral-900/50 p-5 rounded-xl border border-neutral-800 space-y-4">
        <div className="flex items-center gap-2 text-white font-bold text-sm">
          <ShieldCheck className="w-4 h-4 text-indigo-400" />
          <span>{t('workspace_components.eject_modal.java.security', 'Segurança')}</span>
        </div>
        <CheckboxRow
          label={t('workspace_components.eject_modal.java.jwt_auth', 'Autenticação JWT')}
          description={t('workspace_components.eject_modal.java.jwt_desc', 'Gera SecurityConfig.java, JwtUtil.java, JwtFilter.java e AuthController.java')}
          checked={config.jwt}
          onChange={v => set('jwt', v)}
          badge={t('workspace_components.eject_modal.java.recommended', 'Recomendado')}
        >
          <div>
            <FieldLabel>{t('workspace_components.eject_modal.java.password_hash_algo', 'Algoritmo de Hash da Senha')}</FieldLabel>
            <RadioGroup
              value={config.jwtHash}
              onChange={v => set('jwtHash', v)}
              options={[
                { value: 'bcrypt', label: t('workspace_components.eject_modal.java.bcrypt_recommended', 'BCrypt (Recomendado)') },
                { value: 'sha256', label: 'SHA-256' }
              ]}
            />
          </div>
        </CheckboxRow>
      </div>

      {/* Migrations */}
      <div className="bg-neutral-900/50 p-5 rounded-xl border border-neutral-800 space-y-4">
        <div className="flex items-center gap-2 text-white font-bold text-sm">
          <FileCode2 className="w-4 h-4 text-emerald-400" />
          <span>{t('workspace_components.eject_modal.java.migrations', 'Migrations')}</span>
        </div>
        <CheckboxRow
          label={t('workspace_components.eject_modal.java.gen_migrations', 'Gerar Migrations SQL')}
          description={t('workspace_components.eject_modal.java.migrations_desc', 'Cria V1__init.sql em resources/db/migration/ baseado nas entidades do projeto')}
          checked={config.migrations}
          onChange={v => set('migrations', v)}
        >
          <div>
            <FieldLabel>{t('workspace_components.eject_modal.java.migration_engine', 'Engine de Migration')}</FieldLabel>
            <RadioGroup
              value={config.migrationEngine}
              onChange={v => set('migrationEngine', v)}
              options={[
                { value: 'flyway', label: t('workspace_components.eject_modal.java.flyway_default', 'Flyway (Padrão Spring Boot)') },
                { value: 'liquibase', label: 'Liquibase' }
              ]}
            />
          </div>
        </CheckboxRow>
      </div>

      {/* Testes */}
      <div className="bg-neutral-900/50 p-5 rounded-xl border border-neutral-800 space-y-4">
        <div className="flex items-center gap-2 text-white font-bold text-sm">
          <FlaskConical className="w-4 h-4 text-amber-400" />
          <span>{t('workspace_components.eject_modal.java.tests', 'Testes Automatizados')}</span>
        </div>
        <div className="space-y-3">
          <CheckboxRow
            label={t('workspace_components.eject_modal.java.gen_service_tests', 'Gerar Testes Unitários de Service')}
            description="{Model}ServiceTest.java com JUnit 5 + Mockito (sem banco)"
            checked={config.testService}
            onChange={v => set('testService', v)}
          />
          <CheckboxRow
            label={t('workspace_components.eject_modal.java.gen_controller_tests', 'Gerar Testes de Controller')}
            description="{Model}ControllerTest.java com MockMvc (sem banco)"
            checked={config.testController}
            onChange={v => set('testController', v)}
          />
        </div>
      </div>

      {/* DevOps / Containerização */}
      <div className="bg-neutral-900/50 p-5 rounded-xl border border-neutral-800 space-y-4">
        <div className="flex items-center gap-2 text-white font-bold text-sm">
          <Box className="w-4 h-4 text-sky-400" />
          <span>{t('workspace_components.eject_modal.java.devops', 'DevOps / Containerização')}</span>
        </div>
        <div className="space-y-3">
          <CheckboxRow
            label={t('workspace_components.eject_modal.java.gen_dockerfile', 'Gerar Dockerfile')}
            description={t('workspace_components.eject_modal.java.dockerfile_desc', 'Multi-stage build otimizado para produção com Eclipse Temurin')}
            checked={config.dockerfile}
            onChange={v => set('dockerfile', v)}
            badge={t('workspace_components.eject_modal.java.default_badge', 'Padrão')}
          />
          <CheckboxRow
            label={t('workspace_components.eject_modal.java.gen_docker_compose', 'Gerar docker-compose.yml')}
            description={t('workspace_components.eject_modal.java.docker_compose_desc', 'Configuração pronta de App Spring Boot + banco de dados integrado via containers')}
            checked={config.dockerCompose}
            onChange={v => set('dockerCompose', v)}
            badge={t('workspace_components.eject_modal.java.default_badge', 'Padrão')}
          />
          <CheckboxRow
            label={t('workspace_components.eject_modal.java.gen_env_example', 'Gerar .env.example')}
            description={t('workspace_components.eject_modal.java.env_example_desc', 'Variáveis de ambiente do Spring documentadas com valores de exemplo')}
            checked={config.envExample}
            onChange={v => set('envExample', v)}
            badge={t('workspace_components.eject_modal.java.default_badge', 'Padrão')}
          />
        </div>
      </div>

      {/* Documentação / API */}
      <div className="bg-neutral-900/50 p-5 rounded-xl border border-neutral-800 space-y-4">
        <div className="flex items-center gap-2 text-white font-bold text-sm">
          <FileText className="w-4 h-4 text-purple-400" />
          <span>{t('workspace_components.eject_modal.java.docs', 'Documentação / API')}</span>
        </div>
        <div className="space-y-3">
          <CheckboxRow
            label={t('workspace_components.eject_modal.java.swagger', 'Swagger / OpenAPI')}
            description={t('workspace_components.eject_modal.java.swagger_desc', 'OpenApiConfig.java com interface Swagger UI interativa habilitada')}
            checked={config.swagger}
            onChange={v => set('swagger', v)}
            badge={t('workspace_components.eject_modal.java.default_badge', 'Padrão')}
          />
          <CheckboxRow
            label={t('workspace_components.eject_modal.java.gen_readme', 'Gerar README')}
            description={t('workspace_components.eject_modal.java.readme_desc', 'backend/README.md com documentação completa de setup, build e execução')}
            checked={config.readme}
            onChange={v => set('readme', v)}
            badge={t('workspace_components.eject_modal.java.default_badge', 'Padrão')}
          />
        </div>
      </div>
    </div>
  )
}

// ─── Placeholder for upcoming stacks ─────────────────────────────────────────
function ComingSoonPanel({ stack, icon, label, features }: { stack: StackTab; icon: string; label: string; features: string[] }) {
  const { t } = useI18n()
  // "Me avise": grava em public.stack_interest (1 linha por usuário e linguagem); o navegador guarda uma cópia local
  const storageKey = `mb_stack_interest_${stack}`
  const [notify, setNotify] = useState(false)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let cancelled = false
    try { setNotify(localStorage.getItem(storageKey) === '1') } catch { /* sem storage */ }
    createClient().from('stack_interest').select('id').eq('stack', stack).maybeSingle()
      .then(({ data, error }) => {
        if (cancelled || error) return
        setNotify(!!data)
        try { data ? localStorage.setItem(storageKey, '1') : localStorage.removeItem(storageKey) } catch { /* sem storage */ }
      })
    return () => { cancelled = true }
  }, [stack, storageKey])
  const toggleNotify = async () => {
    if (saving) return
    const next = !notify
    setSaving(true)
    const supabase = createClient()
    const { error } = next
      ? await supabase.from('stack_interest').upsert({ stack }, { onConflict: 'user_id,stack', ignoreDuplicates: true })
      : await supabase.from('stack_interest').delete().eq('stack', stack)
    setSaving(false)
    if (error) { console.error('stack_interest', error); return }
    setNotify(next)
    try { next ? localStorage.setItem(storageKey, '1') : localStorage.removeItem(storageKey) } catch { /* sem storage */ }
  }
  return (
    <div className="flex flex-col items-center justify-center py-16 px-6 text-center gap-4">
      <div className="text-5xl p-4 rounded-2xl bg-neutral-900/60 border border-neutral-800 shadow-inner">{icon}</div>
      <div>
        <p className="text-lg font-bold text-white">{label}</p>
        <p className="text-sm text-neutral-400 mt-1">{t('workspace_components.eject_modal.coming_soon_desc', 'Em breve disponível para Eject & Sync no MetaBuilder PRO')}</p>
      </div>
      <div className="flex flex-wrap gap-2 justify-center mt-2 max-w-md">
        {features.map(f => (
          <span key={f} className="px-2.5 py-1 text-xs bg-neutral-900 text-neutral-400 border border-neutral-800 rounded-full font-mono">{f}</span>
        ))}
      </div>
      <div className="mt-2 px-3.5 py-1.5 bg-amber-500/10 border border-amber-500/20 rounded-xl text-xs font-semibold text-amber-400 flex items-center gap-2">
        <Clock className="w-3.5 h-3.5" /> {t('workspace_components.eject_modal.roadmap_badge', 'Roadmap — aguarde novidades nas próximas releases!')}
      </div>
      <button
        type="button"
        onClick={toggleNotify}
        className={`px-4 py-2 rounded-xl text-xs font-bold border transition-colors ${notify ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400' : 'bg-indigo-600 border-indigo-500 text-white hover:bg-indigo-500'}`}
      >
        {notify
          ? t('workspace_components.eject_modal.notify_on', '✓ Interesse registrado (clique para desfazer)')
          : t('workspace_components.eject_modal.notify_me', 'Quero ser avisado quando sair')}
      </button>
    </div>
  )
}

// ─── Config types ─────────────────────────────────────────────────────────────
interface NodeConfig {
  dbStack: string
  connectionString: string
  auth: { authType: string; hashFormat: string }
  projectName: string
  projectSlug: string
}

interface JavaConfig {
  jdkVersion: string
  groupId: string
  artifactId: string
  port: number
  dbStack: string
  connectionString: string
  jwt: boolean
  jwtHash: string
  migrations: boolean
  migrationEngine: string
  testService: boolean
  testController: boolean
  dockerfile: boolean
  dockerCompose: boolean
  envExample: boolean
  swagger: boolean
  readme: boolean
}

export function IDEHeader({
  target,
  sandboxMode,
  setShowDiscardConfirm,
  isDiscarding,
  isConfirming,
  handleOpenCommitModal,
  handleSyncFromWeb,
  isSyncing,
  selectedBranch,
  handleBranchChange,
  branches,
  isCommitLoading,
  isCommitting,
  handlePushToRemote,
  isPushing,
  handlePullFromRemote,
  isPulling,
  handleShowLogs,
  setShowGitSettings,
  onDelivery,
  onSwitchFolder,
  onSwitchTarget,
  dirtyByTarget,
  syncReadyFolder,
  onResetProject,
  deliveryReady,
  onOpenTests,
  showConsole,
  setShowConsole,
  showSidebar,
  setShowSidebar,
  setIsMinimized,
  closeIDE
}: IDEHeaderProps) {
  const { t, language } = useI18n()
  const defaultGroupId = `com.${target.slug.replace(/-/g, '').toLowerCase() || 'app'}`

  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<StackTab>('nodejs')

  // Idioma de Destino da Geração do Código (totalmente desacoplado do idioma da IDE)
  const [genLanguage, setGenLanguage] = useState<'pt' | 'en' | 'es'>((language as any) || 'pt')
  const [isGenLangOpen, setIsGenLangOpen] = useState(false)
  const genLangDropdownRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (isSyncModalOpen) {
      setGenLanguage((language as any) || 'pt')
      setIsGenLangOpen(false)
    }
  }, [isSyncModalOpen, language])

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (genLangDropdownRef.current && !genLangDropdownRef.current.contains(event.target as Node)) {
        setIsGenLangOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const [nodeConfig, setNodeConfig] = useState<NodeConfig>({
    dbStack: 'postgresql',
    connectionString: '',
    auth: { authType: 'database', hashFormat: 'bcrypt' },
    projectName: target.name,
    projectSlug: target.slug,
  })

  const [javaConfig, setJavaConfig] = useState<JavaConfig>({
    jdkVersion: '21',
    groupId: defaultGroupId,
    artifactId: `${target.slug}-backend`,
    port: 8080,
    dbStack: 'postgresql',
    connectionString: '',
    jwt: true,
    jwtHash: 'bcrypt',
    migrations: false,
    migrationEngine: 'flyway',
    testService: true,
    testController: true,
    dockerfile: true,
    dockerCompose: true,
    envExample: true,
    swagger: true,
    readme: true,
  })

  // gestão de acesso (Usuários, Grupos de Acesso e Permissões de Telas) e resumo do que o projeto já tem configurado
  const [accessAdmin, setAccessAdmin] = useState(false)
  // login do app gerado: o do projeto, sem autenticação ou LDAP
  const [loginMode, setLoginMode] = useState<LoginMode>('project')
  const detected = useDetectedSetup(target, isSyncModalOpen)

  // Ao abrir a Sincronização: a aba vem da pilha da pasta aberta (vendas-pg-java abre em Java) e as opções vêm da última sincronização DESTA pasta.
  // Roda só na abertura, para nunca passar por cima do que o dev está mexendo com a janela aberta.
  useEffect(() => {
    if (!isSyncModalOpen) return
    let alive = true
    ;(async () => {
      const folder = folderKeyOf(target)
      const prefs = readSyncPrefs(folder)
      let stack: FolderStack = 'desconhecida'
      try { stack = await detectFolderStack(folder) } catch { /* sem desktop: cai no sufixo do nome e na última usada */ }
      if (!alive) return
      setActiveTab(pickInitialTab(stack, stackOfName(folder), prefs?.tab))
      if (prefs) {
        setAccessAdmin(prefs.accessAdmin)
        setLoginMode(prefs.loginMode)
        setJavaConfig(c => mergeJavaPrefs(c, prefs.java))
      }
    })()
    return () => { alive = false }
  }, [isSyncModalOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  // Pasta de outra pilha: sincronizar aqui misturaria Node e Java. Oferece uma pasta nova (principal), limpar a atual ou cancelar.
  const [mismatch, setMismatch] = useState<{ current: Pilha; wanted: Pilha; suggestion: string } | null>(null)
  const [newFolderFor, setNewFolderFor] = useState<{ wanted: Pilha; suggestion: string; first?: boolean } | null>(null)
  const { toast } = useToast()
  // o Ambiente de Testes só vale com um app sincronizado do projeto (a pasta existe em AGTech\MetaBuilderPRO)
  const [testsReady, setTestsReady] = useState(false)
  useEffect(() => {
    let vivo = true
    hasSyncedAppFolder(target.id, target.slug).then(v => { if (vivo) setTestsReady(v) })
    return () => { vivo = false }
  }, [target.id, target.slug, isSyncing])

  // Sincronizar numa pasta nova (renomeada ou criada agora): troca de pasta e continua sozinho quando o Sync local da nova pasta estiver pronto
  const pendingSync = useRef<string | null>(null)
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const syncAfterSwitch = async (name: string, message: string) => {
    pendingSync.current = name
    if (pendingTimer.current) clearTimeout(pendingTimer.current)
    // se a nova pasta não ficar pronta, devolve o controle ao dev (abre o modal de novo, como antes)
    pendingTimer.current = setTimeout(() => {
      if (pendingSync.current === name) { pendingSync.current = null; setIsSyncModalOpen(true) }
    }, 30000)
    await onSwitchFolder(name)
    toast(message, 'success')
  }
  useEffect(() => {
    if (pendingSync.current && syncReadyFolder === pendingSync.current && folderKeyOf(target) === pendingSync.current) {
      pendingSync.current = null
      if (pendingTimer.current) clearTimeout(pendingTimer.current)
      runSync()
    }
  }, [syncReadyFolder, folderKeyOf(target)]) // eslint-disable-line react-hooks/exhaustive-deps

  const confirmSync = async () => {
    pendingSync.current = null
    if (target.type === 'project') {
      const wanted: Pilha = activeTab === 'java' ? 'java' : 'node'
      const current = await detectFolderStack(folderKeyOf(target)).catch(() => 'desconhecida' as const)
      if ((current === 'node' || current === 'java') && current !== wanted) {
        const taken = (await listProjectFolders(target.id, target.slug).catch(() => [])).map(f => f.name)
        setIsSyncModalOpen(false)
        setMismatch({ current, wanted, suggestion: suggestFolderName(target.slug, wanted, [...taken, folderKeyOf(target)]) })
        return
      }
      const nomeAtual = folderKeyOf(target)
      const nomeAnuncia = stackOfName(nomeAtual)
      // pasta vazia com o nome puro do projeto (a que a IDE cria ao abrir): renomeia para <projeto>-<pilha> e reabre nela
      if (current === 'vazia' && nomeAtual.toLowerCase() === target.slug.toLowerCase()) {
        const taken = (await listProjectFolders(target.id, target.slug).catch(() => [])).map(f => f.name)
        const novo = suggestFolderName(target.slug, wanted, taken.filter(n => n.toLowerCase() !== nomeAtual.toLowerCase()))
        if (await renameProjectFolder(nomeAtual, novo, target.id, target.slug)) {
          setIsSyncModalOpen(false)
          await syncAfterSwitch(novo, t('ide_folder.after_rename', 'Pasta renomeada para {name}. Continuando a sincronização...').replace('{name}', novo))
          return
        }
      }
      // não deu para renomear, ou a pasta vazia tem nome de outra pilha (vendas-ora-node para sincronizar Java): propõe <projeto>-<pilha> (o dev pode editar ou manter o nome)
      if (current === 'vazia' && (nomeAtual.toLowerCase() === target.slug.toLowerCase() || (nomeAnuncia && nomeAnuncia !== wanted))) {
        const taken = (await listProjectFolders(target.id, target.slug).catch(() => [])).map(f => f.name)
        setIsSyncModalOpen(false)
        setNewFolderFor({ wanted, first: true, suggestion: suggestFolderName(target.slug, wanted, taken.filter(n => n.toLowerCase() !== nomeAtual.toLowerCase())) })
        return
      }
    }
    runSync()
  }

  const runSync = () => {
    setIsSyncModalOpen(false)
    // lembra as opções desta sincronização para a próxima vez que a janela abrir nesta pasta
    saveSyncPrefs(folderKeyOf(target), { tab: activeTab === 'java' ? 'java' : 'nodejs', accessAdmin, loginMode, java: pickJavaPrefs(javaConfig) })
    const withAccess = accessAdmin && loginMode === 'project' && (target.type === 'workspace' || detected?.auth?.type === 'database')
    const authStrategy = loginMode === 'none' || loginMode === 'ldap' ? loginMode : undefined
    if (activeTab === 'java') {
      handleSyncFromWeb('java-spring', javaConfig.groupId, javaConfig.port, genLanguage, {
        accessAdmin: withAccess,
        authStrategy,
        javaOptions: {
          javaVersion: Number(javaConfig.jdkVersion) === 17 ? 17 : 21,
          javaArtifactId: javaConfig.artifactId,
          jwtEnabled: javaConfig.jwt,
          passwordHashAlgorithm: javaConfig.jwtHash,
          generateMigrations: javaConfig.migrations,
          migrationEngine: javaConfig.migrationEngine,
          generateServiceTests: javaConfig.testService,
          generateControllerTests: javaConfig.testController,
          generateDockerfile: javaConfig.dockerfile,
          generateDockerCompose: javaConfig.dockerCompose,
          generateEnvExample: javaConfig.envExample,
          generateOpenApi: javaConfig.swagger,
          generateReadme: javaConfig.readme,
        },
      })
    } else {
      handleSyncFromWeb('nodejs', undefined, undefined, genLanguage, { accessAdmin: withAccess, authStrategy })
    }
  }

  const activeTabDef = TABS.find(t => t.id === activeTab)!
  const canSync = activeTab === 'nodejs' || activeTab === 'java'

  return (
    <div className="bg-[#1a1b1e] border-b border-neutral-800 flex items-center justify-between px-4 py-2 shrink-0 shadow-lg relative">
      <div data-help-id="ide.title" className="flex items-center gap-2">
        <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-indigo-500/10 text-indigo-400">
          <FolderGit2 className="w-4 h-4" />
        </div>
        <div className="flex flex-col">
          <span className="text-sm font-bold text-white leading-tight">
            {t('workspace_components.ide_local.title', 'IDE Local')}
          </span>
          {onSwitchTarget ? (
            <IDETargetSwitcher target={target} onSwitch={next => { void onSwitchTarget(next) }} dirtyById={dirtyByTarget} />
          ) : (
            <span className="text-xs text-neutral-500">
              {target.type === 'workspace' ? t('workspace_components.ide_local.workspace_label', 'Workspace') : t('workspace_components.ide_local.project_label', 'Projeto')}: {target.name}
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        {/* Botões de Ação da IDE */}
        <div className="flex items-center gap-2 mr-4 border-r border-neutral-800 pr-4">
          {sandboxMode ? (
            <>
              <button
                data-help-id="ide.btn_discard"
                onClick={() => setShowDiscardConfirm(true)}
                disabled={isDiscarding || isConfirming}
                className="flex items-center gap-2 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-white rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
              >
                <XCircle className="w-3.5 h-3.5 text-red-400" />
                {isDiscarding ? t('workspace_components.ide_local.discarding', 'Descartando...') : t('workspace_components.ide_local.discard', 'Descartar')}
              </button>
              <button
                data-help-id="ide.btn_merge"
                onClick={() => handleOpenCommitModal('merge')}
                disabled={isDiscarding || isConfirming}
                className="flex items-center gap-2 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition-colors shadow-lg shadow-emerald-500/20 disabled:opacity-50"
              >
                {isConfirming ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                {isConfirming ? t('workspace_components.ide_local.confirming', 'Confirmando...') : t('workspace_components.ide_local.confirm_merge', 'Confirmar Merge')}
              </button>
            </>
          ) : (
            <>
            <button
              data-help-id="ide.btn_delivery"
              onClick={onDelivery}
              disabled={!deliveryReady || isSyncing}
              title={deliveryReady
                ? t('delivery.button_title', 'Gera uma cópia limpa do projeto sincronizado (sem Git nem segredos), em pasta ou ZIP')
                : t('delivery.button_disabled', 'Sincronize o projeto primeiro para poder gerar a Entrega')}
              className="flex items-center gap-2 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-white rounded-lg text-xs font-semibold transition-colors border border-neutral-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Package className="w-3.5 h-3.5" />
              {t('delivery.title', 'Entrega')}
            </button>
            <button
              data-help-id="ide.btn_sync"
              onClick={() => setIsSyncModalOpen(true)}
              disabled={isSyncing}
              className="flex items-center gap-2 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold transition-colors shadow-lg shadow-indigo-500/20 disabled:opacity-50"
            >
              <DownloadCloud className="w-3.5 h-3.5" />
              {isSyncing ? t('workspace_components.ide_local.syncing', 'Sincronizando...') : t('workspace_components.ide_local.eject_sync', 'Sincronizar')}
            </button>
            </>
          )}

          <div data-help-id="ide.folder"><IDEFolderSwitcher target={target} onSwitch={onSwitchFolder} refreshKey={isSyncing} /></div>

          <div data-help-id="ide.branch" className="flex items-center bg-neutral-900 border border-neutral-800 rounded-lg overflow-hidden h-8">
            <div className="px-2 bg-neutral-800 text-neutral-400 border-r border-neutral-700 flex items-center h-full">
              <FolderGit2 className="w-3.5 h-3.5" />
            </div>
            <select
              value={selectedBranch}
              onChange={(e) => handleBranchChange(e.target.value)}
              className="bg-transparent text-xs text-neutral-300 font-mono px-2 py-1 outline-none min-w-[120px] h-full"
            >
              <option value="__NEW_BRANCH__" className="text-emerald-400 font-bold bg-neutral-900">
                {t('workspace_components.ide_local.new_branch', '+ Nova Branch...')}
              </option>
              <optgroup label={t('workspace_components.ide_local.branches_group', 'Branches')}>
                {branches.map(b => (
                  <option key={b} value={b} className="bg-neutral-900 text-neutral-300">
                    {b}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>

          <button
            data-help-id="ide.btn_commit"
            onClick={() => handleOpenCommitModal('commit')}
            disabled={isCommitLoading || isCommitting}
            className="flex items-center gap-2 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
            title={t('workspace_components.ide_local.commit_tooltip', 'Commit Local')}
          >
            {isCommitLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Commit
          </button>

          <button
            data-help-id="ide.btn_push"
            onClick={handlePushToRemote}
            disabled={isPushing}
            className="flex items-center gap-2 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
            title={t('workspace_components.ide_local.push_tooltip', 'Push para Remoto (GitHub)')}
          >
            {isPushing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />} Push
          </button>

          <button
            data-help-id="ide.btn_pull"
            onClick={handlePullFromRemote}
            disabled={isPulling}
            className="flex items-center gap-2 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
            title={t('workspace_components.ide_local.pull_tooltip', 'Pull do Remoto (GitHub)')}
          >
            {isPulling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />} Pull
          </button>

          <button
            data-help-id="ide.btn_history"
            onClick={handleShowLogs}
            className="flex items-center gap-2 px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white rounded-lg text-xs font-semibold transition-colors"
            title={t('workspace_components.ide_local.history_tooltip', 'Ver Histórico (Git Log)')}
          >
            <History className="w-3.5 h-3.5" /> {t('workspace_components.ide_local.history_btn', 'Histórico')}
          </button>

          <button
            data-help-id="ide.btn_gitsettings"
            onClick={() => setShowGitSettings(true)}
            className="flex items-center justify-center w-8 h-8 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white rounded-lg transition-colors border border-neutral-700"
            title={t('workspace_components.ide_local.git_settings_tooltip', 'Configurações Git (Remote & Pipeline)')}
          >
            <Settings className="w-4 h-4" />
          </button>

          {/* Tema e idioma (valem para todas as janelas do app) */}
          <div data-help-id="ide.theme"><IdeThemeLanguage /></div>

          {/* Ambiente de Testes */}
          {onOpenTests && (
            <button
              data-help-id="ide.btn_tests"
              onClick={onOpenTests}
              disabled={!testsReady}
              className="flex items-center justify-center w-8 h-8 bg-neutral-800 hover:bg-neutral-700 text-amber-500 hover:text-amber-400 rounded-lg transition-colors border border-neutral-700 disabled:opacity-40 disabled:cursor-not-allowed"
              title={testsReady ? t('ide_tests.open', 'Ambiente de Testes') : t('ide_tests.need_sync', 'Sincronize o projeto na IDE (pasta em AGTech\\MetaBuilderPRO) para liberar o Ambiente de Testes')}
            >
              <FlaskConical className="w-4 h-4" />
            </button>
          )}

          {/* Console toggle button */}
          <button
            data-help-id="ide.btn_console"
            onClick={() => setShowConsole(v => !v)}
            className={`flex items-center justify-center w-8 h-8 rounded-lg transition-colors border ${showConsole
                ? 'bg-indigo-500/20 border-indigo-500/40 text-indigo-400'
                : 'bg-neutral-800 border-neutral-700 text-neutral-400 hover:text-white hover:bg-neutral-700'
              }`}
            title={showConsole ? t('workspace_components.ide_local.hide_console', 'Ocultar Console') : t('workspace_components.ide_local.show_console', 'Mostrar Console')}
          >
            <PanelBottomOpen className="w-4 h-4" />
          </button>

          {/* Sidebar toggle button */}
          <button
            data-help-id="ide.btn_files"
            onClick={() => setShowSidebar(v => !v)}
            className={`flex items-center justify-center w-8 h-8 rounded-lg transition-colors border ${showSidebar
                ? 'bg-indigo-500/20 border-indigo-500/40 text-indigo-400'
                : 'bg-neutral-800 border-neutral-700 text-neutral-400 hover:text-white hover:bg-neutral-700'
              }`}
            title={showSidebar ? t('workspace_components.ide_local.hide_files', 'Ocultar Arquivos') : t('workspace_components.ide_local.show_files', 'Mostrar Arquivos')}
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        </div>

        <IdeZoomToggle variant="ide" />

        <IdeHelpMenu />

        <button
          data-help-id="ide.btn_minimize"
          onClick={() => setIsMinimized(true)}
          className="px-3 py-1.5 rounded-lg text-indigo-400 hover:text-indigo-300 hover:bg-indigo-500/10 transition-all flex items-center gap-2 text-xs font-bold"
          title={t('workspace_components.ide_local.minimize_ide', 'Minimizar IDE')}
        >
          <Minimize2 className="w-3.5 h-3.5" />
        </button>

        <button
          data-help-id="ide.btn_close"
          onClick={closeIDE}
          className="w-8 h-8 flex items-center justify-center rounded-lg bg-neutral-800 hover:bg-red-500/80 text-neutral-300 hover:text-white transition-colors"
          title={t('workspace_components.ide_local.close_ide', 'Fechar IDE')}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* ── Eject & Sync Modal (Enterprise Layout) ── */}
      <AnimatePresence>
        {isSyncModalOpen && (
          <div className="fixed inset-0 z-[999999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              className="w-full max-w-4xl bg-[#1e1e1e] border border-neutral-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden max-h-[90vh]"
            >
              {/* Header */}
              <div data-help-id="ide.eject_header" className="px-6 py-4 border-b border-neutral-800 flex items-center justify-between bg-[#151515] shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-500/10 flex items-center justify-center border border-indigo-500/20">
                    <DownloadCloud className="w-5 h-5 text-indigo-400" />
                  </div>
                  <div>
                    <h2 className="text-lg font-bold text-white">
                      {t('workspace_components.eject_modal.title', 'Configuração de Sincronização')}
                    </h2>
                    <p className="text-xs text-neutral-400">
                      {t('workspace_components.eject_modal.subtitle', 'Configure os parâmetros da stack, componentes e arquitetura do backend')}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  {/* Seletor de Idioma de Destino da Geração */}
                  <div className="relative" ref={genLangDropdownRef} data-help-id="ide.eject_lang">
                    <button
                      type="button"
                      onClick={() => setIsGenLangOpen(!isGenLangOpen)}
                      className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-neutral-900 border border-neutral-800 text-neutral-300 hover:text-white hover:border-neutral-700 transition-all active:scale-95 shadow-sm"
                      title={t('workspace_components.eject_modal.target_lang_tooltip', 'Idioma do código gerado')}
                    >
                      <div className="w-5 h-5 rounded-full overflow-hidden border border-neutral-700 shadow-sm flex-shrink-0">
                        <img
                          src={GEN_LANGUAGES.find(l => l.code === genLanguage)?.flag || GEN_LANGUAGES[0].flag}
                          alt={genLanguage}
                          className="w-full h-full object-cover scale-125"
                        />
                      </div>
                      <span className="text-xs font-bold font-mono tracking-wider">
                        {GEN_LANGUAGES.find(l => l.code === genLanguage)?.short || 'PT'}
                      </span>
                      <ChevronDown className={`w-3.5 h-3.5 text-neutral-400 transition-transform duration-200 ${isGenLangOpen ? 'rotate-180' : ''}`} />
                    </button>

                    <AnimatePresence>
                      {isGenLangOpen && (
                        <motion.div
                          data-tour-popup=""
                          initial={{ opacity: 0, y: 6, scale: 0.96 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: 6, scale: 0.96 }}
                          className="absolute right-0 mt-2 w-52 z-[1000000] bg-[#1a1b1e] border border-neutral-800 rounded-2xl shadow-2xl p-1.5 overflow-hidden"
                        >
                          <p className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest px-3 py-2">
                            {t('workspace_components.eject_modal.target_lang_title', 'Idioma de Geração')}
                          </p>
                          {GEN_LANGUAGES.map((lang) => (
                            <button
                              key={lang.code}
                              type="button"
                              onClick={() => {
                                setGenLanguage(lang.code)
                                setIsGenLangOpen(false)
                              }}
                              className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition-all ${
                                genLanguage === lang.code
                                  ? 'bg-indigo-500/15 text-indigo-400 font-bold'
                                  : 'text-neutral-400 hover:bg-neutral-800/80 hover:text-white'
                              }`}
                            >
                              <div className="flex items-center gap-2.5">
                                <div className="w-5 h-5 rounded-full overflow-hidden border border-neutral-700 shadow-sm">
                                  <img src={lang.flag} alt={lang.label} className="w-full h-full object-cover scale-125" />
                                </div>
                                <span>{lang.label}</span>
                              </div>
                              {genLanguage === lang.code && <Check className="w-3.5 h-3.5 text-indigo-400" />}
                            </button>
                          ))}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>

                  <button
                    onClick={() => setIsSyncModalOpen(false)}
                    className="p-2 hover:bg-neutral-800 rounded-lg text-neutral-400 hover:text-white transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Tab Bar */}
              <div data-help-id="ide.eject_tabs" className="flex px-6 pt-4 border-b border-neutral-800 gap-6 bg-[#151515] overflow-x-auto scrollbar-none shrink-0">
                {TABS.map(tab => {
                  const isActive = activeTab === tab.id
                  const isLocked = tab.status === 'roadmap'
                  const isSoon   = tab.status === 'soon'

                  return (
                    <button
                      key={tab.id}
                      onClick={() => setActiveTab(tab.id)}
                      className={`pb-3 text-sm font-semibold flex items-center gap-2 border-b-2 transition-colors shrink-0 ${
                        isActive
                          ? 'border-indigo-500 text-white'
                          : isLocked
                            ? 'border-transparent text-neutral-600 hover:text-neutral-400'
                            : 'border-transparent text-neutral-400 hover:text-neutral-200'
                      }`}
                    >
                      <span className="text-base">{tab.icon}</span>
                      <span>{tab.label}</span>
                      {tab.beta && (
                        <span className="px-1.5 py-0.5 text-[9px] font-bold bg-sky-500/20 text-sky-400 border border-sky-500/30 rounded-full leading-none">BETA</span>
                      )}
                      {isSoon && (
                        <span className="px-1.5 py-0.5 text-[9px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30 rounded-full leading-none">
                          {t('workspace_components.eject_modal.soon_badge', 'EM BREVE')}
                        </span>
                      )}
                      {isLocked && (
                        <Lock className="w-3 h-3 text-neutral-600 ml-0.5" />
                      )}
                    </button>
                  )
                })}
              </div>

              {/* Content Area */}
              <div data-help-id="ide.eject_content" className="p-6 bg-[#1a1a1a] flex-1 overflow-y-auto max-h-[65vh]">
                {activeTab === 'nodejs' && <NodeJsPanel config={nodeConfig} onChange={setNodeConfig} detected={detected} accessAdmin={accessAdmin} setAccessAdmin={setAccessAdmin} workspace={target.type === 'workspace'} loginMode={loginMode} setLoginMode={setLoginMode} />}
                {activeTab === 'java'   && <JavaPanel   config={javaConfig} onChange={setJavaConfig} detected={detected} accessAdmin={accessAdmin} setAccessAdmin={setAccessAdmin} workspace={target.type === 'workspace'} loginMode={loginMode} setLoginMode={setLoginMode} />}
                {activeTab === 'nestjs' && (
                  <ComingSoonPanel stack="nestjs" icon="🦅" label="NestJS + Prisma"
                    features={['TypeScript nativo', 'Decorators', 'Prisma ORM', 'Swagger integrado', 'Guards & Interceptors']} />
                )}
                {activeTab === 'python' && (
                  <ComingSoonPanel stack="python" icon="🐍" label="Python FastAPI"
                    features={['FastAPI', 'SQLAlchemy', 'Pydantic', 'Alembic Migrations', 'Async/await']} />
                )}
                {activeTab === 'csharp' && (
                  <ComingSoonPanel stack="csharp" icon="💜" label="C# .NET 8"
                    features={['.NET 8 Minimal API', 'Entity Framework', 'JWT Auth', 'Swagger', 'Docker ready']} />
                )}
                {activeTab === 'php' && (
                  <ComingSoonPanel stack="php" icon="🐘" label="PHP (Laravel)"
                    features={['Laravel 11', 'Eloquent ORM', 'Sanctum Auth', 'Artisan CLI', 'Blade ou API']} />
                )}
                {activeTab === 'go' && (
                  <ComingSoonPanel stack="go" icon="🐹" label="Go (Gin + GORM)"
                    features={['Gin Router', 'GORM', 'JWT', 'Air live-reload', 'Docker multi-stage']} />
                )}
                {activeTab === 'rails' && (
                  <ComingSoonPanel stack="rails" icon="💎" label="Ruby on Rails"
                    features={['Rails 8 API', 'ActiveRecord', 'Devise Auth', 'Swagger', 'RSpec']} />
                )}
              </div>

              {/* Footer */}
              <div className="p-4 bg-[#151515] border-t border-neutral-800 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2 text-xs text-neutral-400">
                  <span className="text-lg">{activeTabDef.icon}</span>
                  <span>
                    {canSync
                      ? t('workspace_components.eject_modal.syncing_as', 'Sincronizando projeto como: {stack}').replace('{stack}', activeTabDef.label)
                      : t('workspace_components.eject_modal.select_stack', 'Selecione uma stack disponível para sincronizar')
                    }
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    data-help-id="ide.eject_cancel"
                    onClick={() => setIsSyncModalOpen(false)}
                    className="px-4 py-2 text-sm font-semibold text-neutral-400 hover:text-white transition-colors"
                  >
                    {t('workspace_components.ide_local.cancel', 'Cancelar')}
                  </button>
                  <button
                    data-help-id="ide.eject_confirm"
                    onClick={confirmSync}
                    disabled={!canSync}
                    className="flex items-center gap-2 px-6 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-sm font-bold transition-all shadow-lg shadow-indigo-500/20 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <DownloadCloud className="w-4 h-4" />
                    {t('workspace_components.eject_modal.sync_repo', 'Sincronizar Repositório')}
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Pilha trocada: a pasta é de uma pilha e o dev vai sincronizar a outra */}
      {mismatch && !newFolderFor && (
        <StackMismatchDialog
          current={mismatch.current}
          wanted={mismatch.wanted}
          suggestion={mismatch.suggestion}
          onCancel={() => setMismatch(null)}
          onOtherFolder={() => setNewFolderFor({ wanted: mismatch.wanted, suggestion: mismatch.suggestion })}
          onClean={async () => {
            const ok = await askDialog(t('ide_folder.mismatch_clean_confirm', 'Isso apaga TODOS os arquivos e o histórico Git local da pasta atual. Não dá para desfazer. Continuar?'), {
              title: t('ide_folder.mismatch_clean', 'Limpar esta pasta e sincronizar aqui'), kind: 'warning',
              okLabel: t('ide_folder.mismatch_clean_ok', 'Limpar'), cancelLabel: t('ide_folder.cancel', 'Cancelar'),
            })
            if (!ok) return
            setMismatch(null)
            await onResetProject()
            toast(t('ide_folder.after_clean', 'Pasta limpa. Clique em Sincronizar para continuar.'), 'success')
            setIsSyncModalOpen(true)
          }}
        />
      )}
      {newFolderFor && (
        <NewFolderDialog
          target={target}
          initialName={newFolderFor.suggestion}
          onCancel={() => setNewFolderFor(null)}
          onConfirm={async (name) => {
            const first = newFolderFor.first
            setNewFolderFor(null); setMismatch(null)
            if (first && name === folderKeyOf(target)) { runSync(); return }
            await syncAfterSwitch(name, t('ide_folder.after_switch', 'Agora na pasta {name}. Continuando a sincronização...').replace('{name}', name))
          }}
        />
      )}
    </div>
  )
}
