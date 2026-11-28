import { EXPORT_PIPELINE, PREVIEW_DERIVED, type ExportQuality } from '../constants'
import type { PageItem, PhotoItem, ProjectDocument } from '../project/schema'
import type { Template } from '../template/schema'
import { choosePrintTier, PRINT_MAX_LONG_EDGE, printNeedPxByPhoto } from './printTiers'

/**
 * 导出摘要（需求文档 FR-EXPORT-01/03）：页数、照片数、体积区间与警告清单全部从文档派生，
 * 不在导出对话框里另立一份状态。纯函数，界面与冒烟共用。
 */

export interface ExportWarning {
  kind: 'clip' | 'missing' | 'size'
  message: string
  /** 1 起的导出页号，警告可定位到页（FR-EXPORT-03） */
  pages?: number[]
}

export interface ExportSummary {
  pages: number
  photos: number
  bytesLow: number
  bytesHigh: number
  warnings: ExportWarning[]
}

/** 按文档的 `export.includeCover` 过滤封面页；版式缺失的页保留，由页角徽标提示 */
export function exportPages(document: ProjectDocument, template: Template): PageItem[] {
  if (document.export.includeCover) return document.pages
  return document.pages.filter((page) => {
    const pattern = template.patterns.find((candidate) => candidate.id === page.patternId)
    return pattern?.role !== 'cover'
  })
}

function longEdgeFor(photo: PhotoItem, quality: ExportQuality, needPx: number | undefined): number {
  const sourceLong = Math.max(photo.displayWidth, photo.displayHeight)
  if (quality === 'screen') return Math.min(sourceLong, PREVIEW_DERIVED.longEdgePx)
  if (quality === 'original') return Math.min(sourceLong, PRINT_MAX_LONG_EDGE)
  const tier = choosePrintTier(needPx ?? 0)
  return tier === 'original' ? Math.min(sourceLong, PRINT_MAX_LONG_EDGE) : Math.min(sourceLong, tier)
}

/** 体积区间：按目标长边的像素数与 JPEG 经验字节数估算，给的是区间而不是承诺 */
export function estimateExportBytes(
  document: ProjectDocument,
  template: Template,
  pages: readonly PageItem[],
  quality: ExportQuality
): { low: number; high: number } {
  const needs = printNeedPxByPhoto(document, template)
  const photos = new Map(document.photos.map((photo) => [photo.id, photo]))
  const seen = new Set<string>()
  let imageBytes = 0

  for (const page of pages) {
    for (const slot of page.slots) {
      if (slot.photoId === null || seen.has(slot.photoId)) continue
      const photo = photos.get(slot.photoId)
      if (photo === undefined) continue
      seen.add(slot.photoId)
      const longEdge = longEdgeFor(photo, quality, needs.get(photo.id))
      const sourceLong = Math.max(photo.displayWidth, photo.displayHeight)
      const scale = Math.min(1, longEdge / sourceLong)
      // 长边缩放到目标档位后的像素数；小于档位的源图不放大（与 sharp withoutEnlargement 同解）
      const pixels = photo.displayWidth * photo.displayHeight * scale * scale
      imageBytes += pixels * EXPORT_PIPELINE.bytesPerPixel[quality]
    }
  }

  const total = imageBytes + pages.length * EXPORT_PIPELINE.pageOverheadBytes
  return {
    low: Math.round(total * EXPORT_PIPELINE.sizeRange.low),
    high: Math.round(total * EXPORT_PIPELINE.sizeRange.high)
  }
}

export function summarizeExport(
  document: ProjectDocument,
  template: Template,
  missingPhotoIds: readonly string[] = []
): ExportSummary {
  const pages = exportPages(document, template)
  const photos = new Set<string>()
  const missing = new Set(missingPhotoIds)
  const clipped: number[] = []
  const missingPages: number[] = []

  for (const [index, page] of pages.entries()) {
    if (page.texts.some((text) => text.overflowApplied === 'clip')) clipped.push(index + 1)
    let pageMissing = false
    for (const slot of page.slots) {
      if (slot.photoId === null) continue
      photos.add(slot.photoId)
      if (missing.has(slot.photoId)) pageMissing = true
    }
    if (pageMissing) missingPages.push(index + 1)
  }

  const { low, high } = estimateExportBytes(document, template, pages, document.export.quality)
  const warnings: ExportWarning[] = []

  if (clipped.length > 0) {
    warnings.push({
      kind: 'clip',
      message: `第 ${clipped.join('、')} 页的文字已截断，导出后请逐页检查`,
      pages: clipped
    })
  }
  if (missingPages.length > 0) {
    warnings.push({
      kind: 'missing',
      message: `有 ${missingPages.length} 页引用了缺失的原图，导出后这些位置是空框`,
      pages: missingPages
    })
  }
  const highMb = high / (1024 * 1024)
  if (highMb > EXPORT_PIPELINE.hugeMb) {
    warnings.push({
      kind: 'size',
      message: `预计超过 ${EXPORT_PIPELINE.hugeMb}MB，建议改用屏幕档或分卷导出`
    })
  } else if (highMb > EXPORT_PIPELINE.oversizeMb) {
    warnings.push({
      kind: 'size',
      message: `预计超过 ${EXPORT_PIPELINE.oversizeMb}MB，可改用屏幕档减小体积`
    })
  }

  return { pages: pages.length, photos: photos.size, bytesLow: low, bytesHigh: high, warnings }
}
