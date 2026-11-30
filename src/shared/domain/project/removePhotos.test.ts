import { describe, expect, it } from 'vitest'
import { makeDocument, makePage, makePhoto, makePhotoPage, PAGE_IDS } from './__fixtures__/document'
import { removePhotosFromDocument } from './removePhotos'

describe('removePhotosFromDocument', () => {
  it('移除照片时级联删掉所有页上的照片与描述，其他页不动', () => {
    const target = makePhoto(0)
    const other = makePhoto(1)
    const pageWithTarget = makePhotoPage(target)
    const untouched = makePage(1)
    const document = makeDocument({
      photos: [target, other],
      pages: [pageWithTarget, untouched]
    })

    const next = removePhotosFromDocument(document, [target.id])
    expect(next?.photos.map((photo) => photo.id)).toEqual([other.id])
    expect(next?.pages[0]?.elements).toHaveLength(0)
    expect(next?.pages[1]).toBe(untouched)
  })

  it('只删被引用的照片元素，不移动其他元素的位置', () => {
    const target = makePhoto(0)
    const other = makePhoto(1)
    const page = makePhotoPage(target)
    page.elements.push({
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      kind: 'photo',
      photoId: other.id,
      rect: { x: 20, y: 20, w: 40, h: 30 }
    })
    const document = makeDocument({ photos: [target, other], pages: [page] })

    const next = removePhotosFromDocument(document, [target.id])!
    const remaining = next.pages[0]!.elements
    expect(remaining).toHaveLength(1)
    expect(remaining[0]).toMatchObject({ photoId: other.id, rect: { x: 20, y: 20, w: 40, h: 30 } })
  })

  it('照片都已不存在时返回 null，不产生新文档', () => {
    const document = makeDocument({ photos: [makePhoto(0)], pages: [makePhotoPage(makePhoto(0))] })
    expect(removePhotosFromDocument(document, ['ffffffff-ffff-4fff-8fff-ffffffffffff'])).toBeNull()
  })

  it('一次移除多张照片', () => {
    const first = makePhoto(0)
    const second = makePhoto(1)
    const document = makeDocument({
      photos: [first, second],
      pages: [
        {
          id: PAGE_IDS[0] as string,
          elements: [
            { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', kind: 'photo', photoId: first.id, rect: { x: 0, y: 0, w: 40, h: 30 } },
            { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', kind: 'photo', photoId: second.id, rect: { x: 50, y: 0, w: 40, h: 30 } }
          ]
        }
      ]
    })
    const next = removePhotosFromDocument(document, [first.id, second.id])
    expect(next?.photos).toHaveLength(0)
    expect(next?.pages[0]?.elements).toHaveLength(0)
  })
})
