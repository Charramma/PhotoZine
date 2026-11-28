import type { DerivedEnsureInput, DerivedEnsureResult } from '@shared/ipc/contract'

/**
 * 缩略图/预览档补齐（总体设计稿 §5、T4-CACHE）：组件里不写通道名（AGENTS.md §4.4）。
 * 两档共用一条进度事件，消费方按 `tier` 过滤自己关心的那一档。
 */

export type DerivedProgressEvent = {
  requestId: string
  tier: 'thumb' | 'preview'
  total: number
  done: number
  currentFile: string
}

export function ensureThumbnails(input: DerivedEnsureInput): Promise<DerivedEnsureResult> {
  return window.pz.invoke('thumb:ensure', input)
}

export function ensurePreviews(input: DerivedEnsureInput): Promise<DerivedEnsureResult> {
  return window.pz.invoke('preview:ensure', input)
}

export function cancelDerived(requestId: string, tier: 'thumb' | 'preview'): Promise<{ cancelled: boolean }> {
  return tier === 'thumb'
    ? window.pz.invoke('thumb:cancel', { requestId })
    : window.pz.invoke('preview:cancel', { requestId })
}

export function onDerivedProgress(handler: (progress: DerivedProgressEvent) => void): () => void {
  return window.pz.onEvent('derived:progress', handler)
}
