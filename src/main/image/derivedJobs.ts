import { IMAGE_PIPELINE } from '@shared/domain/constants'
import type { DerivedEnsureInput, DerivedEnsureResult } from '@shared/ipc/contract'
import { beginWriteAccess } from '../fs/projectStore'
import {
  ensureDerivedImages,
  type DerivedImageTier,
  type DerivedProgress
} from './derivedImages'
import { throttleProgress } from './imagePipeline'

/**
 * 缩略图/预览档补齐的身份表（AGENTS.md §3.4）：进度走事件流，取消用 `AbortController` 传进管线。
 * 只读会话不生成缓存 —— 写字节必须先过 `requireWriteAccess`（D-12）。
 */
const running = new Map<string, AbortController>()

export async function runDerivedEnsure(
  tier: DerivedImageTier,
  input: DerivedEnsureInput,
  onProgress: (progress: DerivedProgress) => void
): Promise<DerivedEnsureResult> {
  const access = beginWriteAccess(input.root)
  if (access.kind === 'denied') return { kind: 'refused', reason: access.reason }

  try {
    const controller = new AbortController()
    running.set(input.requestId, controller)
    const progress = throttleProgress(onProgress, IMAGE_PIPELINE.progressThrottleMs)
    try {
      const outcome = await ensureDerivedImages(access.root, tier, input.photos, controller.signal, progress.push)
      return { kind: 'done', ...outcome }
    } catch (error) {
      if (controller.signal.aborted) return { kind: 'cancelled' }
      throw error
    } finally {
      progress.close()
      running.delete(input.requestId)
    }
  } finally {
    access.release()
  }
}

/** 取消在途补齐；返回是否真的找到这趟请求（界面据此判断它是不是已经自己结束了） */
export function cancelDerivedEnsure(requestId: string): boolean {
  const controller = running.get(requestId)
  if (controller === undefined) return false
  controller.abort()
  return true
}
