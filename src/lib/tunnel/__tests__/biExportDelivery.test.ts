import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BI_EXPORT_EVENT, BI_EXPORT_MAX_BYTES, deliverBiExport, validateBiExport } from '../biExportDelivery'
import { RELAY_EVENTS } from '../relayPolicy'
import { signCommand } from '../commandSigning'

const req = createRequire(import.meta.url)
const { storeExportFile, MAX_BYTES } = req('../../../../cli/storeExport.js') as any
const { authorizeCommand, NonceCache } = req('../../../../cli/security.js') as any

const PID = '123e4567-e89b-42d3-a456-426614174000'
const SECRET = 'segredo-do-projeto-0123456789abcdef'
const OWNER = '11111111-1111-4111-8111-111111111111'

const bytes = (s: string) => new TextEncoder().encode(s)
const PDF = bytes('%PDF-1.4 conteudo')
const XLSX = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])

function fakeClient(over: { insertError?: boolean } = {}) {
  const calls: any = { inserted: null as any }
  const client: any = {
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table === 'projects' ? { workspace_id: 'w1', slug: 'meu-projeto' } : { slug: 'minha-empresa' }, error: null }) }) }),
      insert: async (row: any) => { calls.inserted = row; return { error: over.insertError ? { message: 'x' } : null } },
    }),
  }
  return { calls, client }
}

describe('exportação do BI para a Central de Downloads: validação', () => {
  it('aceita os quatro formatos e normaliza o nome do arquivo', () => {
    expect(validateBiExport({ fileName: 'Painel de Vendas.pdf', fileType: 'pdf', bytes: PDF })).toEqual({ ok: true, fileName: 'Painel_de_Vendas.pdf', fileType: 'pdf' })
    // sem barras nem pontos no começo: não sai da pasta
    const traversal = validateBiExport({ fileName: '../../etc/passwd', fileType: 'csv', bytes: bytes('a;b') })
    expect(traversal).toMatchObject({ ok: true })
    expect((traversal as any).fileName).toMatch(/^[A-Za-z0-9_][A-Za-z0-9._-]*\.csv$/)
    expect(validateBiExport({ fileName: '', fileType: 'json', bytes: bytes('{"a":1}') })).toMatchObject({ ok: true, fileName: 'painel.json' })
    expect(validateBiExport({ fileName: 'x', fileType: 'xlsx', bytes: XLSX })).toMatchObject({ ok: true })
  })

  it('recusa formato fora da lista, vazio, grande demais e conteúdo que não bate com o formato', () => {
    expect(validateBiExport({ fileName: 'x', fileType: 'exe', bytes: PDF })).toMatchObject({ ok: false, status: 400 })
    expect(validateBiExport({ fileName: 'x', fileType: 'pdf', bytes: new Uint8Array(0) })).toMatchObject({ ok: false, status: 400 })
    expect(validateBiExport({ fileName: 'x', fileType: 'pdf', bytes: new Uint8Array(BI_EXPORT_MAX_BYTES + 1).fill(0x25) })).toMatchObject({ ok: false, status: 413 })
    expect(validateBiExport({ fileName: 'x', fileType: 'pdf', bytes: bytes('nao e pdf') })).toMatchObject({ ok: false, status: 400 })
    expect(validateBiExport({ fileName: 'x', fileType: 'xlsx', bytes: bytes('texto') })).toMatchObject({ ok: false, status: 400 })
    expect(validateBiExport({ fileName: 'x', fileType: 'json', bytes: bytes('{quebrado') })).toMatchObject({ ok: false, status: 400 })
    expect(validateBiExport({ fileName: 'x', fileType: 'csv', bytes: new Uint8Array([97, 0, 98]) })).toMatchObject({ ok: false, status: 400 })
  })
})

