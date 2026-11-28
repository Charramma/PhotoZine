import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PROJECT_DIRS } from '@shared/domain/constants'
import { clearProjectCache, measureProject } from './projectCache'

/** 缓存统计与清理（FR-SET-02/FR-PHOTO-06）：缓存只算派生档，导出目录不算；清理只清内容不清目录 */

let root = ''

const write = async (relative: string, bytes: number): Promise<void> => {
  const file = path.join(root, relative)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, Buffer.alloc(bytes, 1))
}

const exists = (relative: string): Promise<boolean> =>
  access(path.join(root, relative)).then(
    () => true,
    () => false
  )

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pz-cache-'))
  await write(`${PROJECT_DIRS.photos}/a.jpg`, 1000)
  await write(`${PROJECT_DIRS.thumbnails}/thumb.jpg`, 200)
  await write(`${PROJECT_DIRS.derivedPreview}/preview.jpg`, 300)
  await write(`${PROJECT_DIRS.derivedPrint}/print.jpg`, 400)
  await write(`${PROJECT_DIRS.derivedHeic}/decoded.jpg`, 500)
  await write(`${PROJECT_DIRS.export}/一本杂志.pdf`, 600)
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('measureProject', () => {
  it('缓存只统计三档派生图与缩略图，导出文件算进整项目占用', async () => {
    const usage = await measureProject(root)

    expect(usage.cacheFiles).toBe(4)
    expect(usage.cacheBytes).toBe(1400)
    expect(usage.totalFiles).toBe(6)
    expect(usage.totalBytes).toBe(3000)
  })
})

describe('clearProjectCache', () => {
  it('清空缓存内容但保留目录，导出与照片不受影响', async () => {
    const cleared = await clearProjectCache(root)

    expect(cleared.clearedFiles).toBe(4)
    expect(cleared.clearedBytes).toBe(1400)
    for (const dir of [
      PROJECT_DIRS.thumbnails,
      PROJECT_DIRS.derivedPreview,
      PROJECT_DIRS.derivedPrint,
      PROJECT_DIRS.derivedHeic
    ]) {
      expect(await readdir(path.join(root, dir))).toEqual([])
    }
    expect(await exists(`${PROJECT_DIRS.photos}/a.jpg`)).toBe(true)
    expect(await exists(`${PROJECT_DIRS.export}/一本杂志.pdf`)).toBe(true)
  })

  it('再统计时缓存归零', async () => {
    const usage = await measureProject(root)

    expect(usage.cacheBytes).toBe(0)
    expect(usage.cacheFiles).toBe(0)
    expect(usage.totalBytes).toBe(1600)
  })
})
