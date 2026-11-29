import { describe, expect, it } from 'vitest'
import { makeDocument, makePhotoList, nextPageId } from '../project/__fixtures__/document'
import type { ProjectDocument } from '../project/schema'
import { templateSchema } from '../template/schema'
import { autoLayoutDocument } from './computeLayout'
import { applyPageSettings, supportedPageSizes } from './pageSettings'
import editorialWhiteJson from '../../../../resources/templates/editorial-white.json'

/**
 * 页面设置（FR-LAYOUT-04）：模板/尺寸变更必须重排未锁定页、保留仍然成立的锁定页，
 * 只改页码则一个页面也不动。模板直接用仓库里真实发布的那份（§4.2 的用例口径）。
 */

const template = templateSchema.parse(editorialWhiteJson)

function laidOut(photos = 9): ProjectDocument {
  const document = makeDocument({ photos: makePhotoList(photos) })
  const outcome = autoLayoutDocument(document, template, nextPageId)
  if (outcome === null) throw new Error('夹具排版失败')
  return outcome.document
}

describe('supportedPageSizes', () => {
  it('由版式派生可用尺寸，按常量顺序给出', () => {
    expect(supportedPageSizes(template)).toEqual(['A4-portrait', 'A4-landscape'])
  })

  it('只有封面版式的尺寸不算可用（自动排版没有正文页可排）', () => {
    const coversOnly = {
      ...template,
      patterns: template.patterns.map((pattern) => ({ ...pattern, role: 'cover' as const }))
    }
    expect(supportedPageSizes(coversOnly)).toEqual([])
  })
})

