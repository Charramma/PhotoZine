import type { PreviewEnsureInput, PreviewEnsureResult } from '@shared/ipc/contract'

/** 预览档补齐（总体设计稿 §5）：组件里不写通道名（AGENTS.md §4.4） */

export function ensurePreviews(input: PreviewEnsureInput): Promise<PreviewEnsureResult> {
  return window.pz.invoke('preview:ensure', input)
}

export function cancelPreviews(requestId: string): Promise<{ cancelled: boolean }> {
  return window.pz.invoke('preview:cancel', { requestId })
}

/** 补齐进度走事件流，界面禁止轮询（AGENTS.md §3.4） */
export function onPreviewProgress(
  handler: (progress: { requestId: string; total: number; done: number; currentFile: string }) => void
): () => void {
  return window.pz.onEvent('preview:progress', handler)
}
