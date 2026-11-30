import { describe, expect, it } from 'vitest'
import { makeDocument, makePage, makePhoto } from './__fixtures__/document'
import { collectUnknownFields, validateProject } from './invariants'
import { displayArea } from '../page/geometry'
import type { PhotoElement, ProjectDocument } from './schema'

const photoElement = (photoId: string, rect = { x: 10, y: 10, w: 80, h: 60 }): PhotoElement => ({
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  kind: 'photo',
  photoId,
  rect
})

describe('validateProject：形状', () => {
  it('完整夹具直接通过，状态为 valid', () => {
    const report = validateProject(makeDocument())
    expect(report.status).toBe('valid')
    expect(report.document).not.toBeNull()
    expect(report.errors).toHaveLength(0)
  })

  it('形状不合法时拒绝打开并给出字段路径', () => {
    const raw = makeDocument() as unknown as Record<string, unknown>
    const report = validateProject({ ...raw, layout: { orientation: 'A4', marginsMm: 15, showPageNumbers: true } })
    expect(report.status).toBe('invalid')
    expect(report.document).toBeNull()
    expect(report.errors.some((issue) => issue.path.startsWith('layout'))).toBe(true)
  })

  it('照片或页面标识重复时拒绝', () => {
    const document = makeDocument()
    const duplicatePhotos = { ...document, photos: [makePhoto(0), makePhoto(0)] }
    expect(validateProject(duplicatePhotos).status).toBe('invalid')

    const duplicatePages = { ...document, pages: [makePage(0), makePage(0)] }
    expect(validateProject(duplicatePages).status).toBe('invalid')
  })
})

describe('validateProject：自动修复', () => {
  it('元素引用不存在的照片时移除该元素并记一条修复', () => {
    const document: ProjectDocument = {
      ...makeDocument(),
      pages: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          elements: [photoElement('ffffffff-ffff-4fff-8fff-ffffffffffff')]
        }
      ]
    }
    const report = validateProject(document)
    expect(report.status).toBe('fixed')
    expect(report.document?.pages[0]?.elements).toHaveLength(0)
    expect(report.fixes[0]?.message).toContain('照片不存在')
  })

  it('同页元素标识重复时保留首个', () => {
    const document = makeDocument()
    const photoId = document.photos[0]!.id
    const report = validateProject({
      ...document,
      pages: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          elements: [photoElement(photoId), photoElement(photoId)]
        }
      ]
    })
    expect(report.document?.pages[0]?.elements).toHaveLength(1)
    expect(report.fixes.some((fix) => fix.message.includes('重复'))).toBe(true)
  })

  it('照片矩形越界与宽高比不一致时收敛到显示区', () => {
    const document = makeDocument()
    const photoId = document.photos[0]!.id
    const report = validateProject({
      ...document,
      pages: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          elements: [photoElement(photoId, { x: 9999, y: 9999, w: 200, h: 10 })]
        }
      ]
    })
    const element = report.document?.pages[0]?.elements[0]
    const area = displayArea(document.layout)
    expect(element?.kind).toBe('photo')
    if (element?.kind !== 'photo') return
    expect(element.rect.x + element.rect.w).toBeLessThanOrEqual(area.w)
    expect(element.rect.y + element.rect.h).toBeLessThanOrEqual(area.h)
    expect(element.rect.h).toBeCloseTo(element.rect.w / document.photos[0]!.aspect, 5)
  })

  it('描述字号超出上下限时取边界值', () => {
    const document = makeDocument()
    const photoId = document.photos[0]!.id
    const report = validateProject({
      ...document,
      pages: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          elements: [
            {
              id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              kind: 'description',
              photoId,
              rect: { x: 10, y: 10, w: 80 },
              fontFamily: 'PZ Serif',
              fontSizePt: 36
            }
          ]
        }
      ]
    })
    expect(report.status).toBe('valid')
  })

  it('照片的 aspect 与显示尺寸不一致时重算', () => {
    const document = makeDocument()
    const photos = [{ ...document.photos[0]!, aspect: 1 }, document.photos[1]!]
    const report = validateProject({ ...document, photos })
    expect(report.document?.photos[0]?.aspect).toBeCloseTo(4 / 3)
    expect(report.fixes.some((fix) => fix.message.includes('宽高比'))).toBe(true)
  })
})

describe('未知字段', () => {
  it('只告警、不阻断打开', () => {
    const raw = { ...makeDocument(), legacyCover: 'x' } as unknown
    expect(collectUnknownFields(raw)).toEqual([{ path: 'legacyCover', message: '项目文件里有无法识别的字段，已忽略' }])
    const report = validateProject(raw)
    expect(report.status).toBe('valid')
    expect(report.warnings).toHaveLength(1)
  })
})
