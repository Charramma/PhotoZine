import { TEXT_OVERFLOW } from '../constants'
import { estimateCapacity, type TextFrame } from '../project/capacity'
import type { OverflowApplied } from '../project/schema'
import type { Pattern, StyleSpec, TextSpec } from '../template/schema'

/**
 * 文字溢出降级链（总体设计稿 §4.3、需求 FR-LAYOUT-06）：纯函数，无 IO。
 *
 * 链按版式声明的次序执行，链尾固定是 `clip`（模板校验强制）：
 * - `shrink`：从默认字号起逐级减 `TEXT_OVERFLOW.shrinkStepMm`，连下限本身也作为一级，够用就停。
 * - `promote`：只有**单图页**的照片描述能走这一步 —— 换一张同尺寸、非封面、单槽且文字容量更大的版式，
 *   让这张照片独占长文页。项目级文字不属于任何照片，不参与 promote。
 * - `clip`：链的终点。返回生效字号下的容量，渲染端据此做字符级截断并补省略号。
 *
 * 返回值里 `promotedTo` 与 `applied` 分开：promote 的目标页若自己也只能 clip，
 * `applied` 记 `clip`（导出摘要要能数出截断页），但页面仍要切到容量更大的那张 —— 让落点可见。
 */

export interface OverflowResolution {
  applied: OverflowApplied
  /** 生效字号（mm）；链停在 `none` 时等于样式字号 */
  fontSizeMm: number
  /** 生效字号下按 §4.4 公式估出的容量（`none` 时为模板声明的 `capacity`） */
  capacityChars: number
  /** promote 实际落到的版式 id；null 表示没走 promote 或没有可用落点 */
  promotedTo: string | null
}

export interface OverflowQuery {
  pattern: Pattern
  spec: TextSpec
  style: StyleSpec
  chars: number
  /** 同页面尺寸的正文版式：promote 的落点从中挑（封面不参与） */
  patterns: readonly Pattern[]
  styles: Readonly<Record<string, StyleSpec>>
}

/** 浮点步长累加会带出 3.199999 这类噪声；字号按两位小数收敛后再进 `fontSizeUsed` */
const roundSize = (value: number): number => Math.round(value * 100) / 100

/** 与 0.5 步长比较时的容差：只防浮点，不改变"下限本身是一级"的语义 */
const SIZE_EPSILON = 1e-9

interface Fitted {
  sizeMm: number
  capacityChars: number
}

function frameOf(spec: TextSpec, style: StyleSpec, sizeMm: number): TextFrame {
  return {
    widthMm: spec.rect.w,
    heightMm: spec.rect.h,
    sizeMm,
    lineHeight: style.lineHeight,
    letterSpacingMm: style.letterSpacingMm
  }
}

/** 默认字号与逐个缩小字号里，第一个装得下的结果；装不下返回 null */
function fitAt(pattern: Pattern, spec: TextSpec, style: StyleSpec, chars: number): Fitted | null {
  if (chars <= spec.capacity) return { sizeMm: style.sizeMm, capacityChars: spec.capacity }
  if (!pattern.overflow.steps.includes('shrink')) return null

  const floor = roundSize(pattern.overflow.minSizeMm)
  let size = roundSize(style.sizeMm - TEXT_OVERFLOW.shrinkStepMm)
  while (size > floor + SIZE_EPSILON) {
    const capacity = estimateCapacity(frameOf(spec, style, size))
    if (chars <= capacity) return { sizeMm: size, capacityChars: capacity }
    size = roundSize(size - TEXT_OVERFLOW.shrinkStepMm)
  }
  if (floor < style.sizeMm - SIZE_EPSILON) {
    const capacity = estimateCapacity(frameOf(spec, style, floor))
    if (chars <= capacity) return { sizeMm: floor, capacityChars: capacity }
  }
  return null
}

/** 链落到 clip 时的字号与容量：缩过就取下限，没缩条件就取默认字号下的声明容量 */
function clipAt(pattern: Pattern, spec: TextSpec, style: StyleSpec): Fitted {
  const canShrink = pattern.overflow.steps.includes('shrink') && pattern.overflow.minSizeMm < style.sizeMm - SIZE_EPSILON
  const sizeMm = canShrink ? roundSize(pattern.overflow.minSizeMm) : undefined
  return { sizeMm: sizeMm ?? style.sizeMm, capacityChars: clippedCapacity(spec, style, sizeMm) }
}

