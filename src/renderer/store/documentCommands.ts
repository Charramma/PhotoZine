import type { PageSizeKey } from '@shared/domain/constants'
import { autoLayoutDocument, computeLayout, type LayoutReport } from '@shared/domain/layout/computeLayout'
import { applyPageSettings, type PageSettingsPatch } from '@shared/domain/layout/pageSettings'
import { switchPagePattern, type SwitchPageResult } from '@shared/domain/layout/switchPage'
import { setProjectInfo, toggleStarred, type ProjectInfoPatch } from '@shared/domain/project/info'
import { removePhotosFromDocument } from '@shared/domain/project/removePhotos'
import { renamePhoto } from '@shared/domain/project/renamePhoto'
import { movePage, removePage } from '@shared/domain/project/pages'
import { setExportSettings, setShowPageNumbers } from '@shared/domain/project/settings'
import type { ExportSettings, ProjectDocument } from '@shared/domain/project/schema'
import type { Template } from '@shared/domain/template/schema'
import { useDocumentHistory, type DocumentCommand } from './documentHistory'
import { requestSave } from './saveCoordinator'
import { useProjectSession } from './projectSession'

/**
 * 文档变更的唯一写入口（AGENTS.md §4.3）：任何改文档的操作都从这里过，改完就请求落盘。
 * 界面组件因此不需要知道 `project:save` 的存在，也不会出现"改了却没存"。
 *
 * 每次成功改动都会在撤销栈里留一步，`command.label` 直接成为顶栏的"撤销 X"（FR-EDIT-01）；
 * 返回 null 表示"这次操作什么都没改"（例如把照片拖回原位），于是既不标脏、不写盘、也不入栈。
 */

export type { DocumentCommand } from './documentHistory'

function commit(next: ProjectDocument | null, record: DocumentCommand | null): boolean {
  const store = useProjectSession.getState()
  const session = store.session
  if (session === null || session.readOnlyReason !== null) return false
  if (next === null || next === session.document) return false

  const history = useDocumentHistory.getState()
  if (record === null) history.breakMerge()
  else history.record(session.document, record)

  store.replaceDocument(next)
  requestSave()
  return true
}

export function applyDocumentCommand(
  run: (document: ProjectDocument) => ProjectDocument | null,
  command: DocumentCommand
): boolean {
  const session = useProjectSession.getState().session
  if (session === null || session.readOnlyReason !== null) return false
  return commit(run(session.document), command)
}

/** 撤销/重做本身不再入栈，只把当前文档换成历史快照（仍经同一处提交与落盘） */
export function runUndo(): boolean {
  const session = useProjectSession.getState().session
  if (session === null || session.readOnlyReason !== null) return false
  return commit(useDocumentHistory.getState().undo(session.document), null)
}

export function runRedo(): boolean {
  const session = useProjectSession.getState().session
  if (session === null || session.readOnlyReason !== null) return false
  return commit(useDocumentHistory.getState().redo(session.document), null)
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
  applyDocumentCommand(
    (document) => {
      const result = autoLayoutDocument(document, template, () => crypto.randomUUID())
      if (result !== null) {
        outcome = { kind: 'applied', report: result.report }
        return result.document
      }
      const { report } = computeLayout(document, template)
      outcome = report.blocker === null ? { kind: 'unchanged' } : { kind: 'refused', reason: report.blocker }
      return null
    },
    { label: '自动排版' }
  )
  return outcome
}

/**
 * 单页换版式命令（T9-UI）：领域函数负责"保留优先、只向后补图、改动即锁定"（§4.6），
 * 这里只把它接到唯一写入口上，并把失败原因原样交回界面。
 */
export function runSwitchPagePattern(pageId: string, patternId: string, template: Template): SwitchPageResult {
  let outcome: SwitchPageResult = { ok: false, reason: '项目未打开或处于只读状态，无法换版式' }
  applyDocumentCommand(
    (document) => {
      outcome = switchPagePattern(document, pageId, patternId, template, () => crypto.randomUUID())
      return outcome.ok ? outcome.document : null
    },
    { label: '换版式' }
  )
  return outcome
}

/** 移除照片的结果：领域函数负责级联清引用与自愈重排（FR-PHOTO-03、FR-LAYOUT-02a） */
export type RemovePhotosOutcome =
  | { kind: 'removed'; removedPhotoIds: string[]; report: LayoutReport }
  /** 传进来的照片都已经不在文档里：不标脏、不写盘、不入撤销栈 */
  | { kind: 'none' }
  | { kind: 'refused'; reason: string }

/**
 * 移除照片命令（T13）：文档级操作，可 Ctrl+Z 撤销；
 * 项目内的原图拷贝由主进程在关闭项目时移入回收站（总体设计稿 D-13）。
 */
export function runRemovePhotos(photoIds: readonly string[], template: Template): RemovePhotosOutcome {
  let outcome: RemovePhotosOutcome = { kind: 'refused', reason: '项目未打开或处于只读状态，无法移除照片' }
  applyDocumentCommand(
    (document) => {
      const result = removePhotosFromDocument(document, photoIds, template, () => crypto.randomUUID())
      if (result === null) {
        outcome = { kind: 'none' }
        return null
      }
      outcome = { kind: 'removed', removedPhotoIds: result.removedPhotoIds, report: result.report }
      return result.document
    },
    { label: photoIds.length > 1 ? `移除 ${photoIds.length} 张照片` : '移除照片' }
  )
  return outcome
}

