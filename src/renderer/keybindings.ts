import { movePhotoInDocument } from '@shared/domain/project/ordering'
import type { KeyBinding } from './keymap'
import { applyDocumentCommand, runRedo, runUndo } from './store/documentCommands'
import { useDocumentHistory } from './store/documentHistory'
import { useEditorUi } from './store/editorUi'
import { useProjectSession } from './store/projectSession'
import { flushSave } from './store/saveCoordinator'

/**
 * 键位表（AGENTS.md §4.14、需求文档 FR-EDIT-03）：所有快捷键只在这一个文件里声明。
 * 键位处理一律读写 store，不依赖组件局部状态，因此焦点在列表内外都同样生效。
 *
 * 输入区里的 Ctrl+Z/Ctrl+Y 不在这里拦（`registerKeyBindings` 默认跳过文本框），
 * 让浏览器自己做一次输入级撤销；焦点离开输入区后才是文档级的撤销栈。
 * `Esc` 不需要登记：原生 `<dialog>` 自己响应，键位机制在对话框打开时整体让位。
 */

const writable = (): boolean => {
  const session = useProjectSession.getState().session
  return session !== null && session.readOnlyReason === null
}

const hasPages = (): boolean => (useProjectSession.getState().session?.document.pages.length ?? 0) > 0

const canUndo = (): boolean => writable() && useDocumentHistory.getState().past.length > 0
const canRedo = (): boolean => writable() && useDocumentHistory.getState().future.length > 0

/** 可移动目标的当前下标；只读会话、未打开项目、没选中或选中已消失都返回 -1 */
function movablePhotoIndex(): number {
  const session = useProjectSession.getState().session
  if (session === null || session.readOnlyReason !== null) return -1
  const selectedId = useEditorUi.getState().selectedPhotoId
  return session.document.photos.findIndex((photo) => photo.id === selectedId)
}

/** 键盘移动选中的照片（需求文档 FR-ORDER-01）：到头/到底时返回 null，不产生变更也不写盘 */
function moveSelectedPhoto(step: -1 | 1): void {
  const session = useProjectSession.getState().session
  const from = movablePhotoIndex()
  if (session === null || from < 0) return
  const photo = session.document.photos[from]
  applyDocumentCommand((document) => movePhotoInDocument(document, from, from + step), {
    label: `移动「${photo?.fileName ?? '照片'}」`
  })
}

const photoMoveEnabled = (): boolean => movablePhotoIndex() >= 0

export const APP_KEY_BINDINGS: readonly KeyBinding[] = [
  // 文档级撤销/重做（FR-EDIT-01）；输入区里让浏览器处理输入级撤销
  { id: 'undo', keys: 'Ctrl+Z', enabled: canUndo, run: () => runUndo() },
  { id: 'redo', keys: 'Ctrl+Y', enabled: canRedo, run: () => runRedo() },

  // 保存不受焦点影响（FR-EDIT-02）：任何位置都能立即收口
  {
    id: 'save',
    keys: 'Ctrl+S',
    allowInTextEntry: true,
    enabled: () => useProjectSession.getState().session !== null,
    run: () => void flushSave()
  },

  // 导出入口与新建项目：都只是"打开面板/对话框"，真正的写入仍由面板与命令入口负责
  {
    id: 'export',
    keys: 'Ctrl+E',
    allowInTextEntry: true,
    enabled: () => writable() && hasPages(),
    run: () => useEditorUi.getState().requestExport()
  },
  {
    id: 'create-project',
    keys: 'Ctrl+N',
    allowInTextEntry: true,
    run: () => useEditorUi.getState().requestCreateProject()
  },

  // 预览翻页与缩放（FR-EDIT-03）：登记成意图，由 `PreviewPanel` 消费
  {
    id: 'preview-prev',
    keys: 'ArrowLeft',
    enabled: hasPages,
    run: () => useEditorUi.getState().requestPreviewStep(-1)
  },
  {
    id: 'preview-next',
    keys: 'ArrowRight',
    enabled: hasPages,
    run: () => useEditorUi.getState().requestPreviewStep(1)
  },
  {
    id: 'preview-zoom-in',
    keys: 'Ctrl+=',
    allowInTextEntry: true,
    enabled: hasPages,
    run: () => useEditorUi.getState().requestPreviewZoom(1)
  },
  {
    // 明确按键为 `+` 时（Shift+=）也放大；`Plus` 是键位表的 `+` 别名
    id: 'preview-zoom-in-plus',
    keys: 'Ctrl+Shift+Plus',
    allowInTextEntry: true,
    enabled: hasPages,
    run: () => useEditorUi.getState().requestPreviewZoom(1)
  },
  {
    id: 'preview-zoom-out',
    keys: 'Ctrl+-',
    allowInTextEntry: true,
    enabled: hasPages,
    run: () => useEditorUi.getState().requestPreviewZoom(-1)
  },

  // 列表内的顺序调整（FR-ORDER-01）与移除（FR-PHOTO-03）；删除前由列表弹确认框
  { id: 'photo-move-up', keys: 'Alt+ArrowUp', enabled: photoMoveEnabled, run: () => moveSelectedPhoto(-1) },
  { id: 'photo-move-down', keys: 'Alt+ArrowDown', enabled: photoMoveEnabled, run: () => moveSelectedPhoto(1) },
  {
    id: 'remove-element',
    keys: 'Delete',
    enabled: () => writable() && useEditorUi.getState().selectedElement !== null,
    run: () => useEditorUi.getState().requestRemoveElement()
  },
  {
    id: 'remove-photo',
    keys: 'Delete',
    enabled: () => writable() && useEditorUi.getState().selectedPhotoId !== null,
    run: () => useEditorUi.getState().requestRemovePhoto()
  }
]
