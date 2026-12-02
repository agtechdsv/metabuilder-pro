import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Painel de propriedades do campo (Studio): `updateMeta` lê o `config` do momento da renderização, então duas chamadas seguidas no mesmo evento
 * fazem a segunda desfazer a primeira (escolher "Autocomplete" voltava sozinho para "Combo"). O que muda junto precisa ir numa chamada só.
 */
const dir = join(process.cwd(), 'src/components/studio/UseCaseBuilder/steps/StepLayout')
const read = (rel: string) => readFileSync(join(dir, rel), 'utf8')

describe('painel de propriedades do campo: gravação em lote', () => {
  it('updateMeta aceita várias propriedades de uma vez e aplica todas (base, zona atual e zonas existentes)', () => {
    const src = read('index.tsx')
    expect(src).toContain("key: string | Record<string, any>")
    expect(src).toContain("const patch: Record<string, any> = typeof key === 'string' ? { [key]: value } : key")
    expect((src.match(/\.\.\.patch/g) || []).length).toBeGreaterThanOrEqual(4)
  })

  it('trocar o tipo para Autocomplete e escolher a tabela de origem gravam o tipo e a origem relacional juntos', () => {
    const src = read('drawer/DrawerGeneralTab.tsx')
    expect(src).toContain("{ type: e.target.value, options_type: 'relational' }")
    expect(src).toContain("{ rel_table: e.target.value, options_type: 'relational' }")
  })

  it('nenhum evento do painel chama updateMeta duas vezes seguidas (a segunda desfaria a primeira)', () => {
    for (const f of readdirSync(join(dir, 'drawer')).filter(n => n.endsWith('.tsx'))) {
      const src = read(`drawer/${f}`)
      const twice = /updateMeta\([^\n]*\)\s*\n\s*(?:if \([^\n]*\{\s*\n\s*)?updateMeta\(/.exec(src)
      expect(twice, `${f}: ${twice?.[0]}`).toBeNull()
    }
  })

  it('os tipos do painel declaram o lote', () => {
    for (const f of ['DrawerGeneralTab', 'DrawerFormulaTab', 'DrawerStylesTab', 'DrawerTabsConfig'])
      expect(read(`drawer/${f}.tsx`)).toContain('field: string | Record<string, any>, value?: any')
  })
})
