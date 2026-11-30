import { z } from 'zod'
import { ASPECT_EPSILON } from '../constants'
import { clampFontSizePt, clampPhotoRect, clampTextRect, displayArea } from '../page/geometry'
import { projectDocumentSchema, type PageElement, type ProjectDocument } from './schema'

/**
 * 数据不变式（总体设计稿 §3 表格）。
 * 形状由 `schema.ts` 负责，这里只处理“形状合法但语义不一致”的情况：
 * 能自动修复的记入 `fixes`，由界面在用户确认后才写盘（禁止静默改用户文件）。
 *
 * v2 起不再有模板可查：元素引用、显示区边界与照片宽高比是全部版面不变式。
 */

/** 一条判定结果：路径 + 规则编号 + 人话说明（跨进程也用它，见 `ipc/contract.ts`）；路径与编号只进日志，不进界面 */
export const issueSchema = z.object({ path: z.string(), code: z.string().optional(), message: z.string() })
export type Issue = z.infer<typeof issueSchema>

export interface ProjectReport {
  status: 'valid' | 'fixed' | 'invalid'
  document: ProjectDocument | null
  /** 已自动修复的项，需要用户确认后才写盘 */
  fixes: Issue[]
  /** 不改动数据的告知项 */
  warnings: Issue[]
  /** 拒绝打开的原因 */
  errors: Issue[]
}

function findDuplicates(ids: readonly string[]): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) duplicates.add(id)
    else seen.add(id)
  }
  return [...duplicates]
}

/** 未知字段：读取时忽略并记录，写盘时由契约解析剔除（总体设计稿 §3） */
export function collectUnknownFields(raw: unknown): Issue[] {
  const issues: Issue[] = []
  walkSchema(raw, projectDocumentSchema, [], issues)
  return issues
}

/**
 * 沿契约走一遍原始 JSON，把契约里不存在的键记为告警。
 * schema 是唯一的字段清单来源，因此这里不做第二份白名单（SSOT）。
 */
function walkSchema(value: unknown, schema: unknown, path: string[], out: Issue[]): void {
  if (!(schema instanceof z.ZodType)) return
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodDefault) {
    walkSchema(value, schema.unwrap(), path, out)
    return
  }
  if (Array.isArray(value) && schema instanceof z.ZodArray) {
    value.forEach((item, index) => walkSchema(item, schema.element, [...path, `${index}`], out))
    return
  }
  if (value !== null && typeof value === 'object' && schema instanceof z.ZodObject) {
    const record = value as Record<string, unknown>
    for (const key of Object.keys(record)) {
      const inner: unknown = schema.shape[key]
      if (inner === undefined) {
        out.push({ path: [...path, key].join('.'), message: '项目文件里有无法识别的字段，已忽略' })
      } else {
        walkSchema(record[key], inner, [...path, key], out)
      }
    }
  }
}

/**
 * 逐条断言不变式。
 * I-06（原图文件是否存在）需要文件系统，由 `projectStore` 在打开时执行。
 */
export function validateProject(raw: unknown): ProjectReport {
  const parsed = projectDocumentSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      status: 'invalid',
      document: null,
      fixes: [],
      warnings: [],
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message
      }))
    }
  }

  const document = parsed.data
  const fixes: Issue[] = []
  const warnings: Issue[] = collectUnknownFields(raw)
  const errors: Issue[] = []
  const duplicatePhotoIds = findDuplicates(document.photos.map((photo) => photo.id))
  const duplicatePageIds = findDuplicates(document.pages.map((page) => page.id))
  if (duplicatePhotoIds.length > 0) {
    errors.push({ path: 'photos', code: 'I-02', message: '项目里有照片使用了重复的标识，无法打开' })
  }
  if (duplicatePageIds.length > 0) {
    errors.push({ path: 'pages', code: 'I-02', message: '项目里有页面使用了重复的标识，无法打开' })
  }
  if (errors.length > 0) {
    return { status: 'invalid', document: null, fixes, warnings, errors }
  }

  const knownPhotoIds = new Set(document.photos.map((photo) => photo.id))
  const aspectById = new Map(document.photos.map((photo) => [photo.id, photo.aspect]))

  // I-07：aspect 与显示宽高一致
  for (const photo of document.photos) {
    const expected = photo.displayWidth / photo.displayHeight
    if (Math.abs(expected - photo.aspect) > ASPECT_EPSILON) {
      photo.aspect = expected
      fixes.push({ path: `photos.${photo.id}`, code: 'I-07', message: '照片的宽高比与显示尺寸不一致，已按原图比例修正' })
    }
  }

  const area = displayArea(document.layout)

  for (const [pageIndex, page] of document.pages.entries()) {
    const at = `pages[${pageIndex}]`
    const keptIds = new Set<string>()
    page.elements = page.elements.filter((element) => {
      if (!knownPhotoIds.has(element.photoId)) {
        fixes.push({ path: `${at}.elements`, code: 'I-03', message: '版面引用的照片不存在，相关元素已移除' })
        return false
      }
      if (keptIds.has(element.id)) {
        fixes.push({ path: `${at}.elements`, code: 'I-02', message: '同一页出现重复元素，已保留第一个' })
        return false
      }
      keptIds.add(element.id)
      return true
    })

    for (const [elementIndex, element] of page.elements.entries()) {
      fixElement(element, `${at}.elements[${elementIndex}]`, area, aspectById, fixes)
    }
  }

  return {
    status: fixes.length > 0 ? 'fixed' : 'valid',
    document,
    fixes,
    warnings,
    errors
  }
}

function fixElement(
  element: PageElement,
  path: string,
  area: ReturnType<typeof displayArea>,
  aspectById: ReadonlyMap<string, number>,
  fixes: Issue[]
): void {
  if (element.kind === 'photo') {
    const aspect = aspectById.get(element.photoId) ?? 1
    const clamped = clampPhotoRect(element.rect, aspect, area)
    if (clamped.changed) {
      element.rect = clamped.rect
      fixes.push({ path: `${path}.rect`, code: 'I-09', message: '照片超出页面范围，已调整到页内' })
    }
    return
  }

  const clamped = clampTextRect(element.rect, area)
  if (clamped.changed) {
    element.rect = clamped.rect
    fixes.push({ path: `${path}.rect`, code: 'I-09', message: '描述文字超出页面范围，已调整到页内' })
  }
  const size = clampFontSizePt(element.fontSizePt)
  if (size !== element.fontSizePt) {
    element.fontSizePt = size
    fixes.push({
      path: `${path}.fontSizePt`,
      code: 'I-09',
      message: '描述字号超出允许范围，已调整'
    })
  }
}
