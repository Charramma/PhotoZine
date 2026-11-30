import {
  addDescriptionElement,
  addPage,
  applyLayoutSettings,
  moveElement,
  placePhoto,
  removeElement,
  resizeDescriptionElement,
  resizePhotoElement,
  setDescriptionTypography,
  type LayoutPatch,
  type PointMm
} from '@shared/domain/project/freeLayout'
import { setDescriptionInDocument } from '@shared/domain/project/description'
import { setProjectInfo, toggleStarred, type ProjectInfoPatch } from '@shared/domain/project/info'
import { movePage, movePageTo, removePage } from '@shared/domain/project/pages'
import { removePhotosFromDocument } from '@shared/domain/project/removePhotos'
import { renamePhoto } from '@shared/domain/project/renamePhoto'
import { setExportSettings } from '@shared/domain/project/settings'
import type {
  DescriptionElement,
  ExportSettings,
  ProjectDocument,
  RichText
} from '@shared/domain/project/schema'
import { useDocumentHistory, type DocumentCommand } from './documentHistory'
import { requestSave } from './saveCoordinator'
import { useProjectSession } from './projectSession'

/**
 * 文档变更的唯一写入口（AGENTS.md §4.3）：任何改文档的操作都从这里过，改完就请求落盘。
 * 界面组件因此不需要知道 `project:save` 的存在，也不会出现“改了却没存”。
 *
 * 每次成功改动都会在撤销栈里留一步，`command.label` 直接成为顶栏的“撤销 X”（FR-EDIT-01）；
 * 返回 false/null 表示“这次操作什么都没改”，于是既不标脏、不写盘、也不入栈。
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

/* ---------------------------------- 页面 ---------------------------------- */

export type AddPageOutcome =
  | { kind: 'applied'; pageId: string }
  | { kind: 'refused'; reason: string }

/** 新增空白页（FR-LAYOUT-01）：页面标识由命令层统一生成，界面只负责跳转 */
export function runAddPage(): AddPageOutcome {
  const pageId = crypto.randomUUID()
  const applied = applyDocumentCommand((document) => addPage(document, () => pageId), { label: '新增页面' })
  return applied
    ? { kind: 'applied', pageId }
    : { kind: 'refused', reason: '项目未打开或处于只读状态，无法新增页面' }
}

/** 删除一页：页上的照片与描述仍留在素材区，可 Ctrl+Z 撤销 */
export function runRemovePage(pageId: string): boolean {
  return applyDocumentCommand((document) => removePage(document, pageId), { label: '删除页面' })
}

export function runMovePage(pageId: string, delta: -1 | 1): boolean {
  return applyDocumentCommand((document) => movePage(document, pageId, delta), {
    label: delta < 0 ? '上移页面' : '下移页面'
  })
}

/** 拖拽缩略图调整页序：目标是移动后的下标（0 起） */
export function runMovePageTo(pageId: string, targetIndex: number): boolean {
  return applyDocumentCommand((document) => movePageTo(document, pageId, targetIndex), {
    label: '调整页序'
  })
}

/* ---------------------------------- 元素 ---------------------------------- */

/** 从素材区把照片放进页面；落点是显示区坐标里的照片中心 */
export function runPlacePhoto(pageId: string, photoId: string, center: PointMm): boolean {
  return applyDocumentCommand(
    (document) => placePhoto(document, pageId, photoId, center, () => crypto.randomUUID()),
    { label: '放入照片' }
  )
}

export function runMoveElement(
  pageId: string,
  elementId: string,
  position: PointMm,
  mergeKey?: string
): boolean {
  return applyDocumentCommand((document) => moveElement(document, pageId, elementId, position), {
    label: '移动元素',
    mergeKey
  })
}

/** 等比缩放照片：只给新的左上角与宽度，高由照片比例派生 */
export function runResizePhoto(
  pageId: string,
  elementId: string,
  rect: { x: number; y: number; w: number },
  mergeKey?: string
): boolean {
  return applyDocumentCommand((document) => resizePhotoElement(document, pageId, elementId, rect), {
    label: '缩放照片',
    mergeKey
  })
}

