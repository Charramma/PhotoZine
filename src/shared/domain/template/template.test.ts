import { describe, expect, it } from 'vitest'
import { TEXT_METRICS, TEXT_OVERFLOW } from '../constants'
import { estimateCapacity } from '../project/capacity'
import { templateSchema, type StyleSpec, type Template } from './schema'
import { validateTemplate } from './validate'

/**
 * 模板契约与静态校验的用例（总体设计稿 §4.1、§4.3、§4.4，§9 "模板必须有 schema 校验测试与容量公式校验测试"）。
 * 仓库里真实发布的模板由 `src/main/templates/registry.test.ts` 直接读盘校验，
 * 这里只放**合成夹具**：每条用例改坏一处，断言对应的拒绝路径。
 */

const RAW_BASE = {
  id: 'fixture',
  name: '夹具模板',
  fonts: {
    'serif-400': { family: 'PZ Serif', file: 'fonts/pz-serif-400.woff2', weight: 400 }
  },
  styles: {
    body: { fontKey: 'serif-400', sizeMm: 3.7, lineHeight: 1.7 }
  },
  folio: [{ pageSize: 'A4-portrait', rect: { x: 0, y: 278, w: 210, h: 6 }, styleRef: 'body' }],
  rules: {
    tiers: { S: 30, M: 120, L: 300, XL: 600 },
    weights: { emptySlot: 1000, orientationMismatch: 120, aspectMismatch: 60, textOverflow: 400, absorbGain: 30, starredEmphasis: 200 }
  },
  patterns: [
    {
      id: 'cover',
      name: '封面',
      role: 'cover',
      pageSize: 'A4-portrait',
      slotCount: 1,
      slots: [
        { rect: { x: 0, y: 0, w: 210, h: 297 }, accept: { orientations: ['portrait', 'square', 'landscape'] } }
      ],
      texts: [],
      overflow: { steps: ['shrink', 'clip'] }
    },
    {
      id: 'single',
      name: '单图',
      pageSize: 'A4-portrait',
      slotCount: 1,
      slots: [{ rect: { x: 20, y: 20, w: 170, h: 200 }, accept: { orientations: ['portrait'] } }],
      texts: [
        {
          key: 'body',
          rect: { x: 20, y: 230, w: 170, h: 40 },
          styleRef: 'body',
          capacity: 200,
          binding: { kind: 'photo-description', slotIndex: 0 }
        }
      ],
      overflow: { steps: ['shrink', 'clip'] }
    }
  ]
}

/** 夹具里 `single` 版式的文字块几何与字号，容量用例复用它，避免与夹具分叉 */
const BASE_TEMPLATE = templateSchema.parse(RAW_BASE)

/** 取夹具里的某个节点：缺键就直接失败，避免用例被可选链掩盖 */
function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('夹具缺少该节点')
  return value
}

const bodyStyle = need(BASE_TEMPLATE.styles['body'])
const singleText = need(need(BASE_TEMPLATE.patterns[1]).texts[0])

/** 在合法模板上改一处再校验 */
function fork(mutate: (template: Template) => void): ReturnType<typeof validateTemplate> {
  const template = structuredClone(BASE_TEMPLATE)
  mutate(template)
  return validateTemplate(template)
}

const pathsOf = (issues: ReturnType<typeof validateTemplate>): string[] => issues.map((issue) => issue.path)

describe('templateSchema 形状与默认值', () => {
  it('缺省项按契约补齐：role、fit、allowEmpty、align、字距、shrink 下限', () => {
    const pattern = need(BASE_TEMPLATE.patterns[1])
    expect(pattern.role).toBe('content')
    expect(need(pattern.slots[0]).fit).toBe('cover')
    expect(need(pattern.slots[0]).allowEmpty).toBe(false)
    expect(need(pattern.slots[0]).accept.aspectRange).toBeUndefined()
    expect(bodyStyle.align).toBe('left')
    expect(bodyStyle.letterSpacingMm).toBe(0)
    expect(pattern.overflow.minSizeMm).toBe(TEXT_OVERFLOW.minSizeMm)
  })

  it('字体家族只认内置白名单（AGENTS.md §3.9）', () => {
    expect(() =>
      templateSchema.parse({
        ...BASE_TEMPLATE,
        fonts: { 'serif-400': { family: 'SimSun', file: 'fonts/pz-serif-400.woff2', weight: 400 } }
      })
    ).toThrowError()
  })

  it('字体必须是 resources/fonts 下的 woff2', () => {
    for (const file of ['fonts/../secret.woff2', 'assets/pz-serif.woff2', '/abs/pz.woff2', 'fonts/pz.ttf']) {
      expect(() =>
        templateSchema.parse({
          ...BASE_TEMPLATE,
          fonts: { 'serif-400': { family: 'PZ Serif', file, weight: 400 } }
        })
      ).toThrowError()
    }
  })

  it('标识必须是 kebab-case', () => {
    expect(() => templateSchema.parse({ ...BASE_TEMPLATE, id: 'Editing_White' })).toThrowError()
    expect(() =>
      templateSchema.parse({ ...BASE_TEMPLATE, patterns: [{ ...need(RAW_BASE.patterns[0]), id: 'Cover Page' }] })
    ).toThrowError()
  })

  it('几何不接受负原点、零边长与非有限值', () => {
    for (const rect of [
      { x: -1, y: 0, w: 10, h: 10 },
      { x: 0, y: 0, w: 0, h: 10 },
      { x: 0, y: 0, w: 10, h: -5 },
      { x: Number.NaN, y: 0, w: 10, h: 10 }
    ]) {
      expect(() =>
        templateSchema.parse({
          ...BASE_TEMPLATE,
          patterns: [{ ...need(need(RAW_BASE.patterns[1])), slots: [{ ...need(need(RAW_BASE.patterns[1]).slots[0]), rect }] }]
        })
      ).toThrowError()
    }
  })

  it('未知字段不进入解析结果（与文档侧同一条口径，AGENTS.md §5.1）', () => {
    const withExtra = templateSchema.parse({
      ...BASE_TEMPLATE,
      patterns: [{ ...need(RAW_BASE.patterns[0]), marginMm: 12 }]
    })
    expect(need(withExtra.patterns[0])).not.toHaveProperty('marginMm')
  })
})

