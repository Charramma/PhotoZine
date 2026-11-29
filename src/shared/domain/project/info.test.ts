import { describe, expect, it } from 'vitest'
import { makeDocument, makePhotoList, photoAt } from './__fixtures__/document'
import { setProjectInfo, toggleStarred } from './info'

/** 项目信息与重点标记（FR-PROJ-06 P0、FR-PHOTO-05）：纯写入、无变化即 unchanged */

describe('setProjectInfo', () => {
  it('同时改项目名、副标题与封面，其余文档内容保持原对象', () => {
    const document = makeDocument()
    const photos = makePhotoList(3)
    const target = { ...document, photos }

    const outcome = setProjectInfo(target, {
      name: '  秋日纪行  ',
      subtitle: '  十月的海边  ',
      coverPhotoId: photoAt(photos, 2).id
    })

    expect(outcome.kind).toBe('applied')
    if (outcome.kind !== 'applied') return
    expect(outcome.document.meta.name).toBe('秋日纪行')
    expect(outcome.document.meta.subtitle).toBe('十月的海边')
    expect(outcome.document.meta.coverPhotoId).toBe(photoAt(photos, 2).id)
    expect(outcome.document.photos).toBe(photos)
    expect(outcome.document.pages).toBe(document.pages)
  })

  it('项目名为空或含路径分隔符时交回可读原因，不产生新文档', () => {
    const document = makeDocument()

    const empty = setProjectInfo(document, { name: '   ' })
    const illegal = setProjectInfo(document, { name: '夏日/纪行' })

    expect(empty.kind).toBe('invalid')
    if (empty.kind === 'invalid') expect(empty.reason).toContain('项目名')
    expect(illegal.kind).toBe('invalid')
    if (illegal.kind === 'invalid') expect(illegal.reason).toContain('项目名')
  })

  it('封面照片不在项目里时拒绝，避免写出悬空引用', () => {
    const document = makeDocument()

    const outcome = setProjectInfo(document, { coverPhotoId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' })

    expect(outcome.kind).toBe('invalid')
    if (outcome.kind === 'invalid') expect(outcome.reason).toContain('封面照片')
  })

  it('允许把封面恢复为自动（null）', () => {
    const document = makeDocument({ meta: { ...makeDocument().meta, coverPhotoId: makeDocument().photos[0]?.id ?? null } })

    const outcome = setProjectInfo(document, { coverPhotoId: null })

    expect(outcome.kind).toBe('applied')
    if (outcome.kind === 'applied') expect(outcome.document.meta.coverPhotoId).toBeNull()
  })

  it('三项都没有变化时返回 unchanged', () => {
    const document = makeDocument()

    expect(setProjectInfo(document, { name: `  ${document.meta.name}  ` })).toEqual({ kind: 'unchanged' })
  })
})

describe('toggleStarred', () => {
  it('标记后 starred 为 true，再切换回未标记（字段省略）', () => {
    const document = makeDocument()
    const target = photoAt(document.photos, 1)

    const marked = toggleStarred(document, target.id)
    expect(marked?.photos[1]?.starred).toBe(true)
    expect(marked?.photos[0]).toBe(document.photos[0])

    const unmarked = toggleStarred(marked ?? document, target.id)
    expect(unmarked?.photos[1]?.starred).toBeUndefined()
  })

  it('照片不存在时返回 null，不产生新文档', () => {
    expect(toggleStarred(makeDocument(), 'ffffffff-ffff-4fff-8fff-ffffffffffff')).toBeNull()
  })
})
