import { PAGE_SIZE_KEYS, type PageSizeKey } from '../constants'
import type { PageItem, ProjectDocument } from '../project/schema'
import type { Template } from '../template/schema'
import { autoLayoutDocument, computeLayout, type LayoutReport } from './computeLayout'

/**
 * 页面设置（需求 FR-LAYOUT-04）：模板、页面尺寸、是否显示页码。
 *
 * 三条口径：
 * - **模板与尺寸只改 `layout`**（单一真值），支持尺寸由所选模板的 `patterns[].pageSize` 派生，
 *   不另存清单（§4.1）。
 * - **换模板或换尺寸要重排未锁定页**：解锁的页跟着新模板重流；锁定页只有在"新模板、新尺寸里
 *   仍有同 id、同槽位数的正文版式"时保持原样，否则解除锁定并回到序列重排 —— 留着它只会渲染出
 *   一张版式缺失的页，违反"无破图、可说清"的底线（I-08）。
 * - **只改页码不重排**：页面结构与照片分配都不变，`pages` 原样带过，撤销栈里也只有一步。
 */

export interface PageSettingsPatch {
  templateId?: string
  pageSize?: PageSizeKey
  showPageNumbers?: boolean
}

export type PageSettingsOutcome =
  | {
      kind: 'applied'
      document: ProjectDocument
      report: LayoutReport
      /** 新模板/尺寸下没有对应版式、被解除锁定的页数 */
      releasedPages: number
      /** 所选模板不支持原尺寸时实际采用的尺寸；没换就是 null */
      switchedPageSize: PageSizeKey | null
    }
  | { kind: 'unchanged' }
  | { kind: 'refused'; reason: string }

const hasContentPattern = (template: Template, pageSize: PageSizeKey): boolean =>
  template.patterns.some((pattern) => pattern.pageSize === pageSize && pattern.role !== 'cover')

/** 模板声明的可用尺寸（按常量里的固定顺序，结果可复现） */
export function supportedPageSizes(template: Template): PageSizeKey[] {
  return PAGE_SIZE_KEYS.filter((size) => hasContentPattern(template, size))
}

/** 锁定页在新版式里是否还成立：同 id、同尺寸、非封面、槽位数与文字块 key 都覆盖得全 */
function keepsLock(pattern: Template['patterns'][number] | undefined, pageSize: PageSizeKey, page: PageItem): boolean {
  return (
    pattern !== undefined &&
    pattern.pageSize === pageSize &&
    pattern.role !== 'cover' &&
    pattern.slots.length === page.slots.length &&
    pattern.texts.every((text) => page.texts.some((item) => item.key === text.key))
  )
}

export function applyPageSettings(
  document: ProjectDocument,
  patch: PageSettingsPatch,
  template: Template,
  newPageId: () => string
): PageSettingsOutcome {
  const templateId = patch.templateId ?? document.layout.templateId
  if (template.id !== templateId) {
    return { kind: 'refused', reason: `传入的模板是「${template.name}」，与要切换的 ${templateId} 不一致` }
  }
  const sizes = supportedPageSizes(template)
  if (sizes.length === 0) {
    return { kind: 'refused', reason: `模板「${template.name}」没有任何可用于自动排版的版式` }
  }

  const requestedSize = patch.pageSize ?? document.layout.pageSize
  const pageSize = sizes.includes(requestedSize) ? requestedSize : sizes[0]!
  const showPageNumbers = patch.showPageNumbers ?? document.layout.showPageNumbers

  const changed =
    templateId !== document.layout.templateId ||
    pageSize !== document.layout.pageSize ||
    showPageNumbers !== document.layout.showPageNumbers
  if (!changed) return { kind: 'unchanged' }

  const withLayout: ProjectDocument = { ...document, layout: { templateId, pageSize, showPageNumbers } }
  const needsReflow = templateId !== document.layout.templateId || pageSize !== document.layout.pageSize
  const switchedPageSize = pageSize !== requestedSize ? pageSize : null

  if (!needsReflow) {
    return {
      kind: 'applied',
      document: withLayout,
      report: computeLayout(withLayout, template).report,
      releasedPages: 0,
      switchedPageSize
    }
  }

  let releasedPages = 0
  const pages = withLayout.pages.map((page) => {
    if (!page.locked) return page
    const pattern = template.patterns.find((candidate) => candidate.id === page.patternId)
    if (keepsLock(pattern, pageSize, page)) return page
    releasedPages += 1
    return { ...page, locked: false }
  })
  const prepared: ProjectDocument = { ...withLayout, pages }
  const relaid = autoLayoutDocument(prepared, template, newPageId)
  return {
    kind: 'applied',
    document: relaid?.document ?? prepared,
    report: relaid?.report ?? computeLayout(relaid?.document ?? prepared, template).report,
    releasedPages,
    switchedPageSize
  }
}
