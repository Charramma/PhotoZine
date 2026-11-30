import { z } from 'zod'
import { normalizeNameSegment } from '@shared/fs/relativePath'
import {
  DESCRIPTION_MAX_CHARS,
  EXPORT_QUALITY,
  LAYOUT_FONT_FAMILIES,
  PAGE_ELEMENTS,
  PAGE_MARGINS,
  PAGE_ORIENTATIONS,
  PROJECT_NAME_MAX_LENGTH
} from '../constants'

/**
 * `project.json` 的唯一真值：校验器与类型同源（AGENTS.md §5.1）。
 * 本文件只定义**形状**；跨字段的语义约束（引用、边界、宽高比）在 `invariants.ts`，
 * 单位、坐标与空值约定的决策见总体设计稿 §3。
 *
 * v2 起版面完全自由：页面不再绑定模板与槽位，只存按显示区 mm 定位的元素。
 */

export const PROJECT_SCHEMA_VERSION = 2

/** 实体标识：一律 UUID，落盘与跨进程传输同受约束 */
const idSchema = z.uuid('标识符格式不正确')

/** 项目内存储的文件名：`photos/` 下的单个名字 */
const storedFileNameSchema = z
  .string()
  .refine((value) => normalizeNameSegment(value) !== null, '文件名不合法：必须是单个名字，不得含路径分隔符、Windows 非法字符或以点号/空格结尾')

/** 落盘时间戳：ISO 8601 UTC，与 `Date.toISOString()` 同形 */
const timestampSchema = z.iso.datetime()

/** sha256 十六进制串：照片内容哈希与导入去重共用这一条规则 */
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, '哈希必须是 64 位十六进制 sha256')

/** 项目名就是项目文件夹名，与“单个名字”是同一条规则 */
export const projectNameSchema = z
  .string()
  .trim()
  .min(1, '项目名不能为空')
  .max(PROJECT_NAME_MAX_LENGTH, `项目名不得超过 ${PROJECT_NAME_MAX_LENGTH} 个字符`)
  .refine((value) => normalizeNameSegment(value) !== null, '项目名必须是单个名字，不得含路径分隔符、Windows 非法字符或以点号/空格结尾')

/* ---------------------------------- 富文本 ---------------------------------- */

/** 能力集严格等于 PDF 能力集（D-07）：段落、粗体、斜体、对齐、段内软换行 */
export const textRunSchema = z.object({
  text: z.string().min(1, '文本片段不能为空'),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  /** 该片段前有一个软换行 */
  breakBefore: z.boolean().optional()
})
export type TextRun = z.infer<typeof textRunSchema>

export const textBlockSchema = z.object({
  /** 缺省即左对齐，不落盘以控制文件体积 */
  align: z.enum(['left', 'center', 'right']).optional(),
  runs: z.array(textRunSchema).min(1, '段落至少包含一个文本片段')
})
export type TextBlock = z.infer<typeof textBlockSchema>

export const richTextSchema = z.object({
  blocks: z.array(textBlockSchema)
})
export type RichText = z.infer<typeof richTextSchema>

/** 正文字符数：描述上限的口径（FR-DESC-01） */
export function countCharacters(text: RichText): number {
  let total = 0
  for (const block of text.blocks) {
    for (const run of block.runs) total += run.text.length
  }
  return total
}

export const boundedRichTextSchema = richTextSchema.superRefine((value, context) => {
  const chars = countCharacters(value)
  if (chars > DESCRIPTION_MAX_CHARS) {
    context.addIssue({
      code: 'custom',
      path: ['blocks'],
      message: `描述共 ${chars} 字，超过 ${DESCRIPTION_MAX_CHARS} 字上限`
    })
  }
})

/* ---------------------------------- 照片项 ---------------------------------- */

/** 派生值不落盘：格式由 `fileName` 扩展名得出，是否缺失由打开时的文件系统检查得出（D-09） */
export const photoSchema = z.object({
  id: idSchema,
  /** `photos/` 内的实际存储名，由导入流程保证唯一（D-14） */
  fileName: storedFileNameSchema,
  /** 仅用于展示，任何逻辑不得依赖（总体设计稿 §3） */
  sourcePath: z.string().nullable(),
  bytes: z.int().min(0),
  hash: sha256Schema,
  takenAt: timestampSchema.nullable(),
  camera: z.string().nullable(),
  /** 显示尺寸：EXIF 方向摆正后的宽高，排版几何只用它（AGENTS.md §6.3） */
  displayWidth: z.int().min(1),
  displayHeight: z.int().min(1),
  /** 编码尺寸与 EXIF 方向：只在重建派生图时使用（AGENTS.md §6.3） */
  encodedWidth: z.int().min(1),
  encodedHeight: z.int().min(1),
  orientation: z.int().min(1).max(8),
  /** 派生自显示尺寸，允许被不变式 I-07 重算，故形状层不加范围约束 */
  aspect: z.number().finite(),
  starred: z.boolean().optional(),
  /** 章节预留位（总体设计稿 §12），M1 无写入口 */
  sectionId: z.string().nullable().optional(),
  description: boundedRichTextSchema
})
export type PhotoItem = z.infer<typeof photoSchema>

