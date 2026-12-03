import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { spawnSync } from 'node:child_process'
// @ts-ignore — script .mjs sem tipos
import { renderJava, BPM_JAVA_FILES as SOURCES } from '../../../../scripts/gen-bpm-runtime.mjs'
import { BPM_JAVA_FILES } from '../bpmJavaFiles.generated'
import { createRequire } from 'node:module'

const requireJs = createRequire(import.meta.url)
const XLSX = requireJs('xlsx') as typeof import('xlsx')
const jsCore = requireJs('../../../../cli/bpmCore.js') as { approvalDdl: (d: string) => string[] }
const { buildAttachment: jsAttach } = requireJs('../../../../cli/attachments.js') as { buildAttachment: (a: any) => { content: string } }
// no motor JavaScript as colunas de data chegam como Date; no JSON dos dados, como texto: o teste entrega ao JS o mesmo que o motor tem em mãos
const reviveDates = (d: any) => d

/**
 * Conformidade do motor de BPM em Java: as MESMAS fixtures que o motor JavaScript roda (bpmCore.test.ts) rodam no JDK.
 * Precisa do JDK e do Jackson (no .m2); sem eles o teste de execução é pulado (o de "em dia" roda sempre).
 */
const exe = process.platform === 'win32' ? '.exe' : ''
const jdkCandidates = [process.env.JAVA_HOME, join(homedir(), '.metabuilder', 'jdk21')].filter(Boolean) as string[]
const jdk = jdkCandidates.find(p => existsSync(join(p, 'bin', 'javac' + exe)))

function jackson(): string[] | null {
  const root = join(homedir(), '.m2', 'repository', 'com', 'fasterxml', 'jackson', 'core')
  const jars: string[] = []
  for (const a of ['jackson-databind', 'jackson-core', 'jackson-annotations']) {
    const dir = join(root, a)
    if (!existsSync(dir)) return null
    const versions = readdirSync(dir).sort()
    const v = versions[versions.length - 1]
    const jar = join(dir, v, `${a}-${v}.jar`)
    if (!existsSync(jar)) return null
    jars.push(jar)
  }
  return jars
}

describe('motor de BPM em Java: arquivos embutidos', () => {
  it('o arquivo gerado está em dia com as fontes (rode `npm run gen:bpm`)', () => {
    const generated = readFileSync(join(__dirname, '..', 'bpmJavaFiles.generated.ts'), 'utf8').replace(/\r\n/g, '\n')
    expect(generated).toBe(renderJava())
    expect(SOURCES.length).toBe(Object.keys(BPM_JAVA_FILES).length)
  })

  it('o motor (BpmPorts, BpmEngine e BpmApprovalHold) não depende de Spring nem de Lombok: só Jackson e o JDK', () => {
    for (const [name, src] of Object.entries(BPM_JAVA_FILES).filter(([n]) => ['BpmPorts.java', 'BpmEngine.java', 'BpmApprovalHold.java', 'BpmApprovalRetain.java'].includes(n))) {
      expect(src, name).not.toMatch(/import (org\.springframework|lombok|jakarta)/)
      expect(src, name).toContain('package __GROUP__.bpm;')
    }
  })
})

const libs = jackson()

