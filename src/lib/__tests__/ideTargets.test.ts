import { describe, it, expect } from 'vitest'
import { filterTargetGroups, groupTargets, isTargetSynced, planSwitch } from '../ideTargets'

const workspaces = [
  { id: 'w2', name: 'Kika Projetos', slug: 'kika-projetos' },
  { id: 'w1', name: 'AGTech Projetos', slug: 'agtechtrade' },
]
const projects = [
  { id: 'p2', name: 'Vendas PG', slug: 'vendas-pg', workspace_id: 'w2' },
  { id: 'p1', name: 'Vendas ORA', slug: 'vendas-ora', workspace_id: 'w2' },
  { id: 'p3', name: 'Trader', slug: 'trader', workspace_id: 'w1' },
  { id: 'p9', name: 'Sem workspace', slug: 'orfao', workspace_id: null },
]

describe('lista do combo da IDE Local', () => {
  it('agrupa por workspace, tudo em ordem alfabética; projeto sem workspace fica de fora', () => {
    const g = groupTargets(workspaces, projects)
    expect(g.map((x) => x.workspace.name)).toEqual(['AGTech Projetos', 'Kika Projetos'])
    expect(g[1].projects.map((p) => p.name)).toEqual(['Vendas ORA', 'Vendas PG'])
    expect(g.flatMap((x) => x.projects).some((p) => p.id === 'p9')).toBe(false)
  })

  it('filtro: o nome do workspace traz todos os projetos; o do projeto traz só ele', () => {
    const g = groupTargets(workspaces, projects)
    expect(filterTargetGroups(g, 'kika')[0].projects).toHaveLength(2)
    const so = filterTargetGroups(g, 'ora')
    expect(so).toHaveLength(1)
    expect(so[0].projects.map((p) => p.name)).toEqual(['Vendas ORA'])
    expect(filterTargetGroups(g, 'inexistente')).toEqual([])
    expect(filterTargetGroups(g, '  ')).toBe(g)
  })

  it('sincronizado: por id (marcador) ou pelo slug (pasta antiga)', () => {
    const synced = { ids: new Set(['p1']), slugs: new Set(['trader']) }
    expect(isTargetSynced({ id: 'p1', slug: 'x' }, synced)).toBe(true)
    expect(isTargetSynced({ id: 'p3', slug: 'Trader' }, synced)).toBe(true)
    expect(isTargetSynced({ id: 'p2', slug: 'vendas-pg' }, synced)).toBe(false)
    expect(isTargetSynced({ id: 'p1', slug: 'x' }, null)).toBe(false)
  })
})

describe('o que fazer ao trocar de projeto na IDE Local', () => {
  const base = { sameTarget: false, mergePending: false, busy: false, unsavedCount: 0, serverRunning: false }

  it('o mesmo alvo não faz nada', () => {
    expect(planSwitch({ ...base, sameTarget: true, mergePending: true })).toEqual({ kind: 'noop' })
  })

  it('merge pendente BLOQUEIA (mesmo com o resto limpo)', () => {
    expect(planSwitch({ ...base, mergePending: true })).toEqual({ kind: 'block', reason: 'merge' })
  })

  it('operação em andamento BLOQUEIA; merge pendente vem primeiro', () => {
    expect(planSwitch({ ...base, busy: true })).toEqual({ kind: 'block', reason: 'busy' })
    expect(planSwitch({ ...base, busy: true, mergePending: true })).toEqual({ kind: 'block', reason: 'merge' })
  })

  it('arquivos não salvos e servidor pedem confirmação, listando o que vai acontecer', () => {
    expect(planSwitch({ ...base, unsavedCount: 2 })).toEqual({ kind: 'confirm', warnings: ['unsaved'] })
    expect(planSwitch({ ...base, serverRunning: true })).toEqual({ kind: 'confirm', warnings: ['server'] })
    expect(planSwitch({ ...base, unsavedCount: 1, serverRunning: true })).toEqual({ kind: 'confirm', warnings: ['unsaved', 'server'] })
  })

  it('tudo limpo troca direto', () => {
    expect(planSwitch(base)).toEqual({ kind: 'switch' })
  })
})
