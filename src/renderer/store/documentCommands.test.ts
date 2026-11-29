import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenOutcome } from '@shared/ipc/contract'
import { makeDocument, makePhotoList } from '@shared/domain/project/__fixtures__/document'
import type { ProjectDocument } from '@shared/domain/project/schema'
import { templateSchema } from '@shared/domain/template/schema'
import editorialWhiteJson from '../../../resources/templates/editorial-white.json'
import {
  applyDocumentCommand,
  runApplyPageSettings,
  runAutoLayout,
  runRedo,
  runMovePage,
  runRemovePage,
  runRemovePhotos,
  runSetExportSettings,
  runSetProjectInfo,
  runSetShowPageNumbers,
  runSwitchPagePattern,
  runToggleStarred,
  runUndo
} from './documentCommands'
import { useProjectSession } from './projectSession'

/**
 * 命令入口是文档的唯一写入口（AGENTS.md §4.3），落盘由它统一触发。
 * `saveCoordinator` 是它的下一层（再往下才是 IPC），这一层用 mock 隔开，store 用真实实现。
 */

const { requestSave } = vi.hoisted(() => ({ requestSave: vi.fn() }))
vi.mock('./saveCoordinator', () => ({ requestSave }))

const open = (document: ProjectDocument, readOnlyReason: string | null = null): void => {
  const outcome: OpenOutcome = {
    kind: 'opened',
    project: { root: 'D:/项目/夏日纪行', document, fixes: [], warnings: [], missingPhotoIds: [], readOnlyReason }
  }
  useProjectSession.getState().applyOpenOutcome(outcome)
}

const session = () => useProjectSession.getState().session

beforeEach(() => {
  requestSave.mockReset()
})

