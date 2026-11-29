import { describe, expect, it } from 'vitest'
import { DEFAULT_FOCUS } from '../constants'
import type { PageItem, PhotoItem } from '../project/schema'
import { makeDocument, makePhoto, makePhotoList, photoAt } from '../project/__fixtures__/document'
import { photoOrientation, templateSchema } from '../template/schema'
import editorialWhiteJson from '../../../../resources/templates/editorial-white.json'
import travelJson from '../../../../resources/templates/travel-documentary.json'
import { autoLayoutDocument, computeLayout, sameLayout, type PlannedPage } from './computeLayout'

/**
 * 自动排版的用例（总体设计稿 §4.2、§9 "排版不变式必须属性化"，需求 FR-LAYOUT-02 的七条硬要求）。
 *
 * 模板直接用仓库里真实发布的那份（`resources/templates/editorial-white.json`）：
 * 算法与配置一起进版本库，任一侧改动都会在这里撞到，不存在"测试里那套版式"与"产品里那套"的分叉。
 */

const template = templateSchema.parse(editorialWhiteJson)
const PATTERNS = new Map(template.patterns.map((pattern) => [pattern.id, pattern]))

function patternOf(id: string) {
  const pattern = PATTERNS.get(id)
  if (pattern === undefined) throw new Error(`夹具模板里没有版式 ${id}`)
  return pattern
}

const LANDSCAPE = { displayWidth: 4000, displayHeight: 2667, encodedWidth: 4000, encodedHeight: 2667, aspect: 4000 / 2667 }
const PORTRAIT = { displayWidth: 2000, displayHeight: 3000, encodedWidth: 2000, encodedHeight: 3000, aspect: 2 / 3 }
const SQUARE = { displayWidth: 3000, displayHeight: 3000, encodedWidth: 3000, encodedHeight: 3000, aspect: 1 }

function photosOf(count: number, patch: Partial<PhotoItem> = {}): PhotoItem[] {
  return makePhotoList(count, Array.from({ length: count }, () => patch))
}

function docWith(photos: PhotoItem[], pages: PageItem[] = [], patches: Parameters<typeof makeDocument>[0] = {}) {
  return makeDocument({ photos, pages, ...patches })
}

/** 描述里塞满 n 个汉字（1 字 = 1 个"字"，与 `typesetChars` 口径一致） */
function longDescription(chars: number): PhotoItem['description'] {
  const text = '海'
  return { blocks: [{ runs: [{ text: text.repeat(chars) }] }] }
}

/** 按规划结果把照片摊平：页序拼起来就是"这一本读下来的顺序" */
function flatPhotoIds(pages: readonly PlannedPage[]): (string | null)[] {
  return pages.flatMap((page) =>
    page.kind === 'auto' ? page.slots.map((slot) => slot.photoId) : page.page.slots.map((slot) => slot.photoId)
  )
}

const layout = (document: ReturnType<typeof makeDocument>) => computeLayout(document, template)