/* ---------------------------------- 页面元素 ---------------------------------- */

/** 版面矩形（mm，显示区左上角原点） */
export const rectMmSchema = z.object({
  x: z.number().finite().min(0),
  y: z.number().finite().min(0),
  w: z.number().finite().positive(),
  h: z.number().finite().positive()
})
export type RectMm = z.infer<typeof rectMmSchema>

export const textRectMmSchema = z.object({
  x: z.number().finite().min(0),
  y: z.number().finite().min(0),
  w: z.number().finite().positive()
})
export type TextRectMm = z.infer<typeof textRectMmSchema>

/** 照片元素：宽高比必须等于照片显示比例，由不变式纠正 */
export const photoElementSchema = z.object({
  id: idSchema,
  kind: z.literal('photo'),
  photoId: idSchema,
  rect: rectMmSchema
})
export type PhotoElement = z.infer<typeof photoElementSchema>

/** 描述元素：内容取自 `photo.description`，这里只存位置与字体 */
export const descriptionElementSchema = z.object({
  id: idSchema,
  kind: z.literal('description'),
  photoId: idSchema,
  rect: textRectMmSchema,
  fontFamily: z.enum(LAYOUT_FONT_FAMILIES),
  fontSizePt: z.number().finite().min(PAGE_ELEMENTS.minFontSizePt).max(PAGE_ELEMENTS.maxFontSizePt)
})
export type DescriptionElement = z.infer<typeof descriptionElementSchema>

export const pageElementSchema = z.discriminatedUnion('kind', [photoElementSchema, descriptionElementSchema])
export type PageElement = z.infer<typeof pageElementSchema>

export const pageSchema = z.object({
  id: idSchema,
  elements: z.array(pageElementSchema)
})
export type PageItem = z.infer<typeof pageSchema>

/* ---------------------------------- 文档 ---------------------------------- */

export const pageMarginsSchema = z.object({
  top: z.number().finite().min(PAGE_MARGINS.minMm).max(PAGE_MARGINS.maxMm),
  right: z.number().finite().min(PAGE_MARGINS.minMm).max(PAGE_MARGINS.maxMm),
  bottom: z.number().finite().min(PAGE_MARGINS.minMm).max(PAGE_MARGINS.maxMm),
  left: z.number().finite().min(PAGE_MARGINS.minMm).max(PAGE_MARGINS.maxMm)
})
export type PageMargins = z.infer<typeof pageMarginsSchema>

export const projectMetaSchema = z.object({
  id: idSchema,
  name: projectNameSchema,
  subtitle: z.string().trim(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema
})
export type ProjectMeta = z.infer<typeof projectMetaSchema>

/** 页面设置的唯一真值：A4 + 朝向 + 四边距，导出与预览都从这里派生 */
export const layoutSchema = z.object({
  orientation: z.enum(PAGE_ORIENTATIONS),
  marginsMm: pageMarginsSchema,
  showPageNumbers: z.boolean()
})
export type ProjectLayout = z.infer<typeof layoutSchema>

/**
 * GPS 与源路径不进契约：导入只保留排版需要的 EXIF 字段，派生图不带 EXIF，
 * 因此不存在“开关关闭后泄漏”的通路（总体设计稿 §6，AGENTS.md §5.10）。
 */
export const exportSettingsSchema = z.object({
  quality: z.enum(EXPORT_QUALITY)
})
export type ExportSettings = z.infer<typeof exportSettingsSchema>

/** 文档形状；`schemaVersion` 由迁移器判定，故与最终校验器分开 */
const projectDocumentShape = {
  schemaVersion: z.int().min(1),
  meta: projectMetaSchema,
  layout: layoutSchema,
  export: exportSettingsSchema,
  photos: z.array(photoSchema),
  pages: z.array(pageSchema)
}

export const projectDocumentSchema = z.object({
  ...projectDocumentShape,
  schemaVersion: z.literal(PROJECT_SCHEMA_VERSION)
})
export type ProjectDocument = z.infer<typeof projectDocumentSchema>

/** 高于本应用版本的文件：只读展示用宽松形状，禁止写回（FR-PROJ-02） */
export const forwardCompatibleDocumentSchema = z.object(projectDocumentShape)
export type FutureProjectDocument = z.infer<typeof forwardCompatibleDocumentSchema>
