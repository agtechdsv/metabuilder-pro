/**
 * Oracle não permite DISTINCT (nem GROUP BY, ORDER BY ou comparação) em coluna CLOB/BLOB: `SELECT DISTINCT "PRODUTOS".*` numa tabela
 * com uma coluna CLOB dá ORA-22848. As listas do app usam esse DISTINCT quando há junções (ex.: o filtro de Categoria), então uma
 * tabela com CLOB (típico de texto longo ou URL convertido de TEXT) não abria a lista no Oracle.
 *
 * `oracleDistinctColumns` monta a lista de colunas do DISTINCT trocando, só ali dentro, o CLOB por um texto de até 4000 caracteres
 * (suficiente para URLs e descrições curtas) e os binários por NULL. Sem coluna desse tipo devolve null e o `t.*` continua como era.
 */
export interface DistinctField { db_column_name?: string | null; data_type?: string | null; is_virtual?: boolean | null }

const TEXT_LOB = /^(N?CLOB)$/i
const BINARY_LOB = /^(BLOB|BFILE|LONG|LONG RAW|XMLTYPE)$/i

export function oracleDistinctColumns(tableAlias: string, fields: DistinctField[] | null | undefined): string | null {
  const cols = (fields || []).filter(f => f && f.db_column_name && !f.is_virtual)
  const isLob = (f: DistinctField) => TEXT_LOB.test(String(f.data_type || '').trim()) || BINARY_LOB.test(String(f.data_type || '').trim())
  if (!cols.some(isLob)) return null
  const q = (s: string) => `"${String(s).replace(/"/g, '')}"`
  return cols
    .map(f => {
      const col = q(f.db_column_name!)
      const type = String(f.data_type || '').trim()
      if (TEXT_LOB.test(type)) return `TO_CHAR(SUBSTR(${q(tableAlias)}.${col}, 1, 4000)) AS ${col}`
      if (BINARY_LOB.test(type)) return `NULL AS ${col}`
      return `${q(tableAlias)}.${col}`
    })
    .join(', ')
}
