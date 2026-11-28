import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PREVIEW_DERIVED, PROJECT_DIRS, THUMBNAIL } from '@shared/domain/constants'
import { writeSample } from './__fixtures__/samples'
import { ensureDerivedImages } from './derivedImages'
import { sharp } from './sharpRuntime'

/** 缩略图/预览档补齐用真实编码结果度量（AGENTS.md §7.1）：尺寸、摆正、跳过与逐张失败 */

let root = ''
const photoIds = {
  landscape: '11111111-1111-4111-8111-111111111111',
  rotated: '22222222-2222-4222-8222-222222222222',
  missing: '33333333-3333-4333-8333-333333333333'
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pz-derived-'))
  await mkdir(path.join(root, PROJECT_DIRS.photos), { recursive: true })
  await writeSample(path.join(root, PROJECT_DIRS.photos), '海边 日落.jpg', {
    format: 'jpeg',
    width: 3200,
    height: 2000,
    seed: 31
  })
  await writeSample(path.join(root, PROJECT_DIRS.photos), '横拍竖显.jpg', {
    format: 'jpeg',
    width: 1200,
    height: 800,
    orientation: 6,
    seed: 32
  })
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const derivedFile = (dir: string, id: string): string => path.join(root, dir, `${id}.jpg`)
const exists = (file: string): Promise<boolean> => stat(file).then(() => true, () => false)

const PHOTOS = [
  { id: photoIds.landscape, fileName: '海边 日落.jpg' },
  { id: photoIds.rotated, fileName: '横拍竖显.jpg' },
  { id: photoIds.missing, fileName: '不在磁盘.jpg' }
]

describe('ensureDerivedImages', () => {
  it('预览档缺的按档位生成长边 1600px 的 JPEG，已摆正；缺失的原图逐张失败不阻断整批', async () => {
    const progress: number[] = []
    const outcome = await ensureDerivedImages(root, 'preview', PHOTOS, new AbortController().signal, (value) =>
      progress.push(value.done)
    )

    expect(outcome.generated).toBe(2)
    expect(outcome.skipped).toBe(0)
    expect(outcome.failures).toHaveLength(1)
    expect(outcome.failures[0]?.photoId).toBe(photoIds.missing)
    expect(progress.at(-1)).toBe(3)

    const landscape = await sharp(derivedFile(PROJECT_DIRS.derivedPreview, photoIds.landscape)).metadata()
    expect(Math.max(landscape.width ?? 0, landscape.height ?? 0)).toBe(PREVIEW_DERIVED.longEdgePx)

    const rotated = await sharp(derivedFile(PROJECT_DIRS.derivedPreview, photoIds.rotated)).metadata()
    expect(rotated.height ?? 0).toBeGreaterThan(rotated.width ?? 0)
    // 摆正后 800×1200 小于档位上限，不放大（与缩略图同一口径）
    expect(Math.max(rotated.width ?? 0, rotated.height ?? 0)).toBe(1200)
  })

  it('缩略图走同一条管线，长边按缩略图档位且已摆正', async () => {
    const outcome = await ensureDerivedImages(root, 'thumb', PHOTOS.slice(0, 2), new AbortController().signal)

    expect(outcome.generated).toBe(2)
    const landscape = await sharp(derivedFile(PROJECT_DIRS.thumbnails, photoIds.landscape)).metadata()
    expect(Math.max(landscape.width ?? 0, landscape.height ?? 0)).toBe(THUMBNAIL.longEdgePx)
    const rotated = await sharp(derivedFile(PROJECT_DIRS.thumbnails, photoIds.rotated)).metadata()
    expect(rotated.height ?? 0).toBeGreaterThan(rotated.width ?? 0)
  })

  it('再次补齐时已有的全部跳过，不再重写', async () => {
    const outcome = await ensureDerivedImages(root, 'preview', PHOTOS.slice(0, 2), new AbortController().signal)

    expect(outcome.generated).toBe(0)
    expect(outcome.skipped).toBe(2)
    expect(outcome.failures).toEqual([])
  })

  it('落盘先写临时名再改名：派生目录里不残留 .tmp 半成品', async () => {
    for (const dir of [PROJECT_DIRS.derivedPreview, PROJECT_DIRS.thumbnails]) {
      const entries = await readdir(path.join(root, dir))
      expect(entries.filter((name) => name.endsWith('.tmp'))).toEqual([])
    }
    expect(await exists(derivedFile(PROJECT_DIRS.derivedPreview, photoIds.landscape))).toBe(true)
    expect(await exists(derivedFile(PROJECT_DIRS.thumbnails, photoIds.landscape))).toBe(true)
  })
})
