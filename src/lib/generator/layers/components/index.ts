import { AppAST } from '../../ast'
import { generateUiPrimitives } from './ui-primitives'
import { generateRelationSectionComponent } from './relation-section'
import { generateMasterFormComponent } from './master-form'
import { generateByocComponents } from './byoc'
import { generateKanbanBoardComponent } from './kanban-board'
import { generateTimelineBoardComponent } from './timeline-board'
import { generateGalleryBoardComponent } from './gallery-board'
import { generateGanttBoardComponent } from './gantt-board'
import { generateSchedulerBoardComponent } from './scheduler-board'
import { generateMapBoardComponent } from './map-board'
import { generateBlueprintBoardComponent } from './blueprint-board'
import { generateMindMapBoardComponent } from './mindmap-board'
import { generateDocumentBatch } from './document-batch'

export * from './ui-primitives'
export * from './relation-section'
export * from './master-form'
export * from './byoc'
export * from './kanban-board'
export * from './timeline-board'
export * from './gallery-board'
export * from './gantt-board'
export * from './scheduler-board'
export * from './map-board'
export * from './blueprint-board'
export * from './mindmap-board'

/**
 * generateComponents
 *
 * Ponto de entrada modular para geração dos componentes do projeto ejetado.
 */
export function generateComponents(ast: AppAST, files: Map<string, string>) {
  generateUiPrimitives(files, ast.targetLanguage)
  generateRelationSectionComponent(files, ast.targetLanguage)
  generateMasterFormComponent(files, ast.targetLanguage)
  // gravação do documento (mestre + itens + subitens) em uma transação
  generateDocumentBatch(ast, files)
  generateByocComponents(ast, files)
  generateKanbanBoardComponent(files)
  generateTimelineBoardComponent(files)
  generateGalleryBoardComponent(files)
  generateGanttBoardComponent(files)
  generateSchedulerBoardComponent(files)
  generateMapBoardComponent(files)
  generateBlueprintBoardComponent(files)
  generateMindMapBoardComponent(files)
}
