import type { PrintSnapshot } from '@shared/ipc/contract'

/**
 * 打印窗口的跨进程调用（AGENTS.md §4.4：组件里不出现通道名）。
 * 版面输入经主进程中转：打印窗口是另一个渲染进程，读不到编辑器窗口的 store（总体设计稿 §6 第 3 步）。
 */

export function openPrintWindow(snapshot: PrintSnapshot): Promise<{ windowId: number }> {
  return window.pz.invoke('print-window:open', snapshot)
}

/** 打印窗口取走注入的版面输入（文档快照 + 派生档），取不到就是没有待渲染的版面 */
export function takePrintSnapshot(): Promise<PrintSnapshot | null> {
  return window.pz.invoke('print-window:take').then(({ snapshot }) => snapshot)
}

/** 渲染完成的上报：页数由版面自己数，主进程据此广播给编辑器窗口 */
export function reportPrintReady(pages: number): Promise<void> {
  return window.pz.invoke('print-window:report-ready', { pages })
}

export function closePrintWindow(): Promise<void> {
  return window.pz.invoke('print-window:close')
}

/** 打印窗口渲染完成的事件：编辑器只镜像这一份，不自己数页 */
export function onPrintWindowReady(handler: (payload: { windowId: number; pages: number; at: string }) => void): () => void {
  return window.pz.onEvent('print-window:ready', handler)
}
