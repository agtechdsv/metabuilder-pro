'use client'

import { useState, useEffect, useRef } from 'react'
import { getSafeNext } from '@/lib/safe-next'
import { usePathname, useSearchParams } from 'next/navigation'
import { DynamicSidebar } from './DynamicSidebar'
import { RuntimeGlobalHeader } from './RuntimeGlobalHeader'
import DynamicIcon from './DynamicIcon'
import { setPrivateTunnel, setRelayMode } from '@/lib/tunnel/relayClient'
import { logoutEndUser } from '@/lib/tunnel/logoutClient'
import { isDemoMode } from '@/lib/demo/demoMode'

interface RuntimeLayoutClientProps {
  children: React.ReactNode
  project: any
  workspaceSlug: string
  projectSlug: string
  navigation: any[]
  unpublishedViewIds?: string[]
  unpublishedViewSlugs?: string[]
  isNoAuth?: boolean
  baseNavUrl?: string
  /** relay ligado: a sessão que vale é a assinada, confirmada pelo servidor (o cookie de exibição pode estar velho ou forjado) */
  relay?: boolean
  serverSession?: boolean
  /** assinatura de comandos ligada: cada aba ouve um tópico privado do túnel (precisa de Agente CLI atualizado) */
  privateTunnel?: boolean
}