describe('validateTemplate 通过项', () => {
  it('合法夹具零判定', () => {
    expect(validateTemplate(BASE_TEMPLATE)).toEqual([])
  })
})

describe('validateTemplate 拒绝项', () => {
  it('槽位与文字块不得越出页面边界', () => {
    expect(
      pathsOf(
        fork((t) => {
          need(need(t.patterns[1]).slots[0]).rect = { x: 20, y: 20, w: 191, h: 100 }
        })
      )
    ).toContain('patterns[1].slots[0].rect')

    expect(
      pathsOf(
        fork((t) => {
          need(need(t.patterns[1]).texts[0]).rect = { x: 20, y: 200, w: 170, h: 98 }
        })
      )
    ).toContain('patterns[1].texts[0].rect')
  })

  it('边界随版式自己的 pageSize 算：横版页放宽到 297 就合法', () => {
    const landscape = fork((t) => {
      const pattern = need(t.patterns[1])
      pattern.pageSize = 'A4-landscape'
      need(pattern.slots[0]).rect = { x: 20, y: 20, w: 250, h: 100 }
      need(pattern.texts[0]).rect = { x: 20, y: 140, w: 250, h: 40 }
    })
    expect(landscape.filter((issue) => issue.path.startsWith('patterns[1]'))).toEqual([])
  })

  it('slotCount 必须等于 slots 的条目数（§4.1）', () => {
    expect(pathsOf(fork((t) => (need(t.patterns[1]).slotCount = 2)))).toContain('patterns[1].slotCount')
  })

  it('allowEmpty 只允许封面与章节页', () => {
    expect(
      pathsOf(
        fork((t) => {
          need(need(t.patterns[1]).slots[0]).allowEmpty = true
        })
      )
    ).toContain('patterns[1].slots[0].allowEmpty')
    expect(
      fork((t) => {
        need(need(t.patterns[0]).slots[0]).allowEmpty = true
      })
    ).toEqual([])
  })

  it('styleRef 与 fontKey 必须指向已声明的名字', () => {
    expect(pathsOf(fork((t) => (need(need(t.patterns[1]).texts[0]).styleRef = 'heading')))).toContain(
      'patterns[1].texts[0].styleRef'
    )
    expect(pathsOf(fork((t) => (need(t.styles['body']).fontKey = 'serif-700')))).toContain('styles.body.fontKey')
  })

  it('同页文字块标识与版式标识不得重复', () => {
    expect(
      pathsOf(
        fork((t) => {
          const pattern = need(t.patterns[1])
          pattern.texts.push(structuredClone(need(pattern.texts[0])))
        })
      )
    ).toContain('patterns[1].texts')

    expect(
      pathsOf(
        fork((t) => {
          t.patterns.push(structuredClone(need(t.patterns[1])))
        })
      )
    ).toContain('patterns')
  })

  it('描述块绑定的槽位序号必须在范围内', () => {
    expect(
      pathsOf(
        fork((t) => {
          need(need(t.patterns[1]).texts[0]).binding = { kind: 'photo-description', slotIndex: 1 }
        })
      )
    ).toContain('patterns[1].texts[0].binding.slotIndex')
  })

  it('声明容量不得超过自检公式的 95%（§4.4）', () => {
    const formula = estimateCapacity({
      widthMm: singleText.rect.w,
      heightMm: singleText.rect.h,
      sizeMm: bodyStyle.sizeMm,
      lineHeight: bodyStyle.lineHeight,
      letterSpacingMm: bodyStyle.letterSpacingMm
    })
    const ceiling = Math.floor(formula * TEXT_METRICS.capacityCheckFactor)
    expect(pathsOf(fork((t) => (need(need(t.patterns[1]).texts[0]).capacity = ceiling + 1)))).toContain(
      'patterns[1].texts[0].capacity'
    )
    expect(fork((t) => (need(need(t.patterns[1]).texts[0]).capacity = ceiling))).toEqual([])
  })

  it('字距计入字宽：同样的矩形，字距越大上限越小', () => {
    const frame = { widthMm: singleText.rect.w, heightMm: singleText.rect.h, sizeMm: 3.7, lineHeight: 1.7 }
    const loose = estimateCapacity(frame)
    const tight = estimateCapacity({ ...frame, letterSpacingMm: 3 })
    expect(tight).toBeLessThan(loose)
    expect(singleText.capacity).toBeGreaterThan(Math.floor(tight * TEXT_METRICS.capacityCheckFactor))
    expect(
      pathsOf(
        fork((t) => {
          need(t.styles['body']).letterSpacingMm = 3
        })
      )
    ).toContain('patterns[1].texts[0].capacity')
  })

  it('promote 只允许声明在独占单槽的版式上（§4.3）', () => {
    const caption: StyleSpec = {
      fontKey: 'serif-400',
      sizeMm: 2.8,
      lineHeight: 1.4,
      align: 'left',
      letterSpacingMm: 0
    }
    expect(
      pathsOf(
        fork((t) => {
          const pattern = need(t.patterns[1])
          pattern.slotCount = 2
          pattern.slots.push(structuredClone(need(pattern.slots[0])))
          pattern.overflow.steps = ['shrink', 'promote', 'clip']
          t.styles['caption'] = caption
          pattern.texts.push({
            key: 'caption',
            rect: { x: 20, y: 150, w: 170, h: 8 },
            styleRef: 'caption',
            capacity: 80,
            binding: { kind: 'photo-description', slotIndex: 1 }
          })
        })
      )
    ).toContain('patterns[1].overflow.steps')
  })

  it('降级链环节不得重复，且必须按 shrink → promote → clip 的次序声明', () => {
    expect(pathsOf(fork((t) => (need(t.patterns[1]).overflow.steps = ['shrink', 'shrink', 'clip'])))).toContain(
      'patterns[1].overflow.steps'
    )
    expect(pathsOf(fork((t) => (need(t.patterns[1]).overflow.steps = ['clip', 'shrink'])))).toContain(
      'patterns[1].overflow.steps'
    )
  })

  it('降级链必须以 clip 收尾：没有终点就会静默溢出（FR-LAYOUT-06）', () => {
    expect(pathsOf(fork((t) => (need(t.patterns[1]).overflow.steps = ['shrink'])))).toContain(
      'patterns[1].overflow.steps'
    )
    expect(pathsOf(fork((t) => (need(t.patterns[1]).overflow.steps = ['shrink', 'promote'])))).toContain(
      'patterns[1].overflow.steps'
    )
  })

  it('shrink 下限必须低于本版式的最小字号，否则一步也缩不动', () => {
    expect(pathsOf(fork((t) => (need(t.patterns[1]).overflow.minSizeMm = 4.5)))).toContain(
      'patterns[1].overflow.minSizeMm'
    )
  })

  it('朝向清单不得重复，长宽比区间不得颠倒', () => {
    expect(
      pathsOf(
        fork((t) => {
          need(need(t.patterns[1]).slots[0]).accept.orientations = ['portrait', 'portrait']
        })
      )
    ).toContain('patterns[1].slots[0].accept.orientations')
    expect(
      pathsOf(
        fork((t) => {
          need(need(t.patterns[1]).slots[0]).accept.aspectRange = { min: 1.6, max: 1.2 }
        })
      )
    ).toContain('patterns[1].slots[0].accept.aspectRange')
  })

  it('模板必须至少有一个封面版式（§4.2 第 4 条）', () => {
    expect(
      pathsOf(
        fork((t) => {
          t.patterns.length = 1
          need(t.patterns[0]).role = 'content'
        })
      )
    ).toContain('patterns')
  })

  it('字体与样式清单不得为空', () => {
    expect(pathsOf(fork((t) => (t.fonts = {})))).toContain('fonts')
    expect(pathsOf(fork((t) => (t.styles = {})))).toContain('styles')
  })

  it('页码位置必须合法且每个页面尺寸只声明一次', () => {
    expect(pathsOf(fork((t) => (need(t.folio[0]).styleRef = 'missing')))).toContain('folio[0].styleRef')
    expect(pathsOf(fork((t) => (need(t.folio[0]).rect = { x: 0, y: 292, w: 210, h: 8 })))).toContain('folio[0].rect')
    expect(
      pathsOf(
        fork((t) => {
          t.folio.push(structuredClone(need(t.folio[0])))
        })
      )
    ).toContain('folio')
  })

  it('分档阈值必须严格递增', () => {
    expect(pathsOf(fork((t) => (t.rules.tiers.L = 30)))).toContain('rules.tiers')
  })

  it('空槽罚项必须是罚项中最大的，收益项不参与比较（§4.2）', () => {
    expect(pathsOf(fork((t) => (t.rules.weights.textOverflow = 2000)))).toContain('rules.weights.emptySlot')
    expect(fork((t) => (t.rules.weights.absorbGain = 5000))).toEqual([])
  })
})
