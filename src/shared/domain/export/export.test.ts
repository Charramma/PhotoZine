import { describe, expect, it } from 'vitest'
import { PRINT_DERIVED } from '../constants'
import { makeDocument, makePhotoList } from '../project/__fixtures__/document'
import type { PageItem } from '../project/schema'
import { choosePrintTier, printNeedPxByPhoto } from './printTiers'
import { estimateExportBytes, summarizeExport } from './summary'

const pageWithPhoto = (photoId: string, widthMm = 80): PageItem => ({
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  elements: [
    { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', kind: 'photo', photoId, rect: { x: 10, y: 10, w: widthMm, h: widthMm / (4 / 3) } }
  ]
})

describe('printNeedPxByPhoto', () => {
  it('按每张照片在所有页面里的最大宽度求需求像素', () => {
    const photos = makePhotoList(2)
    const document = makeDocument({
      photos,
      pages: [
        pageWithPhoto(photos[0]!.id, 80),
        pageWithPhoto(photos[0]!.id, 120),
        pageWithPhoto(photos[1]!.id, 50)
      ]
    })
    const needs = printNeedPxByPhoto(document)
    expect(needs.get(photos[0]!.id)).toBeCloseTo(120 * PRINT_DERIVED.pxPerMm)
    expect(needs.get(photos[1]!.id)).toBeCloseTo(50 * PRINT_DERIVED.pxPerMm)
  })

  it('没进版面的照片没有需求', () => {
    const document = makeDocument({ pages: [] })
    expect(printNeedPxByPhoto(document).size).toBe(0)
  })
})

describe('choosePrintTier', () => {
  it('取第一个够用的离散档位，超过最大档用原图', () => {
    expect(choosePrintTier(1)).toBe(PRINT_DERIVED.tiersPx[0])
    expect(choosePrintTier(PRINT_DERIVED.tiersPx[0])).toBe(PRINT_DERIVED.tiersPx[0])
    expect(choosePrintTier(PRINT_DERIVED.tiersPx[0] + 1)).toBe(PRINT_DERIVED.tiersPx[1])
    expect(choosePrintTier(99999)).toBe('original')
  })
})

describe('summarizeExport', () => {
  it('导出全部页面，照片按出现次数去重计数', () => {
    const photos = makePhotoList(2)
    const document = makeDocument({
      photos,
      pages: [pageWithPhoto(photos[0]!.id), pageWithPhoto(photos[0]!.id), pageWithPhoto(photos[1]!.id)]
    })
    const summary = summarizeExport(document)
    expect(summary.pages).toBe(3)
    expect(summary.photos).toBe(2)
    expect(summary.bytesHigh).toBeGreaterThan(summary.bytesLow)
  })

  it('画质越高预计体积越大', () => {
    const photos = makePhotoList(1)
    const document = makeDocument({ photos, pages: [pageWithPhoto(photos[0]!.id, 180)] })
    const screen = estimateExportBytes({ ...document, export: { quality: 'screen' } }, 'screen')
    const print = estimateExportBytes({ ...document, export: { quality: 'dpi300' } }, 'dpi300')
    expect(print.high).toBeGreaterThan(screen.high)
  })

  it('缺失原图按页汇总成一条警告', () => {
    const photos = makePhotoList(2)
    const document = makeDocument({
      photos,
      pages: [pageWithPhoto(photos[0]!.id), pageWithPhoto(photos[1]!.id)]
    })
    const summary = summarizeExport(document, [photos[1]!.id])
    const warning = summary.warnings.find((item) => item.kind === 'missing')
    expect(warning?.pages).toEqual([2])
  })

  it('空项目也能给出摘要，页数为 0', () => {
    const summary = summarizeExport(makeDocument({ photos: [], pages: [] }))
    expect(summary.pages).toBe(0)
    expect(summary.photos).toBe(0)
  })
})
