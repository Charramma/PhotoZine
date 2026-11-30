import { describe, expect, it } from 'vitest'
import { pickRulerStep, rulerTicks } from './rulerScale'

describe('pickRulerStep', () => {
  it('缩放较大时用 10mm 主刻度、2mm 小刻度', () => {
    expect(pickRulerStep(3.78)).toEqual({ majorMm: 10, minorMm: 2 })
  })

  it('适应窗口时放宽到 20mm 主刻度', () => {
    expect(pickRulerStep(1.7)).toEqual({ majorMm: 20, minorMm: 4 })
  })

  it('极小时逐级放宽到 100mm', () => {
    expect(pickRulerStep(0.3)).toEqual({ majorMm: 100, minorMm: 20 })
  })
})

describe('rulerTicks', () => {
  const step = { majorMm: 10, minorMm: 2 }

  it('从页面 0 点开始按小刻度铺满可视区，每 5 格为主刻度', () => {
    const ticks = rulerTicks(0, 20, 1, step)
    expect(ticks.map((tick) => tick.mm)).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20])
    expect(ticks.filter((tick) => tick.major).map((tick) => tick.mm)).toEqual([0, 10, 20])
  })

  it('页面被滚出可视区时只生成可见刻度，并带上负毫米值', () => {
    const ticks = rulerTicks(-6, 10, 1, step)
    expect(ticks[0]).toEqual({ mm: 6, posPx: 0, major: false })
    expect(ticks.at(-1)).toEqual({ mm: 16, posPx: 10, major: false })
  })

  it('页面在画布中居中时生成负毫米刻度', () => {
    const ticks = rulerTicks(4, 4, 1, step)
    expect(ticks.map((tick) => tick.mm)).toEqual([-4, -2, 0])
  })

  it('缩放为零或可视区为空时没有刻度', () => {
    expect(rulerTicks(0, 100, 0, step)).toEqual([])
    expect(rulerTicks(0, 0, 1, step)).toEqual([])
  })
})