describe('applyDocumentCommand', () => {
  it('产生新文档时标脏并请求落盘', () => {
    const initial = makeDocument()
    open(initial)
    const next = makeDocument({ photos: makePhotoList(2) })

    expect(applyDocumentCommand(() => next, { label: '导入 2 张照片' })).toBe(true)
    expect(session()?.document).toBe(next)
    expect(session()?.dirty).toBe(true)
    expect(requestSave).toHaveBeenCalledTimes(1)
  })

  it('操作什么都没改时既不标脏也不写盘', () => {
    const initial = makeDocument()
    open(initial)

    expect(applyDocumentCommand(() => null, { label: '空操作' })).toBe(false)
    expect(applyDocumentCommand((document) => document, { label: '空操作' })).toBe(false)
    expect(session()?.dirty).toBe(false)
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('只读会话拒绝写入（总体设计稿 D-12）', () => {
    open(makeDocument(), '该项目已经在另一个窗口里打开')
    expect(applyDocumentCommand(() => makeDocument({ photos: makePhotoList(1) }), { label: '导入 1 张照片' })).toBe(false)
    expect(session()?.dirty).toBe(false)
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('没有会话时静默返回，不抛错打断界面', () => {
    useProjectSession.getState().closeSession()
    expect(applyDocumentCommand(() => makeDocument(), { label: '空操作' })).toBe(false)
  })
})

describe('撤销与重做', () => {
  it('撤销回到上一步并写盘，重做回到改动后的文档', () => {
    const initial = makeDocument()
    open(initial)
    const next = makeDocument({ photos: makePhotoList(2) })
    applyDocumentCommand(() => next, { label: '导入 2 张照片' })
    requestSave.mockReset()

    expect(runUndo()).toBe(true)
    expect(session()?.document).toBe(initial)
    expect(requestSave).toHaveBeenCalledTimes(1)

    requestSave.mockReset()
    expect(runRedo()).toBe(true)
    expect(session()?.document).toBe(next)
    expect(requestSave).toHaveBeenCalledTimes(1)
  })

  it('没有可撤销/可重做的步骤时返回 false，不写盘', () => {
    open(makeDocument())

    expect(runUndo()).toBe(false)
    expect(runRedo()).toBe(false)
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('只读会话不允许撤销或重做', () => {
    open(makeDocument(), '该项目已在别处打开')

    expect(runUndo()).toBe(false)
    expect(runRedo()).toBe(false)
  })

  it('同一个 mergeKey 的连续改动只留一步，撤销回到这段输入开始前', () => {
    const initial = makeDocument()
    open(initial)
    const firstStep = makeDocument({ photos: makePhotoList(1) })
    const secondStep = makeDocument({ photos: makePhotoList(2) })
    applyDocumentCommand(() => firstStep, { label: '编辑描述', mergeKey: 'description:photo-1' })
    applyDocumentCommand(() => secondStep, { label: '编辑描述', mergeKey: 'description:photo-1' })

    expect(runUndo()).toBe(true)
    expect(session()?.document).toBe(initial)
  })

  it('打开另一个项目会清空撤销栈', () => {
    open(makeDocument())
    applyDocumentCommand(() => makeDocument({ photos: makePhotoList(1) }), { label: '导入 1 张照片' })
    open(makeDocument())

    expect(runUndo()).toBe(false)
  })
})

/** 模板直接用仓库里真实发布的那份：界面命令与产品配置一起进版本库（§4.2 的用例口径） */
const template = templateSchema.parse(editorialWhiteJson)

describe('runAutoLayout', () => {
  it('把排版结果经唯一写入口落进文档，报告页数与实际页数一致', () => {
    open(makeDocument())

    const outcome = runAutoLayout(template)

    expect(outcome.kind).toBe('applied')
    if (outcome.kind === 'applied') {
      expect(session()?.document.pages.length).toBe(outcome.report.pages.length)
      expect(outcome.report.pages.length).toBeGreaterThan(0)
    }
    expect(requestSave).toHaveBeenCalledTimes(1)
  })

  it('结构没有变化时返回 unchanged，不写盘', () => {
    open(makeDocument())
    runAutoLayout(template)
    requestSave.mockReset()

    expect(runAutoLayout(template)).toEqual({ kind: 'unchanged' })
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('只读会话拒绝排版，不写盘', () => {
    open(makeDocument(), '该项目已在别处打开')

    expect(runAutoLayout(template).kind).toBe('refused')
    expect(requestSave).not.toHaveBeenCalled()
  })
})

describe('runSetExportSettings', () => {
  it('改导出画质并写盘', () => {
    open(makeDocument())

    expect(runSetExportSettings({ quality: 'screen' })).toBe(true)

    expect(session()?.document.export.quality).toBe('screen')
    expect(requestSave).toHaveBeenCalledTimes(1)
  })

  it('值没变时不写盘', () => {
    open(makeDocument())

    expect(runSetExportSettings({ quality: 'dpi300' })).toBe(false)
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('只读会话拒绝写入', () => {
    open(makeDocument(), '该项目已在别处打开')

    expect(runSetExportSettings({ includeCover: false })).toBe(false)
    expect(requestSave).not.toHaveBeenCalled()
  })
})

describe('runSetShowPageNumbers', () => {
  it('切换页码开关并写盘', () => {
    open(makeDocument())

    expect(runSetShowPageNumbers(false)).toBe(true)

    expect(session()?.document.layout.showPageNumbers).toBe(false)
    expect(requestSave).toHaveBeenCalledTimes(1)
  })

  it('状态没变时不写盘', () => {
    open(makeDocument())

    expect(runSetShowPageNumbers(true)).toBe(false)
    expect(requestSave).not.toHaveBeenCalled()
  })
})

describe('runSetProjectInfo', () => {
  it('改项目名与副标题并写盘，可撤销', () => {
    const initial = makeDocument()
    open(initial)

    const outcome = runSetProjectInfo({ name: '秋日纪行', subtitle: '十月的海边' })

    expect(outcome.kind).toBe('applied')
    expect(session()?.document.meta.name).toBe('秋日纪行')
    expect(session()?.document.meta.subtitle).toBe('十月的海边')
    expect(requestSave).toHaveBeenCalledTimes(1)

    expect(runUndo()).toBe(true)
    expect(session()?.document).toBe(initial)
  })

  it('项目名不合法时交回原因，不写盘', () => {
    open(makeDocument())

    const outcome = runSetProjectInfo({ name: '   ' })

    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toContain('项目名')
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('值没变时返回 unchanged，不写盘', () => {
    open(makeDocument())

    expect(runSetProjectInfo({ name: makeDocument().meta.name })).toEqual({ kind: 'unchanged' })
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('只读会话拒绝写入', () => {
    open(makeDocument(), '该项目已在别处打开')

    expect(runSetProjectInfo({ name: '新名字' }).kind).toBe('refused')
    expect(requestSave).not.toHaveBeenCalled()
  })
})

describe('runToggleStarred', () => {
  it('标记与取消都经唯一写入口落盘，操作名说明方向', () => {
    open(makeDocument())
    const target = session()?.document.photos[0]
    if (target === undefined) throw new Error('夹具没有产出照片')

    expect(runToggleStarred(target.id)).toBe(true)
    expect(session()?.document.photos[0]?.starred).toBe(true)
    expect(requestSave).toHaveBeenCalledTimes(1)

    requestSave.mockReset()
    expect(runToggleStarred(target.id)).toBe(true)
    expect(session()?.document.photos[0]?.starred).toBeUndefined()
    expect(requestSave).toHaveBeenCalledTimes(1)
  })

  it('照片不存在时不算改动，不写盘', () => {
    open(makeDocument())

    expect(runToggleStarred('ffffffff-ffff-4fff-8fff-ffffffffffff')).toBe(false)
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('只读会话拒绝标记', () => {
    open(makeDocument(), '该项目已在别处打开')
    const target = session()?.document.photos[0]
    if (target === undefined) throw new Error('夹具没有产出照片')

    expect(runToggleStarred(target.id)).toBe(false)
    expect(requestSave).not.toHaveBeenCalled()
  })
})

describe('runApplyPageSettings', () => {
  it('只改页码时只动 layout 并写盘', () => {
    open(makeDocument())

    const outcome = runApplyPageSettings({ showPageNumbers: false }, template)

    expect(outcome.kind).toBe('applied')
    expect(session()?.document.layout.showPageNumbers).toBe(false)
    expect(requestSave).toHaveBeenCalledTimes(1)
  })

  it('换尺寸重排未锁定页并写盘', () => {
    open(makeDocument())
    runAutoLayout(template)
    requestSave.mockReset()

    const outcome = runApplyPageSettings({ pageSize: 'A4-landscape' }, template)

    expect(outcome.kind).toBe('applied')
    expect(session()?.document.layout.pageSize).toBe('A4-landscape')
    expect(session()?.document.pages.every((page) => page.locked === false)).toBe(true)
    expect(requestSave).toHaveBeenCalledTimes(1)
  })

  it('值没变时返回 unchanged 且不写盘', () => {
    open(makeDocument())

    expect(runApplyPageSettings({ pageSize: 'A4-portrait' }, template)).toEqual({ kind: 'unchanged' })
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('只读会话拒绝写入', () => {
    open(makeDocument(), '该项目已在别处打开')

    expect(runApplyPageSettings({ showPageNumbers: false }, template).kind).toBe('refused')
    expect(requestSave).not.toHaveBeenCalled()
  })
})

describe('runSwitchPagePattern', () => {  it('把正文页换成同尺寸的另一版式，改动即锁定并写盘', () => {
    open(makeDocument())
    runAutoLayout(template)
    requestSave.mockReset()
    const contentPage = session()?.document.pages[1]
    if (contentPage === undefined) throw new Error('自动排版没有产出正文页')
    const target = contentPage.patternId === 'essay' ? 'hero-side' : 'essay'

    const result = runSwitchPagePattern(contentPage.id, target, template)

    expect(result.ok).toBe(true)
    if (result.ok) expect(result.document.pages.some((page) => page.patternId === target && page.locked)).toBe(true)
    expect(requestSave).toHaveBeenCalledTimes(1)
  })

  it('页已经不存在时交回可读原因', () => {
    open(makeDocument())

    const result = runSwitchPagePattern('ffffffff-ffff-4fff-8fff-ffffffffffff', 'essay', template)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('不存在')
  })

  it('只读会话返回拒绝原因，不写盘', () => {
    open(makeDocument(), '该项目已在别处打开')

    const result = runSwitchPagePattern('ffffffff-ffff-4fff-8fff-ffffffffffff', 'essay', template)

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('只读')
    expect(requestSave).not.toHaveBeenCalled()
  })
})

describe('runRemovePage / runMovePage', () => {
  it('删除页与调整页序都经唯一写入口落盘，且可撤销', () => {
    open(makeDocument())
    runAutoLayout(template)
    requestSave.mockReset()
    const before = session()?.document
    const pages = session()?.document.pages ?? []
    const first = pages[0]
    const second = pages[1]
    if (first === undefined || second === undefined) throw new Error('自动排版没有产出足够的页')

    expect(runMovePage(first.id, 1)).toBe(true)
    expect(session()?.document.pages[0]?.id).toBe(second.id)
    expect(requestSave).toHaveBeenCalledTimes(1)

    requestSave.mockReset()
    expect(runRemovePage(first.id)).toBe(true)
    expect(session()?.document.pages.some((page) => page.id === first.id)).toBe(false)
    expect(requestSave).toHaveBeenCalledTimes(1)

    expect(runUndo()).toBe(true)
    expect(runUndo()).toBe(true)
    expect(session()?.document).toBe(before)
  })

  it('页不存在或已在边界时不算改动，不写盘', () => {
    open(makeDocument())

    expect(runRemovePage('ffffffff-ffff-4fff-8fff-ffffffffffff')).toBe(false)
    expect(runMovePage('ffffffff-ffff-4fff-8fff-ffffffffffff', 1)).toBe(false)
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('只读会话拒绝页面管理', () => {
    open(makeDocument(), '该项目已在别处打开')

    expect(runRemovePage('ffffffff-ffff-4fff-8fff-ffffffffffff')).toBe(false)
    expect(runMovePage('ffffffff-ffff-4fff-8fff-ffffffffffff', 1)).toBe(false)
    expect(requestSave).not.toHaveBeenCalled()
  })
})

describe('runRemovePhotos', () => {
  it('移除照片后从文档里消失、槽位清空并重排，且可撤销', () => {
    const photos = makePhotoList(2)
    const initial = makeDocument({ photos })
    open(initial)
    runAutoLayout(template)
    requestSave.mockReset()
    const target = photos[0]
    if (target === undefined) throw new Error('夹具没有产出照片')
    const before = session()?.document

    const outcome = runRemovePhotos([target.id], template)

    expect(outcome.kind).toBe('removed')
    expect(session()?.document.photos.some((photo) => photo.id === target.id)).toBe(false)
    expect(requestSave).toHaveBeenCalledTimes(1)

    expect(runUndo()).toBe(true)
    expect(session()?.document).toBe(before)
  })

  it('要移除的照片都不在文档里时不算改动，不写盘', () => {
    open(makeDocument())

    expect(runRemovePhotos(['ffffffff-ffff-4fff-8fff-ffffffffffff'], template).kind).toBe('none')
    expect(requestSave).not.toHaveBeenCalled()
  })

  it('只读会话拒绝移除，不写盘', () => {
    const photos = makePhotoList(1)
    open(makeDocument({ photos }), '该项目已在别处打开')
    const target = photos[0]
    if (target === undefined) throw new Error('夹具没有产出照片')

    const outcome = runRemovePhotos([target.id], template)

    expect(outcome.kind).toBe('refused')
    expect(requestSave).not.toHaveBeenCalled()
  })
})
