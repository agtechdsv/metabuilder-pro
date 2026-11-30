'use strict';

/**
 * Classifica os erros mais comuns do banco (PostgreSQL e Oracle) em um CÓDIGO estável + parâmetros, e também os escreve em português.
 *  - classifyDbError(err) -> { code, field?, max? } ou null: o app traduz pelo código (i18n pt/en/es, chaves runtime.db_error.*);
 *  - friendlyDbError(err, ctx) -> texto em português (reserva para telas/versões que não conhecem o código), ou null.
 * Erro desconhecido: null (mantém o texto original do banco). Nada aqui toca o banco.
 */

const lastPart = (s) => {
  const parts = String(s).split('.').map((p) => p.replace(/^["“”]|["“”]$/g, ''));
  return parts[parts.length - 1] || '';
};

/** Coluna citada no erro: Oracle `"CRM"."TABELA"."COLUNA"`, PostgreSQL `column "coluna"` / `Key (coluna)=`. */
function columnOf(msg) {
  let m = msg.match(/("[^"]+"\."[^"]+"\."[^"]+")/);
  if (m) return lastPart(m[1]);
  m = msg.match(/(?:column|coluna)\s+["“”]([^"“”]+)["“”]/i);
  if (m) return m[1];
  m = msg.match(/(?:Key|Chave)\s*\(([^)]+)\)/i);
  if (m) return m[1].split(',')[0].trim();
  return '';
}

/** Códigos: not_null, too_long, overflow, duplicate, fk_missing, fk_children, check, bad_format, bad_date, locked. */
function classifyDbError(err) {
  const msg = String((err && err.message) || err || '');
  const pg = err && err.code ? String(err.code) : '';
  const ora = (msg.match(/ORA-(\d{5})/) || [])[1] || '';
  const field = columnOf(msg).toLowerCase();
  const withField = (code, extra) => ({ code, ...(field ? { field } : {}), ...(extra || {}) });

  if (ora === '01400' || ora === '01407' || pg === '23502' || /null value in column|violates not-null/i.test(msg)) return withField('not_null');
  if (ora === '12899' || pg === '22001' || /value too long/i.test(msg)) {
    const max = (msg.match(/m[aá]ximo:\s*(\d+)/i) || msg.match(/character varying\((\d+)\)/i) || [])[1];
    return withField('too_long', max ? { max: Number(max) } : undefined);
  }
  if (ora === '01438' || pg === '22003' || /numeric field overflow|out of range/i.test(msg)) return withField('overflow');
  if (ora === '00001' || pg === '23505' || /duplicate key|unique constraint/i.test(msg)) return withField('duplicate');
  if (ora === '02291' || (pg === '23503' && /insert or update|is not present/i.test(msg))) return { code: 'fk_missing' };
  if (ora === '02292' || pg === '23503') return { code: 'fk_children' };
  if (ora === '02290' || pg === '23514' || /check constraint/i.test(msg)) return { code: 'check' };
  if (ora === '01722' || ora === '01858' || pg === '22P02' || /invalid input syntax/i.test(msg)) return withField('bad_format');
  if (['01830', '01839', '01843', '01847', '01861', '01840'].includes(ora) || pg === '22007' || pg === '22008') return { code: 'bad_date' };
  if (ora === '00054' || ora === '00060' || pg === '40P01' || pg === '55P03' || /deadlock|could not obtain lock/i.test(msg)) return { code: 'locked' };
  return null;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Texto em português para um erro já classificado. `ctx.table` só enfeita a frase. */
function friendlyDbError(err, ctx = {}) {
  const c = classifyDbError(err);
  if (!c) return null;
  const table = ctx.table ? ctx.table.toLowerCase() : '';
  const where = c.field ? `o campo ${c.field}${table ? ` (${table})` : ''}` : table ? `um campo de ${table}` : 'um campo';
  switch (c.code) {
    case 'not_null': return `${cap(where)} é obrigatório. Preencha e tente de novo.`;
    case 'too_long': return `${cap(where)} tem mais caracteres do que o permitido${c.max ? ` (máximo ${c.max})` : ''}.`;
    case 'overflow': return `${cap(where)} recebeu um número maior do que o permitido.`;
    case 'duplicate': return `Já existe um registro com esse valor${c.field ? ` (${c.field})` : ''}${table ? ` em ${table}` : ''}. Use outro valor.`;
    case 'fk_missing': return `O registro relacionado não existe${table ? ` (${table})` : ''}. Escolha um valor válido na lista.`;
    case 'fk_children': return 'Não é possível excluir: existem registros que dependem deste.';
    case 'check': return `O valor informado não é permitido por uma regra${table ? ` de ${table}` : ' da tabela'}.`;
    case 'bad_format': return `${cap(where)} recebeu um valor com formato inválido.`;
    case 'bad_date': return 'Há uma data ou hora inválida. Confira os campos de data.';
    case 'locked': return 'O registro está em uso por outra operação. Aguarde um instante e tente de novo.';
    default: return null;
  }
}

module.exports = { friendlyDbError, classifyDbError };
