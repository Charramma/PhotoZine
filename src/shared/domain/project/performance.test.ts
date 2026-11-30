import { describe, expect, it } from 'vitest'
import { estimateExportBytes } from '../export/summary'
import { makeDocument, makePage, makePhotoList } from './__fixtures__/document'
import { validateProject } from './invariants'

/**
 * 性能基线（需求文档 §7.5）：只拦数量级退化，阈值取宽松值以免在 CI 慢机上误报。
 * 覆盖打开项目时最重的纯函数（不变式校验）与导出摘要计算。
 */

const uuid = (prefix: number, variant: string): string => {
  const hex = prefix.toString(16).padStart(8, '0')
  return `${hex}-${variant}-4${variant.slice(0, 3)}-8${variant.slice(0, 3)}-${hex.padEnd(12, '0')}`
}

function heavyDocument(): ReturnType<typeof makeDocument> {
  const photos = makePhotoList(300)
  const pages = Array.from({ length: 100 }, (_, pageIndex) =>
    makePage(0, {
      id: uuid(pageIndex, 'bbbb'),
      elements: [0, 1, 2].map((offset) => {
        const photo = photos[pageIndex * 3 + offset]
        if (photo === undefined) throw new Error('夹具照片不足')
        return {
          id: uuid(pageIndex * 4 + offset, 'cccc'),
          kind: 'photo' as const,
          photoId: photo.id,
          rect: { x: 10, y: 10, w: 50, h: 37.5 }
        }
      })
    })
  )
  return makeDocument({ photos, pages })
}

describe('性能基线', () => {
  it('300 张照片 / 100 页的不变式校验在 500ms 内完成', () => {
    const document = heavyDocument()
    const started = performance.now()
    const report = validateProject(document)
    expect(report.status).toBe('valid')
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('大文档的导出体积估算在 100ms 内完成', () => {
    const started = performance.now()
    const estimate = estimateExportBytes(heavyDocument(), 'dpi300')
    expect(estimate.high).toBeGreaterThan(estimate.low)
    expect(performance.now() - started).toBeLessThan(100)
  })
})
