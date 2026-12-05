import { describe, it, expect, vi } from 'vitest'
import { buildProjectSource } from '../projectSource'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/**
 * Robustez do backend Java: coluna obrigatória do banco vira validação (400 com a mensagem, e não erro do banco) e o serviço grava em transação
 * (leituras só de leitura; cadastro, edição e exclusão tudo ou nada). Inclui compilação e execução reais com o Maven offline (pula se não houver).
 */
const f = (id: string, model: string, col: string, type: string, extra: Record<string, unknown> = {}) =>
  ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, ...extra })
function fakeSupabase(data: Record<string, any>) {
  return { from: (table: string) => { const rows = data[table]; const chain: any = {
    select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
    single: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
    maybeSingle: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null }),
    then: (res: any) => res({ data: Array.isArray(rows) ? rows : rows ? [rows] : [], error: null }) }; return chain } } as any
}
const world = (extraModel: Record<string, unknown> = {}) => fakeSupabase({
  projects: { id: 'p1', slug: 'vendas', name: 'Vendas', db_type: 'postgres' },
  models: [{ id: 'mc', db_table_name: 'clientes', display_name: 'Clientes', db_schema_name: 'public', ...extraModel, fields: [
    f('a', 'mc', 'id', 'integer', { is_primary_key: true, is_nullable: false }),
    f('b', 'mc', 'nome', 'varchar', { is_nullable: false }),
    f('c', 'mc', 'obs', 'varchar', { is_nullable: true }),
    f('d', 'mc', 'situacao', 'varchar', { is_nullable: false, default_value: "'Ativo'" }),
    f('e', 'mc', 'criado_em', 'timestamp', { is_nullable: false }),
  ] }],
  ui_views: [], relations: [], project_enumerations: [], project_auth_config: { auth_type: 'none', ui_config: {} },
})
const gen = async (opts: Record<string, unknown> = {}, extraModel: Record<string, unknown> = {}) =>
  (await buildProjectSource(world(extraModel), { projectId: 'p1', backendStack: 'java-spring', javaGroupId: 'com.vendas', dbStack: 'postgres', dbConnectionString: 'postgresql://u:p@h:5432/d', jwtEnabled: false, ...opts } as any)).files
const P = 'backend/src/main/java/com/vendas/'

describe('backend Java: validação do cadastro', () => {
  it('coluna NOT NULL sem padrão (fora chave e auditoria) ganha @NotNull; as demais não', async () => {
    const e = (await gen()).get(P + 'entities/Clientes.java')!
    expect(e).toMatch(/@jakarta\.validation\.constraints\.NotNull\(message = "nome é obrigatório"\)\s+@Column\(name = "nome"\)/)
    expect(e).not.toMatch(/NotNull\(message = "obs/)
    expect(e).not.toMatch(/NotNull\(message = "situacao/) // tem padrão no banco
    expect(e).not.toMatch(/NotNull\(message = "criado_em/) // auditoria é preenchida pelo app
    expect(e).not.toMatch(/NotNull\(message = "id/)
  })

  it('o 400 vem com a lista do que falta', async () => {
    const h = (await gen()).get(P + 'config/ValidationExceptionHandler.java')!
    expect(h).toContain('@ExceptionHandler(MethodArgumentNotValidException.class)')
    expect(h).toContain('problem(HttpStatus.BAD_REQUEST, "Dados inválidos"')
    // erro do banco e qualquer outro erro: mensagem genérica (o detalhe fica no log); o 403 do acesso vale antes
    expect(h).toContain('@ExceptionHandler(DataIntegrityViolationException.class)')
    expect(h).toContain('@Order(Ordered.LOWEST_PRECEDENCE)')
    expect(h).toContain('"fields"')
  })
})

describe('backend Java: transações no serviço', () => {
  it('leitura só de leitura na classe e gravação em transação (cadastro e exclusão)', async () => {
    const s = (await gen()).get(P + 'services/ClientesService.java')!
    expect(s).toContain('import org.springframework.transaction.annotation.Transactional;')
    expect((s.match(/import org\.springframework\.transaction\.annotation\.Transactional;/g) || []).length).toBe(1)
    expect(s).toMatch(/@Transactional\(readOnly = true\)\s+public class ClientesService/)
    expect(s).toMatch(/@Transactional\s+public Clientes save\(/)
    expect(s).toMatch(/@Transactional\s+public void delete\(/)
  })

  it('com regras de acesso (serviço com guarda) também grava em transação, inclusive a edição', async () => {
    const s = (await gen({ jwtEnabled: true }, { can_delete: false, row_policy: { rules: [{ id: 'r1', column: 'nome', op: 'eq', source: 'user.email' }] } })).get(P + 'services/ClientesService.java')!
    expect(s).toMatch(/@Transactional\(readOnly = true\)\s+public class ClientesService/)
    expect(s).toMatch(/@Transactional\s+public Clientes save\(/)
    expect(s).toMatch(/@Transactional\s+public Clientes update\(/)
    expect(s).toMatch(/@Transactional\s+public void delete\(/)
  })
})

// ── compila e executa de verdade (Maven offline, JDK 21 da máquina); pula onde não houver ──
const exe = process.platform === 'win32' ? '.exe' : ''
const jdk = [process.env.JAVA_HOME, join(homedir(), '.metabuilder', 'jdk21')].filter(Boolean).find(p => existsSync(join(p as string, 'bin', 'javac' + exe))) as string | undefined
function findMvn(): string | null {
  const root = join(homedir(), '.m2', 'wrapper', 'dists', 'apache-maven-3.9.16')
  if (!existsSync(root)) return null
  for (const d of readdirSync(root)) {
    const bin = join(root, d, 'bin', process.platform === 'win32' ? 'mvn.cmd' : 'mvn')
    if (existsSync(bin)) return bin
  }
  return null
}
const mvn = findMvn()

describe.skipIf(!jdk || !mvn)('backend Java: validação e transações no Maven offline (JDK real)', () => {
  it('compila e o @NotNull recusa o cadastro sem a coluna obrigatória', async () => {
    const files = await gen({ generateServiceTests: false, generateControllerTests: false })
    const dir = mkdtempSync(join(tmpdir(), 'mb-java-rob-'))
    try {
      for (const [p, c] of files) {
        if (!p.startsWith('backend/')) continue
        const target = join(dir, p.slice('backend/'.length))
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, c, 'utf8')
      }
      const t = join(dir, 'src/test/java/com/vendas/EntityValidationTest.java')
      mkdirSync(dirname(t), { recursive: true })
      writeFileSync(t, `package com.vendas;

import com.vendas.entities.Clientes;
import jakarta.validation.Validation;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EntityValidationTest {
    @Test
    void semNomeRecusa() {
        var v = Validation.buildDefaultValidatorFactory().getValidator();
        Clientes c = new Clientes();
        var erros = v.validate(c);
        assertTrue(erros.stream().anyMatch(e -> "nome é obrigatório".equals(e.getMessage())));
        assertEquals(1, erros.size());
        c.setNome("Ana");
        assertTrue(v.validate(c).isEmpty());
    }
}
`, 'utf8')
      const run = spawnSync(mvn!, ['-o', '-q', 'test'], { cwd: dir, encoding: 'utf8', env: { ...process.env, JAVA_HOME: jdk }, shell: process.platform === 'win32' })
      const out = (run.stdout || '') + (run.stderr || '')
      expect(out.split(/\r?\n/).filter(l => /ERROR|FAIL/.test(l)).join('\n'), 'saída do Maven').toBe('')
      expect(run.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 600000)
})
