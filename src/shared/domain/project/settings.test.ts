import { describe, expect, it } from 'vitest'
import { makeDocument } from './__fixtures__/document'
import { setExportSettings, setShowPageNumbers } from './settings'

/** 文档级设置（导出画质/含封面/页码）只有一个写实现，没变化就不产生新文档（D-20） */

describe('setExportSettings', () => {
  it('只改目标字段，其余键保持原对象', () => {
    const document = makeDocument()

    const next = setExportSettings(document, { quality: 'screen' })

    expect(next?.export).toEqual({ quality: 'screen', includeCover: true })
    expect(next?.layout).toBe(document.layout)
    expect(next?.photos).toBe(document.photos)
  })

  it('两项都没变时返回 null', () => {
    const document = makeDocument()

    expect(setExportSettings(document, { quality: 'dpi300', includeCover: true })).toBeNull()
  })

  it('可以只改含封面', () => {
    const document = makeDocument()

    expect(setExportSettings(document, { includeCover: false })?.export.includeCover).toBe(false)
  })
})

describe('setShowPageNumbers', () => {
  it('切换页码开关只动 layout', () => {
    const document = makeDocument()

    const next = setShowPageNumbers(document, false)

    expect(next?.layout).toEqual({ ...document.layout, showPageNumbers: false })
    expect(next?.export).toBe(document.export)
  })

  it('状态没变时返回 null', () => {
    const document = makeDocument()

    expect(setShowPageNumbers(document, true)).toBeNull()
  })
})
