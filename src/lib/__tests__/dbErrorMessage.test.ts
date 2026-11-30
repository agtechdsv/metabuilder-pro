import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { friendlyDbError } = require('../../../cli/dbErrorMessage.js')
const { executeDocument } = require('../../../cli/documentSave.js')

const e = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {})

describe('friendlyDbError', () => {
  it('Oracle: campo obrigatório (ORA-01407 e ORA-01400)', () => {
    const m = friendlyDbError(e('ORA-01407: não é possível atualizar ("CRM"."ITENS_PEDIDO"."PRECO_UNITARIO") para NULL'), { table: 'ITENS_PEDIDO' })
    expect(m).toBe('O campo preco_unitario (itens_pedido) é obrigatório. Preencha e tente de novo.')
    expect(friendlyDbError(e('ORA-01400: não é possível inserir NULL em ("CRM"."PEDIDOS"."CLIENTE_ID")'))).toContain('cliente_id')
  })
  it('PostgreSQL: campo obrigatório (23502)', () => {
    expect(friendlyDbError(e('null value in column "nome" of relation "clientes" violates not-null constraint', '23502'))).toContain('campo nome')
  })
  it('tamanho, duplicado, referência, dependentes, regra, formato, data e bloqueio', () => {
    expect(friendlyDbError(e('ORA-12899: valor muito grande para a coluna "CRM"."CLIENTES"."UF" (real: 10, máximo: 2)'))).toContain('máximo 2')
    expect(friendlyDbError(e('duplicate key value violates unique constraint "u"\nKey (cnpj)=(1) already exists.', '23505'))).toContain('Já existe um registro')
    expect(friendlyDbError(e('ORA-00001: restrição exclusiva (CRM.UK_X) violada'))).toContain('Já existe um registro')
    expect(friendlyDbError(e('ORA-02291: restrição de integridade (CRM.FK_X) violada - chave-mãe não localizada'))).toContain('não existe')
    expect(friendlyDbError(e('ORA-02292: restrição de integridade violada - registro filho localizado'))).toContain('Não é possível excluir')
    expect(friendlyDbError(e('violates foreign key constraint "fk" on table "t"', '23503'))).toContain('Não é possível excluir')
    expect(friendlyDbError(e('ORA-02290: restrição de verificação (CRM.CK_X) violada'))).toContain('regra')
    expect(friendlyDbError(e('ORA-01722: número inválido'))).toContain('formato inválido')
    expect(friendlyDbError(e('ORA-01861: o literal não corresponde à string de formato'))).toContain('data')
    expect(friendlyDbError(e('ORA-00060: deadlock detectado'))).toContain('em uso')
  })
  it('erro desconhecido: devolve null (mantém o texto original)', () => {
    expect(friendlyDbError(e('ORA-99999: algo raro'))).toBeNull()
    expect(friendlyDbError(null)).toBeNull()
  })
})

