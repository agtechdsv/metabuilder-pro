import { describe, it, expect, vi } from 'vitest'
import { parseMetaBuilderJSON } from '../parser'
import { generateNodeProject } from '../emitter/node-project'
import { generateJavaSpringProject } from '../emitter/java-spring-project'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

/** Fase 3 da auditoria de 04/12 (estrutura do código exportado). */

const f = (id: string, model: string, col: string, type: string, pk = false) =>
  ({ id, model_id: model, db_column_name: col, display_name: col, data_type: type, is_primary_key: pk })

// ids de modelo como os do Studio (UUID): antes viravam nomes de arquivo de ações
const U = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`
const raw = () => ({
  project: { id: 'p1', name: 'Vendas', slug: 'vendas' },
  auth_config: { auth_type: 'database', table_name: 'usuarios', email_column: 'email', password_column: 'hash_senha' },
  models: [
    { id: U(1), db_table_name: 'itens_pedido', display_name: 'ItensPedido', db_schema_name: 'public' },
    { id: U(2), db_table_name: 'pedidos', display_name: 'Pedidos', db_schema_name: 'public' },
    { id: U(3), db_table_name: 'usuarios', display_name: 'Usuarios', db_schema_name: 'public' },
  ],
  fields: [
    f('a1', U(1), 'id', 'integer', true), f('a2', U(1), 'pedido_id', 'integer'), f('a3', U(1), 'qtd', 'integer'),
    f('b1', U(2), 'id', 'integer', true), f('b2', U(2), 'total', 'numeric'), f('b3', U(2), 'data_pedido', 'date'),
    f('c1', U(3), 'id', 'integer', true), f('c2', U(3), 'email', 'varchar'), f('c3', U(3), 'hash_senha', 'varchar'),
  ],
  relations: [{ id: 'r1', from_model_id: U(1), to_model_id: U(2), from_field_id: 'a2', to_field_id: 'b1' }],
  views: [
    { id: 'v1', slug: 'pedidos', name: 'Pedidos', logic_type: 'pesquisa_cadastro', model_id: U(2), layout_config: {} },
    { id: 'v2', slug: 'itens', name: 'Itens', logic_type: 'pesquisa_cadastro', model_id: U(1), layout_config: {} },
  ],
})

const actionFiles = (files: Map<string, string>, prefix = '') =>
  [...files.keys()].filter(p => p.startsWith(prefix + 'app/actions/')).map(p => p.slice((prefix + 'app/actions/').length))

describe('um arquivo de ações por tabela', () => {
  for (const [label, files, prefix] of [
    ['Node', () => generateNodeProject(parseMetaBuilderJSON(raw(), 'postgres')), ''],
    ['frontend Java', () => generateJavaSpringProject(parseMetaBuilderJSON(raw(), 'postgres', { backendStack: 'java-spring', javaGroupId: 'com.vendas', jwtEnabled: true } as any)), 'frontend/'],
  ] as const) {
    it(label + ': sem nome de UUID, sem cópias idênticas e sem funções de compatibilidade sem uso', () => {
      const all = (files as () => Map<string, string>)()
      const names = actionFiles(all, prefix)
      expect(names.filter(n => /[0-9a-f]{8}-[0-9a-f]{4}-/.test(n))).toEqual([])
      expect(names).toContain('itens_pedido.ts')
      expect(names).not.toContain('itenspedido.ts')
      const contents = names.map(n => all.get(prefix + 'app/actions/' + n)!)
      expect(new Set(contents).size).toBe(contents.length)
      // ninguém importa getITENS_PEDIDOList: a função de compatibilidade some
      expect(all.get(prefix + 'app/actions/itens_pedido.ts')).not.toMatch(/export async function getITENS_PEDIDOList/)
      // todo import de ação aponta para um arquivo que existe
      for (const [p, s] of all) {
        if (!p.startsWith(prefix)) continue
        for (const m of s.matchAll(/from\s+['"]@\/app\/actions\/([^'"]+)['"]/g)) expect(all.has(prefix + 'app/actions/' + m[1] + '.ts'), p + ' -> ' + m[1]).toBe(true)
      }
    })
  }
})

describe('funções das telas num módulo só', () => {
  it('máscara, datas e fórmulas ficam em lib/form-helpers.ts', () => {
    const files = generateNodeProject(parseMetaBuilderJSON(raw(), 'postgres'))
    const helpers = files.get('lib/form-helpers.ts')
    expect(helpers).toBeTruthy()
    const defs = (name: string) => [...files].filter(([p, s]) => p !== 'lib/form-helpers.ts' && new RegExp('(^|\\n)function ' + name + '\\(').test(s)).length
    const imports = [...files.values()].filter(s => s.includes("from '@/lib/form-helpers'")).length
    expect(imports).toBeGreaterThan(1)
    for (const name of ['formatDateForInput', 'formatDatetimeForInput', 'evaluateFormula', 'parseAnyNumber']) {
      expect(helpers, name).toContain('export function ' + name + '(')
      expect(defs(name), name).toBeLessThanOrEqual(2)
    }
  })
})

describe('sem marca nem jargão da plataforma', () => {
  it('nada de "Web Produção", "Direct Access", "MetaBuilder PRO" na tela ou "o que a IA inventou"', () => {
    const files = generateNodeProject(parseMetaBuilderJSON(raw(), 'postgres'))
    for (const [p, s] of files) {
      expect(s, p).not.toMatch(/Web Produção|Direct Access|IA inventou|Enterprise Solutions/)
      if (p.endsWith('.tsx')) expect(s, p).not.toContain('>MetaBuilder PRO<')
    }
    expect(files.get('package.json')).not.toContain('@supabase/')
  })
})

describe('README do app Node', () => {
  it('existe e só cita arquivos, pastas e scripts que existem no app gerado', () => {
    for (const db of ['postgres', 'oracle'] as const) {
      const files = generateNodeProject(parseMetaBuilderJSON(raw(), db))
      const readme = files.get('README.md')!
      expect(readme, db).toContain('# Vendas')
      const pkg = JSON.parse(files.get('package.json')!)
      for (const m of readme.matchAll(/npm run ([\w:-]+)/g)) expect(pkg.scripts?.[m[1]], db + ' npm run ' + m[1]).toBeTruthy()
      for (const m of readme.matchAll(/`([^`\s]+)`/g)) {
        const t = m[1]
        // o package-lock.json nasce do primeiro npm install (o README explica); o resto precisa existir
        if (t === 'package-lock.json') continue
        if (!/\/|\.(ts|js|md|json)$/.test(t) || t.startsWith('/') || t.includes(' ')) continue
        const exists = files.has(t) || [...files.keys()].some(k => k.startsWith(t.replace(/\/$/, '') + '/'))
        expect(exists, db + ' cita ' + t).toBe(true)
      }
      for (const m of readme.matchAll(/^\| `([A-Z][A-Z0-9_]*)` \|/gm)) {
        expect((files.get('.env.example') || '') + (files.get('.env.local') || ''), db + ' variável ' + m[1]).toContain(m[1] + '=')
      }
    }
  })
})
