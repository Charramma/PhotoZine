import { EXPORT_PIPELINE, PREVIEW_DERIVED, type ExportQuality } from '../constants'
import type { PhotoItem, ProjectDocument } from '../project/schema'
import { choosePrintTier, PRINT_MAX_LONG_EDGE, printNeedPxByPhoto } from './printTiers'

/**
 * 导出摘要（需求文档 FR-EXPORT-01/03）：页数、照片数、体积区间与警告清单全部从文档派生，
 * 不在导出对话框里另立一份状态。纯函数，界面与冒烟共用。
 *
 * v2 起没有封面与模板：导出就是文档里的全部页面，按数组顺序。
 */

export interface ExportWarning {
  kind: 'missing' | 'size'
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
  quality: ExportQuality
): { low: number; high: number } {
  const needs = printNeedPxByPhoto(document)
  const photos = new Map(document.photos.map((photo) => [photo.id, photo]))
  const seen = new Set<string>()
  let imageBytes = 0

  for (const page of document.pages) {
    for (const element of page.elements) {
      if (element.kind !== 'photo' || seen.has(element.photoId)) continue
      const photo = photos.get(element.photoId)
      if (photo === undefined) continue
      seen.add(element.photoId)
      const longEdge = longEdgeFor(photo, quality, needs.get(photo.id))
      const sourceLong = Math.max(photo.displayWidth, photo.displayHeight)
      const scale = Math.min(1, longEdge / sourceLong)
      // 长边缩放到目标档位后的像素数；小于档位的源图不放大（与 sharp withoutEnlargement 同解）
      const pixels = photo.displayWidth * photo.displayHeight * scale * scale
      imageBytes += pixels * EXPORT_PIPELINE.bytesPerPixel[quality]
    }
  }

  const total = imageBytes + document.pages.length * EXPORT_PIPELINE.pageOverheadBytes
  return {
    low: Math.round(total * EXPORT_PIPELINE.sizeRange.low),
    high: Math.round(total * EXPORT_PIPELINE.sizeRange.high)
  }
}

export function summarizeExport(
  document: ProjectDocument,
  missingPhotoIds: readonly string[] = []
): ExportSummary {
  const photos = new Set<string>()
  const missing = new Set(missingPhotoIds)
  const missingPages: number[] = []

  for (const [index, page] of document.pages.entries()) {
    let pageMissing = false
    for (const element of page.elements) {
      if (element.kind !== 'photo') continue
      photos.add(element.photoId)
      if (missing.has(element.photoId)) pageMissing = true
    }
    if (pageMissing) missingPages.push(index + 1)
  }

  const { low, high } = estimateExportBytes(document, document.export.quality)
  const warnings: ExportWarning[] = []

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

  return { pages: document.pages.length, photos: photos.size, bytesLow: low, bytesHigh: high, warnings }
}
