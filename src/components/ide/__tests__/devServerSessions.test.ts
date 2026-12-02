import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Servidor de teste (Next.js) da IDE Local: um por sessão (aba de projeto + pasta), com a primeira porta livre a partir da 3000 ligada à sessão.
 * Stop e Browser leem a porta da sessão ativa; fechar a aba ou a IDE encerra o processo; ao abrir, processos esquecidos são oferecidos para encerrar.
 * Aqui confere a ligação que não tem como ser executada sem o desktop (o Rust é conferido por cargo check).
 */
const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

describe('servidor de teste por sessão: lado React', () => {
  const hook = read('src/contexts/ide/useIDEServer.ts')
  const provider = read('src/contexts/IDESyncContext.tsx')

  it('o servidor é pedido ao desktop com a chave da sessão e a porta volta para a sessão (nada fixo em 3000)', () => {
    expect(hook).toContain("invoke<number>('dev_server_start', { key, projectPath, fixedPort: isJavaSpringProject ? 3000 : null })")
    expect(hook).toContain("invoke('dev_server_stop', { key })")
    expect(hook).not.toContain("http://localhost:3000'")
    expect(hook).not.toContain("invoke('stopcli')")
    expect(hook).toContain('portsRef.current[activeKey]')
  })

  it('só trata eventos das sessões que esta janela iniciou e nunca para todos pelo desktop', () => {
    expect(hook).toContain('if (!ownedRef.current.has(key)) return')
    expect(hook).not.toContain('dev_server_stop_all')
  })

  it('cada sessão tem o seu console', () => {
    const consoleHook = read('src/contexts/ide/useIDEConsole.ts')
    expect(consoleHook).toContain('logsByKey')
    expect(consoleHook).toContain('dropConsole')
    expect(provider).toContain("useIDEConsole(target ? sessionKey(target) : '')")
    expect(hook).toContain("addConsoleLog(text, type, key)")
  })

  it('fechar a aba encerra o servidor dela, avisa antes e descarta o console; fechar a IDE encerra os da janela', () => {
    expect(provider).toContain('confirmStopServers(items)')
    expect(provider).toContain('await serverState.stopServerOf(key, true); consoleState.dropConsole(key)')
    expect(provider).toContain('void serverState.stopAllServers()')
    expect(provider).toContain('confirmStopServers(openTargets)')
  })

  it('trocar de aba não derruba o Next.js das outras (só o Spring Boot, que é um só)', () => {
    expect(provider).toContain('serverRunning: !!serverState.springProcess')
  })

  it('a IDE não pergunta nada sobre servidores esquecidos (o desktop encerra sozinho ao abrir)', () => {
    expect(provider).not.toContain('dev_server_orphans')
    expect(provider).not.toContain('ide_orphans')
  })

  it('o painel mostra a porta da sessão ativa e o Browser abre a porta dela', () => {
    expect(read('src/components/ide/IDEModal.tsx')).toContain('devPort={server.devPort}')
    expect(read('src/components/ide/IDEConsolePanel.tsx')).toContain('{devPort !== undefined &&')
  })
})

describe('servidor de teste por sessão: lado Rust (desktop)', () => {
  const rust = read('src-tauri/src/lib.rs')
  const norm = rust.replace(/\r\n/g, '\n')

  it('escolhe a primeira porta livre a partir da 3000, sem repetir a de outra sessão', () => {
    expect(norm).toContain('(3000u16..3100)')
    expect(norm).toContain('.find(|p| !used.contains(p) && port_is_free(*p))')
    expect(norm).toContain('set \\"PORT={}\\" && npm run dev')
  })

  it('para o processo da sessão pela árvore (pid), nunca pela porta', () => {
    expect(norm).toContain('fn kill_tree(pid: u32)')
    expect(norm).not.toMatch(/findstr :3000/)
  })

  it('o app encerra todos os servidores de teste ao sair e registra os comandos novos', () => {
    expect(norm).toMatch(/ExitRequested[\s\S]{0,400}stop_session\(s\)/)
    for (const c of ['dev_server_start', 'dev_server_stop', 'dev_server_stop_all', 'dev_server_list']) {
      expect(norm).toContain(`            ${c},`)
    }
  })

  it('ao abrir o app encerra sozinho, com a árvore, os servidores de teste esquecidos (sem comando nem pergunta)', () => {
    expect(norm).toContain('fn sweep_orphans_in_background()')
    expect(norm).toContain('for pid in scan_orphans() {')
    expect(norm).toMatch(/sweep_orphans_in_background\(\);\s+app\.manage\(DevServers/)
    expect(norm).not.toContain('dev_server_orphans')
  })
})

describe('servidor de teste por sessão: permissões do Tauri (sem elas o comando é recusado: "not allowed by ACL")', () => {
  const caps = JSON.parse(read('src-tauri/capabilities/default.json'))
  const cmds = ['dev_server_start', 'dev_server_stop', 'dev_server_stop_all', 'dev_server_list']

  for (const cmd of cmds) {
    it(`${cmd}: tem arquivo de permissão e está liberado na capability`, () => {
      const id = cmd.replace(/_/g, '-')
      const perm = JSON.parse(read(`src-tauri/permissions/${id}.json`))
      expect(perm.permission[0].identifier).toBe(id)
      expect(perm.permission[0].commands.allow).toEqual([cmd])
      expect(caps.permissions).toContain(id)
    })
  }
})