describe('硬要求：封面与序列', () => {
  it('封面恒为第 1 页，用 coverPhotoId，未设置时回落首张（§4.2.4）', () => {
    const photos = photosOf(3)
    const explicit = layout(docWith(photos, [], { meta: { ...makeDocument().meta, coverPhotoId: photoAt(photos, 2).id } }))
    expect(explicit.report.coverPhotoId).toBe(photoAt(photos, 2).id)
    expect(flatPhotoIds(explicit.pages)[0]).toBe(photoAt(photos, 2).id)
    expect(patternOf(String(explicit.pages[0]?.kind === 'auto' ? explicit.pages[0].patternId : '')).role).toBe('cover')

    const fallback = layout(docWith(photos, [], { meta: { ...makeDocument().meta, coverPhotoId: null } }))
    expect(fallback.report.coverPhotoId).toBe(photoAt(photos, 0).id)
  })

  it('封面照片既上封面，也留在自己那一页（描述因此有地方显示）', () => {
    const photos = photosOf(6)
    const coverId = photoAt(photos, 2).id
    const plan = layout(docWith(photos, [], { meta: { ...makeDocument().meta, coverPhotoId: coverId } }))
    const ids = flatPhotoIds(plan.pages).filter((id): id is string => id !== null)
    expect(plan.pages[0]?.kind === 'auto' ? plan.pages[0].patternId : '').toBe('cover-full')
    // 第 1 页是封面，第 2 页起是正文：正文里六张各一次，顺序与照片序列完全一致
    expect(ids[0]).toBe(coverId)
    expect(ids.slice(1)).toEqual(photos.map((photo) => photo.id))
    // 封面的那张在全书出现两次，其余照片一张不多
    expect(ids.filter((id) => id === coverId)).toHaveLength(2)
    expect(new Set(ids).size).toBe(photos.length)
  })

  it('封面照片在自己那一页绑的是它的描述（不是标题）', () => {
    const photos = photosOf(2)
    const coverId = photoAt(photos, 1).id
    const plan = layout(docWith(photos, [], { meta: { ...makeDocument().meta, coverPhotoId: coverId } }))
    const cover = plan.pages[0]
    const body = plan.pages[1]
    // 封面页绑的是项目级文字，描述不在这页
    expect(cover?.kind === 'auto' ? cover.texts.map((text) => text.kind) : []).toEqual(['meta', 'meta'])
    // 正文页绑的是它的描述：封面与正文各司其职，一条内容都不会凭空消失
    expect(body?.kind === 'auto' ? body.texts : []).toContainEqual(
      expect.objectContaining({ kind: 'photo-description', photoId: coverId })
    )
  })

  it('按当前顺序依次填充，不跨页乱序（硬要求 1）', () => {
    const photos = photosOf(17)
    const plan = layout(docWith(photos))
    const expected = [photos[0]?.id, ...photos.slice(1).map((photo) => photo.id)]
    expect(flatPhotoIds(plan.pages)).toEqual(expected)
  })

  it('只有一张照片时排成「封面 + 它的正文页」，两页都不留空槽', () => {
    const photos = photosOf(1)
    const plan = layout(docWith(photos, [], { meta: { ...makeDocument().meta, coverPhotoId: photoAt(photos, 0).id } }))
    expect(plan.pages).toHaveLength(2)
    expect(plan.report.emptySlotTotal).toBe(0)
    expect(plan.report.unplacedPhotoIds).toEqual([])
    // 封面页的版式不重复出现：正文只有一页
    expect(flatPhotoIds(plan.pages).filter((id) => id === photoAt(photos, 0).id)).toHaveLength(2)
  })

  it('没有照片时不产出任何页', () => {
    const plan = layout(docWith([]))
    expect(plan.pages).toEqual([])
    expect(plan.report.placedPhotoIds).toEqual([])
    expect(plan.report.unplacedPhotoIds).toEqual([])
  })
})

describe('硬要求：槽位与照片', () => {
  it('不产生空槽（硬要求 2），1 到 40 张逐一验证', () => {
    for (let count = 1; count <= 40; count += 1) {
      const plan = layout(docWith(photosOf(count)))
      expect(plan.report.emptySlotTotal, `${count} 张`).toBe(0)
      expect(plan.report.unplacedPhotoIds, `${count} 张`).toEqual([])
    }
  })

  it('整批同朝向时不会把图放错方向的槽（硬要求 3）', () => {
    const check = (patch: Partial<PhotoItem>, label: string) => {
      const photos = photosOf(8, patch)
      const byId = new Map(photos.map((photo) => [photo.id, photo]))
      const mismatches: string[] = []
      for (const page of layout(docWith(photos)).pages) {
        if (page.kind !== 'auto') continue
        const pattern = patternOf(page.patternId)
        page.slots.forEach((slot, index) => {
          const photo = slot.photoId === null ? undefined : byId.get(slot.photoId)
          const accept = pattern.slots[index]
          if (photo === undefined || accept === undefined) return
          if (!accept.accept.orientations.includes(photoOrientation(photo.aspect))) {
            mismatches.push(`${pattern.id} 的第 ${index} 槽只收 ${accept.accept.orientations.join('/')}）`)
          }
        })
      }
      expect(mismatches, label).toEqual([])
    }
    check(LANDSCAPE, '整批横图')
    check(PORTRAIT, '整批竖图')
  })

  it('同一页不重复同一张照片（硬要求 4）', () => {
    const plan = layout(docWith(photosOf(12)))
    for (const page of plan.pages) {
      const ids = flatPhotoIds([page])
      const filled = ids.filter((id): id is string => id !== null)
      expect(new Set(filled).size).toBe(filled.length)
    }
  })

  it('照片增减时页数随之增减，不出现半空页（硬要求 6）', () => {
    const counts = [2, 3, 5, 8, 13]
    const pageCounts = counts.map((count) => layout(docWith(photosOf(count))).pages.length)
    expect(pageCounts).toEqual([...pageCounts].sort((a, b) => a - b))
    expect(pageCounts[0]).toBeLessThan(Number(pageCounts.at(-1)))
  })
})

