'use client'

import React, { useEffect } from 'react'
import { useTheme } from '@/components/CustomThemeProvider'

/**
 * Aplica o "Tema padrão" escolhido no Studio (Configurar Login > Personalização visual).
 * Claro/Escuro valem para a tela de login (o seletor de tema fica escondido nesses casos); "Automático" deixa o tema do usuário.
 * Antes este componente não fazia nada: o login abria com o tema global (escuro por padrão em aba nova).
 */
export function LoginPortalThemeWrapper({
  children,
  theme,
}: {
  children: React.ReactNode,
  theme?: string
}) {
  const { theme: current, setTheme } = useTheme()

  useEffect(() => {
    if (theme !== 'light' && theme !== 'dark') return
    if (current !== theme) setTheme(theme)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme])

  return <>{children}</>
}
