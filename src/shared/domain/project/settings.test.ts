import { describe, expect, it } from 'vitest'
import { makeDocument } from './__fixtures__/document'
import { setExportSettings } from './settings'

describe('setExportSettings', () => {
  it('改画质时保留文档其余部分', () => {
    const document = makeDocument()
    const next = setExportSettings(document, { quality: 'screen' })
    expect(next?.export).toEqual({ quality: 'screen' })
    expect(next?.photos).toBe(document.photos)
    expect(next?.pages).toBe(document.pages)
  })

  it('画质没有变化时返回 null', () => {
    const document = makeDocument()
    expect(setExportSettings(document, { quality: document.export.quality })).toBeNull()
  })

  it('省略的字段保持原值', () => {
    const document = makeDocument({ export: { quality: 'original' } })
    expect(setExportSettings(document, {})).toBeNull()
  })
})
