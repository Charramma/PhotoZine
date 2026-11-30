import type { ProjectDocument } from './schema'

/**
 * 页面级编辑（需求文档 FR-LAYOUT-05）：删除与调整页序。
 * 纯函数、只动 `pages` 一个键；没有变化返回 null，命令入口据此不标脏、不写盘（D-20）。
 *
 * 顺序真值就是 `pages` 数组本身，不另存序号字段。
 */

/** 删除一页：页上的照片与描述仍留在素材区，只是不再出现在这本杂志里 */
export function removePage(document: ProjectDocument, pageId: string): ProjectDocument | null {
  if (!document.pages.some((page) => page.id === pageId)) return null
  return { ...document, pages: document.pages.filter((page) => page.id !== pageId) }
}

/** 调整页序：把一页移到目标下标（0 起），越界下标收敛到两端 */
export function movePageTo(document: ProjectDocument, pageId: string, targetIndex: number): ProjectDocument | null {
  const index = document.pages.findIndex((page) => page.id === pageId)
  if (index < 0) return null
  const target = Math.min(Math.max(targetIndex, 0), document.pages.length - 1)
  if (target === index) return null
  const pages = [...document.pages]
  const [moved] = pages.splice(index, 1)
  if (moved === undefined) return null
  pages.splice(target, 0, moved)
  return { ...document, pages }
}

/** 调整页序：相对移动一格；越界时不动 */
export function movePage(document: ProjectDocument, pageId: string, delta: -1 | 1): ProjectDocument | null {
  const index = document.pages.findIndex((page) => page.id === pageId)
  if (index < 0) return null
  const target = index + delta
  if (target < 0 || target >= document.pages.length) return null
  return movePageTo(document, pageId, target)
}