/** 调整描述文字框宽度：高由内容派生，只给左上角与宽度；连续拖动合并成一步撤销 */
export function runResizeDescription(
  pageId: string,
  elementId: string,
  rect: { x: number; y: number; w: number },
  mergeKey?: string
): boolean {
  return applyDocumentCommand((document) => resizeDescriptionElement(document, pageId, elementId, rect), {
    label: '调整描述宽度',
    mergeKey
  })
}

export function runRemoveElement(pageId: string, elementId: string): boolean {
  return applyDocumentCommand((document) => removeElement(document, pageId, elementId), {
    label: '删除元素'
  })
}

/** 页面工具条里给已有照片补回描述元素 */
export function runAddDescriptionElement(pageId: string, photoId: string): boolean {
  return applyDocumentCommand(
    (document) => addDescriptionElement(document, pageId, photoId, () => crypto.randomUUID()),
    { label: '添加描述' }
  )
}

export function runSetDescriptionTypography(
  pageId: string,
  elementId: string,
  patch: { fontFamily?: DescriptionElement['fontFamily']; fontSizePt?: number }
): boolean {
  return applyDocumentCommand((document) => setDescriptionTypography(document, pageId, elementId, patch), {
    label: '修改描述字体'
  })
}

/** 页面内就地编辑的描述内容；同一张照片的连续输入合并成一步撤销 */
export function runSetDescription(photoId: string, richText: RichText): boolean {
  return applyDocumentCommand((document) => setDescriptionInDocument(document, photoId, richText), {
    label: '编辑描述',
    mergeKey: `description:${photoId}`
  })
}

/* ---------------------------------- 项目设置 ---------------------------------- */

/** 导出画质是文档设置（FR-EXPORT-03），改它同样只走唯一写入口 */
export function runSetExportSettings(patch: Partial<ExportSettings>): boolean {
  return applyDocumentCommand((document) => setExportSettings(document, patch), { label: '修改导出设置' })
}

/** 方向、四边距与页码是项目级唯一设置，所有页面共用 */
export function runApplyLayoutSettings(patch: LayoutPatch): boolean {
  return applyDocumentCommand((document) => applyLayoutSettings(document, patch), { label: '修改页面设置' })
}

export function runSetShowPageNumbers(show: boolean): boolean {
  return applyDocumentCommand((document) => applyLayoutSettings(document, { showPageNumbers: show }), {
    label: show ? '显示页码' : '隐藏页码'
  })
}

/** 项目信息的结果：界面据此区分“没变化”与“名称不合法” */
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
 * 按前后文档的差集改名，因此这里和别的命令一样只走 `applyDocumentCommand`。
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

export type RemovePhotosOutcome =
  | { kind: 'removed'; removedPhotoIds: string[] }
  /** 传进来的照片都已经不在文档里：不标脏、不写盘、不入撤销栈 */
  | { kind: 'none' }
  | { kind: 'refused'; reason: string }

/**
 * 移除照片命令（T13）：文档级操作，可 Ctrl+Z 撤销；
 * 项目内的原图拷贝由主进程在关闭项目时移入回收站（总体设计稿 D-13）。
 */
export function runRemovePhotos(photoIds: readonly string[]): RemovePhotosOutcome {
  let outcome: RemovePhotosOutcome = { kind: 'refused', reason: '项目未打开或处于只读状态，无法移除照片' }
  applyDocumentCommand(
    (document) => {
      const next = removePhotosFromDocument(document, photoIds)
      if (next === null) {
        outcome = { kind: 'none' }
        return null
      }
      outcome = {
        kind: 'removed',
        removedPhotoIds: [...photoIds.filter((id) => document.photos.some((photo) => photo.id === id))]
      }
      return next
    },
    { label: photoIds.length > 1 ? `移除 ${photoIds.length} 张照片` : '移除照片' }
  )
  return outcome
}