export function RuntimeLayoutClient({ 
  children, 
  project, 
  workspaceSlug, 
  projectSlug, 
  navigation,
  unpublishedViewIds = [],
  unpublishedViewSlugs = [],
  isNoAuth = false,
  baseNavUrl,
  relay = false,
  serverSession = false,
  privateTunnel = false
}: RuntimeLayoutClientProps) {
  // vale para todos os canais abertos daqui para baixo (definido já na renderização, antes de qualquer filho abrir canal)
  setRelayMode(relay)
  setPrivateTunnel(privateTunnel)
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [isCollapsed, setIsCollapsed] = useState(false)

  // Modo demonstração (Ajuda Interativa): o menu não faz parte do tutorial, então começa recolhido para dar espaço à tela.
  // Só em memória: nada é gravado, a preferência da pessoa no app real não muda. Feito depois da montagem para não divergir do HTML do servidor.
  useEffect(() => {
    if (isDemoMode()) setIsCollapsed(true)
  }, [])
  const [isCheckingAuth, setIsCheckingAuth] = useState(true)
  const iconRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Atualiza o Título da Aba
    if (project.name) {
      document.title = `${project.name} | MetaBuilder PRO`
    }

    // Tenta atualizar o Favicon
    const projectIcon = project.icon || 'Box'
    
    const updateFavicon = (svgContent: string) => {
      try {
        // Desativa icones existentes sem removê-los (para não quebrar o Next.js)
        const links = document.querySelectorAll("link[rel*='icon']")
        links.forEach(link => {
          if (link.getAttribute('rel') !== 'project-favicon') {
            link.setAttribute('rel', 'alternate-icon')
          }
        })

        // Cria ou atualiza o ícone do projeto
        const blob = new Blob([svgContent], { type: 'image/svg+xml' })
        const url = URL.createObjectURL(blob)
        
        let projectLink = document.getElementById('project-favicon') as HTMLLinkElement
        if (!projectLink) {
          projectLink = document.createElement('link')
          projectLink.id = 'project-favicon'
          projectLink.rel = 'icon'
          projectLink.type = 'image/svg+xml'
          document.head.appendChild(projectLink)
        }
        projectLink.href = url

        let shortcutLink = document.getElementById('project-shortcut-favicon') as HTMLLinkElement
        if (!shortcutLink) {
          shortcutLink = document.createElement('link')
          shortcutLink.id = 'project-shortcut-favicon'
          shortcutLink.rel = 'shortcut icon'
          document.head.appendChild(shortcutLink)
        }
        shortcutLink.href = url

        console.log('Favicon atualizado para o projeto:', project.name)
      } catch (err) {
        console.error('Erro ao atualizar favicon:', err)
      }
    }

    // Se for SVG bruto, NÃO fazemos nada no cliente. 
    // O servidor já enviou isso no generateMetadata do layout.tsx
    if (projectIcon.startsWith('<svg')) {
      return
    } else {
      // Se for ícone da biblioteca, esperamos o renderizador invisível
      const timer = setTimeout(() => {
        if (iconRef.current) {
          const svgElement = iconRef.current.querySelector('svg')
          if (svgElement) {
            updateFavicon(svgElement.outerHTML)
          }
        }
      }, 300) // Aumentado para 300ms para garantir o render
      return () => clearTimeout(timer)
    }
  }, [project.name, project.icon])
  const isLoginPage = pathname?.endsWith('/login')

  useEffect(() => {
    const sessionCookieName = `client_session_${project.id}`
    const displayCookie = document.cookie.split('; ').find(row => row.trim().startsWith(`${sessionCookieName}=`))
    let displayOk = false
    if (displayCookie) {
      try {
        const u = JSON.parse(decodeURIComponent(displayCookie.slice(displayCookie.indexOf('=') + 1)))
        displayOk = !!u && typeof u === 'object'
      } catch { /* cookie ilegível: tratado como sem sessão */ }
    }
    const hasSession = relay ? serverSession : displayOk

    const finalBaseNavUrl = baseNavUrl ?? `/${workspaceSlug}/${projectSlug}`

    // Meio do caminho: o servidor ainda aceita a sessão assinada (httpOnly), mas o cookie de exibição sumiu (ex.: sessão
    // criada antes dele virar cookie de sessão). A tela abria "logada" sem usuário. Encerra a sessão e pede o login.
    if (!isLoginPage && !isNoAuth && relay && serverSession && !displayOk) {
      const here = window.location.pathname + window.location.search
      logoutEndUser(project.id).finally(() => {
        window.location.href = `${finalBaseNavUrl}/login?next=${encodeURIComponent(here)}`
      })
      return
    }

    if (isLoginPage) {
      if (hasSession || isNoAuth) {
        window.location.href = getSafeNext(window.location.search) || `${finalBaseNavUrl}/`
      } else {
        setIsCheckingAuth(false)
      }
    } else {
      if (!hasSession && !isNoAuth) {
        // Guarda a tela de origem (inclui ?preview=draft) para voltar a ela depois do login
        let explicit = false
        try { explicit = sessionStorage.getItem('mb:explicit-logout') === '1'; if (explicit) sessionStorage.removeItem('mb:explicit-logout') } catch { /* ignora */ }
        if (explicit) { window.location.href = `${finalBaseNavUrl}/login`; return }
        const here = window.location.pathname + window.location.search
        window.location.href = `${finalBaseNavUrl}/login?next=${encodeURIComponent(here)}`
      } else {
        setIsCheckingAuth(false)
      }
    }
  }, [isLoginPage, project.id, workspaceSlug, projectSlug, isNoAuth, baseNavUrl])

  if (isCheckingAuth) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-[#050505] flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="w-10 h-10 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin"></div>
        </div>
      </div>
    )
  }

  if (isLoginPage) {
    return (
      <div className="flex-1 min-h-screen overflow-x-hidden">
        {children}
      </div>
    )
  }
  const isEmbedded = searchParams?.get('embedded') === 'true'

  if (isEmbedded) {
    // Fundo explícito: com "transparente" o navegador pinta a moldura (iframe) de BRANCO quando o tema dela difere do da
    // tela que a contém, e no tema escuro a modal ficava com o corpo branco.
    return (
      <div className="flex-1 min-h-screen bg-white dark:bg-neutral-950">
        {children}
      </div>
    )
  }

  const isPreview = searchParams.get('preview') === 'draft'

  // Ocultar menus de views nunca publicadas, a menos que estejamos em modo preview
  const filterUnpublished = (items: any[]): any[] => {
    if (isPreview || (!unpublishedViewIds.length && !unpublishedViewSlugs.length)) return items
    
    return items.map(item => {
      if (item.type === 'folder' && item.children) {
        const filteredChildren = filterUnpublished(item.children)
        if (filteredChildren.length === 0) return null
        return { ...item, children: filteredChildren }
      }
      if (item.type === 'view') {
        if (item.view_id && unpublishedViewIds.includes(item.view_id)) return null
        if (item.target && unpublishedViewSlugs.includes(item.target.toLowerCase())) return null
      }
      return item
    }).filter(Boolean)
  }

  const activeNavigation = filterUnpublished(navigation)

  return (
    <div className="flex min-h-screen bg-slate-50 dark:bg-[#050505] transition-all duration-500 ease-in-out">
      <DynamicSidebar 
        project={project}
        workspaceSlug={workspaceSlug}
        projectSlug={projectSlug}
        navigation={activeNavigation}
        isCollapsed={isCollapsed}
        setIsCollapsed={setIsCollapsed}
        baseNavUrl={baseNavUrl}
      />

      <div className="flex-1 flex flex-col min-h-screen overflow-x-hidden relative">
        <RuntimeGlobalHeader 
          project={project}
          isCollapsed={isCollapsed}
          setIsCollapsed={setIsCollapsed}
          navigation={activeNavigation}
          workspaceSlug={workspaceSlug}
          projectSlug={projectSlug}
          baseNavUrl={baseNavUrl}
        />
        
        <main className="flex-1">
          {children}
        </main>
      </div>

      {/* Renderizador invisível para captura de Favicon */}
      <div ref={iconRef} className="fixed -top-96 -left-96 opacity-0 pointer-events-none" aria-hidden="true">
        <DynamicIcon icon={project.icon || 'Box'} size={32} />
      </div>
    </div>
  )
}
