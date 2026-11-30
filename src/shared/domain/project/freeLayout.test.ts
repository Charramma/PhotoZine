import { describe, expect, it } from 'vitest'
import { PAGE_ELEMENTS } from '../constants'
import { displayArea } from '../page/geometry'
import { makeDocument, makePage, makePhoto, nextElementId, nextPageId } from './__fixtures__/document'
import {
  addDescriptionElement,
  addPage,
  applyLayoutSettings,
  moveElement,
  placePhoto,
  removeElement,
  resizeDescriptionElement,
  resizePhotoElement,
  setDescriptionTypography
} from './freeLayout'
import type { PhotoElement, ProjectDocument } from './schema'

const withPage = (document: ProjectDocument = makeDocument()): ProjectDocument => ({
  ...document,
  pages: [makePage(0)]
})

const firstPage = (document: ProjectDocument) => document.pages[0]!

describe('addPage', () => {
  it('追加空白页，顺序就是数组顺序', () => {
    const document = addPage(makeDocument(), nextPageId)
    expect(document.pages).toHaveLength(1)
    expect(document.pages[0]?.elements).toEqual([])
  })
})

describe('placePhoto', () => {
  it('按落点放置照片，并在下方生成描述元素', () => {
    const base = withPage()
    const photo = base.photos[0]!
    const area = displayArea(base.layout)
    const next = placePhoto(base, base.pages[0]!.id, photo.id, { x: area.w / 2, y: area.h / 2 }, nextElementId)!

    const page = firstPage(next)
    const photoElement = page.elements.find((element) => element.kind === 'photo')
    const description = page.elements.find((element) => element.kind === 'description')
    expect(photoElement?.kind).toBe('photo')
    expect(description?.kind).toBe('description')
    if (photoElement === undefined || description === undefined) return
    expect(photoElement.rect.w).toBeLessThanOrEqual(area.w)
    expect(photoElement.rect.h).toBeCloseTo(photoElement.rect.w / photo.aspect, 5)
    expect(description.rect.x).toBe(photoElement.rect.x)
    expect(description.rect.y).toBe(photoElement.rect.y + photoElement.rect.h + PAGE_ELEMENTS.descriptionGapMm)
    expect(description.fontSizePt).toBe(PAGE_ELEMENTS.fontSizePt)
  })

  it('落点在显示区外时把照片收回界内', () => {
    const base = withPage()
    const next = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 9999, y: -9999 }, nextElementId)!
    const element = next.pages[0]!.elements.find((candidate) => candidate.kind === 'photo')!
    const area = displayArea(next.layout)
    expect(element.rect.x + element.rect.w).toBeLessThanOrEqual(area.w)
    expect(element.rect.y).toBe(0)
  })

  it('同页已有这张照片的描述时不重复生成', () => {
    const base = withPage()
    const photoId = base.photos[0]!.id
    const once = placePhoto(base, base.pages[0]!.id, photoId, { x: 50, y: 50 }, nextElementId)!
    const twice = placePhoto(once, once.pages[0]!.id, photoId, { x: 60, y: 60 }, nextElementId)!
    expect(twice.pages[0]!.elements.filter((element) => element.kind === 'description')).toHaveLength(1)
  })

  it('页面或照片不存在时返回 null', () => {
    expect(placePhoto(makeDocument(), '00000000-0000-4000-8000-000000000099', makePhoto(0).id, { x: 0, y: 0 }, nextElementId)).toBeNull()
    const base = withPage()
    expect(placePhoto(base, base.pages[0]!.id, '00000000-0000-4000-8000-000000000099', { x: 0, y: 0 }, nextElementId)).toBeNull()
  })
})

describe('moveElement 与 resizePhotoElement', () => {
  it('移动照片只改位置，尺寸不变；越界被收回', () => {
    const base = withPage()
    const placed = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 80, y: 80 }, nextElementId)!
    const photo = placed.pages[0]!.elements.find((element): element is PhotoElement => element.kind === 'photo')!
    const moved = moveElement(placed, placed.pages[0]!.id, photo.id, { x: 9999, y: 9999 })!
    const next = moved.pages[0]!.elements.find((element): element is PhotoElement => element.id === photo.id)!
    expect(next.rect.w).toBe(photo.rect.w)
    expect(next.rect.h).toBe(photo.rect.h)
    expect(next.rect.x + next.rect.w).toBeLessThanOrEqual(displayArea(moved.layout).w)
  })

  it('位置没变时返回 null', () => {
    const base = withPage()
    const placed = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 80, y: 80 }, nextElementId)!
    const photo = placed.pages[0]!.elements.find((element): element is PhotoElement => element.kind === 'photo')!
    expect(moveElement(placed, placed.pages[0]!.id, photo.id, { x: photo.rect.x, y: photo.rect.y })).toBeNull()
  })

  it('缩放照片时高度按宽高比派生', () => {
    const base = withPage()
    const photo = base.photos[0]!
    const placed = placePhoto(base, base.pages[0]!.id, photo.id, { x: 80, y: 80 }, nextElementId)!
    const element = placed.pages[0]!.elements.find((candidate): candidate is PhotoElement => candidate.kind === 'photo')!
    const resized = resizePhotoElement(placed, placed.pages[0]!.id, element.id, { x: 10, y: 10, w: 60 })!
    const next = resized.pages[0]!.elements.find((candidate): candidate is PhotoElement => candidate.id === element.id)!
    expect(next.rect.w).toBe(60)
    expect(next.rect.h).toBeCloseTo(60 / photo.aspect, 5)
  })
})

