import { describe, it, expect, vi } from 'vitest'
import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

import { I18nProvider } from '@/i18n/I18nContext'
import { ToastProvider } from '@/components/ui/Toast'
import { ApprovalsClientView } from '../ApprovalsClientView'

const render = (isAdmin: boolean, locale: 'pt' | 'en' | 'es' = 'pt') => renderToString(
  h(I18nProvider, { initialLocale: locale, children: h(ToastProvider, { children: h(ApprovalsClientView, { projectId: 'p1', backHref: '/w/p', isAdmin }) }) }),
)

// Primeira pintura (antes de carregar): cabeçalho, abas e o carregamento em esqueleto. Garante que a tela monta sem erro nos 3 idiomas.
describe('Minhas tarefas: monta sem erro', () => {
  it('pt: cabeçalho, abas (sem "Todas" para quem não é dono) e esqueleto de carregamento', () => {
    const html = render(false)
    expect(html).toContain('Minhas tarefas')
    expect(html).toContain('A decidir')
    expect(html).toContain('Meus pedidos')
    expect(html).toContain('Que decidi')
    expect(html).not.toContain('Todas (administrador)')
    expect(html).toContain('Atualizar')
    expect(html).toContain('Voltar ao início')
    expect(html).toContain('animate-pulse')
    expect(html).toContain('role="tablist"')
  })

  it('o dono vê a aba "Todas (administrador)"', () => {
    expect(render(true)).toContain('Todas (administrador)')
  })

  it('en e es montam com os textos do idioma', () => {
    expect(render(false, 'en')).toContain('Refresh')
    expect(render(false, 'es')).toContain('Actualizar')
  })
})
