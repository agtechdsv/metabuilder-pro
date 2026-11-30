import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { oracleDistinctColumns } from '../oracleDistinct'

/** ORA-22848 (roteiro Oracle, 30/11/2026): a lista de Produtos usa SELECT DISTINCT "PRODUTOS".* e a tabela tem URL_IMAGEM CLOB. */
describe('oracleDistinctColumns', () => {
  const produtos = [
    { db_column_name: 'ID', data_type: 'VARCHAR2' },
    { db_column_name: 'NOME', data_type: 'VARCHAR2' },
    { db_column_name: 'DESCRICAO', data_type: 'VARCHAR2' },
    { db_column_name: 'URL_IMAGEM', data_type: 'CLOB' },
    { db_column_name: 'PRECO_UNITARIO', data_type: 'NUMBER' },
  ]

  it('troca o CLOB por texto de até 4000 caracteres e mantém as demais colunas', () => {
    expect(oracleDistinctColumns('PRODUTOS', produtos)).toBe(
      '"PRODUTOS"."ID", "PRODUTOS"."NOME", "PRODUTOS"."DESCRICAO", TO_CHAR(SUBSTR("PRODUTOS"."URL_IMAGEM", 1, 4000)) AS "URL_IMAGEM", "PRODUTOS"."PRECO_UNITARIO"',
    )
  })

  it('tabela sem coluna LOB: devolve null (o t.* continua como era)', () => {
    expect(oracleDistinctColumns('PEDIDOS', [{ db_column_name: 'ID', data_type: 'VARCHAR2' }, { db_column_name: 'STATUS', data_type: 'VARCHAR2' }])).toBeNull()
    expect(oracleDistinctColumns('PEDIDOS', [])).toBeNull()
    expect(oracleDistinctColumns('PEDIDOS', undefined)).toBeNull()
  })

  it('NCLOB também vira texto; BLOB e similares viram NULL (DISTINCT não os aceita)', () => {
    const sql = oracleDistinctColumns('T', [
      { db_column_name: 'A', data_type: 'nclob' },
      { db_column_name: 'B', data_type: 'BLOB' },
      { db_column_name: 'C', data_type: 'NUMBER' },
    ])
    expect(sql).toBe('TO_CHAR(SUBSTR("T"."A", 1, 4000)) AS "A", NULL AS "B", "T"."C"')
  })

  it('ignora campo calculado e limpa aspas do nome (nada de injeção por nome de coluna)', () => {
    const sql = oracleDistinctColumns('T', [
      { db_column_name: 'X"; DROP', data_type: 'CLOB' },
      { db_column_name: 'VIRT', data_type: 'CLOB', is_virtual: true },
    ])
    expect(sql).toBe('TO_CHAR(SUBSTR("T"."X; DROP", 1, 4000)) AS "X; DROP"')
  })
})

describe('a lista do app usa o DISTINCT sem CLOB só no Oracle', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../components/runtime/hooks/useViewDataFetch.ts'), 'utf8')
  it('liga oracleDistinctColumns ao SELECT DISTINCT e mantém o t.* quando não há LOB', () => {
    expect(src).toContain("oracleDistinctColumns(modelName,")
    expect(src).toContain('SELECT DISTINCT ${distinctCols ?? `"${modelName}".*`} FROM "${modelName}"')
    expect(src).toMatch(/dbType === 'oracle'\s*\?\s*oracleDistinctColumns/)
  })
})
