import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { DERIVED_TIERS, PROJECT_DIRS, type DerivedTier } from '@shared/domain/constants'
import { derivedPath } from '@shared/domain/project/derivedFiles'
import { userReason } from '@shared/domain/userError'
import { projectPath, resolveInRoot } from '../fs/projectPath'
import { writePreview, writeThumbnail } from './derive'
import { mapWithConcurrency } from './imagePipeline'

/**
 * 缩略图与预览档的按需补齐（总体设计稿 §5、T4-CACHE）：
 * 打开项目或清理缓存后按照片清单请求一次，已有的跳过、缺的从原图生成。
 *
 * 两档的落盘口径完全一样，只有规格与目录不同 —— 共用这一条流水线，
 * 避免"缩略图重建"与"预览补齐"各写一份进度/取消/半成品清理。
 * 缓存是可丢弃的（AGENTS.md §5.5）：缺了不阻塞主流程，生成失败只是这张图留空框。
 */

export type DerivedImageTier = Extract<DerivedTier, 'thumb' | 'preview'>

export interface DerivedPhoto {
  id: string
  fileName: string
}

export interface DerivedProgress {
  total: number
  done: number
  currentFile: string
}

export interface DerivedFailure {
  photoId: string
  reason: string
}

export interface DerivedOutcome {
  generated: number
  skipped: number
  failures: DerivedFailure[]
}

type Step = { kind: 'generated' } | { kind: 'skipped' } | { kind: 'failed'; failure: DerivedFailure }

const exists = (file: string): Promise<boolean> => stat(file).then(() => true, () => false)

const WRITERS = {
  thumb: writeThumbnail,
  preview: writePreview
} as const

async function ensureOne(root: string, tier: DerivedImageTier, photo: DerivedPhoto): Promise<Step> {
  const target = resolveInRoot(root, derivedPath(DERIVED_TIERS[tier], photo.id))
  if (target === null) {
    return { kind: 'failed', failure: { photoId: photo.id, reason: '照片标识不合法，无法定位派生档' } }
  }
  if (await exists(target)) return { kind: 'skipped' }

  const source = resolveInRoot(root, `${PROJECT_DIRS.photos}/${photo.fileName}`)
  if (source === null) {
    return { kind: 'failed', failure: { photoId: photo.id, reason: '原图文件名不合法，无法生成派生档' } }
  }

  // 临时名带随机后缀：同一张照片的并发补齐不会互相写坏对方的半成品
  const staging = `${target}.${randomUUID()}.tmp`
  try {
    await WRITERS[tier](source, staging)
    await rename(staging, target)
    return { kind: 'generated' }
  } catch (error) {
    await rm(staging, { force: true })
    return { kind: 'failed', failure: { photoId: photo.id, reason: userReason(error) } }
  }
}

export async function ensureDerivedImages(
  root: string,
  tier: DerivedImageTier,
  photos: readonly DerivedPhoto[],
  signal: AbortSignal,
  onProgress?: (progress: DerivedProgress) => void
): Promise<DerivedOutcome> {
  await mkdir(projectPath(root, DERIVED_TIERS[tier]), { recursive: true })

  const total = photos.length
  let done = 0
  const steps = await mapWithConcurrency(
    photos,
    async (photo) => {
      const step = await ensureOne(root, tier, photo)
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
