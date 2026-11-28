import { describe, expect, it, vi } from 'vitest'
import { disposePrintWindow, markPrintReady, waitForPrintReady } from './printWindowState'

/** 打印就绪协议（总体设计稿 §6）：导出侧必须能被就绪、取消、关窗与超时四条路径收口 */

describe('waitForPrintReady', () => {
  it('就绪事件先到时立即返回页数', async () => {
    markPrintReady(1, 6)
    await expect(waitForPrintReady(1)).resolves.toBe(6)
    disposePrintWindow(1)
  })

  it('先挂起后报到时由就绪事件唤醒', async () => {
    const pending = waitForPrintReady(2)
    markPrintReady(2, 3)
    await expect(pending).resolves.toBe(3)
    disposePrintWindow(2)
  })

  it('取消信号让等待立即失败', async () => {
    const controller = new AbortController()
    const pending = waitForPrintReady(3, { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toThrow('导出已取消')
    disposePrintWindow(3)
  })

  it('打印窗口关闭时挂起的等待不会永远悬着', async () => {
    const pending = waitForPrintReady(4)
    disposePrintWindow(4)
    await expect(pending).rejects.toThrow('打印窗口已关闭')
  })

  it('迟迟不报到时按超时失败', async () => {
    vi.useFakeTimers()
    try {
      const pending = waitForPrintReady(5, { timeoutMs: 5000 })
      // 先挂上断言再推进计时器，避免拒绝发生在 await expect 之前被判成未处理拒绝
      const assertion = expect(pending).rejects.toThrow('没有报到')
      await vi.advanceTimersByTimeAsync(5000)
      await assertion
      disposePrintWindow(5)
    } finally {
      vi.useRealTimers()
    }
  })
})
