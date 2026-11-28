import { TEXT_METRICS } from '../constants'
import type { Pattern } from '../template/schema'
import type { ProjectDocument, RichText, TextBlock, TextRun } from './schema'

/**
 * 排版度量（总体设计稿 §4.2、§4.4）：把"这段文字有多长"和"这块地方能放多少字"
 * 折成同一个单位 —— **字**。两者的差就是界面提示与文字分档要的溢出信号。
 *
 * 与 `countCharacters`（schema）不是一回事：那条是落盘上限（FR-DESC-01 的 2000 字）的计数口径，
 * 按 UTF-16 长度算；这里是**排版口径**，占一格宽的字符记 1，其余按 0.55 折算，结果可以是小数。
 */

/** 按书写系统判定的全角字符：汉字与假名、谚文 */
const WIDE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/**
 * 按码位区间判定的全角标点与全角形式：
 * U+3000-U+303F 中文标点（含全角空格）、U+FF01-U+FF60 全角形式、U+FFE0-U+FFE4 杂项全角。
 * 省略号、破折号、弯引号这类"歧义宽度"标点按半角折算 —— 容量本身留了 8% 余量，
 * 不在这几个字上纠结，换取规则可以一句话说清。
 */
const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x3000, 0x303f],
  [0xff01, 0xff60],
  [0xffe0, 0xffe4]
]

/** 一个字符占几个"字"：全角记 1，其余按折算系数（§4.2、§4.4 的同一口径） */
export function typesetCharWeight(character: string): number {
  const code = character.codePointAt(0) ?? 0
  const wide = WIDE_SCRIPT.test(character) || WIDE_RANGES.some(([from, to]) => code >= from && code <= to)
  return wide ? TEXT_METRICS.cjkWeight : TEXT_METRICS.latinWeight
}

/** 按字计的排版字数（§4.2 文字分档与 §4.4 容量比较都用它） */
export function typesetChars(text: RichText): number {
  let total = 0
  for (const block of text.blocks) {
    for (const run of block.runs) {
      for (const character of run.text) total += typesetCharWeight(character)
    }
  }
  return total
}

/** 版面里一个文字块的几何与字号（mm）：`sizeMm` 是字号，`lineHeight` 是倍数 */
export interface TextFrame {
  widthMm: number
  heightMm: number
  sizeMm: number
  lineHeight: number
  /** 字距（mm）：参与**横向**推进，不计入行高（§4.4） */
  letterSpacingMm?: number
}

/**
 * 文字块约可容纳的字数（§4.4）：一行几个字 × 几行 × 松紧系数，向下取整。
 * 一个"字"的推进宽度 = 字号 + 字距（CJK 字宽按 1em 计，字距是在其上加的额外间距）。
 * 这是给模板设计者自检与编辑器提示用的**估计值**，实际断行由 Chromium 完成，渲染器不读它。
 * 尺寸不合法（非正、非有限）时返回 0，即"这块地方放不下字"。
 */
export function estimateCapacity(frame: TextFrame): number {
  const { widthMm, heightMm, sizeMm, lineHeight, letterSpacingMm = 0 } = frame
  const advanceMm = sizeMm + letterSpacingMm
  if (
    ![widthMm, heightMm, lineHeight, advanceMm].every((value) => Number.isFinite(value) && value > 0) ||
    sizeMm <= 0
  ) {
    return 0
  }
  const columns = Math.floor(widthMm / advanceMm)
  const rows = Math.floor(heightMm / (sizeMm * lineHeight))
  if (columns < 1 || rows < 1) return 0
  return Math.floor(columns * rows * TEXT_METRICS.packingFactor)
}

/**
 * 一张照片的描述在本册里最紧的那块版面能放多少字（FR-DESC-01 的"提前提示"、T5-CAPACITY）。
 * 容量只认模板 `TextSpec.capacity`（已按 §4.4 公式静态校验），不在编辑器里另算一份。
 * 定位方式是"照片在页里的槽位 → 绑定该槽位的描述文字块"，不读 `page.texts`：
 * 描述为空时排版不会产出文字块，但版面仍然是给这段描述留的，容量提示必须照常给出。
 * 同一照片出现在多页时取最小值 —— 用户写的是同一段文字，要按最窄的出口提示。
 * 照片还没进入任何页（未自动排版）时返回 `null`，界面不显示容量提示。
 */
export function descriptionCapacityFor(
  document: ProjectDocument,
  patterns: readonly Pattern[],
  photoId: string
): number | null {
  let tightest: number | null = null
  for (const page of document.pages) {
    const slotIndex = page.slots.findIndex((slot) => slot.photoId === photoId)
    if (slotIndex < 0) continue
    const pattern = patterns.find((candidate) => candidate.id === page.patternId)
    if (pattern === undefined) continue
    for (const spec of pattern.texts) {
      if (spec.binding.kind !== 'photo-description' || spec.binding.slotIndex !== slotIndex) continue
      tightest = tightest === null ? spec.capacity : Math.min(tightest, spec.capacity)
    }
  }
  return tightest
}

/**
 * 按排版字数截断富文本（`clip` 档的渲染口径，总体设计稿 §4.3）。
 * `maxChars` 是**含省略号**的总上限，按 `typesetChars` 的"字"计；
 * 省略号本身按一个全角字预留，宁可早停一个字，也不让补上的省略号再溢出。
 *
 * 装得下就原样返回、不加省略号；截断点之后的段落整段丢弃，
 * 已留下的片段保留粗体、斜体、对齐与软换行标记，结果仍是合法的落盘契约。
 */
export function truncateRichText(text: RichText, maxChars: number): RichText {
  if (maxChars < 1) return { blocks: [] }
  if (typesetChars(text) <= maxChars) return text

  const budget = maxChars - TEXT_METRICS.cjkWeight
  let used = 0
  let cut = false
  const blocks: TextBlock[] = []
  for (const block of text.blocks) {
    if (cut) break
    const runs: TextRun[] = []
    for (const run of block.runs) {
      if (cut) break
      let kept = ''
      for (const character of run.text) {
        const weight = typesetCharWeight(character)
        if (used + weight > budget + 1e-9) {
          cut = true
          break
        }
        kept += character
        used += weight
      }
      if (kept !== '') runs.push({ ...run, text: kept })
    }
    if (runs.length > 0) blocks.push(block.align === undefined ? { runs } : { align: block.align, runs })
  }

  const lastBlock = blocks.at(-1)
  const lastRun = lastBlock?.runs.at(-1)
  if (lastBlock === undefined || lastRun === undefined) {
    // 上限只够省略号本身：仍要留出"这里被截断了"的信号，而不是静默消失
    return { blocks: [{ runs: [{ text: '…' }] }] }
  }
  lastRun.text += '…'
  return { blocks }
}
