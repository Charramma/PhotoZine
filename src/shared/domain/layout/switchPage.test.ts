import { describe, expect, it } from 'vitest'
import { makeDocument, makePhotoList, lookupFor, nextPageId, photoAt } from '../project/__fixtures__/document'
import { validateProject } from '../project/invariants'
import type { PageItem, PhotoItem, ProjectDocument } from '../project/schema'
import { templateSchema, type Template } from '../template/schema'
import editorialWhiteJson from '../../../../resources/templates/editorial-white.json'
import travelJson from '../../../../resources/templates/travel-documentary.json'
import { switchPagePattern } from './switchPage'

/**
 * 单页换版式的用例（需求 FR-LAYOUT-03、总体设计稿 §4.2.7）。
 * 夹具用仓库里真实发布的两份模板，换版式的落点、溢出档位与重排结果都与产品同一份配置。
 */

const editor = templateSchema.parse(editorialWhiteJson)
const travel = templateSchema.parse(travelJson)

const PORTRAIT = { displayWidth: 2000, displayHeight: 3000, encodedWidth: 2000, encodedHeight: 3000, aspect: 2 / 3 }

function longDescription(chars: number): PhotoItem['description'] {
  return { blocks: [{ runs: [{ text: '海'.repeat(chars) }] }] }
}

function photosWith(count: number, patches: readonly (Partial<PhotoItem> | undefined)[] = []): PhotoItem[] {
  return makePhotoList(count, patches)
}

/** 用例只关心这一页"已经排好"的状态：文字块按版式声明的 binding 建，保证起始文档本身是合法的 */
function textsFor(patternId: string, photoIds: readonly string[]): PageItem['texts'] {
  const at = (index: number): PageItem['texts'][number] | null => {
    const photoId = photoIds[index]
    return photoId === undefined ? null : { key: 'body', kind: 'photo-description', photoId }
  }
  if (patternId === 'pair-stack') {
    return photoIds.slice(0, 2).flatMap((photoId, index) => [
      { key: index === 0 ? 'caption-1' : 'caption-2', kind: 'photo-description' as const, photoId }
    ])
  }
  if (patternId === 'diary-pair') {
    const first = at(0)
    const second = at(1)
    return [
      ...(first === null ? [] : [{ ...first, key: 'caption-1' }]),
      ...(second === null ? [] : [{ ...second, key: 'caption-2' }]),
      ...(first === null ? [] : [{ ...first, key: 'body' }])
    ]
  }
  return [at(0)].filter((text): text is PageItem['texts'][number] => text !== null)
}

function pageItem(patternId: string, photoIds: readonly string[], patch: Partial<PageItem> = {}): PageItem {
  return {
    id: nextPageId(),
    patternId,
    locked: true,
    slots: photoIds.map((photoId) => ({ photoId, focus: { x: 0.5, y: 0.5 } })),
    texts: textsFor(patternId, photoIds),
    ...patch
  }
}

function documentWith(photos: PhotoItem[], pages: PageItem[], layout: ProjectDocument['layout'] = makeDocument().layout) {
  return makeDocument({
    photos,
    pages,
    layout,
    meta: { ...makeDocument().meta, coverPhotoId: photoAt(photos, 0).id }
  })
}

const flatPhotoIds = (document: ProjectDocument): string[] =>
  document.pages.flatMap((page) => page.slots.flatMap((slot) => (slot.photoId === null ? [] : [slot.photoId])))

function expectNoBrokenLayout(document: ProjectDocument, template: Template): void {
  const known = new Set(document.photos.map((photo) => photo.id))
  for (const page of document.pages) {
    expect(page.slots.every((slot) => slot.photoId !== null && known.has(slot.photoId))).toBe(true)
    for (const text of page.texts) {
      if (text.kind === 'photo-description') expect(known.has(text.photoId)).toBe(true)
    }
  }
  // 封面照片允许在全书出现两次（封面页 + 自己那一页），其余照片只允许一次
  const coverId = document.meta.coverPhotoId
  const counts = new Map<string, number>()
  for (const id of flatPhotoIds(document)) counts.set(id, (counts.get(id) ?? 0) + 1)
  for (const [id, times] of counts) expect(times, `${id} 出现 ${times} 次`).toBeLessThanOrEqual(id === coverId ? 2 : 1)
  expect(validateProject(structuredClone(document), lookupFor(template)).status).toBe('valid')
}

