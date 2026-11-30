import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

describe('gravação atômica de documento: guarda do runtime (useMasterData)', () => {
  const src = read('src/components/runtime/hooks/useMasterData.ts')

  it('usa o cliente do documento e cai no caminho antigo com Agente sem suporte', () => {
    expect(src).toContain("from '@/lib/documentSaveClient'")
    expect(src).toContain('documentSaveUnsupported(project.id)')
    expect(src).toContain('markDocumentSaveUnsupported(project.id)')
  })

  it('só grava detalhes pelo caminho antigo quando o documento NÃO foi gravado', () => {
    expect(src).toContain('if (!documentSaved && formData._details')
  })

  it('falha do documento avisa e interrompe (sem gravar o mestre sozinho)', () => {
    const i = src.indexOf('} else if (!doc.success) {')
    expect(i).toBeGreaterThan(0)
    const trecho = src.slice(i, i + 400)
    expect(trecho).toContain("'error'")
    expect(trecho).toContain('return')
  })

  it('edição só dos itens (mestre sem mudança) também grava em transação e com erro traduzido', () => {
    // a condição de entrada NÃO pode exigir colunas no mestre
    expect(src).not.toMatch(/documentSaveUnsupported\(project\.id\) && Object\.keys\(sanitizedData\)/)
    expect(src).toContain("action === 'insert' || Object.keys(sanitizedData).length > 0")
    expect(src).toContain("!ops.some((o) => o.ref !== 'm0')")
    expect(src).toContain('documentErrorMessage(doc, t)')
  })

  it('o filho novo leva vínculo (fk.parentRef), não o valor da chave', () => {
    expect(src).toContain('fkInfo = { column: actualFkCol, parentRef }')
  })
})

describe('gravação atômica de documento: Agente e relay', () => {
  it('o Agente trata save_document e o relay o permite a usuário final', () => {
    expect(read('cli/index.js')).toContain("action === 'save_document'")
    expect(read('src/lib/tunnel/tableAccess.ts')).toContain("'save_document'")
  })
})
