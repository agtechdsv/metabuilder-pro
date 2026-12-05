import { AppAST } from '../ast'
import { splitDetailRelationSection } from './split-detail-relation'
import { pruneImportsInFiles } from './prune-imports'
import { scrubInternalRefs } from './scrub-internal-refs'
import { finalizeActionGuards } from '../layers/tableGuard'
import { hoistSharedHelpers } from '../layers/sharedHelpers'
import { generateNodeReadme } from './node-readme'
import { applyProjectTooling } from './project-tooling'
import { generateRoutes } from '../layers/routes'
import { generateActions } from '../layers/actions'
import { generateAccessLayer } from '../layers/access'
import { generateBiEngine } from '../layers/bi-engine'
import { generateBpmLayer, patchBpmCustomActions } from '../layers/bpm'
import { addApprovalsNavigation, patchApprovalsSidebar, patchApprovalsRecordHistory, patchApprovalsRecordLock } from '../layers/approvals'
import { addDownloadsNavigation } from '../layers/downloads'
import { finalizeHelpFeedback } from '../layers/helpFeedback'
import { generateComponents } from '../layers/components'
import { generateBaseFiles } from './base-files'
import { generateLoginPage, generateDownloadsPage } from './auth-flow'
import { generateAccessAdmin, addSetupScript, setupScriptSource } from './access-admin'
import { addNodeDeployPack } from './deploy-pack'

/**
 * node-project.ts
 *
 * Gerador do projeto Node.js full-stack (Next.js + Server Actions).
 * Era single-project.ts — renomeado no Módulo 3 do plano Multi-Backend Eject & Sync.
 * ZERO mudança de lógica em relação ao original.
 */
export function generateNodeProject(ast: AppAST): Map<string, string> {
  const files = new Map<string, string>()

  // 0. Aprovações (Aguardar aprovação): o item Minhas tarefas entra no menu ANTES de o menu ser gerado
  addApprovalsNavigation(ast)
  addDownloadsNavigation(ast)

  // 1. Arquivos Base do Projeto
  generateBaseFiles(ast, files)

  // 2. Geração das Camadas
  generateRoutes(ast, files)
  generateAccessLayer(ast, files)
  generateActions(ast, files)
  generateBiEngine(ast, files)
  generateBpmLayer(ast, files)
  patchApprovalsSidebar(ast, files)
  patchApprovalsRecordHistory(ast, files)
  patchApprovalsRecordLock(ast, files)
  generateComponents(ast, files)
  patchBpmCustomActions(ast, files)

  // 3. Página de Login
  generateLoginPage(ast, files)

  // 3b. Gestão de acesso (opcional): permissões por tela + Usuários, Grupos e Permissões de Telas
  generateAccessAdmin(ast, files)
  // npm run db:setup: tabelas de acesso e/ou das automações (o app com automações também precisa das mb_bpm_*)
  if (ast.accessAdmin || ast.bpm) {
    files.set('package.json', addSetupScript(files.get('package.json') ?? '{}'))
    if (!files.has('scripts/setup-access.mjs')) files.set('scripts/setup-access.mjs', setupScriptSource(ast.dbStack))
  }

  // 4. Página de Downloads
  generateDownloadsPage(ast, files)

  // 4b. "Isto ajudou?" da ajuda: com PostgreSQL grava no banco do app (tabela mb_help_feedback); nos demais bancos some
  finalizeHelpFeedback(ast, files, ast.dbStack === 'postgres')

  // 5. Pacote de produção: Dockerfile, compose com HTTPS, .env.example, rota de saúde e guia DEPLOY.md
  addNodeDeployPack(ast, files)

  // 6. Sessão obrigatória em toda ação de servidor e guarda de tabelas (por último: protege as ações de todas as camadas)
  finalizeActionGuards(ast, files)
  // funções das telas repetidas em dezenas de arquivos (máscara, datas, fórmulas) num módulo só
  hoistSharedHelpers(files)
  // EditorConfig, .gitattributes, Prettier, ESLint, scripts typecheck/lint/test, testes sem banco e CI de exemplo
  applyProjectTooling(ast, files)
  // README montado dos arquivos que existem (o que ele cita existe)
  if (!files.has('README.md')) files.set('README.md', generateNodeReadme(ast, files))
  // a aba de itens (DetailRelationSection) em arquivos menores: tipos, regras dos campos e acordeão dos subitens
  splitDetailRelationSection(files)
  // comentários sem caminhos internos da plataforma (cli/..., src/lib/...)
  scrubInternalRefs(files)
  // imports que o arquivo não usa saem (eram a maior parte dos avisos do ESLint do app)
  pruneImportsInFiles(files)

  return files
}