describe('硬要求：文字分档与容量', () => {
  it('长文进独占长文页，而不是被塞进图注页（硬要求 5）', () => {
    const essayPhoto = makePhoto(0, { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', ...LANDSCAPE, description: longDescription(700) })
    const shortPhoto = makePhoto(1, { id: 'ssssssss-ssss-4sss-8sss-ssssssssssss', ...SQUARE })
    const document = docWith([essayPhoto, shortPhoto], [], { meta: { ...makeDocument().meta, coverPhotoId: shortPhoto.id } })
    const plan = layout(document)
    const essayPage = plan.pages.find(
      (page) => page.kind === 'auto' && page.texts.some((text) => text.kind === 'photo-description' && text.photoId === essayPhoto.id)
    )
    expect(essayPage?.kind === 'auto' ? essayPage.patternId : null).toBe('essay')
    expect(plan.report.clippedTextTotal).toBe(0)
    expect(plan.report.clippedPageCount).toBe(0)
  })

  it('超出声明容量但缩字号放得下：报告记 shrink 与生效字号（§4.3）', () => {
    // 项目名 40 字 > 封面标题块声明的 24 字；一级级缩到 7.5mm 才放得下
    // 这条同时验证 `meta` 绑定的文字块也参与判读（不只是照片描述）
    const photos = photosOf(2)
    const document = docWith(photos, [], {
      meta: { ...makeDocument().meta, name: '潮汐与灯塔'.repeat(8), subtitle: '', coverPhotoId: photoAt(photos, 0).id }
    })
    const cover = layout(document).report.pages[0]
    expect(cover?.patternId).toBe('cover-full')
    const title = cover?.texts.find((text) => text.key === 'title')
    expect(title?.applied).toBe('shrink')
    expect(title?.fontSizeMm).toBeCloseTo(7.5, 10)
    expect(layout(document).report.clippedTextTotal).toBe(0)
  })

  it('缩到下限仍装不下时如实报告截断页（禁止静默截断的前置条件）', () => {
    const coverPhoto = makePhoto(0, { id: 'coccccccc-cccc-4ccc-8ccc-cccccccccccc', ...SQUARE })
    const longPhoto = makePhoto(1, {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      ...LANDSCAPE,
      description: longDescription(2000)
    })
    const plan = layout(docWith([longPhoto, coverPhoto], [], { meta: { ...makeDocument().meta, coverPhotoId: coverPhoto.id } }))
    expect(plan.report.clippedTextTotal).toBe(1)
    expect(plan.report.clippedPageCount).toBe(1)
    expect(plan.report.pages.at(1)?.patternId).toBe('essay')
  })

  it('promote：单图页放不下时换成链指定的长文页，只带这一张照片', () => {
    const coverPhoto = makePhoto(0, { id: 'coccccccc-cccc-4ccc-8ccc-cccccccccccc', ...SQUARE })
    const essayPhoto = makePhoto(1, {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      ...PORTRAIT,
      description: longDescription(600)
    })
    const outcome = autoLayoutDocument(
      docWith([essayPhoto, coverPhoto], [], { meta: { ...makeDocument().meta, coverPhotoId: coverPhoto.id } }),
      template,
      () => 'page'
    )
    if (outcome === null) throw new Error('首次排版不该返回 null')
    const promoted = outcome.document.pages.at(1)
    expect(promoted?.patternId).toBe('essay')
    expect(promoted?.slots.map((slot) => slot.photoId)).toEqual([essayPhoto.id])
    expect(promoted?.texts.find((text) => text.key === 'body')).toMatchObject({ overflowApplied: 'promote' })
    expect(outcome.report.clippedTextTotal).toBe(0)
  })
})

describe('硬要求：锁定页', () => {
  const lockedPage = (id: string, photoIds: (string | null)[], patternId = 'pair-stack'): PageItem => ({
    id,
    patternId,
    locked: true,
    slots: patternOf(patternId).slots.map((_, index) => ({
      photoId: photoIds[index] ?? null,
      fit: undefined,
      focus: { x: DEFAULT_FOCUS, y: DEFAULT_FOCUS }
    })),
    texts: []
  })

  it('锁定页原样保留，其余照片在锁之间重流（硬要求 7）', () => {
    const photos = photosOf(9)
    const locked = lockedPage('l1', [photoAt(photos, 5).id, photoAt(photos, 6).id])
    const document = docWith(photos, [locked])
    const plan = layout(document)

    expect(plan.report.lockedPreserved).toBe(1)
    const kept = plan.pages.find((page) => page.kind === 'locked')
    expect(kept?.kind === 'locked' ? kept.page : null).toEqual(locked)

    const ids = flatPhotoIds(plan.pages).filter((id): id is string => id !== null)
    expect(new Set(ids).size).toBe(ids.length)
    // 锁把序列切成两段：5 之前的照片排在锁前，6 之后的排在锁后
    const lockPosition = ids.indexOf(photoAt(photos, 5).id)
    expect(ids.slice(0, lockPosition)).toEqual(expect.arrayContaining([photoAt(photos, 1).id, photoAt(photos, 4).id]))
    expect(ids.indexOf(photoAt(photos, 7).id)).toBeGreaterThan(lockPosition)
  })

  it('多道锁按原有相对顺序排布，各自前后互不串段', () => {
    const photos = photosOf(12)
    const first = lockedPage('l1', [photoAt(photos, 4).id, photoAt(photos, 5).id])
    const second = lockedPage('l2', [photoAt(photos, 9).id, photoAt(photos, 10).id])
    const plan = layout(docWith(photos, [first, second]))
    const kinds = plan.pages.map((page) => page.kind)
    expect(kinds.filter((kind) => kind === 'locked')).toHaveLength(2)
    expect(kinds.indexOf('locked')).toBeLessThan(kinds.lastIndexOf('locked'))
    expect(flatPhotoIds(plan.pages).filter((id) => id === photoAt(photos, 4).id)).toHaveLength(1)
    expect(plan.report.unplacedPhotoIds).toEqual([])
  })

  it('封面照片同时被锁定页用掉时，封面照排，锁定页原样保留', () => {
    const photos = photosOf(4)
    const locked = lockedPage('l1', [photoAt(photos, 0).id, photoAt(photos, 1).id])
    const plan = layout(docWith(photos, [locked], { meta: { ...makeDocument().meta, coverPhotoId: photos[0]?.id ?? null } }))
    // 锁定页是"用户钉住的一页"，封面是"这本书的脸"，两者互不吞并：封面页照出
    expect(plan.report.coverPhotoId).toBe(photoAt(photos, 0).id)
    const ids = flatPhotoIds(plan.pages).filter((id): id is string => id !== null)
    expect(ids.filter((id) => id === photoAt(photos, 0).id)).toHaveLength(2)
    expect(new Set(ids).size).toBe(photos.length)
  })

  it('锁定页已经占着封面版式时，它就是封面，不再排第二张', () => {
    const photos = photosOf(4)
    const locked = lockedPage('c1', [photoAt(photos, 0).id], 'cover-full')
    const plan = layout(docWith(photos, [locked]))
    // 用户把封面页锁住之后，自动排版再排一张封面只会得到两张"书的脸"
    expect(plan.pages.filter((page) => page.kind === 'auto' && page.patternId === 'cover-full')).toHaveLength(0)
    expect(plan.report.coverPhotoId).toBeNull()
    const ids = flatPhotoIds(plan.pages).filter((id): id is string => id !== null)
    expect(new Set(ids).size).toBe(photos.length)
    expect(ids.filter((id) => id === photoAt(photos, 0).id)).toHaveLength(1)
  })
})

describe('打分与权重', () => {
  it('重点照片让所在页的照片占比更大（FR-LAYOUT-02.4）', () => {
    const plain = layout(docWith(photosOf(4, LANDSCAPE)))
    const starredPhotos = photosOf(4, LANDSCAPE).map((photo, index) => (index === 1 ? { ...photo, starred: true } : photo))
    const starred = layout(docWith(starredPhotos))
    const coverageOf = (plan: ReturnType<typeof layout>) =>
      Math.max(
        ...plan.pages.map((page) =>
          page.kind === 'auto'
            ? page.slots.reduce((sum, _, index) => sum + (patternOf(page.patternId).slots[index]?.rect.w ?? 0) * (patternOf(page.patternId).slots[index]?.rect.h ?? 0), 0)
            : 0
        )
      )
    expect(coverageOf(starred)).toBeGreaterThanOrEqual(coverageOf(plain))
  })

  it('同分取模板里先声明的版式，结果可复现', () => {
    const document = docWith(photosOf(6))
    expect(JSON.stringify(layout(document))).toBe(JSON.stringify(layout(document)))
  })
})

describe('模板与文档不匹配', () => {
  it('当前页面尺寸在模板里没有版式时给出原因，不硬排', () => {
    const portraitOnly = { ...template, patterns: template.patterns.map((pattern) => ({ ...pattern, pageSize: 'A4-portrait' as const })) }
    const document = { ...docWith(photosOf(3)), layout: { ...docWith([]).layout, pageSize: 'A4-landscape' as const } }
    const plan = computeLayout(document, portraitOnly)
    expect(plan.pages).toEqual([])
    expect(plan.report.blocker).toContain('没有 A4-landscape 的版式')
    expect(plan.report.unplacedPhotoIds).toHaveLength(3)
    expect(autoLayoutDocument(document, portraitOnly, () => 'p')).toBeNull()
  })

  it('模板没有封面版式时，封面候选照常回到正文序列，不凭空少一张', () => {
    const noCover = { ...template, patterns: template.patterns.filter((pattern) => pattern.role !== 'cover') }
    const plan = computeLayout(docWith(photosOf(4)), noCover)
    expect(plan.report.coverPhotoId).toBeNull()
    expect(plan.report.placedPhotoIds).toHaveLength(4)
    expect(plan.report.unplacedPhotoIds).toEqual([])
  })
})

describe('落成文档', () => {
  it('只动 pages 一个键，其余字段原样（AGENTS.md §5.2）', () => {
    const document = docWith(photosOf(5))
    const outcome = autoLayoutDocument(document, template, () => 'new-page-id')
    if (outcome === null) throw new Error('首次排版不该返回 null')
    expect(outcome.document.photos).toEqual(document.photos)
    expect(outcome.document.meta).toEqual(document.meta)
    expect(outcome.document.layout).toEqual(document.layout)
    expect(outcome.document.pages.every((page) => page.locked === false)).toBe(true)
    expect(outcome.document.pages.every((page) => page.id === 'new-page-id')).toBe(true)
  })

  it('结构没变就返回 null，不标脏也不写盘（D-20）', () => {
    const document = docWith(photosOf(5))
    const outcome = autoLayoutDocument(document, template, () => 'page-id')
    if (outcome === null) throw new Error('首次排版不该返回 null')
    expect(autoLayoutDocument(outcome.document, template, () => 'other-id')).toBeNull()
  })

  it('等价判定忽略页 id，只比版式、槽位取图与文字块绑定', () => {
    const document = docWith(photosOf(4))
    const plan = layout(document)
    const asPages: PageItem[] = plan.pages.map((page, index) =>
      page.kind === 'locked'
        ? page.page
        : { id: `id-${index}`, patternId: page.patternId, locked: false, slots: page.slots, texts: page.texts }
    )
    expect(sameLayout({ ...document, pages: asPages }, plan.pages)).toBe(true)
    expect(sameLayout({ ...document, pages: asPages.slice(0, 1) }, plan.pages)).toBe(false)
    const swapped = asPages.map((page) => ({ ...page, slots: [...page.slots].reverse() }))
    expect(sameLayout({ ...document, pages: swapped }, plan.pages)).toBe(false)
  })

  it('clip 的生效字号写回文档，摘要与徽标据此取数（§4.3）', () => {
    const coverPhoto = makePhoto(0, { id: 'coccccccc-cccc-4ccc-8ccc-cccccccccccc', ...SQUARE })
    const longPhoto = makePhoto(1, {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      ...LANDSCAPE,
      description: longDescription(2000)
    })
    const outcome = autoLayoutDocument(
      docWith([longPhoto, coverPhoto], [], { meta: { ...makeDocument().meta, coverPhotoId: coverPhoto.id } }),
      template,
      () => 'p'
    )
    if (outcome === null) throw new Error('首次排版不该返回 null')
    const page = outcome.document.pages.at(1)
    expect(page?.texts.find((text) => text.kind === 'photo-description')).toMatchObject({
      overflowApplied: 'clip',
      fontSizeUsed: 3
    })
  })

  it('描述变短后降级档位消失，等价判定不把旧字号当成"没变化"', () => {
    const coverPhoto = makePhoto(0, { id: 'coccccccc-cccc-4ccc-8ccc-cccccccccccc', ...SQUARE })
    const longPhoto = makePhoto(1, {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      ...LANDSCAPE,
      description: longDescription(2000)
    })
    const outcome = autoLayoutDocument(
      docWith([longPhoto, coverPhoto], [], { meta: { ...makeDocument().meta, coverPhotoId: coverPhoto.id } }),
      template,
      () => 'p'
    )
    if (outcome === null) throw new Error('首次排版不该返回 null')
    const shortened = {
      ...outcome.document,
      photos: outcome.document.photos.map((photo) => (photo.id === longPhoto.id ? { ...photo, description: longDescription(100) } : photo))
    }
    expect(sameLayout(shortened, computeLayout(shortened, template).pages)).toBe(false)
    expect(autoLayoutDocument(shortened, template, () => 'p2')).not.toBeNull()
  })

  it('排完再排一次，页数与取图序列稳定', () => {
    const first = autoLayoutDocument(docWith(photosOf(11)), template, () => 'p1')
    if (first === null) throw new Error('首次排版不该返回 null')
    const second = autoLayoutDocument(first.document, template, () => 'p2')
    expect(second).toBeNull()
  })

  it('排版结果能被不变式校验接受（无空槽告警、版式已知）', () => {
    const outcome = autoLayoutDocument(docWith(photosOf(7)), template, () => 'p')
    if (outcome === null) throw new Error('首次排版不该返回 null')
    const patternIds = new Set(outcome.document.pages.map((page) => page.patternId))
    for (const patternId of patternIds) expect(PATTERNS.has(patternId)).toBe(true)
  })
})

describe('属性化不变式（总体设计稿 §9：随机序列 ×1000）', () => {
  /** 自带种子的线性同余：不引第三方随机库，失败也能按同一个 seed 复现 */
  const random = (seed: number) => {
    let state = seed
    return () => {
      state = (state * 1103515245 + 12345) % 2147483648
      return state / 2147483648
    }
  }

  const shapes = [LANDSCAPE, PORTRAIT, SQUARE]

  it('随机照片集与随机锁页下，七条硬要求同时成立', () => {
    const next = random(20261128)
    for (let round = 0; round < 1000; round += 1) {
      const count = 1 + Math.floor(next() * 12)
      const photos = makePhotoList(
        count,
        Array.from({ length: count }, () => ({
          ...(shapes[Math.floor(next() * shapes.length)] ?? LANDSCAPE),
          starred: next() < 0.2,
          description: longDescription(1 + Math.floor(next() * 900))
        }))
      )
      const ids = photos.map((photo) => photo.id)

      const usedByLocks = new Set<string>()
      const pages: PageItem[] = []
      const lockCount = next() < 0.35 ? (next() < 0.4 ? 2 : 1) : 0
      for (let index = 0; index < lockCount; index += 1) {
        const candidates = ids.filter((id) => !usedByLocks.has(id))
        if (candidates.length < 2) break
        const first = candidates[Math.floor(next() * candidates.length)] ?? ''
        const second = candidates.filter((id) => id !== first)[Math.floor(next() * (candidates.length - 1))] ?? ''
        const picked = [first, second]
        picked.forEach((id) => usedByLocks.add(id))
        pages.push({
          id: `lock-${index}`,
          patternId: 'pair-stack',
          locked: true,
          slots: picked.map((photoId) => ({ photoId, focus: { x: DEFAULT_FOCUS, y: DEFAULT_FOCUS } })),
          texts: []
        })
      }

      const coverId = photoAt(photos, Math.floor(next() * photos.length)).id
      const plan = layout(docWith(photos, pages, { meta: { ...makeDocument().meta, coverPhotoId: coverId } }))
      const lockedIds = new Set(pages.flatMap((page) => page.slots.map((slot) => slot.photoId)).filter((id): id is string => id !== null))
      const flattened = flatPhotoIds(plan.pages).filter((id): id is string => id !== null)
      const where = `第 ${round} 轮 / ${count} 张 / ${pages.length} 道锁`

      // 硬要求 1 不乱序：正文（封面页之外）的照片扣掉锁占用的，仍按原序列出现
      const bodyOrder = flatPhotoIds(plan.pages.slice(1)).filter((id): id is string => id !== null)
      const autoOrder = bodyOrder.filter((id) => !lockedIds.has(id))
      expect(autoOrder, where).toEqual([...autoOrder].sort((a, b) => ids.indexOf(a) - ids.indexOf(b)))
      // 硬要求 2 无空槽
      expect(plan.report.emptySlotTotal, where).toBe(0)
      // 硬要求 4 同页不重复
      for (const page of plan.pages) {
        const onPage = (page.kind === 'auto' ? page.slots : page.page.slots)
          .map((slot) => slot.photoId)
          .filter((id): id is string => id !== null)
        expect(new Set(onPage).size, `${where} / 共 ${onPage.length} 张`) .toBe(onPage.length)
      }
      // 硬要求 6 全部照片都排进去了；封面那张是唯一出现两次的照片（封面页 + 自己那一页）
      expect(plan.report.unplacedPhotoIds, where).toEqual([])
      expect(new Set(flattened).size, where).toBe(count)
      expect(flattened.length, where).toBe(count + 1)
      expect(flattened.filter((id) => id === coverId).length, where).toBe(2)
      // 硬要求 7 锁页原样保留、相对顺序不变
      const kept = plan.pages.filter((page) => page.kind === 'locked')
      expect(kept.map((page) => (page.kind === 'locked' ? page.page.id : '')), where).toEqual(pages.map((page) => page.id))
    }
  })
})

describe('第二份随包模板：旅行纪实', () => {
  const travel = templateSchema.parse(travelJson)

  it('1–12 张照片都能排出无空槽、顺序不乱的版面', () => {
    for (let count = 1; count <= 12; count += 1) {
      const photos = photosOf(count)
      const plan = computeLayout(docWith(photos), travel)
      const where = `count=${count}`
      expect(plan.report.blocker, where).toBeNull()
      expect(plan.report.emptySlotTotal, where).toBe(0)
      expect(plan.report.unplacedPhotoIds, where).toEqual([])
      expect(flatPhotoIds(plan.pages), where).toEqual(photos.map((photo) => photo.id))
    }
  })

  it('长文 promote 落到 story-page，照片仍是这张', () => {
    const coverPhoto = makePhoto(0, { id: 'coccccccc-cccc-4ccc-8ccc-cccccccccccc', ...SQUARE })
    const longPhoto = makePhoto(1, {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      ...PORTRAIT,
      description: longDescription(700)
    })
    const outcome = autoLayoutDocument(
      docWith([longPhoto, coverPhoto], [], {
        meta: { ...makeDocument().meta, coverPhotoId: coverPhoto.id },
        layout: { templateId: 'travel-documentary', pageSize: 'A4-portrait', showPageNumbers: true }
      }),
      travel,
      () => 'p'
    )
    if (outcome === null) throw new Error('首次排版不该返回 null')
    const page = outcome.document.pages.at(1)
    expect(page?.patternId).toBe('story-page')
    expect(page?.slots[0]?.photoId).toBe(longPhoto.id)
    expect(page?.texts.find((text) => text.key === 'body')?.overflowApplied).toBe('promote')
  })
})

describe('性能预算（总体设计稿 §8：300 张 ≤ 300ms）', () => {
  it('300 张照片排版在预算内完成', () => {
    const photos = photosOf(300)
    layout(docWith(photos.slice(0, 20)))
    const started = performance.now()
    const plan = layout(docWith(photos))
    const elapsed = performance.now() - started
    // 实测数字随日志进 CI：§8 的"测量"口径就是这条用例，退化到超预算即失败（AGENTS.md §7.5）
    console.info(`[基准] computeLayout 300 张：${elapsed.toFixed(1)}ms，${plan.pages.length} 页`)
    expect(plan.pages.length).toBeGreaterThan(0)
    expect(plan.report.unplacedPhotoIds).toEqual([])
    expect(elapsed, `实测 ${elapsed.toFixed(1)}ms`).toBeLessThan(300)
  })
})
