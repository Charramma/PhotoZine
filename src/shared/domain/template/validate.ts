import { PAGE_SIZES, TEXT_METRICS, type PageSizeKey } from '../constants'
import { estimateCapacity } from '../project/capacity'
import type { Issue } from '../project/invariants'
import type { Pattern, RectMm, StyleSpec, Template } from './schema'

/**
 * 模板静态校验（总体设计稿 §4.1、§4.3、§4.4）：形状由 `schema.ts` 保证，
 * 这里只查**跨字段与跨对象**的一致性 —— 模板是随包发布的只读资产，
 * 配错就等于产品出错，所以一律"拒绝加载"而不是降级忽略，让问题在开发期就暴露。
 */

/** 降级链的执行次序（§4.3）：`steps` 必须是它的子序列 */
const OVERFLOW_ORDER = ['shrink', 'promote', 'clip'] as const

function duplicatesOf(keys: readonly string[]): string[] {
  const seen = new Set<string>()
  const duplicated = new Set<string>()
  for (const key of keys) {
    if (seen.has(key)) duplicated.add(key)
    else seen.add(key)
  }
  return [...duplicated]
}

function withinPage(rect: RectMm, pageSize: PageSizeKey): boolean {
  const page = PAGE_SIZES[pageSize]
  return rect.x + rect.w <= page.widthMm && rect.y + rect.h <= page.heightMm
}

/** 文字块声明容量允许的上限：自检公式值 × 校验系数（§4.4） */
function capacityCeiling(rect: RectMm, style: StyleSpec): number {
  const formula = estimateCapacity({
    widthMm: rect.w,
    heightMm: rect.h,
    sizeMm: style.sizeMm,
    lineHeight: style.lineHeight,
    letterSpacingMm: style.letterSpacingMm
  })
  return Math.floor(formula * TEXT_METRICS.capacityCheckFactor)
}

function validatePattern(pattern: Pattern, at: string, template: Template, issues: Issue[]): void {
  const page = PAGE_SIZES[pattern.pageSize]

  pattern.slots.forEach((slot, index) => {
    const slotAt = `${at}.slots[${index}]`
    if (!withinPage(slot.rect, pattern.pageSize)) {
      issues.push({
        path: `${slotAt}.rect`,
        message: `槽位超出页面边界：右下角 (${slot.rect.x + slot.rect.w}×${slot.rect.y + slot.rect.h}) 大于 ${pattern.pageSize} 的 ${page.widthMm}×${page.heightMm}`
      })
    }
    const accept = slot.accept
    const duplicatedOrientations = duplicatesOf(accept.orientations)
    if (duplicatedOrientations.length > 0) {
      issues.push({ path: `${slotAt}.accept.orientations`, message: `朝向重复：${duplicatedOrientations.join('、')}` })
    }
    if (accept.aspectRange !== undefined && accept.aspectRange.min > accept.aspectRange.max) {
      issues.push({ path: `${slotAt}.accept.aspectRange`, message: '长宽比区间的下限大于上限' })
    }
    // 空槽罚项已足够抑制"配不满"，只有封面与章节页这类天然可能缺内容的版式才允许留空
    if (slot.allowEmpty && pattern.role === 'content') {
      issues.push({ path: `${slotAt}.allowEmpty`, message: '只允许在 role 为 cover 或 section 的版式上声明空槽' })
    }
  })

  pattern.texts.forEach((text, index) => {
    const textAt = `${at}.texts[${index}]`
    if (!withinPage(text.rect, pattern.pageSize)) {
      issues.push({
        path: `${textAt}.rect`,
        message: `文字块超出页面边界：右下角 (${text.rect.x + text.rect.w}×${text.rect.y + text.rect.h}) 大于 ${pattern.pageSize} 的 ${page.widthMm}×${page.heightMm}`
      })
    }
    const style: StyleSpec | undefined = template.styles[text.styleRef]
    if (style === undefined) {
      issues.push({ path: `${textAt}.styleRef`, message: `样式 ${text.styleRef} 不在模板的 styles 内` })
      return
    }
    if (text.binding.kind === 'photo-description' && text.binding.slotIndex >= pattern.slotCount) {
      issues.push({
        path: `${textAt}.binding.slotIndex`,
        message: `绑定的槽位序号 ${text.binding.slotIndex} 超出本版式的 ${pattern.slotCount} 个槽位`
      })
    }
    const ceiling = capacityCeiling(text.rect, style)
    if (text.capacity > ceiling) {
      issues.push({
        path: `${textAt}.capacity`,
        message: `声明容量 ${text.capacity} 字超过自检公式上限 ${ceiling} 字（§4.4），永远达不到的容量会把分档与溢出判定推向假溢出`
      })
    }
  })
  const duplicatedTextKeys = duplicatesOf(pattern.texts.map((text) => text.key))
  if (duplicatedTextKeys.length > 0) {
    issues.push({ path: `${at}.texts`, message: `文字块标识重复：${duplicatedTextKeys.join('、')}，文档侧无法与版式声明对应` })
  }

  const order = pattern.overflow.steps
  const duplicatedSteps = duplicatesOf(order)
  if (duplicatedSteps.length > 0) {
    issues.push({ path: `${at}.overflow.steps`, message: `降级链环节重复：${duplicatedSteps.join('、')}` })
  }
  let previousPosition = -1
  let outOfOrder = false
  for (const step of order) {
    const position = OVERFLOW_ORDER.indexOf(step)
    if (position <= previousPosition) outOfOrder = true
    previousPosition = position
  }
  if (outOfOrder) {
    issues.push({
      path: `${at}.overflow.steps`,
      message: `降级链必须按 ${OVERFLOW_ORDER.join(' → ')} 的次序声明（§4.3）`
    })
  }
  if (order.includes('promote') && pattern.slotCount !== 1) {
    issues.push({
      path: `${at}.overflow.steps`,
      message: 'promote 表示该照片独占长文页，只允许声明在 slotCount 为 1 的版式上（§4.3）'
    })
  }
  if (order.at(-1) !== 'clip') {
    // 链必须有明确的终点：没有 clip 就没有"省略号 + 警告 + 摘要"这条出口，超长文字会静默溢出
    issues.push({
      path: `${at}.overflow.steps`,
      message: '降级链必须以 clip 收尾，否则超长文字会静默溢出（FR-LAYOUT-06）'
    })
  }

  if (order.includes('shrink')) {
    const sizes = pattern.texts
      .map((text) => template.styles[text.styleRef]?.sizeMm)
      .filter((size): size is number => size !== undefined)
    const smallest = Math.min(...sizes)
    if (sizes.length > 0 && pattern.overflow.minSizeMm > smallest) {
      issues.push({
        path: `${at}.overflow.minSizeMm`,
        message: `缩字号下限 ${pattern.overflow.minSizeMm}mm 高于本版式的最小字号 ${smallest}mm，shrink 环节一步也缩不动`
      })
    }
  }
}

