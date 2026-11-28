import { describe, expect, it } from 'vitest'
import editorialWhiteJson from '../../../../resources/templates/editorial-white.json'
import { templateSchema, type Pattern, type StyleSpec, type TextSpec } from '../template/schema'
import { resolveOverflow } from './overflow'

/**
 * 文字溢出降级链的用例（总体设计稿 §4.3、需求 FR-LAYOUT-06）。
 * 夹具直接取仓库里真实发布的模板，和 `computeLayout.test.ts` 同一份 —— 链的数值与版式配置不可能各说一套。
 */

const template = templateSchema.parse(editorialWhiteJson)
const PATTERNS = template.patterns.filter((pattern) => pattern.pageSize === 'A4-portrait')

function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('夹具缺少该节点')
  return value
}

function patternOf(id: string): Pattern {
  return need(PATTERNS.find((pattern) => pattern.id === id))
}

function textOf(pattern: Pattern, key: string): TextSpec {
  return need(pattern.texts.find((text) => text.key === key))
}

function styleOf(spec: TextSpec): StyleSpec {
  return need(template.styles[spec.styleRef])
}

function resolve(patternId: string, key: string, chars: number, patterns: readonly Pattern[] = PATTERNS) {
  const pattern = patternOf(patternId)
  const spec = textOf(pattern, key)
  return resolveOverflow({ pattern, spec, style: styleOf(spec), chars, patterns, styles: template.styles })
}

describe('shrink：逐级缩字号到模板下限', () => {
  it('默认字号装得下就记 none，不写回任何降级档位', () => {
    const result = resolve('essay', 'body', 100)
    expect(result).toEqual({ applied: 'none', fontSizeMm: 3.7, capacityChars: 620, promotedTo: null })
  })

  it('缩一级够用就停在那一级，取的是能满足的最大字号', () => {
    // 长文页正文块：默认 3.7mm 的声明容量 620，3.2mm 时公式给出 919
    const result = resolve('essay', 'body', 700)
    expect(result.applied).toBe('shrink')
    expect(result.fontSizeMm).toBeCloseTo(3.2, 10)
    expect(result.capacityChars).toBeGreaterThanOrEqual(700)
  })

  it('多级下探：标题 40 字要到 7.5mm 才放得下（下限 4mm）', () => {
    const result = resolve('cover-full', 'title', 40)
    expect(result.applied).toBe('shrink')
    expect(result.fontSizeMm).toBeCloseTo(7.5, 10)
  })

  it('下限不落在步长上时，下限本身是最后一级', () => {
    // 副题 4.6mm、下限 4mm：4.1mm 只放得下 62 字，63 字必须用满下限
    const result = resolve('cover-full', 'dek', 63)
    expect(result.applied).toBe('shrink')
    expect(result.fontSizeMm).toBeCloseTo(4, 10)
    expect(result.capacityChars).toBeGreaterThanOrEqual(63)
  })
})

describe('promote：缩到下限仍装不下时，改由那张照片独占长文页', () => {
  it('单图页放不下、长文页默认字号放得下：记 promote 并给出落点', () => {
    // hero-side 下限 3mm 只能放 515 字；essay 默认容量 620
    const result = resolve('hero-side', 'body', 600)
    expect(result).toEqual({ applied: 'promote', fontSizeMm: 3.7, capacityChars: 620, promotedTo: 'essay' })
  })

  it('长文页也要缩字号时，字号取长文页的缩后值', () => {
    const result = resolve('hero-side', 'body', 700)
    expect(result.applied).toBe('promote')
    expect(result.promotedTo).toBe('essay')
    expect(result.fontSizeMm).toBeCloseTo(3.2, 10)
  })

  it('长文页也装不下时，链落到 clip，但页面仍切到容量更大的长文页', () => {
    const result = resolve('hero-side', 'body', 2000)
    expect(result.applied).toBe('clip')
    expect(result.promotedTo).toBe('essay')
    expect(result.fontSizeMm).toBeCloseTo(3, 10)
    expect(result.capacityChars).toBe(1067)
  })

  it('没有可用的长文页时不假装 promote，直接按当前版式下限 clip', () => {
    const result = resolve('hero-side', 'body', 600, [patternOf('hero-side')])
    expect(result).toEqual({ applied: 'clip', fontSizeMm: 3, capacityChars: 515, promotedTo: null })
  })

  it('项目级文字（标题/副题）不走 promote：它不属于哪张照片', () => {
    // 合成一条声明了 promote 的封面链：标题超长时仍只能 clip，不会去抢一张照片的页
    const cover = patternOf('cover-full')
    const promotedCover: Pattern = { ...cover, overflow: { steps: ['shrink', 'promote', 'clip'], minSizeMm: 4 } }
    const spec = textOf(promotedCover, 'title')
    const result = resolveOverflow({
      pattern: promotedCover,
      spec,
      style: styleOf(spec),
      chars: 200,
      patterns: [promotedCover, ...PATTERNS.filter((pattern) => pattern.id !== cover.id)],
      styles: template.styles
    })
    expect(result.applied).toBe('clip')
    expect(result.promotedTo).toBeNull()
  })
})

describe('clip：链的终点', () => {
  it('多图版式不声明 promote，缩到下限仍不够就按图注下限截断', () => {
    // pair-stack 图注下限 2.4mm：65 列 × 2 行 × 0.92 = 119 字
    const result = resolve('pair-stack', 'caption-1', 900)
    expect(result).toEqual({ applied: 'clip', fontSizeMm: 2.4, capacityChars: 119, promotedTo: null })
  })

  it('空文字不触发任何降级', () => {
    expect(resolve('essay', 'body', 0).applied).toBe('none')
  })
})