describe.skipIf(!jdk || !libs)('motor de BPM em Java: conformidade com as fixtures (JDK real)', () => {
  it('compila e passa em todas as fixtures do motor JavaScript', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mb-bpm-java-'))
    try {
      const pkg = join(dir, 'src', 'com', 'app', 'bpm')
      mkdirSync(pkg, { recursive: true })
      const out = join(dir, 'out')
      mkdirSync(out)
      const core = Object.fromEntries(Object.entries(BPM_JAVA_FILES).filter(([n]) => ['BpmPorts.java', 'BpmEngine.java', 'BpmApprovalHold.java', 'BpmApprovalRetain.java', 'BpmAttachments.java', 'BpmXlsx.java', 'BpmPdf.java'].includes(n))) // a ligação ao Spring é compilada pelo teste do backend gerado (javaBpmExport.test.ts)
      const runnerDir = join(__dirname, '..', '..', 'bpm', 'java')
      const files: Record<string, string> = {
        ...core,
        'BpmConformanceRunner.java': readFileSync(join(runnerDir, 'BpmConformanceRunner.java'), 'utf8'),
        'BpmApprovalRunner.java': readFileSync(join(runnerDir, 'BpmApprovalRunner.java'), 'utf8'),
        'BpmAttachmentRunner.java': readFileSync(join(runnerDir, 'BpmAttachmentRunner.java'), 'utf8'),
      }
      for (const [name, src] of Object.entries(files)) writeFileSync(join(pkg, name), src.split('__GROUP__').join('com.app'), 'utf8')
      const cp = libs!.join(delimiter)
      const compile = spawnSync(join(jdk!, 'bin', 'javac' + exe), ['-encoding', 'UTF-8', '-d', out, '-cp', cp, ...Object.keys(files).map(n => join(pkg, n))], { encoding: 'utf8' })
      expect(compile.stderr + compile.stdout, 'javac').toBe('')
      expect(compile.status).toBe(0)

      const run = spawnSync(join(jdk!, 'bin', 'java' + exe), ['-Dfile.encoding=UTF-8', '-cp', [out, ...libs!].join(delimiter), 'com.app.bpm.BpmConformanceRunner', join(__dirname, '..', '..', 'bpm', 'conformance', 'fixtures.json')], { encoding: 'utf8' })
      const lines = (run.stdout || '').split(/\r?\n/)
      const failed = lines.filter(l => l.startsWith('FALHOU'))
      expect(failed, failed.join('\n')).toEqual([])
      const total = lines.find(l => l.startsWith('TOTAL'))!
      const fixtures = JSON.parse(readFileSync(join(__dirname, '..', '..', 'bpm', 'conformance', 'fixtures.json'), 'utf8'))
      expect(total).toBe(`TOTAL ${fixtures.cases.length} FALHAS 0`)
      expect(run.status).toBe(0)

      // aprovações: os MESMOS cenários do motor JavaScript (approvals.json), e o DDL das tabelas igual ao do motor JavaScript
      const apr = spawnSync(join(jdk!, 'bin', 'java' + exe), ['-Dfile.encoding=UTF-8', '-cp', [out, ...libs!].join(delimiter), 'com.app.bpm.BpmApprovalRunner', join(__dirname, '..', '..', 'bpm', 'conformance', 'approvals.json')], { encoding: 'utf8' })
      const aprLines = (apr.stdout || '').split(/\r?\n/)
      const aprFailed = aprLines.filter(l => l.startsWith('FALHOU'))
      expect(aprFailed, aprFailed.join(' | ')).toEqual([])
      const scenarios = JSON.parse(readFileSync(join(runnerDir, '..', 'conformance', 'approvals.json'), 'utf8')).scenarios
      expect(aprLines.find(l => l.startsWith('TOTAL'))).toBe(`TOTAL ${scenarios.length} FALHAS 0`)
      for (const d of ['postgres', 'oracle']) {
        const line = aprLines.find(l => l.startsWith('DDL ' + d + ' '))!
        expect(JSON.parse(line.slice(('DDL ' + d + ' ').length)), 'DDL ' + d).toEqual(jsCore.approvalDdl(d))
      }
      expect(apr.status).toBe(0)

      // anexos do e-mail: CSV, JSON e OFX do app Java iguais aos do cli/attachments.js (as datas do OFX variam com a hora: normalizadas)
      const attFile = join(runnerDir, '..', 'conformance', 'attachments.json')
      const att = spawnSync(join(jdk!, 'bin', 'java' + exe), ['-Dfile.encoding=UTF-8', '-cp', [out, ...libs!].join(delimiter), 'com.app.bpm.BpmAttachmentRunner', attFile], { encoding: 'utf8' })
      expect(att.stderr, 'stderr dos anexos').toBe('')
      // a hora de geração (DTSERVER) aparece também em DTPOSTED (linha sem data) e no FITID (linha sem id): troca-a em todo o arquivo, senão a virada de segundo entre o Java e o JS derruba o teste
      const norm = (t: string) => { const gen = t.match(/<DTSERVER>(\d{14})/)?.[1]; return gen ? t.split(gen).join('<GEN>') : t }
      const got = new Map<string, string>()
      const raw = new Map<string, Buffer>()
      for (const l of (att.stdout || '').split(/\r?\n/)) if (l.startsWith('ARQ ')) { const [, name, fmt, b64] = l.split(' '); got.set(name + ' ' + fmt, Buffer.from(b64, 'base64').toString('utf8')); raw.set(name + ' ' + fmt, Buffer.from(b64, 'base64')) }
      const sets = JSON.parse(readFileSync(attFile, 'utf8')).datasets
      for (const d of sets) {
        for (const fmt of ['csv', 'json', 'ofx']) {
          const js = Buffer.from(jsAttach({ format: fmt, filename: 'x.' + fmt, dataset: reviveDates(d.dataset) }).content, 'base64').toString('utf8')
          expect(norm(got.get(d.name + ' ' + fmt) || '<<ausente>>'), d.name + ' ' + fmt).toBe(norm(js))
        }
      }
      // planilha: lida de volta pela biblioteca xlsx, com os mesmos valores e formatos de célula que o arquivo do motor JavaScript
      const readSheet = (buf: Buffer) => {
        const wb = XLSX.read(buf, { type: 'buffer', cellNF: true, cellStyles: true })
        expect(wb.SheetNames).toEqual(['Dados'])
        const ws = wb.Sheets['Dados']
        const grid = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' }) as any[][]
        const fmts: Record<string, string> = {}
        for (const k of Object.keys(ws)) if (!k.startsWith('!') && ws[k].t === 'n') fmts[k] = String(ws[k].z)
        return { grid, fmts }
      }
      for (const d of sets) {
        const javaX = readSheet(raw.get(d.name + ' xlsx')!)
        const jsX = readSheet(Buffer.from(jsAttach({ format: 'xlsx', filename: 'x.xlsx', dataset: reviveDates(d.dataset) }).content, 'base64'))
        // célula vazia: o motor JavaScript grava texto vazio e o Java não grava nada; o valor lido é o mesmo
        expect(javaX.grid, d.name + ' xlsx valores').toEqual(jsX.grid)
        expect(javaX.fmts, d.name + ' xlsx formatos').toEqual(jsX.fmts)
        expect(javaX.grid[0][0], d.name + ' xlsx cabeçalho').toBe(d.dataset.columns[0].label)
        expect(javaX.grid.length, d.name + ' xlsx linhas').toBe(d.dataset.rows.length + 1)
        if (d.name === 'pedidos') {
          expect(javaX.grid[1][2]).toBe(1500.5) // numérico como número, não texto
          expect(Object.values(javaX.fmts)).toContain('#,##0.00')
          expect(Object.values(javaX.fmts).some(z => z.startsWith('dd/mm/yyyy'))).toBe(true) // datas com formato de data
        }

        // PDF: estrutura válida (xref com os deslocamentos reais, páginas, título e cabeçalho da tabela presentes)
        const pdf = raw.get(d.name + ' pdf')!
        const txt = pdf.toString('latin1')
        expect(txt.startsWith('%PDF-1.4'), d.name + ' pdf cabeçalho').toBe(true)
        expect(txt.trimEnd().endsWith('%%EOF'), d.name + ' pdf fim').toBe(true)
        const xrefAt = Number(/startxref\n(\d+)\n%%EOF/.exec(txt)![1])
        expect(txt.slice(xrefAt, xrefAt + 4), d.name + ' pdf xref').toBe('xref')
        const count = Number(/xref\n0 (\d+)\n/.exec(txt.slice(xrefAt))![1])
        const entries = [...txt.slice(xrefAt).matchAll(/(\d{10}) 00000 n /g)].map(m => Number(m[1]))
        expect(entries.length, d.name + ' pdf entradas').toBe(count - 1)
        entries.forEach((off, i) => expect(txt.slice(off, off + String(i + 1).length + 6), d.name + ' pdf objeto ' + (i + 1)).toBe(`${i + 1} 0 obj`))
        expect(/\/Count (\d+)/.exec(txt)![1]).toBe(String((txt.match(/\/Type \/Page /g) || []).length))
        expect(txt).toContain('Relat\xf3rio - ' + d.name)
        const first = (d.dataset.columns[0].label as string).replace(/[()\\]/g, '')
        expect(txt, d.name + ' pdf cabeçalho da tabela').toContain('(' + first)
      }
      expect(att.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120000)
})
