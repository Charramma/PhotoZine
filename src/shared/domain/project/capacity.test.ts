import { describe, expect, it } from 'vitest'
import { TEXT_METRICS } from '@shared/domain/constants'
import type { Pattern } from '@shared/domain/template/schema'
import { PAGE_IDS, PHOTO_IDS, makeDocument } from './__fixtures__/document'
import { descriptionCapacityFor, estimateCapacity, truncateRichText, typesetChars } from './capacity'
import { richTextSchema, type RichText } from './schema'

/** 排版度量（总体设计稿 §4.2 按字计、§4.4 容量公式）：只测这两条口径，不测实现细节 */

const rich = (source: string): RichText => ({
  blocks: source.split('\n').map((line) => ({ runs: [{ text: line }] }))
})

describe('typesetChars', () => {
  it('中文按字计，一个字算一字', () => {
    expect(typesetChars(rich('海边的清晨'))).toBe(5)
  })

  it('拉丁字母按折算系数计', () => {
    expect(typesetChars(rich('abc'))).toBeCloseTo(3 * TEXT_METRICS.latinWeight, 10)
  })

  it('混排相加', () => {
    expect(typesetChars(rich('你好abc'))).toBeCloseTo(2 + 3 * TEXT_METRICS.latinWeight, 10)
  })

  it('全角标点与中文括注按字计', () => {
    expect(typesetChars(rich('，。、「」！'))).toBe(6)
  })

  it('假名与谚文按字计', () => {
    expect(typesetChars(rich('かなカク한글'))).toBe(6)
  })

  it('数字、拉丁空格与半角标点按折算计，省略号与破折号属歧义宽度也按折算计', () => {
    expect(typesetChars(rich('2026 年'))).toBeCloseTo(5 * TEXT_METRICS.latinWeight + 1, 10)
    expect(typesetChars(rich('——…'))).toBeCloseTo(3 * TEXT_METRICS.latinWeight, 10)
  })

  it('全角空格按字计', () => {
    expect(typesetChars(rich('　'))).toBe(1)
  })

  it('跨片段与跨段落累加', () => {
    const text: RichText = {
      blocks: [
        { runs: [{ text: '海边' }, { text: 'morning', bold: true }] },
        { runs: [{ text: '山', breakBefore: true }, { text: 'wind' }] }
      ]
    }
    expect(typesetChars(text)).toBeCloseTo(3 + 11 * TEXT_METRICS.latinWeight, 10)
    expect(richTextSchema.parse(text)).toBeDefined()
  })

  it('空描述是 0 字', () => {
    expect(typesetChars({ blocks: [] })).toBe(0)
  })

  it('代理对（生僻字）算一个字，不按 UTF-16 长度计', () => {
    expect(typesetChars(rich('𠮷野家'))).toBe(3)
  })
})

describe('estimateCapacity', () => {
  const frame = { widthMm: 80, heightMm: 20, sizeMm: 3.5, lineHeight: 1.6 }

  it('按 §4.4 公式取整：先算行列再乘松紧系数', () => {
    const cols = Math.floor(80 / 3.5)
    const rows = Math.floor(20 / (3.5 * 1.6))
    expect(estimateCapacity(frame)).toBe(Math.floor(cols * rows * TEXT_METRICS.packingFactor))
  })

  it('结果是整数，可直接与字数比较', () => {
    expect(Number.isInteger(estimateCapacity(frame))).toBe(true)
  })

  it('字号越大容量越小', () => {
    expect(estimateCapacity({ ...frame, sizeMm: 4 })).toBeLessThan(estimateCapacity(frame))
  })

  it('放不下一个字或一行时为 0', () => {
    expect(estimateCapacity({ ...frame, widthMm: 1 })).toBe(0)
    expect(estimateCapacity({ ...frame, heightMm: 1 })).toBe(0)
  })

  it('非正数尺寸不是合法文字块，返回 0', () => {
    expect(estimateCapacity({ ...frame, sizeMm: 0 })).toBe(0)
    expect(estimateCapacity({ ...frame, lineHeight: 0 })).toBe(0)
    expect(estimateCapacity({ ...frame, widthMm: -80 })).toBe(0)
  })

  it('非有限数值返回 0，不把 Infinity 当容量', () => {
    expect(estimateCapacity({ ...frame, widthMm: Number.POSITIVE_INFINITY })).toBe(0)
    expect(estimateCapacity({ ...frame, sizeMm: Number.NaN })).toBe(0)
  })
})

