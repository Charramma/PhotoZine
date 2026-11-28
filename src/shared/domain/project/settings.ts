import type { ExportSettings, ProjectDocument } from './schema'

/**
 * 文档级设置的唯一写实现：导出画质/含封面（`export`）与页码开关（`layout.showPageNumbers`）。
 * 只动目标键，没有变化返回 null（D-20 据此不标脏、不写盘）。
 */

export function setExportSettings(document: ProjectDocument, patch: Partial<ExportSettings>): ProjectDocument | null {
  const quality = patch.quality ?? document.export.quality
  const includeCover = patch.includeCover ?? document.export.includeCover
  if (quality === document.export.quality && includeCover === document.export.includeCover) return null
  return { ...document, export: { quality, includeCover } }
}

export function setShowPageNumbers(document: ProjectDocument, show: boolean): ProjectDocument | null {
  if (document.layout.showPageNumbers === show) return null
  return { ...document, layout: { ...document.layout, showPageNumbers: show } }
}