describe('resizeDescriptionElement', () => {
  it('只改描述框的左上角与宽度，不影响照片元素', () => {
    const base = withPage()
    const placed = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 80, y: 80 }, nextElementId)!
    const description = placed.pages[0]!.elements.find((element) => element.kind === 'description')!
    const photo = placed.pages[0]!.elements.find((element) => element.kind === 'photo')!
    const resized = resizeDescriptionElement(placed, placed.pages[0]!.id, description.id, {
      x: 12,
      y: description.rect.y,
      w: 70
    })!
    const updated = resized.pages[0]!.elements.find((element) => element.id === description.id)!
    const untouched = resized.pages[0]!.elements.find((element) => element.id === photo.id)!
    expect(updated.kind === 'description' && updated.rect).toEqual({ x: 12, y: description.rect.y, w: 70 })
    expect(untouched).toEqual(photo)
  })

  it('宽度收敛在显示区内，没变化时返回 null', () => {
    const base = withPage()
    const placed = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 80, y: 80 }, nextElementId)!
    const description = placed.pages[0]!.elements.find((element) => element.kind === 'description')!
    const area = displayArea(placed.layout)
    const widened = resizeDescriptionElement(placed, placed.pages[0]!.id, description.id, {
      x: 0,
      y: description.rect.y,
      w: area.w + 50
    })!
    const rect = widened.pages[0]!.elements.find((element) => element.id === description.id)!.rect
    expect(rect.w).toBe(area.w)
    expect(rect.x).toBe(0)
    expect(resizeDescriptionElement(placed, placed.pages[0]!.id, description.id, description.rect)).toBeNull()
  })

  it('照片元素或缺失元素不会被当成描述框调整', () => {
    const base = withPage()
    const placed = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 80, y: 80 }, nextElementId)!
    const photo = placed.pages[0]!.elements.find((element) => element.kind === 'photo')!
    expect(resizeDescriptionElement(placed, placed.pages[0]!.id, photo.id, { x: 0, y: 0, w: 30 })).toBeNull()
    expect(resizeDescriptionElement(placed, placed.pages[0]!.id, 'missing', { x: 0, y: 0, w: 30 })).toBeNull()
  })
})

describe('setDescriptionTypography 与 removeElement', () => {
  it('改字体族与字号，字号被收敛到上下限', () => {
    const base = withPage()
    const placed = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 80, y: 80 }, nextElementId)!
    const description = placed.pages[0]!.elements.find((element) => element.kind === 'description')!
    const next = setDescriptionTypography(placed, placed.pages[0]!.id, description.id, { fontSizePt: 999 })!
    const updated = next.pages[0]!.elements.find((element) => element.id === description.id)!
    expect(updated.kind === 'description' && updated.fontSizePt).toBe(PAGE_ELEMENTS.maxFontSizePt)
  })

  it('没有变化时返回 null', () => {
    const base = withPage()
    const placed = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 80, y: 80 }, nextElementId)!
    const description = placed.pages[0]!.elements.find((element) => element.kind === 'description')!
    expect(setDescriptionTypography(placed, placed.pages[0]!.id, description.id, {})).toBeNull()
  })

  it('删除元素只影响这一页，照片仍在素材区', () => {
    const base = withPage()
    const placed = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 80, y: 80 }, nextElementId)!
    const element = placed.pages[0]!.elements[0]!
    const next = removeElement(placed, placed.pages[0]!.id, element.id)!
    expect(next.pages[0]!.elements).toHaveLength(1)
    expect(next.photos).toHaveLength(base.photos.length)
  })
})

describe('addDescriptionElement', () => {
  it('给已有照片补回描述，已有描述时不重复添加', () => {
    const base = withPage()
    const placed = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 80, y: 80 }, nextElementId)!
    const description = placed.pages[0]!.elements.find((element) => element.kind === 'description')!
    expect(addDescriptionElement(placed, placed.pages[0]!.id, base.photos[0]!.id, nextElementId)).toBeNull()

    const withoutDescription = removeElement(placed, placed.pages[0]!.id, description.id)!
    const restored = addDescriptionElement(withoutDescription, placed.pages[0]!.id, base.photos[0]!.id, nextElementId)!
    expect(restored.pages[0]!.elements.filter((element) => element.kind === 'description')).toHaveLength(1)
  })
})

describe('applyLayoutSettings', () => {
  it('切横版后所有元素重新收敛到新显示区', () => {
    const base = withPage()
    const placed = placePhoto(base, base.pages[0]!.id, base.photos[0]!.id, { x: 80, y: 80 }, nextElementId)!
    const next = applyLayoutSettings(placed, { orientation: 'landscape', marginsMm: { top: 20, left: 20, right: 20, bottom: 20 } })!
    const area = displayArea(next.layout)
    for (const element of next.pages[0]!.elements) {
      expect(element.rect.x).toBeGreaterThanOrEqual(0)
      expect(element.rect.y).toBeGreaterThanOrEqual(0)
      expect(element.rect.x + element.rect.w).toBeLessThanOrEqual(area.w)
    }
  })

  it('设置没有变化时返回 null', () => {
    const base = makeDocument()
    expect(applyLayoutSettings(base, { showPageNumbers: base.layout.showPageNumbers })).toBeNull()
  })

  it('页码开关单独生效', () => {
    const base = makeDocument()
    const next = applyLayoutSettings(base, { showPageNumbers: false })!
    expect(next.layout.showPageNumbers).toBe(false)
  })
})
