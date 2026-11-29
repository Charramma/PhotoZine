import { describe, expect, it } from 'vitest'
import { autoLayoutDocument } from '../layout/computeLayout'
import { templateSchema } from '../template/schema'
import editorialWhiteJson from '../../../../resources/templates/editorial-white.json'
import { makeDocument, makePhotoList, lookupFor, nextPageId, photoAt } from './__fixtures__/document'
import { validateProject } from './invariants'
import type { PageItem, PhotoItem, ProjectDocument } from './schema'
import { removePhotosFromDocument } from './removePhotos'

/**
 * 移除照片与版面自愈的用例（需求 FR-PHOTO-03、FR-LAYOUT-02a）。
 * 断言的是"删完还能排、没有悬空引用、没有空槽"——渲染侧因此拿不到不存在的照片去拼图片 URL。
 */

const template = templateSchema.parse(editorialWhiteJson)

function laidOut(photos: PhotoItem[]): ProjectDocument {
  const document = makeDocument({ photos, meta: { ...makeDocument().meta, coverPhotoId: photos[0]?.id ?? null } })
  const outcome = autoLayoutDocument(document, template, nextPageId)
  if (outcome === null) throw new Error('夹具排版没有产出')
  return outcome.document
}

const flatPhotoIds = (document: ProjectDocument): string[] =>
  document.pages.flatMap((page) => page.slots.flatMap((slot) => (slot.photoId === null ? [] : [slot.photoId])))

function photoOn(page: PageItem | undefined): string {
  const photoId = page?.slots[0]?.photoId
  if (photoId === null || photoId === undefined) throw new Error('夹具页里没有照片')
  return photoId
}

function lockPage(document: ProjectDocument, index: number): { document: ProjectDocument; page: PageItem } {
  const page = document.pages[index]
  if (page === undefined) throw new Error(`夹具只有 ${document.pages.length} 页，取不到第 ${index} 页`)
  const locked = { ...page, locked: true }
  return { document: { ...document, pages: document.pages.map((candidate, at) => (at === index ? locked : candidate)) }, page: locked }
}

function expectHealed(document: ProjectDocument, remaining: readonly string[]): void {
  const known = new Set(document.photos.map((photo) => photo.id))
  for (const page of document.pages) {
    expect(page.slots.every((slot) => slot.photoId !== null && known.has(slot.photoId))).toBe(true)
    for (const text of page.texts) {
      if (text.kind === 'photo-description') expect(known.has(text.photoId)).toBe(true)
    }
  }
  const placed = flatPhotoIds(document)
  // 封面照片在全书出现两次（封面页 + 自己那一页），其余照片各一次
  const coverId = document.meta.coverPhotoId ?? document.photos[0]?.id ?? null
  expect(placed).toEqual(coverId === null ? [...remaining] : [coverId, ...remaining])
  expect(new Set(placed).size).toBe(remaining.length)
  expect(validateProject(structuredClone(document), lookupFor(template)).status).toBe('valid')
}

describe('移除照片后的自愈', () => {
  it('被删照片所在的锁定页解除锁定并重排，其余照片一张不少', () => {
    const photos = makePhotoList(9)
    const { document, page } = lockPage(laidOut(photos), 2)
    const victim = photoOn(page)

    const result = removePhotosFromDocument(document, [victim], template, nextPageId)
    if (result === null) throw new Error('移除已存在的照片不该返回 null')

    expect(result.removedPhotoIds).toEqual([victim])
    expect(result.document.photos.map((photo) => photo.id)).not.toContain(victim)
    expect(result.document.pages.some((candidate) => candidate.id === page.id)).toBe(false)
    expect(result.report.blocker).toBeNull()
    expectHealed(
      result.document,
      photos.filter((photo) => photo.id !== victim).map((photo) => photo.id)
    )
  })

  it('没引用被删照片的锁定页原样保留，封面的回退仍然诚实', () => {
    const photos = makePhotoList(9)
    const { document, page } = lockPage(laidOut(photos), 2)
    const victim = photoAt(photos, 0).id

    const result = removePhotosFromDocument(document, [victim], template, nextPageId)
    if (result === null) throw new Error('移除已存在的照片不该返回 null')

    const kept = result.document.pages.find((candidate) => candidate.id === page.id)
    expect(kept?.locked).toBe(true)
    expect(kept?.slots.map((slot) => slot.photoId)).toEqual(page.slots.map((slot) => slot.photoId))
    expect(result.document.meta.coverPhotoId).toBeNull()
    expect(result.report.coverPhotoId).toBe(photoAt(photos, 1).id)
    expectHealed(
      result.document,
      photos.slice(1).map((photo) => photo.id)
    )
  })

  it('删光照片不崩：页面清空、文档仍然合法', () => {
    const photos = makePhotoList(4)
    const result = removePhotosFromDocument(
      laidOut(photos),
      photos.map((photo) => photo.id),
      template,
      nextPageId
    )
    if (result === null) throw new Error('移除已存在的照片不该返回 null')

    expect(result.document.photos).toEqual([])
    expect(result.document.pages).toEqual([])
    expect(result.document.meta.coverPhotoId).toBeNull()
    expect(result.report.blocker).toBeNull()
    expect(result.report.placedPhotoIds).toEqual([])
  })

  it('未知 id 与重复 id：前者不改文档，后者只移除一次', () => {
    const photos = makePhotoList(5)
    const document = laidOut(photos)

    expect(removePhotosFromDocument(document, ['00000000-0000-4000-8000-000000000099'], template, nextPageId)).toBeNull()

    const victim = photoAt(photos, 1).id
    const result = removePhotosFromDocument(document, [victim, victim], template, nextPageId)
    if (result === null) throw new Error('移除已存在的照片不该返回 null')
    expect(result.removedPhotoIds).toEqual([victim])
    expect(result.document.photos.map((photo) => photo.id)).not.toContain(victim)
  })

  it('照片数 1–10 各移除一半：无空槽、无悬空引用、顺序保持', () => {
    for (let count = 1; count <= 10; count += 1) {
      const photos = makePhotoList(count)
      const removing = photos.filter((_, index) => index % 2 === 0).map((photo) => photo.id)
      const result = removePhotosFromDocument(laidOut(photos), removing, template, nextPageId)
      if (result === null) throw new Error(`count=${count} 的移除不该返回 null`)

      const remaining = photos.filter((photo) => !removing.includes(photo.id)).map((photo) => photo.id)
      expectHealed(result.document, remaining)
    }
  })
})
