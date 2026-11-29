import { describe, expect, it } from 'vitest'
import { makeDocument, makePhotoList, PAGE_IDS } from './__fixtures__/document'
import { movePage, removePage, setPageLocked, setSlotFocus } from './pages'
import type { PageItem } from './schema'

/** 页面编辑是预览面板唯一的写通路（FR-LAYOUT-03b/03c），用例只测契约与"没变就不写" */

const slot = (photoId: string | null, x = 0.5, y = 0.5) => ({ photoId, focus: { x, y } })

function page(overrides: Partial<PageItem> = {}): PageItem {
  return {
    id: PAGE_IDS[0],
    patternId: 'hero-side',
    locked: false,
    slots: [slot('11111111-1111-4111-8111-111111111111')],
    texts: [],
    ...overrides
  }
}

const docWith = (pages: PageItem[]) => makeDocument({ photos: makePhotoList(2), pages })

describe('setSlotFocus', () => {
  it('只改目标槽位的视点，其余槽位与页保持原对象', () => {
    const second = page({ id: PAGE_IDS[1], slots: [slot('22222222-2222-4222-8222-222222222222')] })
    const document = docWith([page({ slots: [slot('11111111-1111-4111-8111-111111111111'), slot(null)] }), second])

    const next = setSlotFocus(document, PAGE_IDS[0], 0, { x: 0.2, y: 0.8 })

    expect(next?.pages[0]?.slots[0]?.focus).toEqual({ x: 0.2, y: 0.8 })
    expect(next?.pages[0]?.slots[1]).toBe(document.pages[0]?.slots[1])
    expect(next?.pages[1]).toBe(second)
    expect(next?.photos).toBe(document.photos)
  })

  it('视点收敛到 0–1（I-09），负值与超出都夹回边界', () => {
    const document = docWith([page()])

    expect(setSlotFocus(document, PAGE_IDS[0], 0, { x: -0.4, y: 1.7 })?.pages[0]?.slots[0]?.focus).toEqual({ x: 0, y: 1 })
  })

  it('页或槽位不存在、视点非有限数都返回 null', () => {
    const document = docWith([page()])

    expect(setSlotFocus(document, 'ffffffff-ffff-4fff-8fff-ffffffffffff', 0, { x: 0.3, y: 0.3 })).toBeNull()
    expect(setSlotFocus(document, PAGE_IDS[0], 9, { x: 0.3, y: 0.3 })).toBeNull()
    expect(setSlotFocus(document, PAGE_IDS[0], 0, { x: Number.NaN, y: 0.3 })).toBeNull()
  })

  it('视点没变时不产生新文档（D-20 据此不标脏）', () => {
    const document = docWith([page({ slots: [slot('11111111-1111-4111-8111-111111111111', 0.25, 0.75)] })])

    expect(setSlotFocus(document, PAGE_IDS[0], 0, { x: 0.25, y: 0.75 })).toBeNull()
  })
})

describe('setPageLocked', () => {
  it('只切换目标页的锁定标记', () => {
    const second = page({ id: PAGE_IDS[1], locked: true })
    const document = docWith([page(), second])

    const next = setPageLocked(document, PAGE_IDS[0], true)

    expect(next?.pages[0]?.locked).toBe(true)
    expect(next?.pages[1]).toBe(second)
    expect(document.pages[0]?.locked).toBe(false)
  })

  it('页不存在或状态没变返回 null', () => {
    const document = docWith([page()])

    expect(setPageLocked(document, 'ffffffff-ffff-4fff-8fff-ffffffffffff', true)).toBeNull()
    expect(setPageLocked(document, PAGE_IDS[0], false)).toBeNull()
  })
})

describe('removePage', () => {
  it('只删目标页，其余页与照片保持原对象', () => {
    const second = page({ id: PAGE_IDS[1] })
    const document = docWith([page(), second])

    const next = removePage(document, PAGE_IDS[0])

    expect(next?.pages).toEqual([second])
    expect(next?.photos).toBe(document.photos)
    expect(document.pages).toHaveLength(2)
  })

  it('页不存在时返回 null，不产生新文档', () => {
    expect(removePage(docWith([page()]), 'ffffffff-ffff-4fff-8fff-ffffffffffff')).toBeNull()
  })
})

describe('movePage', () => {
  it('与前后的页交换位置，顺序真值仍是 pages 数组', () => {
    const second = page({ id: PAGE_IDS[1] })
    const document = docWith([page(), second])

    const down = movePage(document, PAGE_IDS[0], 1)
    expect(down?.pages.map((item) => item.id)).toEqual([PAGE_IDS[1], PAGE_IDS[0]])

    const backUp = movePage(down ?? document, PAGE_IDS[0], -1)
    expect(backUp?.pages.map((item) => item.id)).toEqual([PAGE_IDS[0], PAGE_IDS[1]])
  })

  it('已经在边界、页不存在时返回 null', () => {
    const document = docWith([page(), page({ id: PAGE_IDS[1] })])

    expect(movePage(document, PAGE_IDS[0], -1)).toBeNull()
    expect(movePage(document, PAGE_IDS[1], 1)).toBeNull()
    expect(movePage(document, 'ffffffff-ffff-4fff-8fff-ffffffffffff', 1)).toBeNull()
  })
})
