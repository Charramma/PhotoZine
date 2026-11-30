/**
 * 画布标尺的刻度计算（毫米）：只负责"在给定缩放与可视区间里该画哪些刻度"，
 * 不碰 DOM。主刻度必须带数字，间距不足时逐级放大到 10/20/50/100/200mm。
 */

export interface RulerStep {
  /** 带数字的主刻度间距 */
  majorMm: number
  /** 主刻度之间的小刻度间距（主刻度的 1/5） */
  minorMm: number
}

export interface RulerTick {
  /** 相对页面左上角的毫米值，可为负（页面在画布中被居中时） */
  mm: number
  /** 在标尺可视区内的像素位置 */
  posPx: number
  major: boolean
}

const MAJOR_STEPS_MM = [10, 20, 50, 100, 200] as const
/** 主刻度（带数字）至少留出的像素间距，保证标签不挤在一起 */
const MIN_MAJOR_PX = 30

export function pickRulerStep(pxPerMm: number): RulerStep {
  const majorMm = MAJOR_STEPS_MM.find((step) => step * pxPerMm >= MIN_MAJOR_PX) ?? 200
  return { majorMm, minorMm: majorMm / 5 }
}

/**
 * 生成可见刻度：`originPx` 是页面 0 点在标尺可视区里的像素位置，
 * `viewportPx` 是标尺可视区的像素长度。页面被滚动或居中时 originPx 可为负。
 */
export function rulerTicks(originPx: number, viewportPx: number, pxPerMm: number, step: RulerStep): RulerTick[] {
  if (pxPerMm <= 0 || viewportPx <= 0) return []
  const firstIndex = Math.ceil(-originPx / pxPerMm / step.minorMm)
  const lastIndex = Math.floor((viewportPx - originPx) / pxPerMm / step.minorMm)
  const ticks: RulerTick[] = []
  for (let index = firstIndex; index <= lastIndex; index += 1) {
    // 负零（-0）会带进 mm 与 React key，这里统一成 0
    const mm = index === 0 ? 0 : index * step.minorMm
    ticks.push({
      mm,
      posPx: originPx + mm * pxPerMm,
      major: index % 5 === 0
    })
  }
  return ticks
}
