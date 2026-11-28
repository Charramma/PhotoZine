import { describe, expect, it } from 'vitest'
import { makeDocument, makePhotoList, nextPageId } from '../project/__fixtures__/document'
import type { PageItem, PageText, ProjectDocument } from '../project/schema'
import { templateSchema } from '../template/schema'
import editorialWhiteJson from '../../../../resources/templates/editorial-white.json'
import { defaultExportFileName } from './naming'
import { choosePrintTier, PRINT_MAX_LONG_EDGE, printNeedPxByPhoto } from './printTiers'
import { exportPages, summarizeExport } from './summary'

const template = templateSchema.parse(editorialWhiteJson)
const photos = makePhotoList(8)

const slot = (photoId: string | null) => ({ photoId, focus: { x: 0.5, y: 0.5 } })

function page(patternId: string, photoIds: readonly (string | null)[], texts: PageText[] = []): PageItem {
  return { id: nextPageId(), patternId, locked: false, slots: photoIds.map(slot), texts }
}

function documentWith(pages: PageItem[], patch: Partial<ProjectDocument> = {}): ProjectDocument {
  return makeDocument({ photos, pages, ...patch })
}

const cover = () => page('cover-full', [photos[0]!.id], [{ key: 'title', kind: 'meta', metaField: 'name' }])

describe('choosePrintTier', () => {
  it('取首个不小于需求的离散档位，超过最大档位用原图', () => {
    expect(choosePrintTier(0)).toBe(1600)
    expect(choosePrintTier(1600)).toBe(1600)
    expect(choosePrintTier(1601)).toBe(2480)
    expect(choosePrintTier(2480)).toBe(2480)
    expect(choosePrintTier(2481)).toBe(3200)
    expect(choosePrintTier(3200)).toBe(3200)
    expect(choosePrintTier(3201)).toBe('original')
  })
})

describe('printNeedPxByPhoto', () => {
  it('按槽位宽度求 300DPI 需求，同一照片取所有页面里的最大值', () => {
    const document = documentWith([
      cover(),
      page('hero-side', [photos[1]!.id]),
      page('pair-stack', [photos[1]!.id, photos[2]!.id]),
      page('essay', [photos[3]!.id])
    ])

    const needs = printNeedPxByPhoto(document, template)

    // 封面与长文版式都是 210mm 满版 → 2480px 档；hero-side 126mm → 1488px
    expect(needs.get(photos[0]!.id)).toBeCloseTo(210 * (300 / 25.4), 3)
    expect(needs.get(photos[1]!.id)).toBeCloseTo(166 * (300 / 25.4), 3)
    expect(needs.get(photos[3]!.id)).toBeCloseTo(210 * (300 / 25.4), 3)
    expect(choosePrintTier(needs.get(photos[0]!.id)!)).toBe(2480)
    expect(choosePrintTier(needs.get(photos[1]!.id)!)).toBe(2480)
  })

  it('没被任何页引用的照片不给结果', () => {
    const document = documentWith([page('hero-side', [photos[0]!.id])])

    expect(printNeedPxByPhoto(document, template).has(photos[2]!.id)).toBe(false)
  })
})

describe('exportPages', () => {
  it('不含封面时过滤所有封面版式页，其余顺序不变', () => {
    const document = documentWith(
      [cover(), page('hero-side', [photos[1]!.id]), page('essay', [photos[2]!.id])],
      { export: { quality: 'dpi300', includeCover: false } }
    )

    const pages = exportPages(document, template)

    expect(pages.map((item) => item.patternId)).toEqual(['hero-side', 'essay'])
  })

  it('含封面时原样返回文档页', () => {
    const document = documentWith([cover(), page('hero-side', [photos[1]!.id])])

    expect(exportPages(document, template)).toBe(document.pages)
  })
})

describe('summarizeExport', () => {
  it('页数与去重后的照片数来自导出页，屏幕档的估算体积低于 300DPI 档', () => {
    const pages = [cover(), page('hero-side', [photos[1]!.id]), page('pair-stack', [photos[2]!.id, photos[3]!.id])]
    const screen = summarizeExport(documentWith(pages, { export: { quality: 'screen', includeCover: true } }), template)
    const print = summarizeExport(documentWith(pages, { export: { quality: 'dpi300', includeCover: true } }), template)

    expect(screen.pages).toBe(3)
    expect(screen.photos).toBe(4)
    expect(screen.bytesHigh).toBeLessThan(print.bytesLow)
  })

  it('截断页与缺失照片进入警告清单，页码按导出页 1 起算', () => {
    const pages = [
      cover(),
      page('hero-side', [photos[1]!.id], [
        { key: 'body', kind: 'photo-description', photoId: photos[1]!.id, overflowApplied: 'clip' }
      ]),
      page('pair-stack', [photos[2]!.id, photos[3]!.id])
    ]

    const summary = summarizeExport(documentWith(pages), template, [photos[3]!.id])

    const clip = summary.warnings.find((warning) => warning.kind === 'clip')
    const missing = summary.warnings.find((warning) => warning.kind === 'missing')
    expect(clip?.pages).toEqual([2])
    expect(clip?.message).toContain('第 2 页')
    expect(missing?.pages).toEqual([3])
    expect(missing?.message).toContain('1 页')
  })

  it('体积超过 100MB 时给出可执行建议，而不是只报错', () => {
    const large = makePhotoList(
      12,
      Array.from({ length: 12 }, () => ({ displayWidth: 12000, displayHeight: 9000, aspect: 4 / 3 }))
    )
    const pages = large.map((photo) => page('essay', [photo.id]))
    const document = makeDocument({ photos: large, pages, export: { quality: 'original', includeCover: true } })

    const summary = summarizeExport(document, template)

    expect(summary.bytesHigh / (1024 * 1024)).toBeGreaterThan(100)
    expect(summary.warnings.some((warning) => warning.kind === 'size' && warning.message.includes('屏幕档'))).toBe(true)
  })
})

describe('defaultExportFileName', () => {
  it('项目名 + 本地时间戳，扩展名固定 .pdf', () => {
    expect(defaultExportFileName('夏日纪行', new Date(2026, 4, 2, 9, 5, 7))).toBe('夏日纪行-20260502-090507.pdf')
  })
})

describe('PRINT_MAX_LONG_EDGE', () => {
  it('由 40MP 预算折算而来，不做精确像素档位', () => {
    expect(PRINT_MAX_LONG_EDGE).toBe(6324)
  })
})
