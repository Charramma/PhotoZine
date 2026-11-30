import { describe, expect, it } from 'vitest'
import { PAGE_A4, PAGE_ELEMENTS } from '../constants'
import {
  clampFontSizePt,
  clampPhotoRect,
  clampTextRect,
  displayArea,
  pageFrame,
  ptToMm,
  snapTextCenterX
} from './geometry'

const portrait = { orientation: 'portrait' as const, marginsMm: { top: 15, right: 15, bottom: 15, left: 15 } }

describe('pageFrame', () => {
  it('A4 纵向与横向互换长短边', () => {
    expect(pageFrame('portrait')).toEqual({ widthMm: PAGE_A4.widthMm, heightMm: PAGE_A4.heightMm })
    expect(pageFrame('landscape')).toEqual({ widthMm: PAGE_A4.heightMm, heightMm: PAGE_A4.widthMm })
  })
})

describe('displayArea', () => {
  it('显示区是页面减去四边距后的矩形', () => {
    expect(displayArea(portrait)).toEqual({ x: 15, y: 15, w: 180, h: 267 })
  })

  it('边距超范围时先收敛到上限，显示区保持非负', () => {
    const area = displayArea({ orientation: 'landscape', marginsMm: { top: 200, right: 0, bottom: 200, left: 0 } })
    expect(area.h).toBe(PAGE_A4.widthMm - 120)
    expect(area.w).toBe(PAGE_A4.heightMm)
  })
})

describe('snapTextCenterX', () => {
  it('中心进入阈值时对齐目标中心', () => {
    expect(snapTextCenterX({ x: 51, y: 20, w: 100 }, 100, 1.5)).toEqual({ x: 50, y: 20, w: 100 })
  })

  it('中心在阈值外保持拖动结果', () => {
    const rect = { x: 48, y: 20, w: 100 }
    expect(snapTextCenterX(rect, 100, 1.5)).toBe(rect)
  })

  it('按矩形宽度对齐中心，而不是把左上角对到目标中心', () => {
    expect(snapTextCenterX({ x: 69, y: 20, w: 60 }, 100, 1.5)).toEqual({ x: 70, y: 20, w: 60 })
  })
})

describe('clampPhotoRect', () => {
  const area = { x: 0, y: 0, w: 180, h: 267 }

  it('越界时平移回显示区，尺寸不变', () => {
    const result = clampPhotoRect({ x: 160, y: 250, w: 80, h: 60 }, 4 / 3, area)
    expect(result.changed).toBe(true)
    expect(result.rect).toEqual({ x: 100, y: 207, w: 80, h: 60 })
  })

  it('高度按宽高比重算；放不下时整体等比缩小', () => {
    const tooWide = clampPhotoRect({ x: 0, y: 0, w: 180, h: 10 }, 4 / 3, area)
    expect(tooWide.rect.w).toBe(180)
    expect(tooWide.rect.h).toBe(135)
  })

  it('矩形本来就在界内且比例正确时 changed 为 false', () => {
    const result = clampPhotoRect({ x: 10, y: 10, w: 80, h: 60 }, 4 / 3, area)
    expect(result.changed).toBe(false)
  })

  it('过小的照片仍保留可操作的最小宽度', () => {
    const result = clampPhotoRect({ x: 0, y: 0, w: 1, h: 1 }, 1, area)
    expect(result.rect.w).toBe(PAGE_ELEMENTS.photoMinWidthMm)
  })
})

describe('clampTextRect', () => {
  const area = { x: 0, y: 0, w: 180, h: 267 }

  it('宽度不超过显示区，位置回到界内', () => {
    const result = clampTextRect({ x: 170, y: 300, w: 200 }, area)
    expect(result.rect.w).toBe(180)
    expect(result.rect.x).toBe(0)
    expect(result.rect.y).toBe(area.h - PAGE_ELEMENTS.minTextHeightMm)
  })

  it('界内且宽度合法时 changed 为 false', () => {
    expect(clampTextRect({ x: 10, y: 10, w: 80 }, area).changed).toBe(false)
  })
})

describe('字号与单位', () => {
  it('pt 转 mm', () => {
    expect(ptToMm(72)).toBeCloseTo(25.4)
  })

  it('字号按上下限取整', () => {
    expect(clampFontSizePt(2)).toBe(PAGE_ELEMENTS.minFontSizePt)
    expect(clampFontSizePt(99)).toBe(PAGE_ELEMENTS.maxFontSizePt)
    expect(clampFontSizePt(9.6)).toBe(10)
  })
})