/** 导出画质与含封面是文档设置（FR-EXPORT-03），改它同样只走唯一写入口 */
export function runSetExportSettings(patch: Partial<ExportSettings>): boolean {
  return applyDocumentCommand((document) => setExportSettings(document, patch), { label: '修改导出设置' })
}

export function runSetShowPageNumbers(show: boolean): boolean {
  return applyDocumentCommand((document) => setShowPageNumbers(document, show), {
    label: show ? '显示页码' : '隐藏页码'
  })
}

/** 项目信息的结果：界面据此区分"没变化"与"名称不合法/封面不存在"（FR-PROJ-06） */
export type SetProjectInfoOutcome =
  | { kind: 'applied' }
  | { kind: 'unchanged' }
  | { kind: 'refused'; reason: string }

export function runSetProjectInfo(patch: ProjectInfoPatch): SetProjectInfoOutcome {
  let outcome: SetProjectInfoOutcome = { kind: 'refused', reason: '项目未打开或处于只读状态，无法修改项目信息' }
  applyDocumentCommand(
    (document) => {
      const result = setProjectInfo(document, patch)
      if (result.kind === 'applied') {
        outcome = { kind: 'applied' }
        return result.document
      }
      outcome = result.kind === 'unchanged' ? { kind: 'unchanged' } : { kind: 'refused', reason: result.reason }
      return null
    },
    { label: '修改项目信息' }
  )
  return outcome
}

export type RenamePhotoOutcome =
  | { kind: 'applied' }
  | { kind: 'unchanged' }
  | { kind: 'refused'; reason: string }

/**
 * 照片重命名（FR-PHOTO-04）：改的是文档里的 `fileName`，`photos/` 里的文件由保存流程
 * 按前后文档的差集改名，因此这里和别的命令一样只走 `applyDocumentCommand` ——
 * 改完即可 Ctrl+Z，撤销后磁盘上的名字也会跟着回去（总体设计稿 §7）。
 */
export function runRenamePhoto(photoId: string, name: string): RenamePhotoOutcome {
  let outcome: RenamePhotoOutcome = { kind: 'refused', reason: '项目未打开或处于只读状态，无法重命名照片' }
  applyDocumentCommand(
    (document) => {
      const result = renamePhoto(document, photoId, name)
      if (result.kind === 'applied') {
        outcome = { kind: 'applied' }
        return result.document
      }
      outcome = result.kind === 'unchanged' ? { kind: 'unchanged' } : { kind: 'refused', reason: result.reason }
      return null
    },
    { label: '重命名照片' }
  )
  return outcome
}

/** 重点标记（FR-PHOTO-05）：撤销栈里的操作名直接说明这次是标记还是取消 */
export function runToggleStarred(photoId: string): boolean {
  const session = useProjectSession.getState().session
  const starred = session?.document.photos.find((photo) => photo.id === photoId)?.starred === true
  return applyDocumentCommand((document) => toggleStarred(document, photoId), {
    label: starred ? '取消重点标记' : '标记为重点'
  })
}

/** 页面管理（FR-LAYOUT-05）：删除与调整页序都只动 `pages`，可 Ctrl+Z 撤销 */
export function runRemovePage(pageId: string): boolean {
  return applyDocumentCommand((document) => removePage(document, pageId), { label: '删除页面' })
}

export function runMovePage(pageId: string, delta: -1 | 1): boolean {
  return applyDocumentCommand((document) => movePage(document, pageId, delta), {
    label: delta < 0 ? '上移页面' : '下移页面'
  })
}

/** 页面设置结果（FR-LAYOUT-04）：界面据此说清"重排了多少页、有没有锁定页被解开" */
export type ApplyPageSettingsOutcome =
  | {
      kind: 'applied'
      report: LayoutReport
      releasedPages: number
      switchedPageSize: PageSizeKey | null
    }
  | { kind: 'unchanged' }
  | { kind: 'refused'; reason: string }

/**
 * 模板/尺寸/页码的统一写入口：尺寸与模板变更会对未锁定页重排（锁定页在仍成立时保持原样），
 * 页面几何、照片分配与页码开关都只经这一处落进文档（D-20）。
 */
export function runApplyPageSettings(patch: PageSettingsPatch, template: Template): ApplyPageSettingsOutcome {
  let outcome: ApplyPageSettingsOutcome = { kind: 'refused', reason: '项目未打开或处于只读状态，无法修改页面设置' }
  applyDocumentCommand(
    (document) => {
      const result = applyPageSettings(document, patch, template, () => crypto.randomUUID())
      if (result.kind === 'applied') {
        outcome = {
          kind: 'applied',
          report: result.report,
          releasedPages: result.releasedPages,
          switchedPageSize: result.switchedPageSize
        }
        return result.document
      }
      outcome = result.kind === 'unchanged' ? { kind: 'unchanged' } : { kind: 'refused', reason: result.reason }
      return null
    },
    { label: '修改页面设置' }
  )
  return outcome
}
