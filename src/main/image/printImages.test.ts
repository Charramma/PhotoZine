import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PROJECT_DIRS } from '@shared/domain/constants'
import { writeSample } from './__fixtures__/samples'
import { ensurePrintImages, type PrintPhoto } from './printImages'
import { sharp } from './sharpRuntime'

/** 打印档补齐：按目标档位生成、已达标跳过、小图不放大、缺失原图逐张失败（§5/§6） */

let root = ''
const ids = {
  large: '11111111-1111-4111-8111-111111111111',
  small: '22222222-2222-4222-8222-222222222222',
  missing: '33333333-3333-4333-8333-333333333333'
}

const targets = (tier: PrintPhoto['tier']): PrintPhoto[] => [
  { id: ids.large, fileName: '大幅 海报.jpg', sourceLong: 3200, tier },
  { id: ids.small, fileName: '小图.jpg', sourceLong: 800, tier },
  { id: ids.missing, fileName: '不在磁盘.jpg', sourceLong: 1000, tier }
]

const printFile = (id: string): string => path.join(root, PROJECT_DIRS.derivedPrint, `${id}.jpg`)

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pz-print-'))
  await mkdir(path.join(root, PROJECT_DIRS.photos), { recursive: true })
  await writeSample(path.join(root, PROJECT_DIRS.photos), '大幅 海报.jpg', {
    format: 'jpeg',
    width: 3200,
    height: 2000,
    seed: 41
  })
  await writeSample(path.join(root, PROJECT_DIRS.photos), '小图.jpg', {
    format: 'jpeg',
    width: 800,
    height: 600,
    seed: 42
  })
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const longEdge = async (file: string): Promise<number> => {
  const meta = await sharp(file).metadata()
  return Math.max(meta.width ?? 0, meta.height ?? 0)
}

describe('ensurePrintImages', () => {
  it('按档位生成：大图缩到 1600，小图不放大，缺图逐张失败不阻断整批', async () => {
    const progress: number[] = []
    const outcome = await ensurePrintImages(root, targets(1600), new AbortController().signal, (value) =>
      progress.push(value.done)
    )

    expect(outcome.generated).toBe(2)
    expect(outcome.skipped).toBe(0)
    expect(outcome.failures.map((failure) => failure.photoId)).toEqual([ids.missing])
    expect(progress.at(-1)).toBe(3)
    expect(await longEdge(printFile(ids.large))).toBe(1600)
    expect(await longEdge(printFile(ids.small))).toBe(800)
  })

  it('已有档位不足时升档重转，达标的不再转', async () => {
    const outcome = await ensurePrintImages(root, targets(2480), new AbortController().signal)

    expect(outcome.generated).toBe(1)
    expect(outcome.skipped).toBe(1)
    expect(await longEdge(printFile(ids.large))).toBe(2480)
  })

  it('再次以同一档位补齐时全部跳过，且不残留 .tmp', async () => {
    const outcome = await ensurePrintImages(root, targets(2480), new AbortController().signal)

    expect(outcome.generated).toBe(0)
    expect(outcome.skipped).toBe(2)
    const entries = await readdir(path.join(root, PROJECT_DIRS.derivedPrint))
    expect(entries.filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect((await stat(printFile(ids.large))).isFile()).toBe(true)
  })

  it('原图档按 40MP 预算封顶，不会把小图放大', async () => {
    await ensurePrintImages(root, targets('original'), new AbortController().signal)

    expect(await longEdge(printFile(ids.large))).toBe(3200)
    expect(await longEdge(printFile(ids.small))).toBe(800)
  })
})
