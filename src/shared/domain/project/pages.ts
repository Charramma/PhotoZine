import type { ProjectDocument } from './schema'

/**
 * 页面级编辑的唯一实现（需求文档 FR-LAYOUT-03b/03c）：改裁切视点与锁定状态。
 * 纯函数、只动 `pages` 一个键；没有变化返回 null，命令入口据此不标脏、不写盘（D-20）。
 *
 * `focus` 归一化到 0–1：形状层不拒绝越界值（I-09 可自动修复），但用户拖出来的
 * 视点只应落在图内，写盘前在这里收敛，避免每次打开都触发一次自动修复。
 */

const clampUnit = (value: number): number => Math.min(1, Math.max(0, value))

/** 设置某页某个槽位的裁切视点；页或槽位不存在、视点非有限数、值没变都返回 null */
export function setSlotFocus(
  document: ProjectDocument,
  pageId: string,
  slotIndex: number,
  focus: { x: number; y: number }
): ProjectDocument | null {
  if (!Number.isFinite(focus.x) || !Number.isFinite(focus.y)) return null
  const next = { x: clampUnit(focus.x), y: clampUnit(focus.y) }
  const slot = document.pages.find((page) => page.id === pageId)?.slots[slotIndex]
  if (slot === undefined || (slot.focus.x === next.x && slot.focus.y === next.y)) return null

  return {
    ...document,
    pages: document.pages.map((page) =>
      page.id === pageId
        ? { ...page, slots: page.slots.map((item, index) => (index === slotIndex ? { ...item, focus: next } : item)) }
        : page
    )
  }
}

/** 切换某页的锁定状态（FR-LAYOUT-03c）：锁定页不参与自动排版的流动 */
export function setPageLocked(document: ProjectDocument, pageId: string, locked: boolean): ProjectDocument | null {
  const page = document.pages.find((candidate) => candidate.id === pageId)
  if (page === undefined || page.locked === locked) return null
  return {
    ...document,
    pages: document.pages.map((candidate) => (candidate.id === pageId ? { ...candidate, locked } : candidate))
  }
}

/** 删除一页（FR-LAYOUT-05）：页上的照片仍留在项目里，只是不再出现在这本杂志里 */
export function removePage(document: ProjectDocument, pageId: string): ProjectDocument | null {
  if (!document.pages.some((page) => page.id === pageId)) return null
  return { ...document, pages: document.pages.filter((page) => page.id !== pageId) }
}

/** 调整页序（FR-LAYOUT-05）：顺序真值仍是 `pages` 数组本身，不另存序号 */
export function movePage(document: ProjectDocument, pageId: string, delta: -1 | 1): ProjectDocument | null {
  const index = document.pages.findIndex((page) => page.id === pageId)
  if (index < 0) return null
  const target = index + delta
  if (target < 0 || target >= document.pages.length) return null
  const pages = [...document.pages]
  const [moved] = pages.splice(index, 1)
  if (moved === undefined) return null
  pages.splice(target, 0, moved)
  return { ...document, pages }
}
