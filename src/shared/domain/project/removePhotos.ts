import type { ProjectDocument } from './schema'

/**
 * 文档级移除照片（需求 FR-PHOTO-03、总体设计稿 §3 I-03）。
 *
 * 这里**只改文档**：把照片从序列里去掉，并删掉所有页面上引用它的照片元素与描述元素。
 * 页面其余内容、位置与页序保持不动（v2 起版面是用户手工摆的，不再自动重排）。
 * 项目内的原图拷贝、派生图与回收站由主进程在关闭项目时处理。
 */
export function removePhotosFromDocument(
  document: ProjectDocument,
  photoIds: readonly string[]
): ProjectDocument | null {
  const existing = new Set(document.photos.map((photo) => photo.id))
  const removing = new Set(photoIds.filter((id) => existing.has(id)))
  if (removing.size === 0) return null

  return {
    ...document,
    photos: document.photos.filter((photo) => !removing.has(photo.id)),
    pages: document.pages.map((page) => {
      const elements = page.elements.filter((element) => !removing.has(element.photoId))
      return elements.length === page.elements.length ? page : { ...page, elements }
    })
  }
}
