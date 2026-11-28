import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { PROJECT_DIRS } from '@shared/domain/constants'
import { derivedPath } from '@shared/domain/project/derivedFiles'
import { userReason } from '@shared/domain/userError'
import { projectPath, resolveInRoot } from '../fs/projectPath'
import { writePreview } from './derive'
import { mapWithConcurrency } from './imagePipeline'

/**
 * 预览档按需补齐（总体设计稿 §5）：打开项目后界面请求一次，已有的跳过、缺的从原图生成。
 *
 * 缓存是可丢弃的（AGENTS.md §5.5）：缺了不阻塞主流程，生成失败也只是这张图留空框，
 * 不把整批当作失败。落盘先写 `.tmp` 再 rename，避免留下"看起来存在、实际是半张"的 JPEG。
 * 目录本身可能被用户删掉，进入时补建 —— 重建缓存不需要项目的写锁之外任何前置条件。
 */

export interface PreviewPhoto {
  id: string
  fileName: string
}

export interface PreviewProgress {
  total: number
  done: number
  currentFile: string
}

export interface PreviewFailure {
  photoId: string
  reason: string
}

export interface PreviewOutcome {
  generated: number
  skipped: number
  failures: PreviewFailure[]
}

type Step = { kind: 'generated' } | { kind: 'skipped' } | { kind: 'failed'; failure: PreviewFailure }

const exists = (file: string): Promise<boolean> => stat(file).then(() => true, () => false)

async function ensureOne(root: string, photo: PreviewPhoto): Promise<Step> {
  const target = resolveInRoot(root, derivedPath(PROJECT_DIRS.derivedPreview, photo.id))
  if (target === null) {
    return { kind: 'failed', failure: { photoId: photo.id, reason: '照片标识不合法，无法定位预览档' } }
  }
  if (await exists(target)) return { kind: 'skipped' }

  const source = resolveInRoot(root, `${PROJECT_DIRS.photos}/${photo.fileName}`)
  if (source === null) {
    return { kind: 'failed', failure: { photoId: photo.id, reason: '原图文件名不合法，无法生成预览档' } }
  }

  const staging = `${target}.tmp`
  try {
    await writePreview(source, staging)
    await rename(staging, target)
    return { kind: 'generated' }
  } catch (error) {
    await rm(staging, { force: true })
    return { kind: 'failed', failure: { photoId: photo.id, reason: userReason(error) } }
  }
}

export async function ensurePreviewImages(
  root: string,
  photos: readonly PreviewPhoto[],
  signal: AbortSignal,
  onProgress?: (progress: PreviewProgress) => void
): Promise<PreviewOutcome> {
  await mkdir(projectPath(root, PROJECT_DIRS.derivedPreview), { recursive: true })

  const total = photos.length
  let done = 0
  const steps = await mapWithConcurrency(
    photos,
    async (photo) => {
      const step = await ensureOne(root, photo)
      done += 1
      onProgress?.({ total, done, currentFile: photo.fileName })
      return step
    },
    signal
  )

  return {
    generated: steps.filter((step) => step.kind === 'generated').length,
    skipped: steps.filter((step) => step.kind === 'skipped').length,
    failures: steps.flatMap((step) => (step.kind === 'failed' ? [step.failure] : []))
  }
}
