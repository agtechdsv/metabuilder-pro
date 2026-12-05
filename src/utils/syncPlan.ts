/**
 * Regras da sincronização da IDE Local (sem acesso a disco nem a Git: só decisões, para dar para testar).
 *
 * Arquivos que deixaram de ser gerados: a IDE apaga do ramo `upstream` (o ramo que só recebe o código gerado) APENAS o que o próprio
 * gerador tinha gerado antes, registrado na lista GENERATED_MANIFEST. A mesclagem com o ramo do dev decide o resto, como o Git faz:
 *  - o dev não mexeu no arquivo → ele sai também do ramo do dev;
 *  - o dev editou o arquivo → conflito na revisão (ele escolhe; nada some em silêncio);
 *  - arquivo criado pelo dev → nunca esteve na lista → nunca é tocado.
 */

/** Lista dos arquivos que o gerador entregou na última sincronização (versionada no ramo upstream). */
export const GENERATED_MANIFEST = '.metabuilder-generated.json'

/** Arquivos de trabalho da IDE: nunca saem pela regra de "deixou de ser gerado". */
const NEVER_REMOVE = new Set(['.gitignore', '.metabuilder', GENERATED_MANIFEST])

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.?\/+/, '')

/** O que sai do ramo upstream: estava na geração anterior e não está nesta. */
export function filesToRemove(previousGenerated: Iterable<string>, current: Iterable<string>): string[] {
  const now = new Set([...current].map(norm))
  const out = new Set<string>()
  for (const raw of previousGenerated) {
    const p = norm(raw)
    if (!p || NEVER_REMOVE.has(p) || now.has(p)) continue
    // segurança: só caminhos relativos simples (nada de "..", nada fora da pasta do projeto)
    if (p.split('/').some(seg => seg === '..' || seg === '') || /^[A-Za-z]:/.test(p)) continue
    out.add(p)
  }
  return [...out].sort()
}

/** Conteúdo da lista de arquivos gerados (ordenada: a diferença entre duas sincronizações fica legível). */
export function manifestContent(generated: Iterable<string>): string {
  const files = [...new Set([...generated].map(norm))].filter(p => p && !NEVER_REMOVE.has(p)).sort()
  return JSON.stringify({ about: 'Arquivos entregues pelo gerador do MetaBuilder na última sincronização. A IDE usa esta lista para tirar o que deixou de ser gerado.', files }, null, 2) + '\n'
}

export function parseManifest(text: string | null | undefined): string[] | null {
  if (!text) return null
  try {
    const j = JSON.parse(text)
    return Array.isArray(j?.files) ? j.files.filter((x: unknown): x is string => typeof x === 'string') : null
  } catch {
    return null
  }
}

/**
 * Primeira sincronização com a lista (projetos sincronizados antes dela): o que veio do gerador é o que está no ramo upstream e não estava
 * no ponto em que ele foi criado (o commit do qual o ramo saiu: só .gitignore e .metabuilder, ou o que o dev já tinha).
 */
export function bootstrapGenerated(upstreamFiles: Iterable<string>, forkPointFiles: Iterable<string>): string[] {
  const base = new Set([...forkPointFiles].map(norm))
  return [...upstreamFiles].map(norm).filter(p => p && !base.has(p) && !NEVER_REMOVE.has(p)).sort()
}

/** Arquivos que precisam do bit de execução no Git (o Windows não tem esse bit no disco). */
export function executablePaths(paths: Iterable<string>): string[] {
  return [...paths].map(norm).filter(p => /(^|\/)mvnw$/.test(p) || /\.sh$/.test(p)).sort()
}

/** Autor dos commits do código gerado (nunca a identidade de uma pessoa: quem gerou foi a plataforma). */
export const GENERATOR_AUTHOR = { name: 'MetaBuilder', email: 'gerador@metabuilder.app' }

const stamp = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'

/** Commit do código gerado no ramo upstream. */
export function generatedCommitMessage(project: string, stats: { written: number; removed: number }, when = new Date()): string {
  const removed = stats.removed > 0 ? `, ${stats.removed} removido(s) por terem deixado de ser gerados` : ''
  return `chore(gerador): código gerado do projeto ${project}\n\n- ${stats.written} arquivo(s) gerado(s)${removed}\n- gerado em ${stamp(when)}`
}

/** Mesclagem do código gerado com o ramo do dev (na revisão). */
export function mergeCommitMessage(project: string, when = new Date()): string {
  return `chore(sync): incorpora o código gerado do projeto ${project} (${stamp(when)})`
}

/** Commit das edições feitas pelo dev na revisão (só existe se ele editou algo). */
export function reviewCommitMessage(files: string[]): string {
  const list = files.slice(0, 30).map(f => `- ${f}`).join('\n')
  const more = files.length > 30 ? `\n- ... e mais ${files.length - 30}` : ''
  return `fix(sync): ajustes feitos na revisão da sincronização (${files.length} arquivo(s))\n\n${list}${more}`
}

/** Marcas de conflito que sobraram num arquivo (o dev ainda não escolheu o lado). */
export function hasConflictMarkers(text: string): boolean {
  return /^<{7} [^\n]*\n[\s\S]*?^={7}\n[\s\S]*?^>{7} /m.test(text)
}
