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
    // merge pendente NÃO bloqueia mais: só vira selo na aba (mergePending guardado na sessão)
    expect(provider).not.toMatch(/reason === 'merge'/)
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

  it('a cópia de segurança só é gravada depois da recuperação e é apagada quando o dev descarta de propósito', () => {
    // grava com pausa na digitação, e só quando a pasta já passou pela oferta de recuperação
    expect(provider).toMatch(/backupReadyFolder !== folderKeyOf\(target\)/)
    expect(provider).toContain('BACKUP_DEBOUNCE_MS')
    expect(provider).toContain('recoverBackup(target)')
    // fechar a IDE ou o projeto de propósito apaga a cópia; o X do Windows não passa por aqui (a cópia fica para a próxima abertura)
    expect(provider).toContain('clearSessionBackup(f)')
    expect(provider).toContain('clearSessionBackup(folderKeyOf(item))')
    // ao trocar de projeto a cópia do que sai é gravada na hora
    expect(provider).toContain('writeSessionBackup(folderKeyOf(target), session.dirty)')
  })

  it('"Salvar e fechar": a IDE e a aba de projeto oferecem salvar antes de descartar, e só fecham se tudo foi salvo', () => {
    expect(provider).toContain("label: t('ide_session.save_close', 'Salvar e fechar')")
    expect(provider).toContain('askSaveOrDiscard(')
    // projeto em segundo plano: grava pela sessão, sem pisar no que mudou no disco
    expect(provider).toContain('planSessionSave(session, disk)')
    // problema ao salvar: avisa e NÃO fecha (return logo depois do aviso)
    expect(provider).toMatch(/showSaveProblems\(problems\); return/)
    expect(read('src/components/ui/AskDialogHost.tsx')).toContain('data-testid="ask-choices"')
  })

  it('abas de projeto: botão do meio fecha, botão direito abre o menu e fechar várias pede um aviso só', () => {
    const tabs = read('src/components/ide/IDEProjectTabs.tsx')
    expect(tabs).toContain('onAuxClick')
    expect(tabs).toContain('e.button === 1')
    expect(tabs).toContain('onContextMenu')
    expect(tabs).toContain('keysToClose(en.kind, order, menu.key, isDirty)')
    expect(provider).toContain('closeProjectTabs(keys)')
    expect(provider).toContain('nextAfterClose(order, sessionKey(target), closing)')
    expect(read('src/components/ide/IDEModal.tsx')).toContain('onCloseMany={onCloseProjectTabs}')
  })

  it('a janela própria troca o título e o Tauri deixa (permissão set-title)', () => {
    expect(provider).toMatch(/setTitle\(`IDE Local - \$\{target\.name\} - MetaBuilder PRO`\)/)
    const cap = JSON.parse(read('src-tauri/capabilities/default.json'))
    expect(cap.permissions).toContain('core:window:allow-set-title')
  })
})
