import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseRelayRequest } from '../relayPolicy'

/**
 * Roteiro Oracle (30/11/2026): o botão ligado a um fluxo nunca disparava o fluxo. O comando `trigger_bpm` saía do navegador SEM queryId, o
 * servidor (relay) recusava com "Comando sem identificador" (HTTP 400) e, como o comando não tinha queryId, ninguém era avisado: a tela
 * mostrava "Ação executada com sucesso!" e o Agente nunca recebia nada.
 */
describe('botão (ação personalizada) ligado a fluxo', () => {
  const PID = '123e4567-e89b-42d3-a456-426614174000'

  it('o relay recusa comando sem queryId (é por isso que o identificador é obrigatório no cliente)', () => {
    expect(parseRelayRequest({ projectId: PID, event: 'sql_query', payload: { action: 'trigger_bpm', workflows: ['w'] } })).toMatchObject({ ok: false })
    expect(parseRelayRequest({ projectId: PID, event: 'sql_query', payload: { queryId: 'q1', action: 'trigger_bpm', workflows: ['w'] } })).toMatchObject({ ok: true })
  })

  for (const rel of ['src/components/runtime/hooks/useCustomActionsRuntime.ts', 'src/components/runtime/hooks/useViewCustomActions.ts']) {
    it(`${path.basename(rel)}: o payload do trigger_bpm leva queryId`, () => {
      const src = fs.readFileSync(path.resolve(__dirname, '../../../../', rel), 'utf8')
      const m = /const payload: any = \{([\s\S]*?)action: 'trigger_bpm'/.exec(src)
      expect(m, 'payload do trigger_bpm não encontrado').toBeTruthy()
      expect(m![1]).toContain('queryId: crypto.randomUUID()')
    })
  }
})
