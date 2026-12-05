import type { AppAST } from '../ast'

/**
 * README.md do app Node exportado. Montado no FIM da geração, a partir dos próprios arquivos gerados (scripts do package.json,
 * variáveis do .env.example, pastas e arquivos que existem): o que o README cita existe (o teste exportedStructurePhase3 confere).
 */
export function generateNodeReadme(ast: AppAST, files: Map<string, string>): string {
  const pkg = (() => { try { return JSON.parse(files.get('package.json') || '{}') } catch { return {} } })()
  const scripts: Record<string, string> = pkg.scripts || {}
  const has = (p: string) => files.has(p) || [...files.keys()].some(k => k.startsWith(p.endsWith('/') ? p : p + '/'))
  const envNames = [...new Set(((files.get('.env.example') || '') + '\n' + (files.get('.env.local') || ''))
    .split(/\r?\n/).map(l => /^([A-Z][A-Z0-9_]*)=/.exec(l.trim())?.[1]).filter((n): n is string => !!n))]
  const login = ast.authConfig?.authType !== 'none'
  const db = ({ postgres: 'PostgreSQL', oracle: 'Oracle', mysql: 'MySQL', sqlserver: 'SQL Server', supabase: 'Supabase' } as Record<string, string>)[ast.dbStack] || ast.dbStack
  const tables = [...new Set(ast.models.map(m => String(m.dbTable).split('.').pop()!.toLowerCase()))].sort()
  const screens = ast.routes.filter(r => r.path).map(r => `- \`${r.path}\` — ${r.title}`)

  const lines: string[] = [
    `# ${ast.projectName}`,
    '',
    ast.projectDescription ? ast.projectDescription + '\n' : '',
    `Aplicação Next.js (App Router, React 19, TypeScript) sobre banco ${db}. O acesso ao banco acontece só no servidor (ações de servidor em \`app/actions\`); o navegador nunca recebe credenciais.`,
    '',
    '## Rodar em desenvolvimento',
    '',
    'Requisitos: Node.js 22 ou mais novo e acesso ao banco.',
    '',
    '```bash',
    'npm install',
    ...(scripts['db:setup'] ? ['npm run db:setup   # cria as tabelas do app (acesso/automações) uma vez'] : []),
    'npm run dev',
    '```',
    '',
    `As variáveis de desenvolvimento ficam em \`.env.local\` (fora do Git).${files.has('.env.example') ? ' Os nomes usados em produção estão em `.env.example`.' : ''}`,
    '',
    ...(envNames.length ? ['| Variável | Para quê |', '|---|---|', ...envNames.map(n => `| \`${n}\` | ${ENV_HELP[n] || 'veja o comentário no `.env.example`'} |`), ''] : []),
    '## Scripts',
    '',
    ...Object.keys(scripts).sort().map(s => `- \`npm run ${s}\` — \`${scripts[s]}\``),
    '',
    ...(has('tests') ? ['## Qualidade', '', '- `npm test` roda os testes em `tests/` (Vitest): sem banco e sem rede, o banco e a sessão são dublês. Cobrem a guarda de sessão e de tabelas, o limite de login e as ações de uma tabela.', '- `npm run typecheck` e `npm run lint` conferem tipos e estilo (o ESLint mostra avisos de `any`; só erro reprova).', ...(has('.github/workflows/ci.yml') ? ['- `.github/workflows/ci.yml` é um CI de exemplo (GitHub Actions): tipos, lint, testes e build a cada push.'] : []), '- **Dependências:** o gerador não instala pacotes, então não há `package-lock.json`. Rode `npm install` uma vez e **versione o `package-lock.json`**: a partir daí, `npm ci` instala exatamente as mesmas versões em todo ambiente.', ''] : []),
    '## Estrutura',
    '',
    ...[
      ['app/(protected)', 'telas do app (exigem login)'],
      ['app/(auth)', 'tela de login'],
      ['app/actions', 'ações de servidor: um arquivo por tabela, mais documento, busca e BI'],
      ['app/api', 'rotas HTTP (login, saída, exportação, saúde, webhooks)'],
      ['components', 'componentes de interface'],
      ['lib/table-guard.ts', 'sessão obrigatória em toda ação e tabelas que o navegador pode gravar'],
      ['lib/session.ts', 'sessão assinada (HMAC) no cookie `mb_session`'],
      ['lib/form-helpers.ts', 'máscaras, datas e fórmulas das telas'],
      ['lib/bpm', 'automações (fluxos, aprovações, e-mails)'],
      ['proxy.ts', 'redireciona para o login quem não tem sessão'],
      ['db', 'scripts SQL das tabelas do app'],
      ['DEPLOY.md', 'como publicar (Docker, sem Docker, Kubernetes)'],
    ].filter(([p]) => has(p)).map(([p, d]) => `- \`${p}\` — ${d}`),
    '',
    `Tabelas do projeto: ${tables.map(t => '`' + t + '`').join(', ') || 'nenhuma'}.`,
    '',
    ...(screens.length ? ['## Telas', '', ...screens, ''] : []),
    '## Segurança',
    '',
    ...(login
      ? [
        '- Toda ação de servidor confere a sessão assinada antes de rodar (as ações também podem ser chamadas fora das telas).',
        '- Gravar só nas tabelas que as telas usam; as tabelas internas (`mb_*`) não são lidas nem gravadas pelo navegador.',
        '- A senha do cadastro nunca sai nas leituras e não é trocada ao editar um registro.',
        '- Login com limite de tentativas; o cadastro do usuário é relido a cada minuto (desativar vale sem esperar o fim da sessão).',
      ]
      : ['- Este app foi exportado **sem login**: qualquer pessoa com o endereço usa as telas. Não publique na internet sem proteção na frente.']),
    '- Em produção o app envia cabeçalhos de segurança (CSP, HSTS, X-Frame-Options); veja `next.config.js`.',
    '',
    ...(has('DEPLOY.md') ? ['## Produção', '', 'Siga o `DEPLOY.md`.', ''] : []),
  ]
  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n')
}

const ENV_HELP: Record<string, string> = {
  DATABASE_URL: 'conexão do banco',
  DB_CONNECTION_STRING: 'conexão do Oracle (host:porta/serviço)',
  DB_USER: 'usuário do banco',
  DB_PASSWORD: 'senha do banco',
  MB_SESSION_SECRET: 'assina a sessão de login (segredo; um por ambiente)',
  DOMAIN: 'endereço público (HTTPS automático no Docker)',
  SMTP_HOST: 'servidor de e-mail das automações',
  SMTP_PORT: 'porta do SMTP',
  SMTP_USER: 'usuário do SMTP',
  SMTP_PASSWORD: 'senha do SMTP',
  EXPORT_DIR: 'pasta das exportações (Central de Downloads)',
}
