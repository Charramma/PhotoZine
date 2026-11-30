import { DEFAULT_PROJECT } from '../constants'
import { PROJECT_SCHEMA_VERSION, type ProjectDocument } from './schema'

/**
 * 空项目文档（FR-PROJ-01）：新建项目写下的第一份内容。
 * 形状仍由 `schema.ts` 定义，这里只提供默认值；`scripts/emptyProject.mjs` 是它的脚本副本，
 * 漂移会被打开项目时的契约校验拦下。
 */
export function createEmptyDocument(name: string, id: string, at = new Date()): ProjectDocument {
  const now = at.toISOString()
  const margin = DEFAULT_PROJECT.marginsMm
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    meta: {
      id,
      name,
      subtitle: '',
      createdAt: now,
      updatedAt: now
    },
    layout: {
      orientation: DEFAULT_PROJECT.orientation,
      marginsMm: { top: margin, right: margin, bottom: margin, left: margin },
      showPageNumbers: true
    },
    export: { quality: 'dpi300' },
    photos: [],
    pages: []
  }
}
