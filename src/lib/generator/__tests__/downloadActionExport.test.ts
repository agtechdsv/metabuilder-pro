import { describe, it, expect, vi } from 'vitest'
import ts from 'typescript'
import { buildProjectSource } from '../projectSource'
import { bpmHasDownload, bpmHasEmailAttachment, bpmNeedsFiles, downloadsEnabledFor } from '../layers/downloads'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/** Ação Download e anexos do e-mail no app Node exportado: o arquivo entra na Central de Downloads (pasta + .meta.json) com o e-mail do usuário como dono. */
const f = (id: string, model: string, col: string, type: string, pk = false) =>
  ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, is_primary_key: pk })

function fakeSupabase(data: Record<string, any>) {
  return {
    from: (table: string) => {
      const rows = data[table]
      const chain: any = {
        select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
        single: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
        maybeSingle: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
        then: (res: any) => res({ data: Array.isArray(rows) ? rows : rows ? [rows] : [], error: null }),
      }
      return chain
    },
  } as any
}

const flow = (id: string, nodes: any[], edges: any[] = []) => ({ id, name: 'Fluxo ' + id, is_active: true, flow_data: { nodes, edges } })
const trigger = { id: 't', type: 'trigger', data: { triggerType: ['INSERT'], triggerModelId: 'mp' } }
const query = { id: 'q', type: 'action', data: { actionType: 'query', queryName: 'pend', queryModelId: 'mp', queryColumns: [{ field: 'id', label: 'Pedido', type: 'integer' }] } }
const DOWNLOAD = (extra: any = {}) => flow('w1', [trigger, query, { id: 'd', type: 'action', data: { actionType: 'download', downloadDataset: 'pend', downloadFormat: 'pdf', emailGroupsUsers: { Gerentes: 'all' }, ...extra } }], [{ source: 't', target: 'q' }, { source: 'q', target: 'd' }])
const ATTACH = flow('w2', [trigger, query, { id: 'e', type: 'action', data: { actionType: 'email', emailRecipientType: 'custom', customEmailField: 'a@x.com', emailAttachDataset: 'pend', emailAttachFormat: 'xlsx' } }], [{ source: 't', target: 'q' }, { source: 'q', target: 'e' }])
const PLAIN = flow('w3', [trigger])

const world = (db: string, flows: any[], authType = 'database') => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: db },
  models: [
    { id: 'mu', db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public', fields: [f('c', 'mu', 'id', 'integer', true), f('d', 'mu', 'email', 'varchar'), f('e', 'mu', 'nome', 'varchar'), f('g', 'mu', 'hash_senha', 'varchar')] },
    { id: 'mp', db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public', fields: [f('h', 'mp', 'id', 'integer', true), f('i', 'mp', 'total', 'integer')] },
  ],
  ui_views: [{ id: 'v1', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: 'mp', layout_config: {}, ui_components: [] }],
  relations: [], project_enumerations: [],
  project_auth_config: authType === 'none'
    ? { auth_type: 'none', ui_config: {} }
    : { auth_type: 'database', db_table_name: 'usuarios', db_email_column: 'email', db_password_column: 'hash_senha', db_password_hash_type: 'bcrypt', ui_config: {} },
  bpm_workflows: flows,
})
const conn = (db: string) => (db === 'oracle' ? 'oracle://u:p@h:1521/s' : 'postgresql://u:p@h:5432/d')
const build = (db: string, flows: any[], authType = 'database') => buildProjectSource(world(db, flows, authType), { projectId: 'p1', dbStack: db as any, dbConnectionString: conn(db), targetLanguage: 'pt' } as any)
const syntaxErrors = (src: string, name = 'x.ts') => (ts.transpileModule(src, { fileName: name, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext } }).diagnostics || []).map(d => String(d.messageText))

describe('ação Download: detecção', () => {
  it('acha a ação Download e o anexo do e-mail; só liga com login', () => {
    const bpm = (flows: any[]) => ({ flows } as any)
    expect(bpmHasDownload(bpm([DOWNLOAD()]))).toBe(true)
    expect(bpmHasDownload(bpm([ATTACH, PLAIN]))).toBe(false)
    expect(bpmHasEmailAttachment(bpm([ATTACH]))).toBe(true)
    expect(bpmNeedsFiles(bpm([PLAIN]))).toBe(false)
    expect(downloadsEnabledFor({ bpm: bpm([DOWNLOAD()]), authConfig: { authType: 'none' } } as any)).toBe(false)
  })
})

