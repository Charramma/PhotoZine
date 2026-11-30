import { describe, expect, it } from 'vitest'
import { makeDocument, makePage } from './__fixtures__/document'
import { movePage, movePageTo, removePage } from './pages'
import type { ProjectDocument } from './schema'

const withPages = (...pages: ReturnType<typeof makePage>[]): ProjectDocument => ({ ...makeDocument(), pages })

describe('removePage', () => {
  it('删掉目标页，其余页顺序不变', () => {
    const first = makePage(0)
    const second = makePage(1)
    const next = removePage(withPages(first, second), first.id)
    expect(next?.pages.map((page) => page.id)).toEqual([second.id])
  })

  it('页面不存在时返回 null', () => {
    expect(removePage(withPages(makePage(0)), '00000000-0000-4000-8000-000000000099')).toBeNull()
  })
})

describe('movePageTo', () => {
  it('拖到目标下标时其余页保持相对顺序', () => {
    const first = makePage(0)
    const second = makePage(1)
    const third = makePage(0, { id: '99999999-9999-4999-8999-999999999999' })
    const document = withPages(first, second, third)

    expect(movePageTo(document, first.id, 2)?.pages.map((page) => page.id)).toEqual([
      second.id,
      third.id,
      first.id
    ])
    expect(movePageTo(document, third.id, 0)?.pages.map((page) => page.id)).toEqual([
      third.id,
      first.id,
      second.id
    ])
  })

  it('下标越界收敛到两端，原位或未知页返回 null', () => {
    const first = makePage(0)
    const second = makePage(1)
    const document = withPages(first, second)

    expect(movePageTo(document, first.id, 99)?.pages.map((page) => page.id)).toEqual([second.id, first.id])
    expect(movePageTo(document, second.id, -3)?.pages.map((page) => page.id)).toEqual([second.id, first.id])
    expect(movePageTo(document, second.id, 1)).toBeNull()
    expect(movePageTo(document, '00000000-0000-4000-8000-000000000099', 0)).toBeNull()
  })
})

describe('movePage', () => {
  it('上移/下移只换相邻页位置', () => {
    const first = makePage(0)
    const second = makePage(1)
    const document = withPages(first, second)

    expect(movePage(document, second.id, -1)?.pages.map((page) => page.id)).toEqual([second.id, first.id])
    expect(movePage(withPages(first, second), first.id, 1)?.pages.map((page) => page.id)).toEqual([
      second.id,
      first.id
    ])
  })

  it('已经在边界时返回 null', () => {
    const first = makePage(0)
    const second = makePage(1)
    expect(movePage(withPages(first, second), first.id, -1)).toBeNull()
    expect(movePage(withPages(first, second), second.id, 1)).toBeNull()
  })
})
