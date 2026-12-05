/**
 * components/DetailRelationSection.tsx saía como um arquivo só (mais de 3 mil linhas): tipos, regras dos campos (máscara, datas, fórmulas),
 * o acordeão dos subitens e a aba de itens. Aqui ele é dividido em components/detail-relation/ sem mudar nada do comportamento:
 *   types.ts             · os tipos (o arquivo principal os reexporta: quem importava de DetailRelationSection continua funcionando)
 *   field-helpers.ts     · funções puras dos campos (valor, máscara, datas, opções, fórmulas)
 *   SubItemAccordion.tsx · o acordeão de um subitem
 * Cada pedaço leva o cabeçalho de imports do original; os imports que ele não usa saem depois (prune-imports).
 * Se o arquivo não tiver a forma esperada, nada é dividido.
 */
const MAIN = 'components/DetailRelationSection.tsx'
const DIR = 'components/detail-relation/'

export function splitDetailRelationSection(files: Map<string, string>, prefix = ''): void {
  const path = prefix + MAIN
  const src = files.get(path)
  if (!src) return
  const text = src.replace(/\r\n/g, '\n')
  const iTypes = text.indexOf('\nexport interface DetailFieldConfig')
  const iHelpers = text.indexOf('\nfunction parseAnyNumber(')
  const iSub = text.indexOf('\nconst SubItemAccordion = React.forwardRef(')
  const iMain = text.indexOf('\nexport function DetailRelationSection(')
  if (!(iTypes > 0 && iTypes < iHelpers && iHelpers < iSub && iSub < iMain)) return

  const header = text.slice(0, iTypes).trimEnd() + '\n'
  const imports = header.replace(/^'use client'\n+/, '')
  const types = text.slice(iTypes + 1, iHelpers).trimEnd() + '\n'
  const typeNames = [...types.matchAll(/^export (?:interface|type) (\w+)/gm)].map(m => m[1])
  const helpersBody = text.slice(iHelpers + 1, iSub).trimEnd() + '\n'
  const helperNames = [...helpersBody.matchAll(/^(?:function|const) (\w+)/gm)].map(m => m[1])
  const helpers = helpersBody.replace(/^(function|const) /gm, 'export $1 ')
  const sub = text.slice(iSub + 1, iMain).trimEnd() + '\n'
  const main = text.slice(iMain + 1)

  const typeImport = (from: string) => `import type { ${typeNames.join(', ')} } from '${from}'\n`
  const helperImport = (from: string) => `import { ${helperNames.join(', ')} } from '${from}'\n`

  files.set(prefix + DIR + 'types.ts', '// ARQUIVO GERADO pelo MetaBuilder — tipos da aba de itens (DetailRelationSection).\n\n' + types)
  files.set(prefix + DIR + 'field-helpers.ts',
    '// ARQUIVO GERADO pelo MetaBuilder — regras dos campos da aba de itens: valor, máscara, datas, opções e fórmulas (funções puras).\n' +
    imports + typeImport('./types') + '\n' + helpers)
  files.set(prefix + DIR + 'SubItemAccordion.tsx',
    "'use client'\n// ARQUIVO GERADO pelo MetaBuilder — acordeão de um subitem da aba de itens.\n" +
    imports + typeImport('./types') + helperImport('./field-helpers') + '\n' + sub.replace(/^const SubItemAccordion = /m, 'export const SubItemAccordion = '))
  files.set(path,
    header + typeImport('./detail-relation/types') + helperImport('./detail-relation/field-helpers') +
    "import { SubItemAccordion } from './detail-relation/SubItemAccordion'\n" +
    `export type { ${typeNames.join(', ')} } from './detail-relation/types'\n\n` + main)
}