describe('ação Download no app Node exportado', () => {
  for (const db of ['postgres', 'oracle']) {
    it(`${db}: o runtime entrega o arquivo à Central (e-mail do usuário como dono), o menu ganha o item e as bibliotecas entram`, async () => {
      const { files } = await build(db, [DOWNLOAD()])
      const rt = files.get('lib/bpm/runtime.ts')!
      expect(rt).toContain("import { buildAttachment } from './attachments'")
      expect(rt).toContain("import { saveExport } from '@/lib/export-store'")
      expect(rt).toContain('requireUuid: false')
      expect(rt).toContain('saveExport(body, { ext: format, screen: base')
      expect(rt).toContain('owner: String(owner)')
      expect(rt).toContain('resolveSystemRecipientEmails')
      expect(rt).toContain('attachments: (msg.attachments || []).map')
      expect(syntaxErrors(rt, 'runtime.ts')).toEqual([])
      expect(files.get('lib/bpm/attachments.js')).toContain("require('./core')")
      expect(files.get('lib/bpm/attachments.d.ts')).toContain('buildAttachment')
      const pkg = JSON.parse(files.get('package.json')!)
      expect(pkg.dependencies.xlsx).toBeUndefined() // a planilha é escrita por lib/bpm/xlsxWriter.js, sem biblioteca
      expect(files.get('lib/bpm/xlsxWriter.js')).toContain('buildXlsx')
      expect(pkg.dependencies.jspdf).toBeTruthy()
      // a rota da Central serve PDF e OFX com o tipo certo, e o menu leva à Central
      expect(files.get('app/api/downloads/[id]/route.ts')).toContain("pdf: 'application/pdf'")
      expect(files.get('app/(protected)/downloads/page.tsx')).toBeTruthy()
      expect(files.get('app/(protected)/layout.tsx')).toContain('"id": "downloads"')
    })
  }

  it('sem Download nem anexo: nada de gerador de arquivos, bibliotecas nem item de menu', async () => {
    const { files } = await build('postgres', [PLAIN])
    expect(files.has('lib/bpm/attachments.js')).toBe(false)
    expect(files.get('lib/bpm/runtime.ts')).not.toContain('buildAttachment')
    expect(files.get('lib/bpm/runtime.ts')).not.toContain('saveExport')
    const pkg = JSON.parse(files.get('package.json')!)
    expect(pkg.dependencies.xlsx).toBeUndefined()
    expect(files.has('lib/bpm/xlsxWriter.js')).toBe(false)
    expect(pkg.dependencies.jspdf).toBeUndefined()
    expect(files.get('app/(protected)/layout.tsx')).not.toContain('"id": "downloads"')
  })

  it('anexo no e-mail sem Download: leva o gerador e os anexos, mas não a entrega na Central nem o item de menu', async () => {
    const { files } = await build('postgres', [ATTACH])
    const rt = files.get('lib/bpm/runtime.ts')!
    expect(rt).toContain("import { buildAttachment } from './attachments'")
    expect(rt).not.toContain('saveExport')
    expect(syntaxErrors(rt, 'runtime.ts')).toEqual([])
    expect(JSON.parse(files.get('package.json')!).dependencies.xlsx).toBeUndefined()
    expect(files.has('lib/bpm/xlsxWriter.js')).toBe(true)
  })

  it('sem login: a ação Download não liga (segue parando com aviso) e não cria item de menu', async () => {
    const { files } = await build('postgres', [DOWNLOAD()], 'none')
    expect(files.get('lib/bpm/runtime.ts')).not.toContain('saveExport')
  })
})

// ── o gerador de arquivos copiado para o app roda de verdade (require './core', xlsx e jspdf instalados) ──
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { BPM_RUNTIME_FILES } from '../bpmRuntimeFiles.generated'

describe('gerador de arquivos do app exportado (lib/bpm/attachments.js)', () => {
  it('gera xlsx, csv, pdf, json e ofx a partir do núcleo copiado (core.js)', () => {
    const dir = join(__dirname, '.tmp-dl-attachments')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    try {
      for (const n of ['core.js', 'approvalHold.js', 'approvalRetain.js', 'attachments.js', 'xlsxWriter.js']) writeFileSync(join(dir, n), BPM_RUNTIME_FILES['lib/bpm/' + n])
      const { buildAttachment } = createRequire(import.meta.url)(join(dir, 'attachments.js'))
      const dataset = { name: 'pend', columns: [{ key: 'id', label: 'Pedido', type: 'integer' }, { key: 'nome', label: 'Nome', type: 'text' }], rows: [{ id: 1, nome: 'Ação' }, { id: 2, nome: 'B' }] }
      const sig: Record<string, (b: Buffer) => boolean> = {
        xlsx: b => b.subarray(0, 2).toString() === 'PK',
        pdf: b => b.subarray(0, 5).toString() === '%PDF-',
        csv: b => b.toString('utf8').includes('Pedido;Nome'),
        json: b => JSON.parse(b.toString('utf8')).length === 2,
        ofx: b => b.toString('utf8').includes('<OFX>'),
      }
      for (const [format, ok] of Object.entries(sig)) {
        const r = buildAttachment({ format, filename: 'x.' + format, dataset })
        expect(ok(Buffer.from(r.content, 'base64')), format).toBe(true)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
