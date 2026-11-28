import { DEFAULT_FOCUS } from '../constants'
import type { PageItem, ProjectDocument, SlotItem } from '../project/schema'
import type { Template } from '../template/schema'
import { autoLayoutDocument, computeLayout, resolvePageTexts, type LayoutReport } from './computeLayout'

/**
 * 单页换版式（需求 FR-LAYOUT-03、总体设计稿 §4.6）：纯函数，无 IO。
 *
 * 三条口径：
 * - **尽量保留**：这一页原有的照片按槽位顺序留下，裁切视点/适配方式原样带着；文字块按新版式的
 *   `binding` 重建，照片描述跟随照片，不靠旧版式的 `key` 猜。
 * - **槽位不足则补，补不到就拒绝**：新版式要更多照片时只从这一页之后、下一道锁定页之前的序列里取，
 *   保证不跨页乱序；取不满就返回可读原因，不做空槽。
 * - **改动即锁定**：换过版式的页视为用户手改（FR-LAYOUT-02），此后自动排版不重排它；
 *   多出来的照片回到序列，由 `autoLayoutDocument` 在未锁页里重排。
 *
 * 链要求 `promote` 的版式不直接落地：那说明目标版式放不下这张照片的长文，换过去只会得到一张
 * 文字放不下的锁定页，因此明确拒绝并引导改用长文版式（§4.3）。
 */

export interface SwitchPageSuccess {
  ok: true
  document: ProjectDocument
  report: LayoutReport
  /** 新版式容不下、已交回序列重排的照片 */
  displacedPhotoIds: string[]
}

export interface SwitchPageFailure {
  ok: false
  reason: string
}

export type SwitchPageResult = SwitchPageSuccess | SwitchPageFailure

const photoIdsOn = (page: PageItem): string[] =>
  page.slots.flatMap((slot) => (slot.photoId === null ? [] : [slot.photoId]))

export function switchPagePattern(
  document: ProjectDocument,
  pageId: string,
  patternId: string,
  template: Template,
  newPageId: () => string
): SwitchPageResult {
  const pageIndex = document.pages.findIndex((page) => page.id === pageId)
  const page = document.pages[pageIndex]
  if (page === undefined) {
    return { ok: false, reason: '要换版式的页不存在，可能已被重排，请刷新后再试' }
  }

  const pageSize = document.layout.pageSize
  const target = template.patterns.find((pattern) => pattern.id === patternId && pattern.pageSize === pageSize)
  if (target === undefined) {
    return { ok: false, reason: `模板「${template.name}」里没有 ${pageSize} 的版式 ${patternId}` }
  }
  if (target.role === 'cover') {
    return { ok: false, reason: '封面版式不能用作正文页，请选择一个正文版式' }
  }
  if (target.id === page.patternId) {
    return { ok: false, reason: `这一页已经是「${target.name}」` }
  }

  const photosById = new Map(document.photos.map((photo) => [photo.id, photo]))
  const indexOfPhoto = new Map(document.photos.map((photo, index) => [photo.id, index]))
  const oldIds = [...new Set(photoIdsOn(page))]
  const keptIds = oldIds.slice(0, target.slotCount)
  if (keptIds.length === 0) {
    return { ok: false, reason: '这一页没有照片，无法确定它在照片序列里的位置' }
  }

  // 新版式要更多照片：只从这一页之后、下一道锁定页之前取，跨过去就会打乱阅读顺序
  const extraIds: string[] = []
  const missing = target.slotCount - keptIds.length
  if (missing > 0) {
    const lastIndex = Math.max(...keptIds.map((id) => indexOfPhoto.get(id) ?? -1))
    const coverId = document.meta.coverPhotoId ?? document.photos[0]?.id ?? null
    const usedElsewhere = new Set(
      document.pages.filter((candidate) => candidate.locked && candidate.id !== page.id).flatMap(photoIdsOn)
    )
    const laterWalls = document.pages
      .slice(pageIndex + 1)
      .filter((candidate) => candidate.locked)
      .map((candidate) => Math.min(...photoIdsOn(candidate).map((id) => indexOfPhoto.get(id) ?? Number.POSITIVE_INFINITY)))
      .filter(Number.isFinite)
    const ceiling = laterWalls.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...laterWalls)

    for (const [index, photo] of document.photos.entries()) {
      if (extraIds.length === missing) break
      if (index <= lastIndex || index >= ceiling) continue
      if (photo.id === coverId || usedElsewhere.has(photo.id)) continue
      extraIds.push(photo.id)
    }
    if (extraIds.length < missing) {
      return {
        ok: false,
        reason: `「${target.name}」需要 ${target.slotCount} 张连续照片，这一页后面只有 ${extraIds.length} 张可用`
      }
    }
  }

  const slotIds = [...keptIds, ...extraIds]
  const slots: SlotItem[] = slotIds.map((photoId) => {
    const oldSlot = page.slots.find((slot) => slot.photoId === photoId)
    return {
      photoId,
      focus: oldSlot?.focus ?? { x: DEFAULT_FOCUS, y: DEFAULT_FOCUS },
      ...(oldSlot?.fit === undefined ? {} : { fit: oldSlot.fit }),
      ...(oldSlot?.zoom === undefined ? {} : { zoom: oldSlot.zoom })
    }
  })

  const contentPatterns = template.patterns.filter(
    (pattern) => pattern.pageSize === pageSize && pattern.role !== 'cover'
  )
  const placedPhotos = slots.map((slot) => (slot.photoId === null ? null : (photosById.get(slot.photoId) ?? null)))
  const texts = resolvePageTexts(target, placedPhotos, document, template, contentPatterns)
  if (texts.some((text) => text.overflowApplied === 'promote')) {
    return { ok: false, reason: `「${target.name}」放不下这张照片的长文，请改用长文版式` }
  }

  const switched: ProjectDocument = {
    ...document,
    pages: document.pages.map((candidate, index) =>
      index === pageIndex
        ? { id: newPageId(), patternId: target.id, locked: true, slots, texts }
        : candidate
    )
  }
  const relaid = autoLayoutDocument(switched, template, newPageId)
  return {
    ok: true,
    document: relaid?.document ?? switched,
    report: relaid?.report ?? computeLayout(relaid?.document ?? switched, template).report,
    displacedPhotoIds: oldIds.filter((id) => !keptIds.includes(id))
  }
}
