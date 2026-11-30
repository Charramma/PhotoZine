import { PAGE_A4, PAGE_ELEMENTS, PAGE_MARGINS, type PageOrientation } from '../constants'
import type { PageMargins, ProjectLayout, RectMm } from '../project/schema'

/**
 * 自由版面的唯一几何源（FR-LAYOUT-01）：页面框、显示区、元素收敛与单位换算都在这里。
 * 预览、打印、不变式与指令层共用同一份计算，避免“界面放得下、导出却越界”的分叉。
 *
 * 坐标一律是相对**显示区**左上角的 mm；页面几何只由朝向与四边距决定，A4 固定。
 */

export interface PageFrameMm {
  widthMm: number
  heightMm: number
}

export interface AreaMm {
  x: number
  y: number
  w: number
  h: number
}

export interface TextRectMm {
  x: number
  y: number
  w: number
}

export function pageFrame(orientation: PageOrientation): PageFrameMm {
  return orientation === 'landscape'
    ? { widthMm: PAGE_A4.heightMm, heightMm: PAGE_A4.widthMm }
    : { widthMm: PAGE_A4.widthMm, heightMm: PAGE_A4.heightMm }
}

export function displayArea(layout: Pick<ProjectLayout, 'orientation' | 'marginsMm'>): AreaMm {
  const frame = pageFrame(layout.orientation)
  const margins = clampMargins(layout.marginsMm)
  return {
    x: margins.left,
    y: margins.top,
    w: Math.max(0, frame.widthMm - margins.left - margins.right),
    h: Math.max(0, frame.heightMm - margins.top - margins.bottom)
  }
}

export function clampMargin(value: number): number {
  return roundMm(Math.min(PAGE_MARGINS.maxMm, Math.max(PAGE_MARGINS.minMm, Number.isFinite(value) ? value : 0)))
}

export function clampMargins(margins: PageMargins): PageMargins {
  return {
    top: clampMargin(margins.top),
    right: clampMargin(margins.right),
    bottom: clampMargin(margins.bottom),
    left: clampMargin(margins.left)
  }
}

/** 保留一位小数：界面以 0.1mm 为步长，落盘不出现浮点尾巴 */
export function roundMm(value: number): number {
  return Math.round(value * 10) / 10
}

export function ptToMm(pt: number): number {
  return (pt * 25.4) / 72
}

export function clampFontSizePt(value: number): number {
  if (!Number.isFinite(value)) return PAGE_ELEMENTS.fontSizePt
  return Math.min(PAGE_ELEMENTS.maxFontSizePt, Math.max(PAGE_ELEMENTS.minFontSizePt, Math.round(value)))
}

/**
 * 把照片矩形收敛进显示区：先按照片宽高比重算高，再整体缩放到能放下，最后平移回边界内。
 * `aspect` 是显示尺寸的宽高比（AGENTS.md §6.3），任何缩放都不改变它。
 */
export function clampPhotoRect(rect: RectMm, aspect: number, area: AreaMm): { rect: RectMm; changed: boolean } {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
  const maxWidth = Math.max(1, area.w)
  const maxHeight = Math.max(1, area.h)
  let width = Math.min(Math.max(rect.w, PAGE_ELEMENTS.photoMinWidthMm), maxWidth)
  let height = width / safeAspect
  if (height > maxHeight) {
    height = maxHeight
    width = height * safeAspect
  }
  // 极小显示区（边距接近半页）时仍保证正数尺寸，交给页面裁剪
  width = Math.max(1, Math.min(width, maxWidth))
  height = Math.max(1, Math.min(height, maxHeight))
  const x = Math.min(Math.max(rect.x, 0), Math.max(0, maxWidth - width))
  const y = Math.min(Math.max(rect.y, 0), Math.max(0, maxHeight - height))
  const next = { x: roundMm(x), y: roundMm(y), w: roundMm(width), h: roundMm(height) }
  return {
    rect: next,
    changed: next.x !== rect.x || next.y !== rect.y || next.w !== rect.w || next.h !== rect.h
  }
}

/** 描述文字框只约束左上角与宽度；高度由内容决定，不落盘 */
export function clampTextRect(rect: TextRectMm, area: AreaMm): { rect: TextRectMm; changed: boolean } {
  const maxWidth = Math.max(1, area.w)
  const width = Math.max(10, Math.min(rect.w, maxWidth))
  const x = Math.min(Math.max(rect.x, 0), Math.max(0, maxWidth - width))
  const y = Math.min(
    Math.max(rect.y, 0),
    Math.max(0, area.h - PAGE_ELEMENTS.minTextHeightMm)
  )
  const next = { x: roundMm(x), y: roundMm(y), w: roundMm(width) }
  return { rect: next, changed: next.x !== rect.x || next.y !== rect.y || next.w !== rect.w }
}

/**
 * 拖动描述框时的轴对称吸附（编辑器交互）：中心离目标中心不超过阈值就横向对齐。
 * 只改 x，y 仍是拖动结果；目标中心由调用方给出（当前页上同一张照片的中心）。
 */
export function snapTextCenterX(rect: TextRectMm, targetCenterX: number, thresholdMm: number): TextRectMm {
  if (!Number.isFinite(targetCenterX)) return rect
  if (Math.abs(rect.x + rect.w / 2 - targetCenterX) > thresholdMm) return rect
  return { ...rect, x: roundMm(targetCenterX - rect.w / 2) }
}

export function isPhotoRectValid(rect: RectMm, aspect: number, area: AreaMm): boolean {
  return !clampPhotoRect(rect, aspect, area).changed
}

export function isTextRectValid(rect: TextRectMm, area: AreaMm): boolean {
  return !clampTextRect(rect, area).changed
}
