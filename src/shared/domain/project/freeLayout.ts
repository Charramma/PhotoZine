import { PAGE_ELEMENTS } from '../constants'
import {
  clampFontSizePt,
  clampMargins,
  clampPhotoRect,
  clampTextRect,
  displayArea,
  roundMm,
  type AreaMm
} from '../page/geometry'
import type {
  DescriptionElement,
  PageItem,
  PhotoElement,
  ProjectDocument,
  ProjectLayout
} from './schema'

/**
 * 自由版面的文档级写实现（FR-LAYOUT-01…05）：加页、放照片、移动、等比缩放、删除元素、
 * 改描述字体与页面设置。纯函数、只动目标键；没有变化一律返回 null，命令入口据此不标脏、不写盘。
 *
 * 所有几何都相对显示区并在这里收敛（`page/geometry.ts`）；界面只传指针意图，不自己裁边界。
 */

type NewId = () => string

const areaOf = (document: ProjectDocument): AreaMm => displayArea(document.layout)
const aspectsOf = (document: ProjectDocument): ReadonlyMap<string, number> =>
  new Map(document.photos.map((photo) => [photo.id, photo.aspect]))

const withPage = (document: ProjectDocument, pageId: string, page: PageItem): ProjectDocument => ({
  ...document,
  pages: document.pages.map((candidate) => (candidate.id === pageId ? page : candidate))
})

/** 新增空白页（FR-LAYOUT-01）：页面顺序就是数组顺序，不存序号 */
export function addPage(document: ProjectDocument, newId: NewId): ProjectDocument {
  return { ...document, pages: [...document.pages, { id: newId(), elements: [] }] }
}

export interface PointMm {
  x: number
  y: number
}

/**
 * 从素材区放入一张照片（FR-LAYOUT-02）：按显示区比例给初始宽度，落点即照片中心；
 * 同页还没有这张照片的描述时，顺带在照片下方生成一个描述元素，用户可直接双击写文字。
 */
export function placePhoto(
  document: ProjectDocument,
  pageId: string,
  photoId: string,
  center: PointMm,
  newId: NewId
): ProjectDocument | null {
  const page = document.pages.find((candidate) => candidate.id === pageId)
  const photo = document.photos.find((candidate) => candidate.id === photoId)
  if (page === undefined || photo === undefined) return null

  const area = areaOf(document)
  const maxWidth = area.w * PAGE_ELEMENTS.photoWidthRatio
  const maxHeight = area.h * PAGE_ELEMENTS.photoMaxHeightRatio
  let width = maxWidth
  let height = width / photo.aspect
  if (height > maxHeight) {
    height = maxHeight
    width = height * photo.aspect
  }
  const photoRect = clampPhotoRect(
    { x: center.x - width / 2, y: center.y - height / 2, w: width, h: height },
    photo.aspect,
    area
  ).rect

  const elements: ProjectDocument['pages'][number]['elements'] = [
    ...page.elements,
    { id: newId(), kind: 'photo', photoId, rect: photoRect }
  ]
  const hasDescription = page.elements.some(
    (element) => element.kind === 'description' && element.photoId === photoId
  )
  if (!hasDescription) {
    const textRect = clampTextRect(
      {
        x: photoRect.x,
        y: photoRect.y + photoRect.h + PAGE_ELEMENTS.descriptionGapMm,
        w: photoRect.w * PAGE_ELEMENTS.descriptionWidthRatio
      },
      area
    ).rect
    elements.push({
      id: newId(),
      kind: 'description',
      photoId,
      rect: textRect,
      fontFamily: 'PZ Serif',
      fontSizePt: PAGE_ELEMENTS.fontSizePt
    })
  }

  return withPage(document, pageId, { ...page, elements })
}

/**
 * 移动元素（FR-LAYOUT-03）：照片保持尺寸，描述保持宽度；越界由几何层平移回显示区。
 */
