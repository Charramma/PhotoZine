import type { ExportSettings, ProjectDocument } from './schema'

/**
 * 导出设置的唯一写实现：只动 `export.quality`。
 * 页码与版面属于 `layout`，统一经 `freeLayout.applyLayoutSettings` 修改。
 * 没有变化返回 null（D-20 据此不标脏、不写盘）。
 */
export function setExportSettings(document: ProjectDocument, patch: Partial<ExportSettings>): ProjectDocument | null {
  const quality = patch.quality ?? document.export.quality
  if (quality === document.export.quality) return null
  return { ...document, export: { quality } }
}