describe('classifyDbError + documentErrorMessage (i18n pt/en/es)', () => {
  const { classifyDbError } = require('../../../cli/dbErrorMessage.js')
  const fs = require('node:fs')
  const path = require('node:path')
  const tr = (lang: string) => {
    const json = JSON.parse(fs.readFileSync(path.join(process.cwd(), `src/i18n/translations/${lang}.json`), 'utf8'))
    return (key: string, fallback?: string) => key.split('.').reduce((o: any, k) => o?.[k], json) ?? fallback ?? key
  }

  it('classifica nos dois bancos com campo e máximo', () => {
    expect(classifyDbError(e('ORA-01407: não é possível atualizar ("CRM"."ITENS_PEDIDO"."PRECO_UNITARIO") para NULL'))).toEqual({ code: 'not_null', field: 'preco_unitario' })
    expect(classifyDbError(e('ORA-12899: valor muito grande para a coluna "CRM"."CLIENTES"."UF" (real: 10, máximo: 2)'))).toEqual({ code: 'too_long', field: 'uf', max: 2 })
    expect(classifyDbError(e('null value in column "nome" violates not-null constraint', '23502'))).toEqual({ code: 'not_null', field: 'nome' })
    expect(classifyDbError(e('ORA-02292: x'))).toEqual({ code: 'fk_children' })
    expect(classifyDbError(e('ORA-99999: raro'))).toBeNull()
  })

  it('mensagem no idioma do usuário, com o campo, e sem campo usa a variante _nofield', async () => {
    const { documentErrorMessage } = await import('@/lib/documentSaveClient')
    const res = { error: 'texto pt do agente', errorCode: 'not_null', errorParams: { field: 'preco_unitario' } }
    expect(documentErrorMessage(res, tr('pt'))).toBe('O campo preco_unitario é obrigatório. Preencha e tente de novo. Nada foi salvo.')
    expect(documentErrorMessage(res, tr('en'))).toBe('The field preco_unitario is required. Fill it in and try again. Nothing was saved.')
    expect(documentErrorMessage(res, tr('es'))).toContain('es obligatorio')
    expect(documentErrorMessage({ ...res, errorParams: {} }, tr('en'))).toContain('A required field is empty')
    expect(documentErrorMessage({ error: 'x', errorCode: 'too_long', errorParams: { field: 'uf', max: 2 } }, tr('en'))).toContain('(maximum 2)')
  })

  it('sem código ou código desconhecido: mantém o texto do Agente', async () => {
    const { documentErrorMessage } = await import('@/lib/documentSaveClient')
    expect(documentErrorMessage({ error: 'Registro não encontrado.' }, tr('en'))).toBe('Registro não encontrado.')
    expect(documentErrorMessage({ error: 'abc', errorCode: 'novo_codigo' }, tr('en'))).toBe('abc')
  })

  it('todo código tem a chave nos três idiomas (incluindo _nofield)', async () => {
    const { DB_ERROR_CODES } = await import('@/lib/documentSaveClient')
    const withField = ['not_null', 'too_long', 'overflow', 'duplicate', 'bad_format']
    for (const lang of ['pt', 'en', 'es']) {
      const t = tr(lang)
      for (const c of DB_ERROR_CODES) {
        expect(t(`runtime.db_error.${c}`, '')).not.toBe('')
        if (withField.includes(c)) expect(t(`runtime.db_error.${c}_nofield`, '')).not.toBe('')
      }
      for (const k of ['max_suffix', 'nothing_saved', 'generic']) expect(t(`runtime.db_error.${k}`, '')).not.toBe('')
    }
  })

  it('o erro do documento carrega código e parâmetros', async () => {
    const t: any = {
      begin: async () => {}, commit: async () => {}, rollback: async () => {}, savepoint: async () => {}, rollbackTo: async () => {},
      readRows: async () => [], execute: async () => { throw e('ORA-01407: não é possível atualizar ("CRM"."ITENS_PEDIDO"."PRECO_UNITARIO") para NULL') },
    }
    const ops = [{ ref: 'd0', action: 'update', table: 'itens_pedido', data: { preco_unitario: null }, idColumn: 'id', idValue: '1' }]
    await expect(executeDocument({ ops, tx: t, dbType: 'oracle' })).rejects.toMatchObject({ errorCode: 'not_null', errorParams: { field: 'preco_unitario' } })
  })
})

describe('executeDocument traduz o erro do banco e guarda o original', () => {
  const tx = (fail: Error) => ({
    begin: async () => {}, commit: async () => {}, rollback: async () => {}, savepoint: async () => {}, rollbackTo: async () => {},
    readRows: async () => [], execute: async () => { throw fail },
  })
  it('mensagem amigável + raw, e o rollback acontece', async () => {
    const t: any = tx(e('ORA-01407: não é possível atualizar ("CRM"."ITENS_PEDIDO"."PRECO_UNITARIO") para NULL'))
    let rolled = false
    t.rollback = async () => { rolled = true }
    const ops = [{ ref: 'd0', action: 'update', table: 'itens_pedido', data: { preco_unitario: null }, idColumn: 'id', idValue: '1' }]
    await expect(executeDocument({ ops, tx: t, dbType: 'oracle' })).rejects.toMatchObject({
      message: expect.stringContaining('é obrigatório'),
      raw: expect.stringContaining('ORA-01407'),
    })
    expect(rolled).toBe(true)
  })
})
