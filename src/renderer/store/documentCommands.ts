import { autoLayoutDocument, computeLayout, type LayoutReport } from '@shared/domain/layout/computeLayout'
import { switchPagePattern, type SwitchPageResult } from '@shared/domain/layout/switchPage'
import { setExportSettings, setShowPageNumbers } from '@shared/domain/project/settings'
import type { ExportSettings, ProjectDocument } from '@shared/domain/project/schema'
import type { Template } from '@shared/domain/template/schema'
import { requestSave } from './saveCoordinator'
import { useProjectSession } from './projectSession'

/**
 * 文档变更的唯一写入口（AGENTS.md §4.3）：任何改文档的操作都从这里过，改完就请求落盘。
 * 界面组件因此不需要知道 `project:save` 的存在，也不会出现"改了却没存"。
 *
 * `run` 返回 null 表示"这次操作什么都没改"（例如把照片拖回原位），于是既不标脏也不写盘。
 * T12 的撤销栈挂在这一处：届时在这里入栈快照，调用方无需改动。
 */
export function applyDocumentCommand(run: (document: ProjectDocument) => ProjectDocument | null): boolean {
  const store = useProjectSession.getState()
  const session = store.session
  if (session === null || session.readOnlyReason !== null) return false
  const next = run(session.document)
  if (next === null || next === session.document) return false
  store.replaceDocument(next)
  requestSave()
  return true
}

/** 自动排版的结果：界面据此说清"排了多少页"或"为什么排不了"（AGENTS.md §3.10） */
export type AutoLayoutOutcome =
  | { kind: 'applied'; report: LayoutReport }
  /** 结构没有变化：不标脏也不写盘（D-20） */
  | { kind: 'unchanged' }
  | { kind: 'refused'; reason: string }

/**
 * 自动排版命令（T7-UI）：唯一写入口仍是 `applyDocumentCommand`，
 * `newPageId` 用 `crypto.randomUUID` 在这里统一给，页面标识不来自界面。
 */
export function runAutoLayout(template: Template): AutoLayoutOutcome {
  let outcome: AutoLayoutOutcome = { kind: 'refused', reason: '项目未打开或处于只读状态，无法排版' }
  applyDocumentCommand((document) => {
    const result = autoLayoutDocument(document, template, () => crypto.randomUUID())
    if (result !== null) {
      outcome = { kind: 'applied', report: result.report }
      return result.document
    }
    const { report } = computeLayout(document, template)
    outcome = report.blocker === null ? { kind: 'unchanged' } : { kind: 'refused', reason: report.blocker }
    return null
  })
  return outcome
}

/**
 * 单页换版式命令（T9-UI）：领域函数负责"保留优先、只向后补图、改动即锁定"（§4.6），
 * 这里只把它接到唯一写入口上，并把失败原因原样交回界面。
 */
export function runSwitchPagePattern(pageId: string, patternId: string, template: Template): SwitchPageResult {
  let outcome: SwitchPageResult = { ok: false, reason: '项目未打开或处于只读状态，无法换版式' }
  applyDocumentCommand((document) => {
    outcome = switchPagePattern(document, pageId, patternId, template, () => crypto.randomUUID())
    return outcome.ok ? outcome.document : null
  })
  return outcome
}

/** 导出画质与含封面是文档设置（FR-EXPORT-03），改它同样只走唯一写入口 */
export function runSetExportSettings(patch: Partial<ExportSettings>): boolean {
  return applyDocumentCommand((document) => setExportSettings(document, patch))
}

export function runSetShowPageNumbers(show: boolean): boolean {
  return applyDocumentCommand((document) => setShowPageNumbers(document, show))
}