/**
 * 渲染端按文档写回的字段复原 `clip` 的容量口径（§4.3）：写回时没给 `fontSizeUsed`
 * 说明是默认字号下的截断，容量取模板声明的 `capacity`；缩过字号则按 §4.4 公式在生效字号上现算。
 * 与 `clipAt` 共用这一处，预览与 PDF 因此截在同一位置。
 */
export function clippedCapacity(spec: TextSpec, style: StyleSpec, fontSizeUsed: number | undefined): number {
  if (fontSizeUsed === undefined) return spec.capacity
  return estimateCapacity(frameOf(spec, style, fontSizeUsed))
}

/** 目标版式里承接同一份内容的文字块：promote 换版式后要按它的几何重新判定 */
function counterpartOf(pattern: Pattern, spec: TextSpec): TextSpec | null {
  if (spec.binding.kind === 'photo-description') {
    const slotIndex = spec.binding.slotIndex
    return pattern.texts.find((text) => text.binding.kind === 'photo-description' && text.binding.slotIndex === slotIndex) ?? null
  }
  const metaField = spec.binding.metaField
  return pattern.texts.find((text) => text.binding.kind === 'meta' && text.binding.metaField === metaField) ?? null
}

interface Promotion {
  pattern: Pattern
  fitted: Fitted
  fits: boolean
}

/**
 * 为 promote 找落点：同尺寸、非封面、单槽、且有"同一份内容"的文字块。
 * 优先取第一个真能装下的版式；都装不下就取容量最大的那张（让截断尽可能少），
 * 容量不比当前版式下限更大就没有意义，按未 promote 处理。
 */
function promotionOf(query: OverflowQuery): Promotion | null {
  const { pattern, spec, chars, patterns, styles } = query
  const current = clipAt(pattern, spec, query.style)
  let fitting: Promotion | null = null
  let widest: Promotion | null = null

  for (const candidate of patterns) {
    if (candidate.id === pattern.id || candidate.pageSize !== pattern.pageSize) continue
    if (candidate.role === 'cover' || candidate.slotCount !== 1) continue
    const targetSpec = counterpartOf(candidate, spec)
    const targetStyle = targetSpec === null ? undefined : styles[targetSpec.styleRef]
    if (targetSpec === null || targetStyle === undefined) continue

    const fitted = fitAt(candidate, targetSpec, targetStyle, chars)
    const frame = fitted ?? clipAt(candidate, targetSpec, targetStyle)
    if (fitted !== null && fitting === null) fitting = { pattern: candidate, fitted, fits: true }
    if (widest === null || frame.capacityChars > widest.fitted.capacityChars) {
      widest = { pattern: candidate, fitted: frame, fits: fitted !== null }
    }
  }

  const chosen = fitting ?? widest
  if (chosen === null || chosen.fitted.capacityChars <= current.capacityChars) return null
  return chosen
}

export function resolveOverflow(query: OverflowQuery): OverflowResolution {
  const { pattern, spec, style, chars } = query
  const fitted = fitAt(pattern, spec, style, chars)
  if (fitted !== null) {
    return {
      applied: fitted.sizeMm === style.sizeMm ? 'none' : 'shrink',
      fontSizeMm: fitted.sizeMm,
      capacityChars: fitted.capacityChars,
      promotedTo: null
    }
  }

  const promotion = pattern.overflow.steps.includes('promote') ? promotionOf(query) : null
  if (promotion !== null) {
    return {
      applied: promotion.fits ? 'promote' : 'clip',
      fontSizeMm: promotion.fitted.sizeMm,
      capacityChars: promotion.fitted.capacityChars,
      promotedTo: promotion.pattern.id
    }
  }

  const clipped = clipAt(pattern, spec, style)
  return { applied: 'clip', fontSizeMm: clipped.sizeMm, capacityChars: clipped.capacityChars, promotedTo: null }
}