export function moveElement(
  document: ProjectDocument,
  pageId: string,
  elementId: string,
  position: PointMm
): ProjectDocument | null {
  const page = document.pages.find((candidate) => candidate.id === pageId)
  const element = page?.elements.find((candidate) => candidate.id === elementId)
  if (page === undefined || element === undefined || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
    return null
  }
  const area = areaOf(document)
  if (element.kind === 'photo') {
    const clamped = clampPhotoRect(
      { ...element.rect, x: position.x, y: position.y },
      aspectsOf(document).get(element.photoId) ?? 1,
      area
    ).rect
    if (clamped.x === element.rect.x && clamped.y === element.rect.y) return null
    return withPage(document, pageId, replaceElement(page, elementId, { ...element, rect: clamped }))
  }
  const clamped = clampTextRect({ ...element.rect, x: position.x, y: position.y }, area).rect
  if (clamped.x === element.rect.x && clamped.y === element.rect.y) return null
  return withPage(document, pageId, replaceElement(page, elementId, { ...element, rect: clamped }))
}

/** 等比缩放照片（FR-LAYOUT-03）：只接受新的左上角与宽度，高由照片比例派生 */
export function resizePhotoElement(
  document: ProjectDocument,
  pageId: string,
  elementId: string,
  rect: { x: number; y: number; w: number }
): ProjectDocument | null {
  const page = document.pages.find((candidate) => candidate.id === pageId)
  const element = page?.elements.find((candidate) => candidate.id === elementId)
  if (page === undefined || element === undefined || element.kind !== 'photo') return null
  const aspect = aspectsOf(document).get(element.photoId) ?? 1
  const clamped = clampPhotoRect(
    { x: rect.x, y: rect.y, w: rect.w, h: rect.w / aspect },
    aspect,
    areaOf(document)
  ).rect
  if (
    clamped.x === element.rect.x &&
    clamped.y === element.rect.y &&
    clamped.w === element.rect.w &&
    clamped.h === element.rect.h
  ) {
    return null
  }
  return withPage(document, pageId, replaceElement(page, elementId, { ...element, rect: clamped }))
}

/** 调整描述文字框（FR-LAYOUT-03）：高度随内容自适应，只接受左上角与宽度 */
export function resizeDescriptionElement(
  document: ProjectDocument,
  pageId: string,
  elementId: string,
  rect: { x: number; y: number; w: number }
): ProjectDocument | null {
  const page = document.pages.find((candidate) => candidate.id === pageId)
  const element = page?.elements.find((candidate) => candidate.id === elementId)
  if (page === undefined || element === undefined || element.kind !== 'description') return null
  const clamped = clampTextRect({ x: rect.x, y: rect.y, w: rect.w }, areaOf(document)).rect
  if (clamped.x === element.rect.x && clamped.y === element.rect.y && clamped.w === element.rect.w) return null
  return withPage(document, pageId, replaceElement(page, elementId, { ...element, rect: clamped }))
}

/** 删除元素（FR-LAYOUT-05）：只把照片/描述从这一页拿掉，照片本身仍在素材区 */
export function removeElement(document: ProjectDocument, pageId: string, elementId: string): ProjectDocument | null {
  const page = document.pages.find((candidate) => candidate.id === pageId)
  if (page === undefined || !page.elements.some((element) => element.id === elementId)) return null
  return withPage(document, pageId, {
    ...page,
    elements: page.elements.filter((element) => element.id !== elementId)
  })
}

/** 描述字体（FR-DESC-03）：字号按上下限取整，字体族由契约枚举约束 */
export function setDescriptionTypography(
  document: ProjectDocument,
  pageId: string,
  elementId: string,
  patch: { fontFamily?: DescriptionElement['fontFamily']; fontSizePt?: number }
): ProjectDocument | null {
  const page = document.pages.find((candidate) => candidate.id === pageId)
  const element = page?.elements.find((candidate) => candidate.id === elementId)
  if (page === undefined || element === undefined || element.kind !== 'description') return null
  const fontFamily = patch.fontFamily ?? element.fontFamily
  const fontSizePt = clampFontSizePt(patch.fontSizePt ?? element.fontSizePt)
  if (fontFamily === element.fontFamily && fontSizePt === element.fontSizePt) return null
  return withPage(document, pageId, replaceElement(page, elementId, { ...element, fontFamily, fontSizePt }))
}

