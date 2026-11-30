import { describe, expect, it } from 'vitest'
import { DEFAULT_PROJECT } from '../constants'
import { createEmptyDocument } from './defaults'
import { PROJECT_SCHEMA_VERSION, projectDocumentSchema } from './schema'

/** 新建项目的初始文档（FR-PROJ-01）：形状由 zod 定义，这里只锁默认值不漂移 */

describe('createEmptyDocument', () => {
  it('产出能通过项目文档校验的空项目', () => {
    const document = createEmptyDocument(
      '海边 夏天',
      '8f14e45f-ceea-4a67-9c1e-2f0f3f0e8a01',
      new Date('2026-11-29T02:00:00.000Z')
    )
    const parsed = projectDocumentSchema.parse(document)

    expect(parsed.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
    expect(parsed.meta.id).toBe('8f14e45f-ceea-4a67-9c1e-2f0f3f0e8a01')
    expect(parsed.meta.name).toBe('海边 夏天')
    expect(parsed.meta.createdAt).toBe('2026-11-29T02:00:00.000Z')
    expect(parsed.layout.orientation).toBe(DEFAULT_PROJECT.orientation)
    expect(parsed.layout.marginsMm).toEqual({
      top: DEFAULT_PROJECT.marginsMm,
      right: DEFAULT_PROJECT.marginsMm,
      bottom: DEFAULT_PROJECT.marginsMm,
      left: DEFAULT_PROJECT.marginsMm
    })
    expect(parsed.layout.showPageNumbers).toBe(true)
    expect(parsed.photos).toHaveLength(0)
    expect(parsed.pages).toHaveLength(0)
  })
})
