import { DOCUMENT_HISTORY } from '@shared/domain/constants'
import type { ProjectDocument } from '@shared/domain/project/schema'
import { create } from 'zustand'

/**
 * 文档撤销栈（需求文档 FR-EDIT-01、总体设计稿 §7）：只存"改动前"的文档快照与操作名。
 *
 * 快照存引用而不是深拷贝：文档是不可变数据（所有领域函数都返回新对象），
 * 因此旧引用天然就是那一刻的内容；深拷贝 300 张照片的文档会让每次撤销都卡一下。
 *
 * 描述输入按 `DOCUMENT_HISTORY.mergeWindowMs` 合并为一步（同一个 `mergeKey`），
 * 其余命令一次一步。关闭项目时由 `projectSession` 调用 `reset()`。
 */

export interface DocumentHistoryEntry {
  document: ProjectDocument
  label: string
}

/** 一次可撤销操作的说明：`label` 直接进顶栏按钮（"撤销 自动排版"） */
export interface DocumentCommand {
  label: string
  /** 同一个键在合并窗口内的连续改动用一步表示（描述输入、裁切拖动） */
  mergeKey?: string
}

interface MergeMark {
  key: string
  at: number
}

interface HistoryStore {
  past: DocumentHistoryEntry[]
  future: DocumentHistoryEntry[]
  merge: MergeMark | null
  record(before: ProjectDocument, command: DocumentCommand): void
  undo(current: ProjectDocument): ProjectDocument | null
  redo(current: ProjectDocument): ProjectDocument | null
  breakMerge(): void
  reset(): void
}

const initialState = (): Pick<HistoryStore, 'past' | 'future' | 'merge'> => ({
  past: [],
  future: [],
  merge: null
})

export const useDocumentHistory = create<HistoryStore>((set, get) => ({
  ...initialState(),

  record: (before, command) => {
    const now = Date.now()
    const merge = get().merge
    if (
      command.mergeKey !== undefined &&
      merge !== null &&
      merge.key === command.mergeKey &&
      now - merge.at <= DOCUMENT_HISTORY.mergeWindowMs
    ) {
      // 同一次连续输入：撤销目标仍是这段输入开始前的快照，只把合并窗口往后推
      set({ merge: { key: command.mergeKey, at: now }, future: [] })
      return
    }

    const past = [...get().past, { document: before, label: command.label }]
    set({
      past: past.slice(-DOCUMENT_HISTORY.limit),
      future: [],
      merge: command.mergeKey === undefined ? null : { key: command.mergeKey, at: now }
    })
  },

  undo: (current) => {
    const { past, future } = get()
    const entry = past.at(-1)
    if (entry === undefined) return null
    set({
      past: past.slice(0, -1),
      future: [...future, { document: current, label: entry.label }],
      merge: null
    })
    return entry.document
  },

  redo: (current) => {
    const { past, future } = get()
    const entry = future.at(-1)
    if (entry === undefined) return null
    set({
      past: [...past, { document: current, label: entry.label }],
      future: future.slice(0, -1),
      merge: null
    })
    return entry.document
  },

  breakMerge: () => set({ merge: null }),

  reset: () => set(initialState())
}))

/** 顶栏显示"撤销 X"用的操作名；没有可撤销步骤时为 null */
export function undoLabelOf(state: { past: readonly DocumentHistoryEntry[] }): string | null {
  return state.past.at(-1)?.label ?? null
}

export function redoLabelOf(state: { future: readonly DocumentHistoryEntry[] }): string | null {
  return state.future.at(-1)?.label ?? null
}
