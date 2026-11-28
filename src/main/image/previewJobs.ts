import { IMAGE_PIPELINE } from '@shared/domain/constants'
import type { PreviewEnsureInput, PreviewEnsureResult } from '@shared/ipc/contract'
import { requireWriteAccess } from '../fs/projectStore'
import { ensurePreviewImages, type PreviewProgress } from './previewImages'
import { throttleProgress } from './imagePipeline'

/**
 * 预览档补齐的身份表（AGENTS.md §3.4）：进度走事件流，取消用 `AbortController` 传进管线。
 * 只读会话不生成缓存 —— 写字节必须先过 `requireWriteAccess`（D-12）。
 */
const running = new Map<string, AbortController>()

export async function runPreviewEnsure(
  input: PreviewEnsureInput,
  onProgress: (progress: PreviewProgress) => void
): Promise<PreviewEnsureResult> {
  const access = requireWriteAccess(input.root)
  if (access.kind === 'denied') return { kind: 'refused', reason: access.reason }

  const controller = new AbortController()
  running.set(input.requestId, controller)
  const progress = throttleProgress(onProgress, IMAGE_PIPELINE.progressThrottleMs)
  try {
    const outcome = await ensurePreviewImages(access.root, input.photos, controller.signal, progress.push)
    return { kind: 'done', ...outcome }
  } catch (error) {
    if (controller.signal.aborted) return { kind: 'cancelled' }
    throw error
  } finally {
    progress.close()
    running.delete(input.requestId)
  }
}

/** 取消在途补齐；返回是否真的找到这趟请求（界面据此判断它是不是已经自己结束了） */
export function cancelPreviewEnsure(requestId: string): boolean {
  const controller = running.get(requestId)
  if (controller === undefined) return false
  controller.abort()
  return true
}
