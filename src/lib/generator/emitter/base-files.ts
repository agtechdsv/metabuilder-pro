import { AppAST } from '../ast'
import { routesNeedExport } from '../layers/export'
import { biEngineEnabled } from '../layers/bi-engine'
import { getGeneratorDictionary } from '../i18n'

import { generateAiDbRoute } from '../layers/ai-db-route'

export function generateBaseFiles(ast: AppAST, files: Map<string, string>) {
  const d = getGeneratorDictionary(ast.targetLanguage)

  // package.json
  files.set('package.json', JSON.stringify({
    name: ast.projectName.toLowerCase().replace(/[^a-z0-9]/g, '-'),
    version: "1.0.0",
    private: true,
    scripts: {
      "dev": "next dev",
      "build": "next build",
      "start": "next start"
    },
    dependencies: {
      "next": "16.4.6",
      "react": "19.2.4",
      "react-dom": "19.2.4",
      "lucide-react": "^1.14.0",
      "clsx": "^2.1.1",
      "tailwind-merge": "^3.5.0",
      "framer-motion": "^12.38.0",
      "date-fns": "^4.3.0",
      "leaflet": "^1.9.4",
      "react-leaflet": "^5.0.0",
      "@xyflow/react": "^12.10.2",
      "dagre": "^0.8.5",
      "recharts": "^3.8.1",
      "react-is": "^19.2.4",
      "@dnd-kit/core": "^6.3.1",
      "@dnd-kit/sortable": "^10.0.0",
      "@dnd-kit/utilities": "^3.2.2",
      "react-hook-form": "^7.54.0",
      "@hookform/resolvers": "^3.9.0",
      "zod": "^3.23.0",
      "@radix-ui/react-label": "^2.1.0",
      "@radix-ui/react-slot": "^1.1.0",
      "@radix-ui/react-tabs": "^1.1.0",
      "bcryptjs": "^2.4.3",
      "jose": "^5.4.0",
      ...(ast.authConfig?.authType === 'ldap' ? { "ldapts": "^7.2.0" } : {}),
      ...(routesNeedExport(ast) || biEngineEnabled(ast) ? { "exceljs": "^4.4.0" } : {}),
      ...(biEngineEnabled(ast) ? { "jspdf": "^4.2.1" } : {}),
      // pacotes do Supabase só com o banco Supabase (ou tela de IA que os importa): o cliente das telas de IA nas outras pilhas é local (/api/ai-db)
      ...(ast.dbStack === 'supabase' || ast.routes.some(r => r.isAiGenerated && /@supabase\//.test(String(r.componentCode || '')))
          ? { "@supabase/ssr": "^0.5.0", "@supabase/supabase-js": "^2.45.0" }
          : {}),
      ...(ast.dbStack === 'supabase'
          ? {}
          : ast.dbStack === 'oracle'
            ? { "oracledb": "^6.5.0" }
            : ast.dbStack === 'mysql'
              ? { "mysql2": "^3.11.0" }
              : ast.dbStack === 'sqlserver'
                ? { "mssql": "^11.0.0" }
                : { "pg": "^8.13.0" })
    },
    devDependencies: {
      "typescript": "^5.6.0",
      "@types/node": "^22",
      "@types/react": "^19",
      "@types/react-dom": "^19",
      "@types/leaflet": "^1.9.16",
      "@types/dagre": "^0.7.54",
      "tailwindcss": "^3.4.0",
      "postcss": "^8.4.0",
      "autoprefixer": "^10.4.20",
      "@types/bcryptjs": "^2.4.6",
      // o `next build` confere os tipos: pg, mssql e oracledb não trazem os seus
      ...(ast.dbStack === 'sqlserver' ? { "@types/mssql": "^9.1.5" } : ast.dbStack === 'oracle' ? { "@types/oracledb": "^6.5.0" } : ast.dbStack === 'supabase' || ast.dbStack === 'mysql' ? {} : { "@types/pg": "^8.11.10" })
    },
    // exceljs (exportação) puxa traverse@>=0.3 <0.4: a 0.3.10 exige uma versão de which-typed-array que o registro não tem e o npm install falha
    ...(routesNeedExport(ast) ? { overrides: { "traverse": "0.3.9" } } : {})
  }, null, 2))

  // .env.local
  const envLines: string[] = []
  if (ast.dbStack === 'supabase') {
    envLines.push(`NEXT_PUBLIC_SUPABASE_URL="${ast.supabaseUrl || ''}"`)
    envLines.push(`NEXT_PUBLIC_SUPABASE_ANON_KEY="${ast.supabaseAnonKey || ''}"`)
  } else if (ast.dbStack === 'oracle') {
    let connStr = (ast.dbConnectionString || '').trim()
    let dbUser = 'admin'
    let dbPass = 'password'

    if (connStr.startsWith('oracle://') || connStr.startsWith('oracledb://')) {
      connStr = connStr.replace(/^oracle(db)?:\/\//, '')
    }
    if (connStr.includes('@')) {
      const [authPart, hostPart] = connStr.split('@')
      connStr = hostPart
      if (authPart.includes(':')) {
        const [u, ...pParts] = authPart.split(':')
        dbUser = decodeURIComponent(u)
        dbPass = decodeURIComponent(pParts.join(':'))
      } else {
        dbUser = decodeURIComponent(authPart)
      }
    }
    envLines.push(`DB_CONNECTION_STRING="${connStr || 'localhost:1521/XEPDB1'}"`)
    envLines.push(`DB_USER="${dbUser}"`)
    envLines.push(`DB_PASSWORD="${dbPass}"`)
  } else if (ast.dbStack === 'mysql') {
    envLines.push(`DATABASE_URL="${ast.dbConnectionString || 'mysql://user:password@localhost:3306/db_name'}"`)
  } else if (ast.dbStack === 'sqlserver') {
    envLines.push(`DATABASE_URL="${ast.dbConnectionString || 'Server=localhost,1433;Database=db_name;User Id=user;Password=password;Encrypt=true'}"`)
  } else {
    envLines.push(`DATABASE_URL="${ast.dbConnectionString || 'postgres://user:pass@localhost:5432/db'}"`)
  }

  const supaUrl = ast.supabaseUrl || process.env.NEXT_PUBLIC_SUPABASE_URL || ''
  const supaKey = ast.supabaseAnonKey || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''

  if (ast.dbStack === 'supabase') {
    if (supaUrl) envLines.push(`NEXT_PUBLIC_SUPABASE_URL="${supaUrl}"`)
    if (supaKey) envLines.push(`NEXT_PUBLIC_SUPABASE_ANON_KEY="${supaKey}"`)
  }
  // só as telas feitas por IA usam o id do projeto
  if (ast.projectId && ast.routes.some(r => r.isAiGenerated)) {
    envLines.push(`NEXT_PUBLIC_PROJECT_ID="${ast.projectId}"`)
  }

  // Segredo que assina a sessão de login do app (cookie mb_session). Cada exportação gera o seu; em produção defina
  // MB_SESSION_SECRET no ambiente de hospedagem (com outro valor, se quiser) e nunca o publique.
  const sessionSecretBytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(sessionSecretBytes)
  envLines.push('# Assina a sessão de login do app. Em produção defina esta variável no ambiente de hospedagem (nunca a publique).')
  envLines.push(`MB_SESSION_SECRET="${Array.from(sessionSecretBytes, b => b.toString(16).padStart(2, '0')).join('')}"`)

  if (ast.authConfig?.authType === 'ldap') {
    envLines.push('# Login por LDAP / Active Directory: preencha com os dados do seu servidor')
    envLines.push('LDAP_URL="ldap://10.0.0.15:389"')
    envLines.push('LDAP_BASE_DN="dc=empresa,dc=local"')
    envLines.push('LDAP_BIND_DN="cn=metabuilder_service,ou=Services,dc=empresa,dc=local"')
    envLines.push('LDAP_BIND_PASSWORD="senha_secreta_do_bind"')
    envLines.push('LDAP_SEARCH_FILTER="(sAMAccountName={{username}})"')
  }

  // Central de Downloads: onde ficam as cópias das exportações e por quanto tempo (a retenção vem do Studio; 0 = não expira)
  envLines.push('# Pasta das cópias das exportações (vazio = Downloads/MetaBuilderExports do usuário que roda o app)')
  envLines.push('EXPORT_DIR=""')
  envLines.push(`EXPORT_RETENTION_HOURS="${ast.downloadRetentionHours === null ? 0 : (ast.downloadRetentionHours ?? 24)}"`)

  files.set('.env.local', envLines.join('\n'))

  // .gitignore
  files.set('.gitignore', `# dependencies
/node_modules
/.pnp
.pnp.js

# next.js
/.next/
/out/

# misc
.DS_Store

# local env files
.env*.local
.env
`)

  // .npmrc — acelera o npm install, previne backtracking de peer deps e pula auditoria de rede
  files.set('.npmrc', `# React 19: alguns pacotes ainda declaram peer dependency de versões antigas do React\nlegacy-peer-deps=true\n`)

  // tsconfig.json — essencial para o alias @/ funcionar
  files.set('tsconfig.json', JSON.stringify({
    compilerOptions: {
      target: "ES2017",
      lib: ["dom", "dom.iterable", "esnext"],
      allowJs: true,
      skipLibCheck: true,
      strict: true,
      noEmit: true,
      esModuleInterop: true,
      module: "esnext",
      moduleResolution: "bundler",
      resolveJsonModule: true,
      isolatedModules: true,
      jsx: "react-jsx",
      incremental: true,
      plugins: [{ name: "next" }],
      paths: { "@/*": ["./*"] }
    },
    include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts", ".next/dev/types/**/*.ts"],
    exclude: ["node_modules"]
  }, null, 2))

  // next.config.js (Next.js 14 não suporta .ts aqui)
  files.set('next.config.js', `/** @type {import('next').NextConfig} */
// MB_STANDALONE=1 só no build do Docker (veja o Dockerfile): gera a imagem enxuta. "next start" e o desenvolvimento seguem iguais.
${SECURITY_HEADERS_JS}

const nextConfig = {
  ...(process.env.MB_STANDALONE === '1' ? { output: 'standalone' } : {}),
  // cabeçalhos de segurança em todas as respostas (CSP e moldura só em produção)
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }]
  },
};

module.exports = nextConfig;
`)

  // postcss.config.js
  files.set('postcss.config.js', `module.exports = {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
`)


  // tailwind.config.ts
  files.set('tailwind.config.ts', `import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: 'class',
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: { extend: {} },
  plugins: [],
};
export default config;
`)

  // globals.css â€” idÃªntico ao Runtime Web
  files.set('app/globals.css', `@tailwind base;
@tailwind components;
@tailwind utilities;

* { box-sizing: border-box; }

body {
  background: #f8fafc; /* slate-50 */
  color: #0f172a; /* slate-900 */
  min-height: 100vh;
  font-family: var(--font-inter, ui-sans-serif, system-ui, sans-serif);
}

.dark body {
  background: #050505;
  color: #fafafa;
}

/* Custom scrollbar â€” igual ao Runtime */
.custom-scrollbar::-webkit-scrollbar { width: 4px; height: 4px; }
.custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
.custom-scrollbar::-webkit-scrollbar-thumb { background: rgba(99,102,241,0.3); border-radius: 9999px; }
.custom-scrollbar::-webkit-scrollbar-thumb:hover { background: rgba(99,102,241,0.6); }

a { text-decoration: none; color: inherit; }
`)

  const hasAiOrToast = ast.routes.some(r => r.isAiGenerated) || ast.dbStack === 'supabase'
  // Root Layout — apenas html/body/globals, SEM sidebar
  files.set('app/layout.tsx', `import type { Metadata } from 'next'
import { Inter } from 'next/font/google'
import { Suspense } from 'react'
import { TopProgressBar } from '@/components/TopProgressBar'
${hasAiOrToast ? "import { ToastProvider } from '@/components/ui/Toast'\n" : ''}import './globals.css'

const inter = Inter({ subsets: ['latin'] })

export const metadata: Metadata = {
  title: '${ast.projectName}',
  description: ${JSON.stringify(ast.projectDescription || ast.projectName)},
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: \`
              (function() {
                try {
                  var saved = localStorage.getItem('mb_theme');
                  if (saved === 'dark' || (!saved && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
                    document.documentElement.classList.add('dark');
                  } else {
                    document.documentElement.classList.remove('dark');
                  }
                } catch (e) {}
              })();
            \`,
          }}
        />
      </head>
      <body className={inter.className}>
        <Suspense fallback={null}>
          <TopProgressBar />
        </Suspense>
        ${hasAiOrToast ? '<ToastProvider>\n          {children}\n        </ToastProvider>' : '{children}'}
      </body>
    </html>
  )
}
`)

  // Componente cliente para os controles do header
  files.set('app/components/HeaderControls.tsx', `'use client'

import { useState, useEffect } from 'react'

export function HeaderControls() {
  const [theme, setTheme] = useState<'light' | 'dark'>('dark')
  const [mounted, setMounted] = useState(false)
  const [clientUser, setClientUser] = useState<any>(null)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    setMounted(true)
    const isDark = document.documentElement.classList.contains('dark')
    setTheme(isDark ? 'dark' : 'light')
  }, [])

  const toggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark'
    setTheme(nextTheme)
    if (nextTheme === 'dark') {
      document.documentElement.classList.add('dark')
      try { localStorage.setItem('mb_theme', 'dark') } catch (e) {}
    } else {
      document.documentElement.classList.remove('dark')
      try { localStorage.setItem('mb_theme', 'light') } catch (e) {}
    }
  }

  useEffect(() => {
    const cookieValue = document.cookie
      .split('; ')
      .find(row => row.trim().startsWith('mb_user='))
    if (cookieValue) {
      try {
        const payload = cookieValue.substring('mb_user='.length)
        const userData = JSON.parse(decodeURIComponent(payload))
        setClientUser(userData)
      } catch (e) {
        document.cookie = 'mb_user=; Max-Age=0; path=/;'
      }
    }
  }, [])

  const displayName = clientUser?.name || clientUser?.email || '${d.nav.user_default}'
  const displayEmail = clientUser?.email || '${d.nav.logout}'
  const avatarLetter = displayName.charAt(0).toUpperCase()

  return (
    <div className="flex items-center gap-3 md:gap-4 relative">
      <div className="flex items-center gap-2 pr-2 border-r border-neutral-200 dark:border-neutral-800">
        {/* Botão de Tema */}
        <button 
          onClick={toggleTheme}
          className="w-8 h-8 flex items-center justify-center rounded-full text-slate-500 dark:text-[#71717a] hover:text-slate-800 dark:hover:text-[#d4d4d8] hover:bg-slate-100 dark:hover:bg-[#27272a] transition-all"
          title="${d.nav.toggle_theme}"
        >
          {theme === 'dark' ? (
            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>
          ) : (
            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
          )}
        </button>
      </div>

      {/* Avatar e Dropdown */}
      <div 
        className="relative group"
        onMouseEnter={() => setMenuOpen(true)}
        onMouseLeave={() => setMenuOpen(false)}
      >
        <button className="w-8 h-8 rounded-full bg-gradient-to-tr from-indigo-500 to-purple-500 flex items-center justify-center text-[10px] font-black text-white hover:scale-105 active:scale-95 transition-all shadow-sm">
          {avatarLetter}
        </button>
        
        {menuOpen && (
          <div className="absolute right-0 top-full pt-2 z-50">
            <div className="w-56 rounded-xl bg-white dark:bg-[#18181b] border border-slate-200 dark:border-[#27272a] shadow-xl overflow-hidden animate-in fade-in slide-in-from-top-2">
              <div className="p-3 border-b border-slate-200 dark:border-[#27272a] bg-slate-50/50 dark:bg-black/20">
                <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">{displayName}</p>
                <p className="text-xs text-slate-500 dark:text-neutral-400 truncate mt-0.5">{displayEmail}</p>
              </div>
              <div className="p-1.5">
                <form action="/api/logout" method="post"><button type="submit" className="w-full flex items-center gap-2 px-2.5 py-2 text-sm text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 rounded-lg transition-colors font-medium">
                  <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
                  ${d.nav.logout}
                </button></form>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
`)

  // (auth)/layout.tsx â€” sem sidebar, com top header (para /login)
  files.set('app/(auth)/layout.tsx', `import { HeaderControls } from '@/app/components/HeaderControls'

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#09090b] flex flex-col font-sans transition-colors duration-300">
      <header className="h-[60px] flex items-center justify-between px-4 sm:px-6 shrink-0 relative z-20 border-b border-slate-200 dark:border-[#27272a]/30 bg-white/80 dark:bg-[#09090b]/80 backdrop-blur-md transition-colors duration-300">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-[10px] bg-slate-100 dark:bg-[#18181b] border border-slate-200 dark:border-[#27272a] flex items-center justify-center transition-colors duration-300">
            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4 text-indigo-600 dark:text-indigo-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/>
              <rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>
            </svg>
          </div>
          <span className="font-bold text-slate-900 dark:text-white text-[13px] tracking-wide uppercase transition-colors duration-300">${ast.projectName}</span>
        </div>
        
        <div className="flex items-center gap-4">
          <HeaderControls />
        </div>
      </header>
      {children}
    </div>
  )
}
`)

  // ── DynamicIcon Component ──
  files.set('app/components/DynamicIcon.tsx', `'use client'

import React from 'react'
import * as LucideIcons from 'lucide-react'
import { LucideProps } from 'lucide-react'

interface DynamicIconProps extends LucideProps {
  icon?: any
  className?: string
  size?: number
}

export function DynamicIcon({ icon, className, size = 20, ...props }: DynamicIconProps) {
  if (!icon) return <LucideIcons.Layout className={className} size={size} {...props} />

  if (typeof icon !== 'string') {
    return <>{icon}</>
  }

  if (icon.trim().startsWith('<svg')) {
    return (
      <div
        className={className}
        dangerouslySetInnerHTML={{ __html: icon }}
        style={{ width: size, height: size }}
      />
    )
  }

  const cleanName = icon
    .replace(/[^a-zA-Z0-9]+(.)/g, (_m: any, c: string) => c.toUpperCase())
    .replace(/^[a-z]/, (m: string) => m.toUpperCase())

  const IconComponent = (LucideIcons as any)[cleanName] || (LucideIcons as any)[icon] || LucideIcons.Layout
  return <IconComponent className={className} size={size} {...props} />
}
export default DynamicIcon
`)

  // ── Sidebar fiel ao DynamicSidebar.tsx do Runtime ──
  const navItems = ast.navigation.length > 0 ? ast.navigation : ast.routes.map(r => ({
    id: r.viewSlug,
    label: r.title,
    icon: r.icon || 'Layout',
    type: 'view',
    target: r.viewSlug,
  }))
  const navItemsJson = JSON.stringify(navItems, null, 2)
  const projectIcon = ast.projectIcon || 'Layers'

  files.set('app/components/AppSidebar.tsx', `'use client'
import { useState, useEffect } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  ChevronRight, LogOut, PanelLeftClose, PanelLeftOpen
} from 'lucide-react'
import { DynamicIcon } from '@/app/components/DynamicIcon'

interface NavItem {
  id: string
  label: string
  icon?: string
  type: 'view' | 'folder' | 'link'
  target?: string
  children?: NavItem[]
  description?: string
  expand_on_hover?: boolean
}

interface AppSidebarProps {
  projectName: string
  projectSlug: string
  navItems: NavItem[]
  isCollapsed: boolean
  setIsCollapsed: (v: boolean) => void
  /** celular: o menu vira uma gaveta sobre a tela (fechada = escondida), em vez de uma coluna ao lado do conteúdo */
  isMobile?: boolean
}

export function AppSidebar({ projectName, projectSlug, navItems, isCollapsed: collapsedState, setIsCollapsed, isMobile = false }: AppSidebarProps) {
  // na gaveta do celular o menu aberto mostra os nomes completos (nunca a versão só de ícones)
  const isCollapsed = collapsedState && !isMobile
  const hidden = isMobile && collapsedState
  const pathname = usePathname()
  const router = useRouter()
  const [expandedFolders, setExpandedFolders] = useState<string[]>([])
  // grupo com "Expandir ao passar o mouse": abre enquanto o mouse está sobre ele
  const [hoveredFolder, setHoveredFolder] = useState<string | null>(null)
  const [clientUser, setClientUser] = useState<any>(null)

  useEffect(() => {
    const cookieValue = document.cookie
      .split('; ')
      .find(row => row.trim().startsWith('mb_user='))
    if (cookieValue) {
      try {
        const payload = cookieValue.substring('mb_user='.length)
        const userData = JSON.parse(decodeURIComponent(payload))
        setClientUser(userData)
      } catch (e) {
        document.cookie = 'mb_user=; Max-Age=0; path=/;'
      }
    }
  }, [])

  // gestão de acesso: telas que o grupo do usuário não vê somem do menu (a rota também é bloqueada no servidor)
  const [hiddenSlugs, setHiddenSlugs] = useState<string[]>([])
  useEffect(() => {
    const c = document.cookie.split('; ').find(row => row.trim().startsWith('mb_acc='))
    if (!c) return
    try { setHiddenSlugs(JSON.parse(decodeURIComponent(c.substring('mb_acc='.length))).no || []) } catch (e) { /* sem filtro */ }
  }, [])
  const filterNav = (items: NavItem[]): NavItem[] => items.map(item => {
    if (item.type === 'folder') {
      const kids = filterNav(item.children || [])
      return kids.length > 0 ? { ...item, children: kids } : null
    }
    const raw = item.target || item.id || ''
    const slug = raw.startsWith('/') ? raw.slice(1) : raw
    return item.type === 'view' && hiddenSlugs.includes(slug) ? null : item
  }).filter(Boolean) as NavItem[]
  const visibleItems = filterNav(navItems)

  const displayName = clientUser?.name || clientUser?.email || 'Usuário'
  const avatarLetter = displayName.charAt(0).toUpperCase()

  const toggleFolder = (id: string) => {
    setExpandedFolders(prev => prev.includes(id) ? prev.filter(f => f !== id) : [...prev, id])
  }

  const isActive = (item: NavItem) => {
    if (item.type === 'view') {
      const raw = item.target || item.id || ''
      const target = raw.startsWith('/') ? raw.slice(1) : raw
      return pathname === \`/\${target}\` ||
             pathname?.startsWith(\`/\${target}/\`) ||
             pathname === \`/\${projectSlug}/\${target}\` ||
             pathname?.startsWith(\`/\${projectSlug}/\${target}/\`)
    }
    return false
  }

  const renderItem = (item: NavItem) => {
    const active = isActive(item)
    const raw = item.target || item.id || ''
    const target = raw.startsWith('/') ? raw.slice(1) : raw
    const href = item.type === 'view' ? \`/\${target}\` : (item.target || '#')

    if (item.type === 'folder') {
      const expanded = expandedFolders.includes(item.id) || (item.expand_on_hover === true && hoveredFolder === item.id)
      const folderHref = \`/grupo/\${item.id}\`
      const folderActive = pathname === folderHref
      return (
        <div
          key={item.id}
          className="space-y-1"
          onMouseEnter={item.expand_on_hover ? () => setHoveredFolder(item.id) : undefined}
          onMouseLeave={item.expand_on_hover ? () => setHoveredFolder(prev => (prev === item.id ? null : prev)) : undefined}
        >
          <button
            title={item.description || undefined}
            onClick={() => { toggleFolder(item.id); router.push(folderHref); if (isMobile) setIsCollapsed(true) }}
            className={\`w-full flex items-center gap-3 px-4 py-3 rounded-2xl transition-all group relative
              \${folderActive ? 'bg-indigo-600/10 text-indigo-600 dark:text-indigo-400' : 'hover:bg-indigo-500/10 text-neutral-500 dark:text-neutral-400 hover:text-indigo-600 dark:hover:text-indigo-400'}
              \${isCollapsed ? 'justify-center px-0' : ''}\`}
          >
            <DynamicIcon icon={item.icon || 'Layout'} size={isCollapsed ? 24 : 20} />
            {!isCollapsed && (
              <span className="flex-1 flex items-center justify-between">
                <span className="text-sm font-bold truncate">{item.label}</span>
                <ChevronRight className={\`w-4 h-4 transition-transform duration-300 \${expanded ? 'rotate-90' : ''}\`} />
              </span>
            )}
          </button>
          {!isCollapsed && expanded && item.children && (
            <div className="ml-4 pl-4 border-l border-neutral-200 dark:border-neutral-800 space-y-1">
              {item.children.map(child => renderItem(child))}
            </div>
          )}
        </div>
      )
    }

    return (
      <Link
        key={item.id}
        href={href}
        target={item.type === 'link' ? '_blank' : undefined}
        onClick={() => { if (isMobile) setIsCollapsed(true) }}
        className={\`flex items-center gap-3 px-4 py-3 rounded-2xl transition-all group relative
          \${active
            ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-500/20'
            : 'hover:bg-indigo-500/10 text-neutral-500 dark:text-neutral-400 hover:text-indigo-600 dark:hover:text-indigo-400'}
          \${isCollapsed ? 'justify-center px-0' : ''}\`}
      >
        <DynamicIcon icon={item.icon || 'Layout'} size={isCollapsed ? 24 : 20} />
        {!isCollapsed && <span className="text-sm font-bold truncate">{item.label}</span>}
        {active && !isCollapsed && <div className="absolute right-3 w-1.5 h-1.5 rounded-full bg-white animate-pulse" />}
        {isCollapsed && (
          <div className="absolute left-full ml-4 px-3 py-2 bg-neutral-900 text-white text-[10px] font-bold capitalize tracking-widest rounded-lg opacity-0 group-hover:opacity-100 transition-all pointer-events-none whitespace-nowrap z-[1000] shadow-xl translate-x-2 group-hover:translate-x-0">
            {item.label}
            <div className="absolute right-full top-1/2 -translate-y-1/2 border-8 border-transparent border-r-neutral-900" />
          </div>
        )}
      </Link>
    )
  }

  return (
    <aside
      style={isMobile ? { width: 288, transition: 'transform 0.3s cubic-bezier(0.4,0,0.2,1), visibility 0.3s' } : { width: isCollapsed ? 80 : 288, transition: 'width 0.5s cubic-bezier(0.4,0,0.2,1)' }}
      aria-hidden={hidden || undefined}
      className={\`\${isMobile ? \`fixed inset-y-0 left-0 \${hidden ? '-translate-x-full invisible' : 'translate-x-0 shadow-2xl'}\` : 'sticky top-0'} h-screen bg-white/80 dark:bg-black/40 backdrop-blur-xl border-r border-neutral-200/50 dark:border-white/5 z-[100] flex flex-col shrink-0 \${isCollapsed ? 'overflow-visible' : 'overflow-hidden'}\`}
    >
      <div className="h-16 flex items-center px-6 border-b border-neutral-200/50 dark:border-white/5 shrink-0">
        <Link href="/" className="flex items-center gap-3 group relative">
          <div className="w-8 h-8 bg-indigo-600 rounded-xl flex items-center justify-center text-white shadow-lg shadow-indigo-500/20 shrink-0 group-hover:scale-110 transition-transform">
            <DynamicIcon icon="${projectIcon}" size={18} />
          </div>
          {!isCollapsed && (
            <div className="flex flex-col truncate">
              <span className="text-[10px] font-black uppercase tracking-widest text-neutral-900 dark:text-white leading-none truncate">{projectName}</span>

            </div>
          )}
        </Link>
      </div>

      <nav className={\`flex-1 px-4 py-6 space-y-2 custom-scrollbar \${isCollapsed ? 'overflow-visible' : 'overflow-y-auto'}\`}>
        {visibleItems.map(item => renderItem(item))}
      </nav>

      <div className="p-4 border-t border-neutral-200/50 dark:border-white/5 bg-neutral-50/50 dark:bg-neutral-900/30">
        <div className={\`flex items-center gap-3 p-3 rounded-2xl bg-white dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-800 shadow-sm \${isCollapsed ? 'justify-center p-2' : ''}\`}>
          <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-indigo-500 to-purple-500 flex items-center justify-center text-[10px] font-black text-white shrink-0">{avatarLetter}</div>
          {!isCollapsed && (
            <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
              <span className="text-xs font-bold text-neutral-900 dark:text-white truncate">{displayName}</span>
              <form action="/api/logout" method="post" className="contents"><button type="submit" className="text-[9px] text-neutral-400 hover:text-red-500 text-left transition-colors truncate">${d.nav.logout}</button></form>
            </div>
          )}
          {!isCollapsed && (
            <form action="/api/logout" method="post" className="contents"><button type="submit" title="${d.nav.logout_short}" className="p-1.5 text-neutral-400 hover:text-red-500 transition-colors">
              <LogOut className="w-4 h-4" />
            </button></form>
          )}
        </div>
      </div>
    </aside>
  )
}
`)

  // Protected Layout — usa AppSidebar + Header idêntico ao Runtime
  files.set('app/(protected)/layout.tsx', `'use client'
import { useState, useEffect, Suspense } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { PanelLeftClose, PanelLeftOpen, Home, ChevronRight } from 'lucide-react'
import { AppSidebar } from '@/app/components/AppSidebar'
import { HeaderControls } from '@/app/components/HeaderControls'
import { DynamicIcon } from '@/app/components/DynamicIcon'

const NAV_ITEMS = ${navItemsJson} as any
const PROJECT_SLUG = '${ast.projectSlug}'
const PROJECT_NAME = '${ast.projectName}'

function ProtectedLayoutContent({ children }: { children: React.ReactNode }) {
  const [isCollapsed, setIsCollapsed] = useState(false)
  // celular (até 767 px): o menu é uma gaveta sobre a tela e começa fechada
  const [isMobile, setIsMobile] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)')
    const apply = () => { setIsMobile(mq.matches); if (mq.matches) setIsCollapsed(true) }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [])
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [isIframe, setIsIframe] = useState(false)

  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.self !== window.top) {
        setIsIframe(true)
      }
    } catch (e) {
      setIsIframe(true)
    }
  }, [])

  // gestão de acesso: telas em que o grupo só tem leitura (cookie lido só para exibir; o servidor recusa as gravações)
  const [readOnlySlugs, setReadOnlySlugs] = useState<string[]>([])
  useEffect(() => {
    const c = document.cookie.split('; ').find(row => row.trim().startsWith('mb_acc='))
    if (!c) return
    try { setReadOnlySlugs(JSON.parse(decodeURIComponent(c.substring('mb_acc='.length))).ro || []) } catch (e) { /* sem restrição */ }
  }, [pathname])

  const isEmbedded = searchParams?.get('embedded') === 'true' || isIframe

  if (isEmbedded) {
    return (
      <div className="flex-1 min-h-screen bg-transparent">
        {children}
      </div>
    )
  }

  const segments = (pathname || '').split('/').filter(Boolean)
  const slugSegment = segments[0] === PROJECT_SLUG ? segments[1] : segments[0]
  const navItem = NAV_ITEMS.find((n: any) => {
    const raw = String(n.target || n.id || '')
    const t = raw.startsWith('/') ? raw.slice(1) : raw
    return t === slugSegment || n.label?.toLowerCase() === slugSegment?.toLowerCase()
  })

  // gestão de acesso: tela só de leitura não mostra "novo registro" nem os botões marcados como de gravação (o servidor também recusa)
  const isReadOnlyView = !!slugSegment && readOnlySlugs.includes(slugSegment)

  return (
    <div className="flex min-h-screen bg-slate-50 dark:bg-[#050505]">
      {isReadOnlyView && <style>{'a[href$="/new"], a[href*="/new?"], [data-mb-write] { display: none !important; }'}</style>}
      <AppSidebar
        projectName={PROJECT_NAME}
        projectSlug={PROJECT_SLUG}
        navItems={NAV_ITEMS as any}
        isCollapsed={isCollapsed}
        setIsCollapsed={setIsCollapsed}
        isMobile={isMobile}
      />
      {isMobile && !isCollapsed && <div className="fixed inset-0 z-[95] bg-black/40" onClick={() => setIsCollapsed(true)} aria-hidden="true" />}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 border-b border-neutral-200/50 dark:border-white/5 bg-white/80 dark:bg-black/40 backdrop-blur-xl sticky top-0 z-[90] flex items-center px-3 sm:px-6 gap-2 sm:gap-4">
          <button
            onClick={() => setIsCollapsed(!isCollapsed)}
            aria-label="${d.nav.toggle_menu}"
            aria-expanded={!isCollapsed}
            className="p-2 rounded-xl bg-neutral-100 dark:bg-neutral-800 text-neutral-400 hover:text-indigo-600 transition-all hover:scale-105 active:scale-95"
          >
            {isCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>

          <div className="h-6 w-px bg-neutral-200 dark:bg-neutral-800" />

          <nav className="flex-1 flex items-center gap-2 text-[10px] font-bold capitalize tracking-widest text-neutral-400 overflow-hidden">
            <Link href="/" className="hover:text-indigo-600 transition-colors flex items-center gap-1.5 shrink-0">
              <Home className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">${d.nav.dashboard}</span>
            </Link>
            {navItem && (
              <div className="flex items-center gap-2 min-w-0">
                <ChevronRight className="w-3 h-3 opacity-30 shrink-0" />
                <div className="flex items-center gap-1.5 text-neutral-900 dark:text-white truncate">
                  <DynamicIcon icon={navItem.icon || 'Layout'} size={13} className="text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span className="truncate">{navItem.label}</span>
                </div>
              </div>
            )}
          </nav>

          <HeaderControls />
        </header>

        <main className="flex-1 overflow-auto">
          {children}
        </main>
      </div>
    </div>
  )
}

export default function ProtectedLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<div className="flex-1 min-h-screen bg-transparent">{children}</div>}>
      <ProtectedLayoutContent>
        {children}
      </ProtectedLayoutContent>
    </Suspense>
  )
}
`)

  // Dashboard page
  // gestão de acesso: o card de uma tela que o grupo do usuário não vê (nível "nenhum") não aparece, como no menu
  const hasAccessAdmin = !!ast.accessAdmin
  const slugOf = (n: any): string => { const raw = String(n.target || n.id || ''); return raw.startsWith('/') ? raw.slice(1) : raw }
  const leafSlugs = (n: any): string[] => (n.type === 'folder' ? (n.children || []).flatMap(leafSlugs) : [slugOf(n)])
  // grupo do menu: o card abre o dashboard do grupo (/grupo/<id>), como na plataforma; "Disponibilizar DashBoard" desmarcado tira o card
  const folderId = (n: any) => String(n.id || '').replace(/[^A-Za-z0-9_-]/g, '')
  const cardsFor = (items: any[]) => items.filter((n: any) => (n.type === 'view' || n.type === 'folder') && n.show_dashboard !== false).map((n: any) => {
    const card = `
        <Link
          key="${n.id}"
          href="${n.type === 'folder' ? '/grupo/' + folderId(n) : '/' + slugOf(n)}"
          className="group relative p-8 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-[2.5rem] hover:border-indigo-500 transition-all shadow-sm hover:shadow-2xl dark:shadow-none overflow-hidden flex flex-col justify-between min-h-[220px]"
        >
          {/* Glow Effect */}
          <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-500/5 blur-3xl group-hover:bg-indigo-500/10 transition-all duration-500" />
          
          <div className="relative z-10 flex flex-col h-full gap-6">
            <div className="w-14 h-14 bg-neutral-100 dark:bg-neutral-800 rounded-2xl flex items-center justify-center text-neutral-400 group-hover:bg-indigo-600 group-hover:text-white transition-all duration-500 group-hover:scale-110 group-hover:rotate-3 shadow-sm">
              <DynamicIcon icon="${n.icon || 'Layout'}" size={28} />
            </div>

            <div className="space-y-1">
              <h3 className="text-xl font-bold text-neutral-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                ${n.label}
              </h3>
              <p className="text-xs text-neutral-400 dark:text-neutral-500 font-medium uppercase tracking-widest">
                ${d.nav.use_case}
              </p>
            </div>

            <div className="mt-auto flex items-center justify-between pt-4 border-t border-neutral-100 dark:border-neutral-800/50">
              <span className="text-[10px] font-black uppercase tracking-widest text-neutral-400 group-hover:text-indigo-500 transition-colors">
                ${d.nav.access}
              </span>
              <div className="w-8 h-8 rounded-full bg-neutral-100 dark:bg-neutral-800 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-all">
                <ArrowRight className="w-4 h-4" />
              </div>
            </div>
          </div>
        </Link>`
    return hasAccessAdmin ? `
        {show(${JSON.stringify(leafSlugs(n))}) && (${card}
        )}` : card
  }).join('\n')
  const topNav: any[] = ast.navigation.length > 0 ? ast.navigation : ast.routes.map(r => ({ id: r.viewSlug, label: r.title, icon: r.icon || 'Layout', type: 'view', target: r.viewSlug }))
  const navCards = cardsFor(topNav)

  files.set('app/(protected)/page.tsx', `import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { DynamicIcon } from '@/app/components/DynamicIcon'
${hasAccessAdmin ? "import { getSessionUser } from '@/lib/session-server'\n" : ''}
export const metadata: Metadata = { title: '${d.nav.dashboard} - ${ast.projectName}' }
${hasAccessAdmin ? '\nexport const dynamic = \'force-dynamic\'\n' : ''}
export default ${hasAccessAdmin ? 'async ' : ''}function DashboardPage() {
${hasAccessAdmin ? "  const user = await getSessionUser()\n  const no: string[] = user?.acc?.no ?? []\n  const show = (slugs: string[]) => slugs.length === 0 || slugs.some(s => !no.includes(s))\n" : ''}  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="px-6 sm:px-10 py-8 flex items-center justify-between animate-in fade-in slide-in-from-top-4 duration-700">
        <div className="flex items-center gap-5">
          <div className="p-3 bg-indigo-600 rounded-2xl shadow-lg shadow-indigo-500/20 text-white">
            <DynamicIcon icon="${ast.projectIcon || 'Layers'}" size={24} />
          </div>
          <div className="flex flex-col">
            <h1 className="text-3xl font-black text-neutral-900 dark:text-white tracking-tight">
              ${ast.projectName}
            </h1>
            <div className="flex items-center gap-2 mt-1">
              <div className="w-8 h-1 bg-indigo-600 rounded-full" />
              <span className="text-[10px] font-black uppercase tracking-[0.2em] text-neutral-400">
                ${ast.projectDescription || 'CRM COMPLETO'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Grid de Cards ocupando o espaço horizontal com respiro confortável */}
      <div className="px-6 sm:px-10 py-2 space-y-6 animate-in fade-in duration-700">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
${navCards}
        </div>
      </div>
    </div>
  )
}
`)

  const folders: any[] = []
  const collectFolders = (items: any[]) => { for (const n of items || []) if (n.type === 'folder') { folders.push(n); collectFolders(n.children || []) } }
  collectFolders(topNav)
  for (const folder of folders) {
    const id = folderId(folder)
    if (!id) continue
    files.set(`app/(protected)/grupo/${id}/page.tsx`, `import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { DynamicIcon } from '@/app/components/DynamicIcon'
${hasAccessAdmin ? "import { getSessionUser } from '@/lib/session-server'\n" : ''}
export const metadata: Metadata = { title: ${JSON.stringify(String(folder.label || '') + ' - ' + ast.projectName)} }
${hasAccessAdmin ? "\nexport const dynamic = 'force-dynamic'\n" : ''}
/** Dashboard do grupo "${String(folder.label || id).replace(/\*\//g, '')}" do menu: um card para cada item do grupo. */
export default ${hasAccessAdmin ? 'async ' : ''}function GrupoPage() {
${hasAccessAdmin ? "  const user = await getSessionUser()\n  const no: string[] = user?.acc?.no ?? []\n  const show = (slugs: string[]) => slugs.length === 0 || slugs.some(s => !no.includes(s))\n" : ''}  return (
    <div className="space-y-6">
      <div className="px-6 sm:px-10 py-8 flex items-center justify-between animate-in fade-in slide-in-from-top-4 duration-700">
        <div className="flex items-center gap-5">
          <div className="p-3 bg-indigo-600 rounded-2xl shadow-lg shadow-indigo-500/20 text-white">
            <DynamicIcon icon=${JSON.stringify(folder.icon || 'Layers')} size={24} />
          </div>
          <div className="flex flex-col">
            <h1 className="text-3xl font-black text-neutral-900 dark:text-white tracking-tight">
              {${JSON.stringify(String(folder.label || ''))}}
            </h1>
            <div className="flex items-center gap-2 mt-1">
              <div className="w-8 h-1 bg-indigo-600 rounded-full" />
              <span className="text-[10px] font-black uppercase tracking-[0.2em] text-neutral-400">
                {${JSON.stringify(String(folder.description || 'Explorando ' + (folder.label || '')))}}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="px-6 sm:px-10 py-2 space-y-6 animate-in fade-in duration-700">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
${cardsFor(folder.children || [])}
        </div>
      </div>
    </div>
  )
}
`)
  }

  // Suporte a Casos de Uso gerados por IA (AI Builder)
  if (ast.dbStack === 'supabase' || ast.routes.some(r => r.isAiGenerated)) {
    // o import do @supabase/ssr só existe quando o banco é o Supabase (nas outras pilhas não é usado e a dependência pode faltar, como no frontend Java)
    files.set('utils/supabase/client.ts', `${ast.dbStack === 'supabase' ? "import { createBrowserClient } from '@supabase/ssr'\n" : ''}
// um único cliente por página: telas de IA que guardam o resultado de createClient() nas dependências de um useEffect/useCallback
// (como o sandbox da plataforma permite) não podem receber um objeto novo a cada render, senão buscam os dados sem parar
let cachedClient: any
export function createClient() {
  return (cachedClient ??= buildClient())
}

function buildClient() {
  ${ast.dbStack === 'supabase' ? `
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  if (url && key && !url.includes('placeholder')) {
    return createBrowserClient(url, key)
  }

  return createLocalDbClient()
  ` : `
  // Banco Relacional Local (${ast.dbStack}): roteia chamadas de IA diretamente para o banco local via /api/ai-db
  return createLocalDbClient()
  `}
}

function createLocalDbClient() {
  return {
    from: (table: string) => {
      const currentQuery = {
        table,
        action: 'select',
        selectCols: '*',
        filters: [] as Array<{ col: string; op: string; val: any }>,
        orders: [] as Array<{ col: string; asc: boolean }>,
        isSingle: false,
        limitCount: undefined as number | undefined,
        mutationPayload: null as any,
      }

      const execute = async () => {
        try {
          const res = await fetch('/api/ai-db', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(currentQuery),
          })
          const json = await res.json()
          if (!res.ok || json.error) {
            return { data: null, error: new Error(json.error || 'Erro na requisição') }
          }
          return { data: json.data, error: null }
        } catch (err: any) {
          return { data: null, error: err }
        }
      }

      const chain: any = {
        select: (cols: string = '*') => {
          if (currentQuery.action !== 'insert' && currentQuery.action !== 'update' && currentQuery.action !== 'delete') {
            currentQuery.action = 'select'
          }
          currentQuery.selectCols = cols
          return chain
        },
        insert: (payload: any) => {
          currentQuery.action = 'insert'
          if (Array.isArray(payload)) {
            currentQuery.mutationPayload = payload.map((p: any) => {
              const copy = { ...p }
              delete copy.project_id
              return copy
            })
          } else if (payload && typeof payload === 'object') {
            const copy = { ...payload }
            delete copy.project_id
            currentQuery.mutationPayload = copy
          } else {
            currentQuery.mutationPayload = payload
          }
          return chain
        },
        update: (payload: any) => {
          currentQuery.action = 'update'
          if (payload && typeof payload === 'object') {
            const copy = { ...payload }
            delete copy.project_id
            currentQuery.mutationPayload = copy
          } else {
            currentQuery.mutationPayload = payload
          }
          return chain
        },
        delete: () => {
          currentQuery.action = 'delete'
          return chain
        },
        eq: (col: string, val: any) => {
          if (col !== 'project_id') {
            currentQuery.filters.push({ col, op: '=', val })
          }
          return chain
        },
        neq: (col: string, val: any) => {
          if (col !== 'project_id') {
            currentQuery.filters.push({ col, op: '!=', val })
          }
          return chain
        },
        gt: (col: string, val: any) => {
          currentQuery.filters.push({ col, op: '>', val })
          return chain
        },
        gte: (col: string, val: any) => {
          currentQuery.filters.push({ col, op: '>=', val })
          return chain
        },
        lt: (col: string, val: any) => {
          currentQuery.filters.push({ col, op: '<', val })
          return chain
        },
        lte: (col: string, val: any) => {
          currentQuery.filters.push({ col, op: '<=', val })
          return chain
        },
        like: (col: string, val: any) => {
          currentQuery.filters.push({ col, op: 'LIKE', val })
          return chain
        },
        ilike: (col: string, val: any) => {
          currentQuery.filters.push({ col, op: 'ILIKE', val })
          return chain
        },
        in: (col: string, vals: any[]) => {
          currentQuery.filters.push({ col, op: 'IN', val: vals })
          return chain
        },
        order: (col: string, options?: { ascending?: boolean }) => {
          currentQuery.orders.push({ col, asc: options?.ascending !== false })
          return chain
        },
        limit: (count: number) => {
          currentQuery.limitCount = count
          return chain
        },
        single: () => {
          currentQuery.isSingle = true
          return chain
        },
        maybeSingle: () => {
          currentQuery.isSingle = true
          return chain
        },
        then: (onfulfilled?: (value: any) => any, onrejected?: (reason: any) => any) => {
          return execute().then(onfulfilled, onrejected)
        }
      }

      return chain
    }
  }
}
`)

    // Rota API local de ponte com o banco relacional para componentes de IA (/api/ai-db): só tabelas do projeto, operadores fixos,
    // permissões e regras de acesso por tabela (veja layers/ai-db-route). Sem ela no Supabase (lá o cliente fala com a API do Supabase).
    if (ast.dbStack !== 'supabase' && ast.backendStack !== 'java-spring') {
      files.set('app/api/ai-db/route.ts', generateAiDbRoute(ast))
    }
  }

  // Toast Component compatível com useToast() e addToast()
  files.set('components/ui/Toast.tsx', `'use client'

import React, { createContext, useContext, useState, useCallback, useMemo } from 'react'

interface ToastContextType {
  toast: (message: any, type?: string) => void
  addToast: (toast: { title?: string; description?: string; type?: string }) => void
}

const ToastContext = createContext<ToastContextType | undefined>(undefined)

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<any[]>([])

  const addToast = useCallback((t: any) => {
    const id = Math.random().toString(36).substring(2, 9)
    const item = typeof t === 'string' ? { id, title: t, type: 'info' } : { id, ...t }
    setToasts((prev) => [...prev, item])
    setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== id))
    }, 4000)
  }, [])

  const toast = useCallback((msg: any, type?: string) => {
    if (typeof msg === 'object' && msg !== null) {
      addToast(msg)
    } else {
      addToast({ title: msg, type: type || 'info' })
    }
  }, [addToast])

  // objeto estável: telas que põem o resultado de useToast() nas dependências de um useEffect/useCallback não entram em laço
  // (cada aviso mostrado re-renderiza o provider; um objeto novo a cada render fazia a tela buscar os dados de novo, sem parar)
  const value = useMemo(() => ({ toast, addToast }), [toast, addToast])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div style={{ position: 'fixed', bottom: 24, right: 24, zIndex: 999999, display: 'flex', flexDirection: 'column', gap: 8, pointerEvents: 'none' }}>
        {toasts.map((t) => (
          <div
            key={t.id}
            style={{
              pointerEvents: 'auto',
              minWidth: 280,
              maxWidth: 400,
              padding: '12px 16px',
              borderRadius: 8,
              boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
              backgroundColor: t.type === 'danger' || t.type === 'error' ? '#ef4444' : t.type === 'warning' ? '#f59e0b' : t.type === 'success' ? '#10b981' : '#2563eb',
              color: '#ffffff',
              fontSize: 14,
              fontFamily: 'system-ui, sans-serif'
            }}
          >
            {t.title && <div style={{ fontWeight: 600 }}>{t.title}</div>}
            {t.description && <div style={{ fontSize: 12, opacity: 0.9 }}>{t.description}</div>}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

// sem provider: também um único objeto (identidade estável entre renderizações)
const FALLBACK_TOAST: ToastContextType = {
  toast: (msg: any) => console.log('[Toast]', msg),
  addToast: (t: any) => console.log('[Toast]', t),
}

export function useToast() {
  const context = useContext(ToastContext)
  return context ?? FALLBACK_TOAST
}
`)
}


/**
 * Cabeçalhos de segurança do app (next.config): CSP, HSTS, proibição de abrir em moldura de outro site, nosniff.
 * Só em produção (next start / Docker): no desenvolvimento a IDE mostra o app dentro do próprio navegador interno (moldura) e o
 * recarregamento ao vivo do Next precisa de eval. Leaflet: o CSS e os ícones do mapa vêm do unpkg; os blocos do mapa, do OpenStreetMap.
 */
export const SECURITY_HEADERS_JS = `const isProd = process.env.NODE_ENV === 'production'
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://unpkg.com",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
].join('; ')
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
  ...(isProd ? [
    { key: 'Content-Security-Policy', value: csp },
    { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
    // vale só quando o app é servido em HTTPS (o navegador ignora em http)
    { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  ] : []),
]`