describe('保留照片与描述', () => {
  it('换到槽位更多的版式：保留原照片与视点，顺序取后续照片补齐', () => {
    const photos = photosWith(6)
    const page = pageItem('essay', [photoAt(photos, 1).id], { slots: [{ photoId: photoAt(photos, 1).id, focus: { x: 0.4, y: 0.6 } }] })
    const result = switchPagePattern(documentWith(photos, [page]), page.id, 'pair-stack', editor, nextPageId)
    if (!result.ok) throw new Error(result.reason)

    const switched = result.document.pages.find((candidate) => candidate.patternId === 'pair-stack')
    expect(switched?.locked).toBe(true)
    expect(switched?.slots.map((slot) => slot.photoId)).toEqual([photoAt(photos, 1).id, photoAt(photos, 2).id])
    expect(switched?.slots[0]?.focus).toEqual({ x: 0.4, y: 0.6 })
    expect(switched?.texts).toEqual([
      { key: 'caption-1', kind: 'photo-description', photoId: photoAt(photos, 1).id },
      { key: 'caption-2', kind: 'photo-description', photoId: photoAt(photos, 2).id }
    ])
    // 第 1 页是封面（书里唯一出现两次的照片），之后才是正文顺序
    expect(flatPhotoIds(result.document)).toEqual([photoAt(photos, 0).id, ...photos.map((photo) => photo.id)])
    expectNoBrokenLayout(result.document, editor)
  })

  it('换到槽位更少的版式：多出的照片交回序列，重排后顺序不变', () => {
    const photos = photosWith(6)
    const page = pageItem('trio', [photoAt(photos, 1).id, photoAt(photos, 2).id, photoAt(photos, 3).id])
    const result = switchPagePattern(documentWith(photos, [page]), page.id, 'essay', editor, nextPageId)
    if (!result.ok) throw new Error(result.reason)

    expect(result.displacedPhotoIds).toEqual([photoAt(photos, 2).id, photoAt(photos, 3).id])
    // 重排后封面也占一页"essay"，所以按"锁定的那一页"认它，不按版式找第一个
    const switched = result.document.pages.find((candidate) => candidate.patternId === 'essay' && candidate.locked)
    expect(switched?.slots.map((slot) => slot.photoId)).toEqual([photoAt(photos, 1).id])
    // 第 1 页是封面（书里唯一出现两次的照片），之后才是正文顺序
    expect(flatPhotoIds(result.document)).toEqual([photoAt(photos, 0).id, ...photos.map((photo) => photo.id)])
    expectNoBrokenLayout(result.document, editor)
  })

  it('目标版式的文字块按 binding 重建，并重算降级档位', () => {
    const photos = photosWith(5, Array.from({ length: 5 }, (_, index) => (index === 1 ? { description: longDescription(700) } : undefined)))
    const page = pageItem('essay', [photoAt(photos, 1).id], {
      texts: [{ key: 'body', kind: 'photo-description', photoId: photoAt(photos, 1).id }]
    })
    const result = switchPagePattern(documentWith(photos, [page]), page.id, 'trio', editor, nextPageId)
    if (!result.ok) throw new Error(result.reason)

    const switched = result.document.pages.find((candidate) => candidate.patternId === 'trio')
    expect(switched?.texts).toEqual([
      { key: 'body', kind: 'photo-description', photoId: photoAt(photos, 1).id, overflowApplied: 'clip', fontSizeUsed: 3 }
    ])
    expectNoBrokenLayout(result.document, editor)
  })
})

describe('拒绝不能诚实落地的换版式', () => {
  it('目标版式要求 promote 时不偷偷换页，提示改用长文版式', () => {
    const photos = photosWith(5, Array.from({ length: 5 }, (_, index) => (index === 1 ? { description: longDescription(700) } : undefined)))
    const page = pageItem('essay', [photoAt(photos, 1).id])
    const result = switchPagePattern(documentWith(photos, [page]), page.id, 'hero-side', editor, nextPageId)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('长文')
  })

  it('照片不够填满目标版式时给出可执行原因，不造空槽', () => {
    const photos = photosWith(2)
    const page = pageItem('essay', [photoAt(photos, 1).id])
    const result = switchPagePattern(documentWith(photos, [page]), page.id, 'trio', editor, nextPageId)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('需要 3 张')
  })

  it('页、版式不存在，封面版式或原版式都拒绝', () => {
    const photos = photosWith(4)
    const page = pageItem('essay', [photoAt(photos, 1).id])
    const document = documentWith(photos, [page])
    const missingPage = switchPagePattern(document, '00000000-0000-4000-8000-000000000099', 'pair-stack', editor, nextPageId)
    expect(missingPage.ok).toBe(false)
    if (!missingPage.ok) expect(missingPage.reason).toContain('不存在')

    const cover = switchPagePattern(document, page.id, 'cover-full', editor, nextPageId)
    expect(cover.ok).toBe(false)
    if (!cover.ok) expect(cover.reason).toContain('封面版式')

    const same = switchPagePattern(document, page.id, 'essay', editor, nextPageId)
    expect(same.ok).toBe(false)

    const unknown = switchPagePattern(document, page.id, 'no-such-pattern', editor, nextPageId)
    expect(unknown.ok).toBe(false)
  })
})

describe('旅行纪实模板', () => {
  it('并置竖幅从后续序列补图，两块图注按 binding 落地', () => {
    const photos = photosWith(
      6,
      Array.from({ length: 6 }, () => ({ ...PORTRAIT }))
    )
    const page = pageItem('journey-full', [photoAt(photos, 1).id], {
      texts: [{ key: 'body', kind: 'photo-description', photoId: photoAt(photos, 1).id }]
    })
    const layout = { templateId: 'travel-documentary', pageSize: 'A4-portrait' as const, showPageNumbers: true }
    const result = switchPagePattern(documentWith(photos, [page], layout), page.id, 'diary-pair', travel, nextPageId)
    if (!result.ok) throw new Error(result.reason)

    const switched = result.document.pages.find((candidate) => candidate.patternId === 'diary-pair')
    expect(switched?.slots.map((slot) => slot.photoId)).toEqual([photoAt(photos, 1).id, photoAt(photos, 2).id])
    expect(switched?.texts).toEqual([
      { key: 'caption-1', kind: 'photo-description', photoId: photoAt(photos, 1).id },
      { key: 'caption-2', kind: 'photo-description', photoId: photoAt(photos, 2).id }
    ])
    // 第 1 页是封面（书里唯一出现两次的照片），之后才是正文顺序
    expect(flatPhotoIds(result.document)).toEqual([photoAt(photos, 0).id, ...photos.map((photo) => photo.id)])
    expectNoBrokenLayout(result.document, travel)
  })
})
