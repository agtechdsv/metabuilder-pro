import { describe, it, expect } from 'vitest'
import { mergeJavaPrefs, parsePrefs, pickInitialTab, pickJavaPrefs, serializePrefs, syncPrefsKey } from '../syncPrefs'

describe('aba em que a janela de Sincronização abre', () => {
  it('a pilha da pasta manda: pasta Java abre em Java, pasta Node em Node, mesmo com outra aba lembrada', () => {
    expect(pickInitialTab('java', null, 'nodejs')).toBe('java')
    expect(pickInitialTab('node', 'java', 'java')).toBe('nodejs')
  })

  it('pasta vazia: vale o sufixo do nome (vendas-pg-java); senão, a última usada; senão Node.js', () => {
    expect(pickInitialTab('vazia', 'java', null)).toBe('java')
    expect(pickInitialTab('vazia', 'node', 'java')).toBe('nodejs')
    expect(pickInitialTab('vazia', null, 'java')).toBe('java')
    expect(pickInitialTab('vazia', null, null)).toBe('nodejs')
    expect(pickInitialTab('desconhecida', null, undefined)).toBe('nodejs')
  })
})

describe('opções lembradas por pasta', () => {
  const prefs = { tab: 'java' as const, accessAdmin: true, loginMode: 'none' as const, java: { port: 9090, jwt: false, jdkVersion: '17' as const, groupId: 'com.vendas' } }

  it('guarda e lê de volta o que foi usado', () => {
    const back = parsePrefs(serializePrefs(prefs))!
    expect(back.tab).toBe('java')
    expect(back.accessAdmin).toBe(true)
    expect(back.loginMode).toBe('none')
    expect(back.java).toEqual({ port: 9090, jwt: false, jdkVersion: '17', groupId: 'com.vendas' })
  })

  it('cada pasta tem a sua chave (as opções de uma não valem para a outra)', () => {
    expect(syncPrefsKey('vendas-pg-java')).not.toBe(syncPrefsKey('vendas-pg-node'))
  })

  it('lê com tolerância: nada, texto quebrado ou versão desconhecida viram "nada lembrado"', () => {
    expect(parsePrefs(null)).toBeNull()
    expect(parsePrefs('')).toBeNull()
    expect(parsePrefs('{quebrado')).toBeNull()
    expect(parsePrefs(JSON.stringify({ v: 2, tab: 'java' }))).toBeNull()
  })

  it('valor inválido no armazenamento é descartado (nunca vira opção da janela)', () => {
    const p = parsePrefs(JSON.stringify({
      v: 1, tab: 'cobol', accessAdmin: 'sim', loginMode: 'xyz',
      java: { jdkVersion: '8', port: 99999, groupId: '', artifactId: 'x'.repeat(500), jwtHash: 'md5', migrationEngine: 'x', jwt: 'true', swagger: true },
    }))!
    expect(p.tab).toBe('nodejs')
    expect(p.accessAdmin).toBe(false)
    expect(p.loginMode).toBe('project')
    expect(p.java).toEqual({ swagger: true })
  })

  it('só as opções do Java entram (banco e connection string vêm do projeto e não são lembrados)', () => {
    const picked = pickJavaPrefs({ jdkVersion: '21', port: 8080, dbStack: 'oracle', connectionString: 'jdbc:oracle:segredo', jwt: true })
    expect(picked).toEqual({ jdkVersion: '21', port: 8080, jwt: true })
  })

  it('aplica o lembrado sobre os padrões, só nas chaves que a janela conhece e com o mesmo tipo', () => {
    const defaults = { jdkVersion: '21', groupId: 'com.vendaspg', port: 8080, jwt: true, dbStack: 'postgresql' }
    const merged = mergeJavaPrefs(defaults, { port: 9090, jwt: false, jdkVersion: '17', readme: true } as any)
    expect(merged).toEqual({ jdkVersion: '17', groupId: 'com.vendaspg', port: 9090, jwt: false, dbStack: 'postgresql' })
    expect(mergeJavaPrefs(defaults, { port: '9090' } as any).port).toBe(8080)
  })
})
