import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Guarda da troca de projeto/workspace na IDE Local (combo do cabeçalho): as regras puras estão em src/lib/ideTargets.ts (testadas à parte);
 * aqui confere a ligação que não tem como ser testada sem o desktop.
 */
const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

describe('ligação do combo de projetos da IDE Local', () => {
  const provider = read('src/contexts/IDESyncContext.tsx')

  it('o provider decide a troca pelas regras (bloqueio, confirmação) e para o servidor antes de trocar', () => {
    expect(provider).toMatch(/planSwitch\(/)
    expect(provider).toMatch(/mergePending:\s*gitState\.sandboxMode/)
    expect(provider).toMatch(/hideCancel:\s*true/)
    expect(provider).toMatch(/serverState\.devProcess\.kill\(\)/)
    expect(provider).toMatch(/serverState\.springProcess\.kill\(\)/)
    expect(provider).toMatch(/requestSwitchTarget\(next\)/)
  })

  it('o cabeçalho mostra o combo e recomeça do zero a cada projeto (key), sem perder a troca de pasta', () => {
    expect(read('src/components/ide/IDEHeader.tsx')).toMatch(/<IDETargetSwitcher/)
    const modal = read('src/components/ide/IDEModal.tsx')
    expect(modal).toMatch(/key=\{`\$\{target\.type\}:\$\{target\.id\}`\}/)
    expect(modal).toMatch(/onSwitchTarget=\{onSwitchTarget\}/)
  })

  it('a sessão do projeto é guardada ao sair e restaurada ao voltar; fechar a IDE avisa de todos os projetos', () => {
    expect(provider).toContain('captureSession({')
    expect(provider).toContain('sessionsRef.current.set(leaving, session)')
    expect(provider).toContain('mergeSessionWithDisk(session, disk)')
    expect(provider).toContain('closeIDE={() => { void requestCloseIDE() }}')
    expect(provider).toContain('onCloseProjectTab')
    expect(read('src/components/ide/IDEModal.tsx')).toMatch(/<IDEProjectTabs/)
  })

  it('a janela própria troca o título e o Tauri deixa (permissão set-title)', () => {
    expect(provider).toMatch(/setTitle\(`IDE Local - \$\{target\.name\} - MetaBuilder PRO`\)/)
    const cap = JSON.parse(read('src-tauri/capabilities/default.json'))
    expect(cap.permissions).toContain('core:window:allow-set-title')
  })
})