describe('truncateRichText', () => {
  it('装得下就原样返回，不加省略号', () => {
    const text = rich('海边的清晨')
    expect(truncateRichText(text, 5)).toBe(text)
    expect(truncateRichText(text, 99)).toBe(text)
  })

  it('按排版字数截断，省略号占上限里的最后一个字', () => {
    expect(truncateRichText(rich('海边的清晨'), 3)).toEqual({ blocks: [{ runs: [{ text: '海边…' }] }] })
  })

  it('拉丁字符按折算系数占位', () => {
    // 6 个拉丁字母 = 3.3 字 > 3；省略号预留一个字后只能留 3 个字母（1.65 字）
    expect(truncateRichText(rich('abcdef'), 3)).toEqual({ blocks: [{ runs: [{ text: 'abc…' }] }] })
  })

  it('截断点之后的段落整段丢弃，段落对齐保留', () => {
    const text: RichText = {
      blocks: [{ runs: [{ text: '海边' }] }, { align: 'center', runs: [{ text: '清晨的风' }] }]
    }
    expect(truncateRichText(text, 4)).toEqual({
      blocks: [{ runs: [{ text: '海边' }] }, { align: 'center', runs: [{ text: '清…' }] }]
    })
  })

  it('保留已留下片段的粗体、斜体与软换行标记', () => {
    const text: RichText = {
      blocks: [{ align: 'right', runs: [{ text: '海边', bold: true }, { text: '清晨的风', italic: true }] }]
    }
    expect(truncateRichText(text, 4)).toEqual({
      blocks: [{ align: 'right', runs: [{ text: '海边', bold: true }, { text: '清…', italic: true }] }]
    })
  })

  it('被整段丢掉的软换行不会留在结果里', () => {
    const text: RichText = { blocks: [{ runs: [{ text: '海' }, { text: '边清', breakBefore: true }] }] }
    expect(truncateRichText(text, 2)).toEqual({ blocks: [{ runs: [{ text: '海…' }] }] })
  })

  it('上限不足一个字时给一个纯省略号，没有上限则返回空契约', () => {
    expect(truncateRichText(rich('海边的清晨'), 1)).toEqual({ blocks: [{ runs: [{ text: '…' }] }] })
    expect(truncateRichText(rich('海边的清晨'), 0)).toEqual({ blocks: [] })
  })

  it('截断结果仍是合法的落盘契约', () => {
    const text: RichText = {
      blocks: [{ runs: [{ text: 'abc', bold: true }] }, { runs: [{ text: '清晨的风', italic: true }] }]
    }
    for (const maxChars of [1, 2, 3, 4, 5]) {
      expect(() => richTextSchema.parse(truncateRichText(text, maxChars))).not.toThrow()
    }
  })
})

describe('descriptionCapacityFor', () => {
  const pattern = (id: string, capacity: number): Pattern => ({
    id,
    name: '散文',
    role: 'content',
    pageSize: 'A4-portrait',
    slotCount: 1,
    slots: [
      {
        rect: { x: 0, y: 0, w: 100, h: 100 },
        accept: { orientations: ['landscape'] },
        fit: 'cover',
        allowEmpty: false
      }
    ],
    texts: [
      {
        key: 'desc',
        rect: { x: 0, y: 0, w: 80, h: 60 },
        styleRef: 'body',
        capacity,
        binding: { kind: 'photo-description', slotIndex: 0 }
      }
    ],
    allowRepeat: false,
    overflow: { steps: ['shrink'], minSizeMm: 8 }
  })

  const pageWith = (patternId: string, pageId: string, photoId: string) => ({
    id: pageId,
    patternId,
    locked: false,
    slots: [{ photoId, focus: { x: 0.5, y: 0.5 } }],
    texts: [{ kind: 'photo-description' as const, key: 'desc', photoId }]
  })

  it('取照片所在页绑定的文字块容量', () => {
    const document = makeDocument({ pages: [pageWith('essay', PAGE_IDS[0], PHOTO_IDS[0])] })
    expect(descriptionCapacityFor(document, [pattern('essay', 120)], PHOTO_IDS[0])).toBe(120)
  })

  it('描述为空、页里没有文字块时，仍按槽位给出容量提示', () => {
    const page = { ...pageWith('essay', PAGE_IDS[0], PHOTO_IDS[0]), texts: [] }
    expect(descriptionCapacityFor(makeDocument({ pages: [page] }), [pattern('essay', 120)], PHOTO_IDS[0])).toBe(120)
  })

  it('同一照片出现在多页时取最紧的容量', () => {
    const document = makeDocument({
      pages: [
        pageWith('essay', PAGE_IDS[0], PHOTO_IDS[0]),
        pageWith('feature', PAGE_IDS[1], PHOTO_IDS[0])
      ]
    })
    expect(descriptionCapacityFor(document, [pattern('essay', 120), pattern('feature', 60)], PHOTO_IDS[0])).toBe(60)
  })

  it('照片未进入任何页时返回 null，不臆造容量', () => {
    expect(descriptionCapacityFor(makeDocument(), [pattern('essay', 120)], PHOTO_IDS[0])).toBeNull()
  })
})
