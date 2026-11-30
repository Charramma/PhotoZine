import { create } from 'zustand'

/**
 * 编辑器的"当前操作目标"（AGENTS.md §4.3）：选中哪张照片不只一个面板要读
 * （列表高亮、键位表、后续的属性面板与描述编辑器），所以不留在组件内部；
 * 它又不是文档内容，所以不进 `projectSession`。
 *
 * 不随项目关闭清空：照片标识是 UUID，换项目后旧标识必然落不到任何一张照片上，
 * 读取方一律按"找不到就是没选中"处理。
 *
 * 这里还承载"从任意位置（快捷键、顶栏）触发面板内部动作"的一次性意图：
 * 预览的翻页/缩放与导出对话框的打开都是 `PreviewPanel` 的局部状态，
 * 用递增的 `seq` 表达"又发生了一次"，面板消费后记下已处理序号，重复渲染不重复执行。
 */

export type PreviewIntent =
  | { kind: 'step'; delta: -1 | 1; seq: number }
  | { kind: 'zoom'; delta: -1 | 1; seq: number }

interface EditorUiStore {
  selectedPhotoId: string | null
  selectPhoto(photoId: string | null): void
  /** 版面上被选中的照片/描述元素；与素材选中互斥 */
  selectedElement: { pageId: string; elementId: string } | null
  selectElement(pageId: string, elementId: string): void
  clearElementSelection(): void
  previewIntent: PreviewIntent | null
  requestPreviewStep(delta: -1 | 1): void
  requestPreviewZoom(delta: -1 | 1): void
  exportRequest: number
  requestExport(): void
  createProjectRequest: number
  requestCreateProject(): void
  /** 缓存清空后的取图纪元：缩略图与预览据此重新请求并换查询串（FR-PHOTO-06） */
  cacheEpoch: number
  bumpCacheEpoch(): void
  /** `Delete` 与行内按钮共用同一个确认框：列表消费这个意图后弹确认（FR-PHOTO-03） */
  removePhotoRequest: number
  requestRemovePhoto(): void
  /** 版面元素删除意图：键位表只发意图，由预览面板执行命令并处理焦点 */
  removeElementRequest: number
  requestRemoveElement(): void
}

export const useEditorUi = create<EditorUiStore>((set, get) => ({
  selectedPhotoId: null,
  // 选中素材照片时清掉版面元素：信息区只显示一个问题来源，避免两个面板争同一块地方
  selectPhoto: (photoId) => set({ selectedPhotoId: photoId, selectedElement: null }),

  selectedElement: null,
  selectElement: (pageId, elementId) => set({ selectedElement: { pageId, elementId }, selectedPhotoId: null }),
  clearElementSelection: () => set({ selectedElement: null }),

  previewIntent: null,
  requestPreviewStep: (delta) =>
    set({ previewIntent: { kind: 'step', delta, seq: (get().previewIntent?.seq ?? 0) + 1 } }),
  requestPreviewZoom: (delta) =>
    set({ previewIntent: { kind: 'zoom', delta, seq: (get().previewIntent?.seq ?? 0) + 1 } }),

  exportRequest: 0,
  requestExport: () => set({ exportRequest: get().exportRequest + 1 }),

  createProjectRequest: 0,
  requestCreateProject: () => set({ createProjectRequest: get().createProjectRequest + 1 }),

  cacheEpoch: 0,
  bumpCacheEpoch: () => set({ cacheEpoch: get().cacheEpoch + 1 }),

  removePhotoRequest: 0,
  requestRemovePhoto: () => set({ removePhotoRequest: get().removePhotoRequest + 1 }),

  removeElementRequest: 0,
  requestRemoveElement: () => set({ removeElementRequest: get().removeElementRequest + 1 })
}))
