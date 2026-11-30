import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { PROJECT_DIRS } from '@shared/domain/constants'
import { derivedPath } from '@shared/domain/project/derivedFiles'
import { PRINT_MAX_LONG_EDGE, type PrintTier } from '@shared/domain/export/printTiers'
import { userReason } from '@shared/domain/userError'
import { projectPath, resolveInRoot } from '../fs/projectPath'
import { writePrint } from './derive'
import { mapWithConcurrency } from './imagePipeline'
import { sharp } from './sharpRuntime'

/**
 * 打印档补齐（总体设计稿 §5/§6）：导出前按每张照片的目标档位生成，
 * 已有文件长边达到目标就跳过，不因一次导出把整本重转一遍。
 *
 * 目标长边会与源图显示长边取小（`withoutEnlargement` 同解）：小图不会为了凑档位被放大，
 * 否则 PDF 里只是多了一份插值出来的模糊像素。原图档再由 40MP 预算封顶。
 */

export interface PrintPhoto {
  id: string
  fileName: string
  /** 源图显示尺寸的长边（px），来自文档快照，免去在主进程再探一次原图 */
  sourceLong: number
  tier: PrintTier
}

export interface PrintProgress {
  total: number
  done: number
  currentFile: string
}

export interface PrintFailure {
  photoId: string
  reason: string
}

export interface PrintOutcome {
  generated: number
  skipped: number
  failures: PrintFailure[]
}

type Step = { kind: 'generated' } | { kind: 'skipped' } | { kind: 'failed'; failure: PrintFailure }

const requiredLongEdge = (photo: PrintPhoto): number =>
  Math.min(photo.sourceLong, photo.tier === 'original' ? PRINT_MAX_LONG_EDGE : photo.tier)

/** 读已有打印档的长边；文件坏了或读不出就当作"没有"，重转一次比留着坏图诚实 */
async function existingLongEdge(file: string): Promise<number | null> {
  try {
    const metadata = await sharp(file).metadata()
    const width = metadata.width ?? 0
    const height = metadata.height ?? 0
    return Math.max(width, height)
  } catch {
    return null
  }
}

async function ensureOne(root: string, photo: PrintPhoto): Promise<Step> {
  const target = resolveInRoot(root, derivedPath(PROJECT_DIRS.derivedPrint, photo.id))
  if (target === null) {
    return { kind: 'failed', failure: { photoId: photo.id, reason: '照片标识不合法，无法定位打印档' } }
  }
  const required = requiredLongEdge(photo)
  const existing = await stat(target).then(() => existingLongEdge(target), () => null)
  if (existing !== null && existing >= required) return { kind: 'skipped' }

  const source = resolveInRoot(root, `${PROJECT_DIRS.photos}/${photo.fileName}`)
  if (source === null) {
    return { kind: 'failed', failure: { photoId: photo.id, reason: '原图文件名不合法，无法生成打印档' } }
  }

  // 临时名带随机后缀：同一张照片的并发补齐不会互相写坏对方的半成品
  const staging = `${target}.${randomUUID()}.tmp`
  try {
    await writePrint(source, staging, photo.tier)
    await rename(staging, target)
    return { kind: 'generated' }
  } catch (error) {
    await rm(staging, { force: true })
    return { kind: 'failed', failure: { photoId: photo.id, reason: userReason(error) } }
  }
}

export async function ensurePrintImages(
  root: string,
  photos: readonly PrintPhoto[],
  signal: AbortSignal,
  onProgress?: (progress: PrintProgress) => void
): Promise<PrintOutcome> {
  await mkdir(projectPath(root, PROJECT_DIRS.derivedPrint), { recursive: true })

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
