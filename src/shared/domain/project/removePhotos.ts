import type { ProjectDocument } from './schema'
import type { Template } from '../template/schema'
import { autoLayoutDocument, computeLayout, type LayoutReport } from '../layout/computeLayout'

/**
 * 文档级移除照片与版面自愈（需求 FR-PHOTO-03、FR-LAYOUT-02a，总体设计稿 §4.6 与 §3 I-03/I-04/I-08）。
 *
 * 这里**只改文档**：把照片从序列里去掉，清掉所有指向它的槽位与文字块，受影响而改动的锁定页
 * 解除锁定（I-03），随后交自动排版在未锁页里重排。项目内的原图拷贝、派生图与回收站由 T13 处理。
 *
 * 顺序真值仍在 `photos` 数组与 `pages` 数组（D-09）：本函数不引入序号字段，也不留悬空引用，
 * 因此渲染侧不可能拿到一个不存在的照片去拼图片 URL（"不出现破图"的构造性保证）。
 */

export interface RemovePhotosResult {
  document: ProjectDocument
  report: LayoutReport
  /** 真正从文档里移除的照片 id；传入但不在文档里的会被忽略 */
  removedPhotoIds: string[]
}

export function removePhotosFromDocument(
  document: ProjectDocument,
  photoIds: readonly string[],
  template: Template,
  newPageId: () => string
): RemovePhotosResult | null {
  const existing = new Set(document.photos.map((photo) => photo.id))
  const removing = new Set(photoIds.filter((id) => existing.has(id)))
  if (removing.size === 0) return null

  const pages = document.pages.map((page) => {
    let invalidated = false
    const slots = page.slots.map((slot) => {
      if (slot.photoId === null || !removing.has(slot.photoId)) return slot
      invalidated = true
      return { ...slot, photoId: null }
    })
    const texts = page.texts.filter((text) => {
      if (text.kind !== 'photo-description' || !removing.has(text.photoId)) return true
      invalidated = true
      return false
    })
    return invalidated ? { ...page, locked: false, slots, texts } : page
  })

  const coverPhotoId =
    document.meta.coverPhotoId !== null && removing.has(document.meta.coverPhotoId) ? null : document.meta.coverPhotoId

  const cleaned: ProjectDocument = {
    ...document,
    meta: { ...document.meta, coverPhotoId },
    photos: document.photos.filter((photo) => !removing.has(photo.id)),
    pages
  }
  const relaid = autoLayoutDocument(cleaned, template, newPageId)
  return {
    document: relaid?.document ?? cleaned,
    report: relaid?.report ?? computeLayout(relaid?.document ?? cleaned, template).report,
    removedPhotoIds: [...removing]
  }
}
