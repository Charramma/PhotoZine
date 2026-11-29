import type { ExportInput, ExportProgress, ExportResult } from '@shared/ipc/contract'

/** 导出通路的唯一渲染侧封装：组件里不写通道名（AGENTS.md §4.4） */

export function getDefaultExportTarget(root: string, projectName: string): Promise<{ path: string }> {
  return window.pz.invoke('export:default-target', { root, projectName })
}

export function pickExportPath(defaultPath: string): Promise<{ path: string | null }> {
  return window.pz.invoke('export:pick-path', { defaultPath })
}

export function startExport(input: ExportInput): Promise<ExportResult> {
  return window.pz.invoke('export:start', input)
}

export function cancelExport(requestId: string): Promise<{ cancelled: boolean }> {
  return window.pz.invoke('export:cancel', { requestId })
}

export function revealLastExport(): Promise<{ revealed: boolean }> {
  return window.pz.invoke('export:reveal-last', undefined)
}

/** 用系统默认程序打开最近一次导出的 PDF（FR-EXPORT-04） */
export function openLastExport(): Promise<{ opened: boolean; reason?: string }> {
  return window.pz.invoke('export:open-last', undefined)
}

export function onExportProgress(handler: (progress: ExportProgress) => void): () => void {
  return window.pz.onEvent('export:progress', handler)
}
