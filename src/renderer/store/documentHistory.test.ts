import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DOCUMENT_HISTORY } from '@shared/domain/constants'
import { makeDocument, makePhotoList } from '@shared/domain/project/__fixtures__/document'
import { redoLabelOf, undoLabelOf, useDocumentHistory } from './documentHistory'

/** 撤销栈契约（需求文档 FR-EDIT-01、总体设计稿 §7）：快照、上限、合并窗口与标签 */

const documentOf = (photos: number) => makeDocument({ photos: makePhotoList(photos) })

beforeEach(() => {
  useDocumentHistory.getState().reset()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-29T01:00:00.000Z'))
})

describe('record 与撤销/重做', () => {
  it('撤销回到改动前的文档，重做回到改动后的文档，标签随步骤来回', () => {
    const before = documentOf(1)
    const after = documentOf(2)
    useDocumentHistory.getState().record(before, { label: '导入 1 张照片' })

    expect(undoLabelOf(useDocumentHistory.getState())).toBe('导入 1 张照片')
    expect(redoLabelOf(useDocumentHistory.getState())).toBeNull()

    expect(useDocumentHistory.getState().undo(after)).toBe(before)
    expect(undoLabelOf(useDocumentHistory.getState())).toBeNull()
    expect(redoLabelOf(useDocumentHistory.getState())).toBe('导入 1 张照片')

    expect(useDocumentHistory.getState().redo(before)).toBe(after)
    expect(undoLabelOf(useDocumentHistory.getState())).toBe('导入 1 张照片')
    expect(redoLabelOf(useDocumentHistory.getState())).toBeNull()
  })

  it('没有可撤销/可重做的步骤时返回 null', () => {
    expect(useDocumentHistory.getState().undo(documentOf(1))).toBeNull()
    expect(useDocumentHistory.getState().redo(documentOf(1))).toBeNull()
  })

  it('新操作清空重做栈', () => {
    useDocumentHistory.getState().record(documentOf(1), { label: '第一步' })
    useDocumentHistory.getState().undo(documentOf(2))
    expect(redoLabelOf(useDocumentHistory.getState())).toBe('第一步')

    useDocumentHistory.getState().record(documentOf(3), { label: '新的一步' })
    expect(redoLabelOf(useDocumentHistory.getState())).toBeNull()
  })
})

describe('合并窗口', () => {
  it('同一个 mergeKey 在窗口内连续改动只算一步', () => {
    const first = documentOf(1)
    useDocumentHistory.getState().record(first, { label: '编辑描述', mergeKey: 'desc:photo-1' })

    vi.advanceTimersByTime(DOCUMENT_HISTORY.mergeWindowMs - 1)
    useDocumentHistory.getState().record(documentOf(2), { label: '编辑描述', mergeKey: 'desc:photo-1' })
    vi.advanceTimersByTime(DOCUMENT_HISTORY.mergeWindowMs - 1)
    useDocumentHistory.getState().record(documentOf(3), { label: '编辑描述', mergeKey: 'desc:photo-1' })

    expect(useDocumentHistory.getState().past).toHaveLength(1)
    // 撤销目标仍是这段输入开始前的那份
    expect(useDocumentHistory.getState().undo(documentOf(3))).toBe(first)
  })

  it('停顿超过窗口后算新的一步', () => {
    useDocumentHistory.getState().record(documentOf(1), { label: '编辑描述', mergeKey: 'desc:photo-1' })
    vi.advanceTimersByTime(DOCUMENT_HISTORY.mergeWindowMs + 1)
    useDocumentHistory.getState().record(documentOf(2), { label: '编辑描述', mergeKey: 'desc:photo-1' })

    expect(useDocumentHistory.getState().past).toHaveLength(2)
  })

  it('不同 mergeKey 不会合并；无 mergeKey 的操作也清掉合并窗口', () => {
    useDocumentHistory.getState().record(documentOf(1), { label: '编辑描述', mergeKey: 'desc:photo-1' })
    useDocumentHistory.getState().record(documentOf(2), { label: '编辑描述', mergeKey: 'desc:photo-2' })
    useDocumentHistory.getState().record(documentOf(3), { label: '自动排版' })
    useDocumentHistory.getState().record(documentOf(4), { label: '编辑描述', mergeKey: 'desc:photo-2' })

    expect(useDocumentHistory.getState().past.map((entry) => entry.label)).toEqual([
      '编辑描述',
      '编辑描述',
      '自动排版',
      '编辑描述'
    ])
  })
})

describe('上限与清空', () => {
  it(`最多保留 ${DOCUMENT_HISTORY.limit} 步，更早的自动丢掉`, () => {
    const documents = Array.from({ length: DOCUMENT_HISTORY.limit + 5 }, (_, index) => documentOf((index % 5) + 1))
    for (const [index, document] of documents.entries()) {
      useDocumentHistory.getState().record(document, { label: `第 ${index + 1} 步` })
    }

    const past = useDocumentHistory.getState().past
    expect(past).toHaveLength(DOCUMENT_HISTORY.limit)
    expect(past[0]?.label).toBe('第 6 步')
    expect(past.at(-1)?.label).toBe(`第 ${DOCUMENT_HISTORY.limit + 5} 步`)
  })

  it('reset 清空历史与合并状态（关闭/切换项目时调用）', () => {
    useDocumentHistory.getState().record(documentOf(1), { label: '编辑描述', mergeKey: 'desc:photo-1' })
    useDocumentHistory.getState().undo(documentOf(2))

    useDocumentHistory.getState().reset()

    expect(useDocumentHistory.getState().past).toHaveLength(0)
    expect(useDocumentHistory.getState().future).toHaveLength(0)
    expect(useDocumentHistory.getState().merge).toBeNull()
  })
})
