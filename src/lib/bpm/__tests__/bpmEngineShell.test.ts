import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Guarda: o Agente (cli/index.js) chama o motor pela casca cli/bpmEngine.js, que repassa ao núcleo (cli/bpmCore.js). Os testes do núcleo não pegam um
 * método que o Agente chama e a casca esquece de repassar (TypeError em produção, derrubando toda gravação). Aqui toda chamada `bpmEngine.xxx(` do
 * Agente precisa existir na casca.
 */
const cli = (name: string) => readFileSync(join(__dirname, '..', '..', '..', '..', 'cli', name), 'utf8')

describe('casca do motor no Agente', () => {
  it('todo método de bpmEngine chamado em index.js existe em bpmEngine.js', () => {
    const used = new Set([...cli('index.js').matchAll(/\bbpmEngine\.(\w+)\s*\(/g)].map((m) => m[1]))
    expect(used.size).toBeGreaterThan(3)
    const shell = cli('bpmEngine.js')
    const missing = [...used].filter((name) => !new RegExp(`^\\s*(async\\s+)?(get\\s+)?${name}\\s*\\(`, 'm').test(shell))
    expect(missing).toEqual([])
  })
})
