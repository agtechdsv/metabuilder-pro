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
      const core = Object.fromEntries(Object.entries(BPM_JAVA_FILES).filter(([n]) => ['BpmPorts.java', 'BpmEngine.java', 'BpmApprovalHold.java', 'BpmApprovalRetain.java', 'BpmAttachments.java'].includes(n))) // a ligação ao Spring é compilada pelo teste do backend gerado (javaBpmExport.test.ts)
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
      const norm = (t: string) => t.replace(/<(DTSERVER|DTSTART|DTEND|DTASOF)>\d{14}/g, '<$1>X').replace(/<FITID>\d{14}\d+/g, '<FITID>X')
      const got = new Map<string, string>()
      for (const l of (att.stdout || '').split(/\r?\n/)) if (l.startsWith('ARQ ')) { const [, name, fmt, b64] = l.split(' '); got.set(name + ' ' + fmt, Buffer.from(b64, 'base64').toString('utf8')) }
      const sets = JSON.parse(readFileSync(attFile, 'utf8')).datasets
      for (const d of sets) {
        for (const fmt of ['csv', 'json', 'ofx']) {
          const js = Buffer.from(jsAttach({ format: fmt, filename: 'x.' + fmt, dataset: reviveDates(d.dataset) }).content, 'base64').toString('utf8')
          expect(norm(got.get(d.name + ' ' + fmt) || '<<ausente>>'), d.name + ' ' + fmt).toBe(norm(js))
        }
      }
      expect(att.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120000)
})