describe('applyPageSettings', () => {
  it('只改页码：只动 layout，页面对象原样带过', () => {
    const document = laidOut()
    const outcome = applyPageSettings(document, { showPageNumbers: false }, template, nextPageId)

    expect(outcome.kind).toBe('applied')
    if (outcome.kind !== 'applied') return
    expect(outcome.document.layout.showPageNumbers).toBe(false)
    expect(outcome.document.pages).toBe(document.pages)
    expect(outcome.releasedPages).toBe(0)
    expect(outcome.report.pages.length).toBe(document.pages.length)
  })

  it('什么都没变时返回 unchanged，调用方据此不标脏', () => {
    const document = laidOut()

    expect(applyPageSettings(document, { pageSize: 'A4-portrait' }, template, nextPageId)).toEqual({ kind: 'unchanged' })
  })

  it('换尺寸重排未锁定页，照片顺序保持不变', () => {
    const document = laidOut()
    const outcome = applyPageSettings(document, { pageSize: 'A4-landscape' }, template, nextPageId)

    expect(outcome.kind).toBe('applied')
    if (outcome.kind !== 'applied') return
    expect(outcome.document.layout.pageSize).toBe('A4-landscape')
    expect(outcome.document.pages.every((page) => page.locked === false)).toBe(true)
    expect(outcome.releasedPages).toBe(0)
    expect(outcome.switchedPageSize).toBeNull()
    // 版式全部来自横版；封面与内页顺序仍按照片序列
    for (const page of outcome.document.pages) {
      const pattern = template.patterns.find((candidate) => candidate.id === page.patternId)
      expect(pattern?.pageSize).toBe('A4-landscape')
    }
    const ordered = outcome.document.pages.flatMap((page) =>
      page.slots.flatMap((slot) => (slot.photoId === null ? [] : [slot.photoId]))
    )
    expect(ordered).toEqual(document.photos.map((photo) => photo.id))
  })

  it('仍然成立的锁定页保持原样，不参与重排', () => {
    const document = laidOut()
    const landscape = applyPageSettings(document, { pageSize: 'A4-landscape' }, template, nextPageId)
    if (landscape.kind !== 'applied') throw new Error('换尺寸失败')
    const lockedPage = landscape.document.pages.find((page) => page.patternId === 'hero-side-landscape')
    if (lockedPage === undefined) throw new Error('横版夹具缺少 hero-side-landscape')
    const locked: ProjectDocument = {
      ...landscape.document,
      pages: landscape.document.pages.map((page) => (page.id === lockedPage.id ? { ...page, locked: true } : page))
    }

    const outcome = applyPageSettings(locked, { showPageNumbers: false }, template, nextPageId)

    expect(outcome.kind).toBe('applied')
    if (outcome.kind !== 'applied') return
    expect(outcome.releasedPages).toBe(0)
    expect(outcome.document.pages.find((page) => page.id === lockedPage.id)).toMatchObject({
      locked: true,
      patternId: 'hero-side-landscape'
    })
  })

  it('新尺寸下没有对应版式的锁定页解除锁定并回到序列重排', () => {
    const document = laidOut()
    const portraitPage = document.pages.find((page) => {
      const pattern = template.patterns.find((candidate) => candidate.id === page.patternId)
      return pattern !== undefined && pattern.role !== 'cover'
    })
    if (portraitPage === undefined) throw new Error('竖版夹具缺少正文页')
    const locked: ProjectDocument = {
      ...document,
      pages: document.pages.map((page) => (page.id === portraitPage.id ? { ...page, locked: true } : page))
    }

    const outcome = applyPageSettings(locked, { pageSize: 'A4-landscape' }, template, nextPageId)

    expect(outcome.kind).toBe('applied')
    if (outcome.kind !== 'applied') return
    expect(outcome.releasedPages).toBe(1)
    expect(outcome.document.pages.some((page) => page.patternId === portraitPage.patternId)).toBe(false)
    const ordered = outcome.document.pages.flatMap((page) =>
      page.slots.flatMap((slot) => (slot.photoId === null ? [] : [slot.photoId]))
    )
    expect(ordered).toEqual(document.photos.map((photo) => photo.id))
  })

  it('锁定页在新版式里缺少文字块 key 时同样解除锁定，避免静默丢文字', () => {
    const document = laidOut()
    const portraitPage = document.pages.find((page) => {
      const pattern = template.patterns.find((candidate) => candidate.id === page.patternId)
      return pattern !== undefined && pattern.role !== 'cover'
    })
    if (portraitPage === undefined) throw new Error('竖版夹具缺少正文页')
    const locked: ProjectDocument = {
      ...document,
      pages: document.pages.map((page) => (page.id === portraitPage.id ? { ...page, locked: true } : page))
    }
    const withExtraText = {
      ...template,
      id: 'editorial-white-extra',
      patterns: template.patterns.map((pattern) =>
        pattern.id === portraitPage.patternId
          ? {
              ...pattern,
              texts: [
                ...pattern.texts,
                {
                  key: 'extra',
                  rect: { x: 22, y: 260, w: 166, h: 8 },
                  styleRef: 'caption',
                  capacity: 10,
                  binding: { kind: 'photo-description' as const, slotIndex: 0 }
                }
              ]
            }
          : pattern
      )
    }

    const outcome = applyPageSettings(locked, { templateId: withExtraText.id }, withExtraText, nextPageId)

    expect(outcome.kind).toBe('applied')
    if (outcome.kind !== 'applied') return
    expect(outcome.releasedPages).toBe(1)
  })

  it('新模板不支持原尺寸时换到它支持的尺寸并如实报出', () => {
    const portraitOnly = {
      ...template,
      patterns: template.patterns.filter((pattern) => pattern.pageSize === 'A4-portrait')
    }
    const document = laidOut()
    const landscape = applyPageSettings(document, { pageSize: 'A4-landscape' }, template, nextPageId)
    if (landscape.kind !== 'applied') throw new Error('换尺寸失败')

    const outcome = applyPageSettings(landscape.document, { templateId: template.id }, portraitOnly, nextPageId)

    expect(outcome.kind).toBe('applied')
    if (outcome.kind !== 'applied') return
    expect(outcome.document.layout.pageSize).toBe('A4-portrait')
    expect(outcome.switchedPageSize).toBe('A4-portrait')
  })

  it('传入的模板与要切换的 id 不一致时拒绝，避免文档指向不存在的配置', () => {
    const document = laidOut()

    expect(applyPageSettings(document, { templateId: 'travel-documentary' }, template, nextPageId)).toMatchObject({
      kind: 'refused'
    })
  })
})
