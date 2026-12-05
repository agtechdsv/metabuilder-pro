import { describe, it, expect } from 'vitest'
import {
  filesToRemove, manifestContent, parseManifest, bootstrapGenerated, executablePaths,
  generatedCommitMessage, mergeCommitMessage, reviewCommitMessage, hasConflictMarkers, GENERATED_MANIFEST, GENERATOR_AUTHOR,
} from '../syncPlan'

describe('sincronização: o que deixou de ser gerado', () => {
  it('sai só o que a geração anterior tinha e esta não tem', () => {
    expect(filesToRemove(['app/actions/clientes.ts', 'app/actions/clientes_old.ts', 'lib/a.ts'], ['app/actions/clientes.ts', 'lib/a.ts', 'lib/b.ts']))
      .toEqual(['app/actions/clientes_old.ts'])
  })

  it('nunca tira os arquivos de trabalho da IDE nem caminhos estranhos', () => {
    expect(filesToRemove(['.gitignore', '.metabuilder', GENERATED_MANIFEST, '../fora.ts', 'C:/x.ts', 'a//b.ts'], [])).toEqual([])
  })

  it('arquivo do dev nunca entra (não está na lista do gerador)', () => {
    expect(filesToRemove([], ['app/page.tsx'])).toEqual([])
  })

  it('a lista sai ordenada, sem repetição e sem os arquivos de trabalho; e é lida de volta', () => {
    const text = manifestContent(['b.ts', 'a.ts', 'a.ts', '.gitignore'])
    expect(parseManifest(text)).toEqual(['a.ts', 'b.ts'])
    expect(parseManifest('lixo')).toBeNull()
    expect(parseManifest(null)).toBeNull()
  })

  it('projeto sincronizado antes da lista: o gerado é o que o upstream tem e o ponto de partida não tinha', () => {
    expect(bootstrapGenerated(['.gitignore', '.metabuilder', 'app/a.ts', 'app/1ad7cf75-4643-4f53-a186-fb5ce3773975.ts', 'NOTAS.md'], ['.gitignore', '.metabuilder', 'NOTAS.md']))
      .toEqual(['app/1ad7cf75-4643-4f53-a186-fb5ce3773975.ts', 'app/a.ts'])
  })
})

describe('sincronização: bit de execução e mensagens', () => {
  it('mvnw e scripts .sh são executáveis (o Windows não guarda o bit no disco)', () => {
    expect(executablePaths(['backend/mvnw', 'backend/mvnw.cmd', 'scripts/deploy.sh', 'app/page.tsx', 'mvnw'])).toEqual(['backend/mvnw', 'mvnw', 'scripts/deploy.sh'])
  })

  it('commits no padrão, sem identidade pessoal e sem "manual diff"', () => {
    const g = generatedCommitMessage('vendas', { written: 120, removed: 3 }, new Date('2026-12-05T10:00:00Z'))
    expect(g).toMatch(/^chore\(gerador\): código gerado do projeto vendas/)
    expect(g).toContain('3 removido(s)')
    expect(mergeCommitMessage('vendas', new Date('2026-12-05T10:00:00Z'))).toBe('chore(sync): incorpora o código gerado do projeto vendas (2026-12-05 10:00 UTC)')
    expect(reviewCommitMessage(['a.ts', 'b.ts'])).toMatch(/^fix\(sync\): ajustes feitos na revisão da sincronização \(2 arquivo\(s\)\)\n\n- a.ts\n- b.ts$/)
    expect(GENERATOR_AUTHOR.email).toBe('gerador@metabuilder.app')
    for (const m of [g, reviewCommitMessage(['x'])]) expect(m).not.toMatch(/manual diff/i)
  })

  it('reconhece marcas de conflito que sobraram', () => {
    expect(hasConflictMarkers('a\n<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n')).toBe(true)
    expect(hasConflictMarkers('const a = "<<<<<<<"\n')).toBe(false)
  })
})
