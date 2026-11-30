import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenOutcome } from '@shared/ipc/contract'
import { makeDocument, makePage, makePhotoList } from '@shared/domain/project/__fixtures__/document'
import type { ProjectDocument } from '@shared/domain/project/schema'
import {
  applyDocumentCommand,
  runAddPage,
  runApplyLayoutSettings,
  runMoveElement,
  runMovePage,
  runPlacePhoto,
  runRedo,
  runRemoveElement,
  runRemovePage,
  runRemovePhotos,
  runRenamePhoto,
  runResizePhoto,
  runSetDescriptionTypography,
  runSetExportSettings,
  runSetProjectInfo,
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
const current = (): ProjectDocument => {
  const document = session()?.document
  if (document === undefined) throw new Error('没有打开的项目')
  return document
}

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
    open(makeDocument())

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
})

describe('页面命令', () => {
  it('新增空白页返回新页标识，并可撤销', () => {
    open(makeDocument())
    const outcome = runAddPage()
    expect(outcome.kind).toBe('applied')
    if (outcome.kind !== 'applied') return
    expect(current().pages.map((page) => page.id)).toEqual([outcome.pageId])
    expect(runUndo()).toBe(true)
    expect(current().pages).toHaveLength(0)
  })

  it('删除与移动页面都能撤销', () => {
    const first = makePage(0)
    const second = makePage(1)
    open(makeDocument({ pages: [first, second] }))

    expect(runMovePage(second.id, -1)).toBe(true)
    expect(current().pages[0]?.id).toBe(second.id)
    expect(runRemovePage(second.id)).toBe(true)
    expect(current().pages.map((page) => page.id)).toEqual([first.id])
    expect(runUndo()).toBe(true)
    expect(current().pages).toHaveLength(2)
  })

  it('只读会话拒绝页面操作', () => {
    open(makeDocument({ pages: [makePage(0)] }), '只读')
    expect(runAddPage().kind).toBe('refused')
    expect(runRemovePage(makePage(0).id)).toBe(false)
  })
})

describe('版面元素命令', () => {
  const baseWithPage = (): ProjectDocument => {
    const page = makePage(0)
    const document = makeDocument({ pages: [page] })
    open(document)
    return document
  }

  it('放入照片会生成照片与描述两个元素', () => {
    const document = baseWithPage()
    const photo = document.photos[0]!
    expect(runPlacePhoto(document.pages[0]!.id, photo.id, { x: 90, y: 100 })).toBe(true)
    const elements = current().pages[0]!.elements
    expect(elements.filter((element) => element.kind === 'photo')).toHaveLength(1)
    expect(elements.filter((element) => element.kind === 'description')).toHaveLength(1)
  })

  it('移动、缩放、改字体与删除元素都入撤销栈', () => {
    const document = baseWithPage()
    const pageId = document.pages[0]!.id
    runPlacePhoto(pageId, document.photos[0]!.id, { x: 90, y: 100 })
    const photo = current().pages[0]!.elements.find((element) => element.kind === 'photo')!
    const description = current().pages[0]!.elements.find((element) => element.kind === 'description')!

    expect(runMoveElement(pageId, photo.id, { x: 20, y: 20 })).toBe(true)
    expect(runResizePhoto(pageId, photo.id, { x: 20, y: 20, w: 50 })).toBe(true)
    expect(runSetDescriptionTypography(pageId, description.id, { fontSizePt: 14 })).toBe(true)
    expect(runRemoveElement(pageId, description.id)).toBe(true)
    expect(current().pages[0]!.elements).toHaveLength(1)

    for (let step = 0; step < 4; step += 1) expect(runUndo()).toBe(true)
    expect(current().pages[0]!.elements).toHaveLength(2)
    expect(current().pages[0]!.elements.find((element) => element.kind === 'photo')?.rect.w).not.toBe(50)
  })

  it('再点一次同一个元素不产生新文档', () => {
    const document = baseWithPage()
    const pageId = document.pages[0]!.id
    runPlacePhoto(pageId, document.photos[0]!.id, { x: 90, y: 100 })
    const photo = current().pages[0]!.elements.find((element) => element.kind === 'photo')!
    expect(runMoveElement(pageId, photo.id, { x: photo.rect.x, y: photo.rect.y })).toBe(false)
    expect(runResizePhoto(pageId, photo.id, { x: photo.rect.x, y: photo.rect.y, w: photo.rect.w })).toBe(false)
  })
})

describe('项目信息与设置命令', () => {
  it('项目信息写入后可撤销，非法名称返回原因', () => {
    open(makeDocument())
    expect(runSetProjectInfo({ name: '  新名字  ' })).toEqual({ kind: 'applied' })
    expect(current().meta.name).toBe('新名字')
    expect(runUndo()).toBe(true)
    expect(current().meta.name).toBe('夏日纪行')

    expect(runSetProjectInfo({ name: 'a/b' }).kind).toBe('refused')
  })

  it('重点标记可切换，并反映在撤销标签之外的数据里', () => {
    const document = makeDocument()
    open(document)
    const photo = document.photos[0]!
    expect(runToggleStarred(photo.id)).toBe(true)
    expect(current().photos[0]?.starred).toBe(true)
    expect(runToggleStarred(photo.id)).toBe(true)
    expect(current().photos[0]?.starred).toBeUndefined()
  })

  it('重命名照片走唯一写入口', () => {
    const document = makeDocument()
    open(document)
    const photo = document.photos[0]!
    expect(runRenamePhoto(photo.id, '海边')).toEqual({ kind: 'applied' })
    expect(current().photos[0]?.fileName).toBe('海边.jpg')
  })

  it('导出设置与页面设置都进撤销栈', () => {
    const document = makeDocument()
    open(document)
    expect(runSetExportSettings({ quality: 'screen' })).toBe(true)
    expect(runApplyLayoutSettings({ orientation: 'landscape' })).toBe(true)
    expect(current().layout.orientation).toBe('landscape')
    expect(runUndo()).toBe(true)
    expect(current().layout.orientation).toBe('portrait')
    expect(runUndo()).toBe(true)
    expect(current().export.quality).toBe('dpi300')
  })

  it('移除照片会级联清掉页面元素', () => {
    const document = makeDocument({ pages: [makePage(0)] })
    open(document)
    const pageId = document.pages[0]!.id
    runPlacePhoto(pageId, document.photos[0]!.id, { x: 90, y: 100 })
    const outcome = runRemovePhotos([document.photos[0]!.id])
    expect(outcome.kind).toBe('removed')
    expect(current().photos).toHaveLength(document.photos.length - 1)
    expect(current().pages[0]!.elements).toHaveLength(0)
  })
})
