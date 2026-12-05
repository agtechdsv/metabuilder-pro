import { it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { ciWorkflow } from '../emitter/project-tooling'
it('o CI de exemplo é um YAML válido, com os jobs certos (Node: app; Java: backend e frontend)', () => {
  const Y: any = createRequire(import.meta.url)('js-yaml')
  for (const java of [false, true]) {
    const doc = Y.load(ciWorkflow({ projectName: 'Vendas' } as any, java))
    expect(doc.name).toBe('CI')
    expect(Object.keys(doc.jobs)).toEqual(java ? ['backend', 'frontend'] : ['app'])
    for (const j of Object.values<any>(doc.jobs)) expect(j.steps.length).toBeGreaterThanOrEqual(3)
  }
})
