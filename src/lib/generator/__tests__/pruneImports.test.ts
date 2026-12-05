import { describe, it, expect } from 'vitest'
import { pruneUnusedImports } from '../emitter/prune-imports'

describe('D2: imports não usados saem do código exportado', () => {
  it('tira só o que não aparece no arquivo; mantém JSX, tipos e o padrão usado', () => {
    const src = [
      "'use client'",
      "import React, { useState } from 'react'",
      "import { Download, Zap, Save as SaveIcon, type Foo } from 'lucide-react'",
      "import Unused from './unused'",
      "import './styles.css'",
      '',
      'export function X(p: Foo) { const [a] = useState(0); return <SaveIcon /> }',
    ].join('\n')
    const out = pruneUnusedImports(src)
    expect(out).toContain("import { useState } from 'react'")
    expect(out).toContain("import { Save as SaveIcon, type Foo } from 'lucide-react'")
    expect(out).not.toContain('Unused')
    expect(out).toContain("import './styles.css'")
    expect(out).toContain("'use client'")
  })

  it('nome que só aparece como propriedade (obj.Zap) não conta como uso; aparecer em texto conta (na dúvida, mantém)', () => {
    const out = pruneUnusedImports("import { Zap, Download } from 'lucide-react'\nconst a = obj.Zap\nconst b = 'Download'\n")
    expect(out).toBe("import { Download } from 'lucide-react'\nconst a = obj.Zap\nconst b = 'Download'\n")
  })

  it('espalhamento (...NOME) é uso', () => {
    const src = "import { LIST } from 'x'\nconst a = [...LIST, 1]\n"
    expect(pruneUnusedImports(src)).toBe(src)
  })

  it('preserva CRLF e não mexe em arquivo sem nada a tirar', () => {
    const src = "import { a } from 'x'\r\nconsole.log(a)\r\n"
    expect(pruneUnusedImports(src)).toBe(src)
    expect(pruneUnusedImports("import { a, b } from 'x'\r\nconsole.log(a)\r\n")).toBe("import { a } from 'x'\r\nconsole.log(a)\r\n")
  })
})

describe('D2: funções de apoio coladas nas telas só ficam onde são usadas', () => {
  it('tira a função não usada e, em cadeia, a que só ela usava; mantém a usada', async () => {
    const { pruneUnusedHelpers } = await import('../emitter/prune-imports')
    const src = [
      "import { evaluateFormula } from '@/lib/form-helpers'",
      'function recalculateFormulas(c: any) {',
      '  return formatWithMask(evaluateFormula(c), "x")',
      '}',
      '',
      'function formatWithMask(v: any, m?: string) {',
      '  if (!v) { return "" }',
      '  return String(v) + m',
      '}',
      '',
      'function formatDateForInput(v: any) {',
      '  return String(v)',
      '}',
      '',
      'export function Tela() { return formatDateForInput(1) }',
    ].join('\n')
    const out = pruneUnusedHelpers(src)
    expect(out).not.toContain('function recalculateFormulas')
    expect(out).not.toContain('function formatWithMask')
    expect(out).toContain('function formatDateForInput')
    expect(out).toContain('export function Tela()')
  })
})