describe('exportação do BI para a Central de Downloads: entrega', () => {
  it('manda ao Agente um comando store_export_file com o arquivo em base64 e registra a linha para QUEM PEDIU', async () => {
    const { calls, client } = fakeClient()
    let sent: any = null
    const notified: any[] = []
    const r = await deliverBiExport(PID, OWNER, { fileName: 'Painel.pdf', fileType: 'pdf', title: 'Painel de vendas', count: '5', bytes: PDF }, {
      client, token: async () => SECRET, newId: () => 'q1',
      call: async (pid, event, payload, opts) => { sent = { pid, event, payload, opts }; return { queryId: 'q1', success: true, localPath: 'C:\\Exports\\bi_Painel.pdf' } },
      notify: async (pid, ids) => { notified.push([pid, ids]) },
    })
    expect(r).toEqual({ ok: true, fileName: 'Painel.pdf', workspaceSlug: 'minha-empresa', projectSlug: 'meu-projeto' })
    expect(sent.event).toBe(BI_EXPORT_EVENT)
    expect(sent.opts.secret).toBe(SECRET)
    expect(sent.payload).toMatchObject({ queryId: 'q1', fileName: 'Painel.pdf', fileType: 'pdf' })
    expect(Buffer.from(sent.payload.data, 'base64').toString()).toBe('%PDF-1.4 conteudo')
    expect(calls.inserted).toMatchObject({ user_id: OWNER, workspace_slug: 'minha-empresa', project_id: PID, view_name: 'Painel de vendas', file_name: 'Painel.pdf', file_type: 'pdf', progress: 100, status: 'completed', record_count: 5, local_path: 'C:\\Exports\\bi_Painel.pdf' })
    expect(notified).toEqual([[PID, [OWNER]]])
  })

  it('Agente recusou, não respondeu, projeto sem token ou falha ao registrar: erro claro e nada registrado', async () => {
    const base = { fileName: 'x', fileType: 'pdf', bytes: PDF }
    const a = fakeClient()
    expect(await deliverBiExport(PID, OWNER, base, { client: a.client, token: async () => SECRET, call: async () => ({ success: false, error: 'Disco cheio' }) })).toEqual({ ok: false, status: 502, error: 'Disco cheio' })
    expect(await deliverBiExport(PID, OWNER, base, { client: a.client, token: async () => SECRET, call: async () => { throw new Error('timeout') } })).toMatchObject({ ok: false, status: 504 })
    expect(await deliverBiExport(PID, OWNER, base, { client: a.client, token: async () => null, call: async () => ({}) })).toMatchObject({ ok: false, status: 404 })
    expect(await deliverBiExport(PID, OWNER, base, { client: a.client, token: async () => SECRET, call: async () => ({ success: true }) })).toMatchObject({ ok: false, status: 502 })
    expect(a.calls.inserted).toBeNull()
    const b = fakeClient({ insertError: true })
    expect(await deliverBiExport(PID, OWNER, base, { client: b.client, token: async () => SECRET, call: async () => ({ success: true, localPath: 'C:\\x.pdf' }) })).toMatchObject({ ok: false, status: 502 })
  })

  it('arquivo inválido nem chega ao Agente', async () => {
    let called = false
    const r = await deliverBiExport(PID, OWNER, { fileName: 'x', fileType: 'pdf', bytes: bytes('lixo') }, { token: async () => SECRET, call: async () => { called = true; return {} } })
    expect(r).toMatchObject({ ok: false, status: 400 })
    expect(called).toBe(false)
  })
})

describe('exportação do BI: o navegador nunca manda esse comando', () => {
  it('o limite do navegador é o mesmo do servidor', async () => {
    const { BI_CENTRAL_MAX_BYTES } = await import('../../bi/dashboardExport')
    expect(BI_CENTRAL_MAX_BYTES).toBe(BI_EXPORT_MAX_BYTES)
  })

  it('o evento fica fora dos eventos do relay (só o servidor o assina e publica)', () => {
    expect((RELAY_EVENTS as readonly string[]).includes(BI_EXPORT_EVENT)).toBe(false)
  })

  it('o Agente só aceita o comando assinado com o token do projeto', () => {
    const security = { projectId: PID, secretToken: SECRET, nonces: new NonceCache() }
    const ok = signCommand(SECRET, BI_EXPORT_EVENT, PID, { queryId: 'q', fileName: 'a.pdf', fileType: 'pdf', data: 'JVBERg==' })
    expect(authorizeCommand(BI_EXPORT_EVENT, ok, security).ok).toBe(true)
    const forged = signCommand('outro-segredo-0123456789abcdef-xx', BI_EXPORT_EVENT, PID, { queryId: 'q', fileName: 'a.pdf', fileType: 'pdf', data: 'JVBERg==' })
    expect(authorizeCommand(BI_EXPORT_EVENT, forged, { ...security, nonces: new NonceCache() }).ok).toBe(false)
    // assinatura de outro evento não serve
    const other = signCommand(SECRET, 'sql_query', PID, { queryId: 'q', fileName: 'a.pdf', fileType: 'pdf', data: 'JVBERg==' })
    expect(authorizeCommand(BI_EXPORT_EVENT, other, { ...security, nonces: new NonceCache() }).ok).toBe(false)
  })
})

describe('Agente: guarda o arquivo na pasta de exportações', () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mb-bi-'))
  const b64 = (s: string) => Buffer.from(s).toString('base64')

  it('grava dentro da pasta, com nome limpo, e nunca por cima de outro arquivo', () => {
    const dir = tmp()
    const now = new Date(2026, 11, 3, 10, 20, 30)
    const a = storeExportFile({ baseDir: dir, fileName: '../Painel de Vendas.pdf', fileType: 'pdf', data: b64('%PDF-x'), now })
    expect(a.ok).toBe(true)
    expect(path.dirname(a.localPath)).toBe(dir)
    expect(path.basename(a.localPath)).toBe('bi__Painel_de_Vendas_20261203102030.pdf')
    expect(fs.readFileSync(a.localPath, 'utf8')).toBe('%PDF-x')
    const b = storeExportFile({ baseDir: dir, fileName: '../Painel de Vendas.pdf', fileType: 'pdf', data: b64('outro'), now })
    expect(b.ok).toBe(true)
    expect(b.localPath).not.toBe(a.localPath)
    expect(fs.readFileSync(a.localPath, 'utf8')).toBe('%PDF-x')
  })

  it('recusa formato fora da lista, vazio e grande demais', () => {
    const dir = tmp()
    expect(storeExportFile({ baseDir: dir, fileName: 'a', fileType: 'exe', data: b64('x') }).ok).toBe(false)
    expect(storeExportFile({ baseDir: dir, fileName: 'a', fileType: 'pdf', data: '' }).ok).toBe(false)
    expect(storeExportFile({ baseDir: dir, fileName: 'a', fileType: 'pdf', data: 'A'.repeat(Math.ceil((MAX_BYTES * 4) / 3) + 8) }).ok).toBe(false)
    expect(fs.readdirSync(dir)).toEqual([])
  })
})
