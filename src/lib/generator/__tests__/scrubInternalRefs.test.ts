import { describe, it, expect } from 'vitest'
import { scrubCommentLine, scrubInternalRefs } from '../emitter/scrub-internal-refs'

describe('B7: comentários do código exportado sem caminhos internos da plataforma', () => {
  it('troca as referências nos comentários e nunca mexe no código', () => {
    expect(scrubCommentLine(' * Aguardar aprovação: modo pendente. Porte de cli/approvalHold.js (o mesmo comportamento)')).not.toMatch(/cli\//)
    expect(scrubCommentLine('/** Tipos de cli/recipients.js: destinatários */')).toBe('/** Tipos de o motor de automações: destinatários */')
    expect(scrubCommentLine('  // regra (cli/sqlPolicy.js) aplicada')).toBe('  // regra aplicada')
    expect(scrubCommentLine("const x = require('./cli/a.js') // código")).toBe("const x = require('./cli/a.js') // código")
  })

  it('só arquivos de código; o resto fica como está', () => {
    const files = new Map([['lib/a.ts', '// ver cli/bpmCore.js\nconst a = 1'], ['README.md', 'cli/bpmCore.js']])
    scrubInternalRefs(files)
    expect(files.get('lib/a.ts')).toBe('// ver o núcleo de automações\nconst a = 1')
    expect(files.get('README.md')).toBe('cli/bpmCore.js')
  })
})
