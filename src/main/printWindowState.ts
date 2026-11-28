import type { PrintSnapshot } from '@shared/ipc/contract'

/**
 * 每个打印窗口的待渲染快照与就绪状态（总体设计稿 §6）。
 *
 * 快照按 `webContents.id` 归属，而不是全局只留一份：编辑器的手动打印窗口与
 * 导出用的离屏窗口可能同时在，共用一份会在两者之间串版面。窗口关闭即清掉，
 * 重载后取不到快照就报错，绝不渲染一份来历不明的文档。
 */
interface Waiter {
  resolve: (pages: number) => void
  reject: (error: Error) => void
}

interface WindowState {
  snapshot: PrintSnapshot | null
  readyPages: number | null
  waiters: Waiter[]
}

export interface PrintReadyOptions {
  signal?: AbortSignal
  /** 版面迟迟不报到时的兜底：渲染进程崩溃或入口加载失败不会自己发就绪事件 */
  timeoutMs?: number
}

const states = new Map<number, WindowState>()

function stateOf(windowId: number): WindowState {
  const existing = states.get(windowId)
  if (existing !== undefined) return existing
  const created: WindowState = { snapshot: null, readyPages: null, waiters: [] }
  states.set(windowId, created)
  return created
}

export function preparePrintWindow(windowId: number, snapshot: PrintSnapshot): void {
  const state = stateOf(windowId)
  state.snapshot = snapshot
  state.readyPages = null
}

/** 打印窗口挂载后取走快照：取走即删，重载时必须重新注入 */
export function takePrintSnapshot(windowId: number): PrintSnapshot | null {
  const state = stateOf(windowId)
  const snapshot = state.snapshot
  state.snapshot = null
  return snapshot
}

export function markPrintReady(windowId: number, pages: number): void {
  const state = stateOf(windowId)
  state.readyPages = pages
  for (const waiter of state.waiters.splice(0)) waiter.resolve(pages)
}

/** 导出侧等待版面就绪：就绪事件可能先于等待登记，所以先查 `readyPages` 再挂起 */
export function waitForPrintReady(windowId: number, options: PrintReadyOptions = {}): Promise<number> {
  const state = stateOf(windowId)
  if (state.readyPages !== null) return Promise.resolve(state.readyPages)

  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const waiter: Waiter = {
      resolve: (pages) => {
        cleanup()
        resolve(pages)
      },
      reject: (error) => {
        cleanup()
        reject(error)
      }
    }
    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      const order = state.waiters.indexOf(waiter)
      if (order >= 0) state.waiters.splice(order, 1)
    }
    const onAbort = (): void => waiter.reject(new Error('导出已取消'))
    const onTimeout = (): void =>
      waiter.reject(new Error(`打印窗口 ${Math.round((options.timeoutMs ?? 0) / 1000)} 秒内没有报到，版面可能加载失败`))

    if (options.signal?.aborted === true) {
      onAbort()
      return
    }
    state.waiters.push(waiter)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.timeoutMs !== undefined) timer = setTimeout(onTimeout, options.timeoutMs)
  })
}

export function disposePrintWindow(windowId: number): void {
  const state = states.get(windowId)
  if (state !== undefined) {
    for (const waiter of state.waiters.splice(0)) {
      waiter.reject(new Error('打印窗口已关闭，版面没有完成渲染'))
    }
  }
  states.delete(windowId)
}