export function validateTemplate(template: Template): Issue[] {
  const issues: Issue[] = []

  const fontKeys = Object.keys(template.fonts)
  if (fontKeys.length === 0) issues.push({ path: 'fonts', message: '模板至少要声明一个字体资产' })
  if (Object.keys(template.styles).length === 0) {
    issues.push({ path: 'styles', message: '模板至少要声明一个样式' })
  }

  // 样式引用的字体必须在模板的 fonts 内；字重与斜体由该字体资产自身决定（一个资产一档静态字重）
  for (const [key, style] of Object.entries(template.styles)) {
    if (template.fonts[style.fontKey] === undefined) {
      issues.push({ path: `styles.${key}.fontKey`, message: `字体 ${style.fontKey} 不在模板的 fonts 内` })
    }
  }

  const duplicatedPatternIds = duplicatesOf(template.patterns.map((pattern) => pattern.id))
  if (duplicatedPatternIds.length > 0) {
    issues.push({ path: 'patterns', message: `版式标识重复：${duplicatedPatternIds.join('、')}` })
  }
  if (!template.patterns.some((pattern) => pattern.role === 'cover')) {
    issues.push({ path: 'patterns', message: '模板必须至少有一个 cover 版式，否则封面无处可排（§4.2 第 4 条）' })
  }

  template.patterns.forEach((pattern, index) => {
    const at = `patterns[${index}]`
    if (pattern.slotCount !== pattern.slots.length) {
      issues.push({
        path: `${at}.slotCount`,
        message: `slotCount ${pattern.slotCount} 与 slots 的条目数 ${pattern.slots.length} 不一致（§4.1）`
      })
    }
    validatePattern(pattern, at, template, issues)
  })

  const duplicatedFolioSizes = duplicatesOf(template.folio.map((folio) => folio.pageSize))
  if (duplicatedFolioSizes.length > 0) {
    issues.push({ path: 'folio', message: `同一页面尺寸声明了多个页码位置：${duplicatedFolioSizes.join('、')}` })
  }
  template.folio.forEach((folio, index) => {
    const at = `folio[${index}]`
    if (!withinPage(folio.rect, folio.pageSize)) {
      issues.push({ path: `${at}.rect`, message: `页码超出 ${folio.pageSize} 的页面边界` })
    }
    if (template.styles[folio.styleRef] === undefined) {
      issues.push({ path: `${at}.styleRef`, message: `样式 ${folio.styleRef} 不在模板的 styles 内` })
    }
  })

  const { S, M, L, XL } = template.rules.tiers
  if (!(S < M && M < L && L < XL)) {
    issues.push({ path: 'rules.tiers', message: `分档阈值必须严格递增（当前 S=${S}、M=${M}、L=${L}、XL=${XL}）` })
  }
  const penalties = [template.rules.weights.orientationMismatch, template.rules.weights.aspectMismatch, template.rules.weights.textOverflow]
  if (penalties.some((value) => value > template.rules.weights.emptySlot)) {
    issues.push({ path: 'rules.weights.emptySlot', message: '空槽罚项必须是罚项中权重最大的（§4.2 落实"无空槽"）' })
  }

  return issues
}