/** 给页面上已有照片补一个描述元素（用户删掉描述后可从工具条重新加回） */
export function addDescriptionElement(
  document: ProjectDocument,
  pageId: string,
  photoId: string,
  newId: NewId
): ProjectDocument | null {
  const page = document.pages.find((candidate) => candidate.id === pageId)
  if (page === undefined || !document.photos.some((photo) => photo.id === photoId)) return null
  if (page.elements.some((element) => element.kind === 'description' && element.photoId === photoId)) return null

  const area = areaOf(document)
  const anchor = page.elements.find(
    (element): element is PhotoElement => element.kind === 'photo' && element.photoId === photoId
  )
  const rect = clampTextRect(
    anchor === undefined
      ? { x: PAGE_ELEMENTS.descriptionGapMm, y: PAGE_ELEMENTS.descriptionGapMm, w: area.w * 0.6 }
      : {
          x: anchor.rect.x,
          y: anchor.rect.y + anchor.rect.h + PAGE_ELEMENTS.descriptionGapMm,
          w: anchor.rect.w
        },
    area
  ).rect

  return withPage(document, pageId, {
    ...page,
    elements: [
      ...page.elements,
      {
        id: newId(),
        kind: 'description',
        photoId,
        rect,
        fontFamily: 'PZ Serif',
        fontSizePt: PAGE_ELEMENTS.fontSizePt
      }
    ]
  })
}

export interface LayoutPatch {
  orientation?: ProjectLayout['orientation']
  marginsMm?: Partial<ProjectLayout['marginsMm']>
  showPageNumbers?: boolean
}

/**
 * 页面设置（FR-LAYOUT-04）：朝向、四边距与页码是项目级唯一设置，所有页面共用。
 * 朝向或边距变化后，所有元素按新显示区重新收敛，避免切横版后一半内容跑出页面。
 */
export function applyLayoutSettings(
  document: ProjectDocument,
  patch: LayoutPatch
): ProjectDocument | null {
  const orientation = patch.orientation ?? document.layout.orientation
  const margins = clampMargins({ ...document.layout.marginsMm, ...patch.marginsMm })
  const showPageNumbers = patch.showPageNumbers ?? document.layout.showPageNumbers
  if (
    orientation === document.layout.orientation &&
    margins.top === document.layout.marginsMm.top &&
    margins.right === document.layout.marginsMm.right &&
    margins.bottom === document.layout.marginsMm.bottom &&
    margins.left === document.layout.marginsMm.left &&
    showPageNumbers === document.layout.showPageNumbers
  ) {
    return null
  }

  const layout: ProjectLayout = { orientation, marginsMm: margins, showPageNumbers }
  const area = displayArea(layout)
  const aspects = aspectsOf(document)
  const pages = document.pages.map((page) => ({
    ...page,
    elements: page.elements.map((element) => {
      if (element.kind === 'photo') {
        return {
          ...element,
          rect: clampPhotoRect(element.rect, aspects.get(element.photoId) ?? 1, area).rect
        }
      }
      return { ...element, rect: clampTextRect(element.rect, area).rect }
    })
  }))
  return { ...document, layout, pages }
}

/** 界面拖动时也要把毫米坐标收敛到一位小数，避免落盘出现 12.300000000000001 */
export function roundPoint(point: PointMm): PointMm {
  return { x: roundMm(point.x), y: roundMm(point.y) }
}

function replaceElement(page: PageItem, elementId: string, next: PageItem['elements'][number]): PageItem {
  return {
    ...page,
    elements: page.elements.map((element) => (element.id === elementId ? next : element))
  }
}
