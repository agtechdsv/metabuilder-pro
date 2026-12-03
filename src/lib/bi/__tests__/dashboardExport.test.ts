import { describe, it, expect } from 'vitest'
import { buildDashboardFile, buildExportSheets, exportFileName, luminanceOf, sheetName, sheetsToCsv, sheetsToJson } from '../dashboardExport'

const L = { summary: 'Resumo', indicator: 'Indicador', value: 'Valor', name: 'Nome', untitled: 'Sem título' }

describe('exportação do painel de BI', () => {
  it('indicadores de um valor só vão para a aba Resumo (primeira), os agrupados ganham aba própria', () => {
    const sheets = buildExportSheets(
      [{ id: 'a', title: 'Total de vendas' }, { id: 'b', title: 'Vendas por mês' }, { id: 'c', title: 'Clientes' }],
      { a: 1500.5, b: [{ name: '2026-01', value: 10 }, { name: '2026-02', value: 20 }], c: 42 },
      {},
      L,
    )
    expect(sheets.map(s => s.name)).toEqual(['Resumo', 'Vendas por mês'])
    expect(sheets[0].rows).toEqual([['Indicador', 'Valor'], ['Total de vendas', 1500.5], ['Clientes', 42]])
    expect(sheets[1].rows).toEqual([['Nome', 'Valor'], ['2026-01', 10], ['2026-02', 20]])
  })

  it('segunda dimensão vira uma coluna por série; indicador sem dado fica de fora', () => {
    const sheets = buildExportSheets(
      [{ id: 'a', title: 'Por região' }, { id: 'b', title: 'Vazio' }, { id: 'c', title: 'Carregando' }],
      { a: [{ name: 'x', value: 1 }], b: [] },
      { a: { rows: [{ name: 'Sul', A: 1, B: 2 }, { name: 'Norte', A: 3 }], keys: ['A', 'B'] } },
      L,
    )
    expect(sheets).toHaveLength(1)
    expect(sheets[0].rows).toEqual([['Nome', 'A', 'B'], ['Sul', 1, 2], ['Norte', 3, '']])
  })

  it('lista de registros com outras colunas usa a união das colunas', () => {
    const sheets = buildExportSheets([{ id: 't', title: 'Tabela' }], { t: [{ id: 1, nome: 'A' }, { id: 2, cidade: 'BH' }] }, {}, L)
    expect(sheets[0].rows).toEqual([['id', 'nome', 'cidade'], [1, 'A', ''], [2, '', 'BH']])
  })

  it('nome de aba: limpa símbolos proibidos, corta em 31 e não repete', () => {
    const used = new Set<string>()
    expect(sheetName('Vendas/Mês: [2026]?', used)).toBe('Vendas Mês 2026')
    expect(sheetName('vendas mês 2026', used)).toBe('vendas mês 2026 (2)')
    expect(sheetName('', used)).toBe('Planilha')
    const long = sheetName('x'.repeat(50), used)
    expect(long).toHaveLength(31)
    expect(sheetName('x'.repeat(50), used)).toHaveLength(31)
    expect(sheetName('x'.repeat(50), used)).not.toBe(long)
  })

  it('indicador sem título usa o texto padrão', () => {
    const sheets = buildExportSheets([{ id: 'a' }], { a: 5 }, {}, L)
    expect(sheets[0].rows[1]).toEqual(['Sem título', 5])
  })

  it('cada aba de indicador carrega o id do gráfico (para a imagem no PDF); o Resumo não', () => {
    const sheets = buildExportSheets([{ id: 'a', title: 'Total' }, { id: 'b', title: 'Por mês' }], { a: 1, b: [{ name: 'x', value: 2 }] }, {}, L)
    expect(sheets[0].widgetId).toBeUndefined()
    expect(sheets[1].widgetId).toBe('b')
  })

  it('CSV: ponto e vírgula, BOM, aspas quando precisa e um quadro depois do outro', () => {
    const csv = sheetsToCsv([
      { name: 'Resumo', rows: [['Indicador', 'Valor'], ['Total; geral', 1500.5]] },
      { name: 'Por mês', rows: [['Nome', 'Valor'], ['diz "oi"', 2]] },
    ])
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    expect(csv.slice(1).split('\r\n')).toEqual(['Resumo', 'Indicador;Valor', '"Total; geral";1500.5', '', 'Por mês', 'Nome;Valor', '"diz ""oi""";2', ''])
  })

  it('JSON: indicadores com colunas e linhas por nome de coluna', () => {
    const json = JSON.parse(sheetsToJson('Painel', '2026-12-03T10:00:00.000Z', [{ name: 'Por mês', rows: [['Nome', 'Valor'], ['jan', 10], ['fev', 20]] }]))
    expect(json).toEqual({ title: 'Painel', generatedAt: '2026-12-03T10:00:00.000Z', indicators: [{ name: 'Por mês', columns: ['Nome', 'Valor'], rows: [{ Nome: 'jan', Valor: 10 }, { Nome: 'fev', Valor: 20 }] }] })
  })

  it('buildDashboardFile gera CSV e JSON com o tipo e o nome certos', async () => {
    const sheets = [{ name: 'Por mês', rows: [['Nome', 'Valor'], ['jan', 10]] as (string | number)[][] }]
    const csv = await buildDashboardFile('csv', { title: 'Painel', subtitle: '', generatedAt: 'x', sheets })
    expect(csv.fileName).toMatch(/^Painel-\d{8}\.csv$/)
    expect(csv.mime).toContain('text/csv')
    expect((await csv.blob.text()).includes('Nome;Valor')).toBe(true)
    const json = await buildDashboardFile('json', { title: 'Painel', subtitle: '', generatedAt: 'x', sheets })
    expect(json.fileName).toMatch(/\.json$/)
    expect(JSON.parse(await json.blob.text()).indicators).toHaveLength(1)
  })

  it('luminância: texto claro (tema escuro) é detectado para escurecer no PDF', () => {
    expect(luminanceOf('rgb(255, 255, 255)')).toBeGreaterThan(0.9)
    expect(luminanceOf('rgba(229, 231, 235, 1)')).toBeGreaterThan(0.75)
    expect(luminanceOf('rgb(55, 65, 81)')).toBeLessThan(0.4)
    expect(luminanceOf('none')).toBe(0)
  })

  it('nome do arquivo: sem acento nem símbolo, com a data', () => {
    expect(exportFileName('Painel de Vendas — Ação!', 'xlsx', new Date(2026, 11, 3))).toBe('Painel-de-Vendas-Acao-20261203.xlsx')
    expect(exportFileName('', 'pdf', new Date(2026, 0, 9))).toBe('painel-20260109.pdf')
  })
})
