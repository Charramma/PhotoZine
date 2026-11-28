import { z } from 'zod'
import { APP_ASSET_DIRS, LAYOUT_FONT_FAMILIES, ORIENTATION_BOUNDS, PAGE_SIZE_KEYS, TEXT_OVERFLOW } from '../constants'
import { projectMetaFieldSchema } from '../project/schema'

/**
 * 模板契约（总体设计稿 §4.1、D-08）：zod 定义即类型来源，实例落盘为
 * `resources/templates/<id>.json`，随应用只读发布。
 *
 * 文档侧只存 `layout.templateId` 与 `pages[].patternId`，几何、字号、分档阈值与打分权重
 * 全部来自模板 —— 新增模板与版式不改渲染代码。
 *
 * 本文件只定义**形状**与局部约束；跨字段与跨对象的语义校验在 `validate.ts`
 * （与 `project/schema.ts` ⇄ `project/invariants.ts` 的分工一致）。
 *
 * 模板**不带 `schemaVersion`**：它不是用户数据，与代码同批发版，契约变更时两者一起改，
 * 不存在需要迁移的历史文件（AGENTS.md §5.7 管的是 `project.json`）。
 */

/** 模板 / 版式 / 样式 / 字体 / 文字块的标识：kebab-case，同时用作文件名与稳定键 */
const keySchema = z.string().regex(/^[a-z][a-z0-9-]*$/, '标识必须是小写字母开头的 kebab-case，只含小写字母、数字与连字符')

/** 版面矩形（mm，页面左上角原点）。几何一律 mm，禁止任何视口单位（AGENTS.md §3.8） */
export const rectMmSchema = z.object({
  x: z.number().finite().min(0),
  y: z.number().finite().min(0),
  w: z.number().finite().positive(),
  h: z.number().finite().positive()
})
export type RectMm = z.infer<typeof rectMmSchema>

/* ---------------------------------- 字体与样式 ---------------------------------- */

/** 一个**静态字重**的字体资产：`@font-face` 的全部输入（§4.5 禁可变字体与字重范围语法） */
export const fontSpecSchema = z.object({
  /** 只允许内置可嵌入白名单内的家族名（AGENTS.md §3.9） */
  family: z.enum(LAYOUT_FONT_FAMILIES),
  /** 相对应用资源根的 woff2 路径：必须落在 `resources/fonts/` 内且不得越出该目录 */
  file: z
    .string()
    .min(1)
    .refine(
      (value) => value.startsWith(`${APP_ASSET_DIRS.fonts}/`) && value.endsWith('.woff2') && !value.includes('..'),
      `字体必须声明为 ${APP_ASSET_DIRS.fonts}/ 下的单个 woff2 文件（AGENTS.md §8.4）`
    ),
  weight: z.number().int().min(1).max(1000),
  style: z.enum(['normal', 'italic']).default('normal')
})
export type FontSpec = z.infer<typeof fontSpecSchema>

/** 命名样式：文字块引用它，字号/行高/字距/对齐不在版式里各写一份。
 *  字重与斜体由 `fontKey` 指向的字体资产决定（一个资产就是一个静态字重），此处不重复声明 */
export const styleSpecSchema = z.object({
  fontKey: keySchema,
  sizeMm: z.number().finite().positive(),
  lineHeight: z.number().finite().positive(),
  align: z.enum(['left', 'center', 'right']).default('left'),
  letterSpacingMm: z.number().finite().min(0).default(0)
})
export type StyleSpec = z.infer<typeof styleSpecSchema>

/* ---------------------------------- 图片槽位 ---------------------------------- */

/** 朝向判定口径与 §4.2 一致（按显示宽高比） */
export const ORIENTATIONS = ['portrait', 'square', 'landscape'] as const
export type Orientation = (typeof ORIENTATIONS)[number]

/**
 * 按显示宽高比判朝向（§4.2.1）。放在这里是因为 `ORIENTATIONS` 的词汇表由模板契约定义，
 * 判定与词汇只留一处实现 —— 排版与 `accept` 校验不可能对不上（AGENTS.md §5.2）。
 */
export function photoOrientation(aspect: number): Orientation {
  if (!Number.isFinite(aspect) || aspect <= 0) return 'square'
  if (aspect < ORIENTATION_BOUNDS.portrait) return 'portrait'
  if (aspect > ORIENTATION_BOUNDS.landscape) return 'landscape'
  return 'square'
}

export const slotAcceptSchema = z.object({
  orientations: z.array(z.enum(ORIENTATIONS)).min(1),
  /** 期望的宽高比区间（含端点）；缺省表示不限 */
  aspectRange: z
    .object({ min: z.number().finite().positive(), max: z.number().finite().positive() })
    .optional()
})
export type SlotAccept = z.infer<typeof slotAcceptSchema>

export const slotSpecSchema = z.object({
  rect: rectMmSchema,
  accept: slotAcceptSchema,
  fit: z.enum(['cover', 'contain']).default('cover'),
  /** 未填照片是否允许（排版会尽量避免，见 §4.2 空槽罚项） */
  allowEmpty: z.boolean().default(false)
})
export type SlotSpec = z.infer<typeof slotSpecSchema>

/** 文字块绑定的内容来源：版式声明"这块地方放谁的描述"，文档侧按 `key` 对应（§4.1） */
export const textBindingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('photo-description'), slotIndex: z.number().int().min(0) }),
  z.object({ kind: z.literal('meta'), metaField: projectMetaFieldSchema })
])
export type TextBinding = z.infer<typeof textBindingSchema>

export const textSpecSchema = z.object({
  key: keySchema,
  rect: rectMmSchema,
  styleRef: keySchema,
  /** 约可容纳的字数，按 §4.4 公式自检；T7 的文字分档与溢出判定读它 */
  capacity: z.number().int().min(0),
  binding: textBindingSchema
})
export type TextSpec = z.infer<typeof textSpecSchema>

/* ---------------------------------- 版式 ---------------------------------- */

export const PATTERN_ROLES = ['cover', 'section', 'content'] as const

/** 降级链：`steps` 的书写顺序就是执行顺序（§4.3） */
export const overflowSpecSchema = z.object({
  steps: z.array(z.enum(['shrink', 'promote', 'clip'])).min(1),
  minSizeMm: z.number().finite().positive().default(TEXT_OVERFLOW.minSizeMm)
})
export type OverflowSpec = z.infer<typeof overflowSpecSchema>

export const patternSchema = z.object({
  id: keySchema,
  /** 供模板选择界面显示的版式名（FR-LAYOUT-01） */
  name: z.string().min(1),
  role: z.enum(PATTERN_ROLES).default('content'),
  /** 版式几何按页面尺寸分别声明，校验时用对应的页宽高（§4.1） */
  pageSize: z.enum(PAGE_SIZE_KEYS),
  /** 与 `slots.length` 相等：文档侧据此判定槽位数是否需要对齐（I-08） */
  slotCount: z.number().int().min(0),
  slots: z.array(slotSpecSchema),
  texts: z.array(textSpecSchema).default([]),
  /** 同页允许重复同一照片的版式（默认禁止，I-04） */
  allowRepeat: z.boolean().default(false),
  overflow: overflowSpecSchema
})
export type Pattern = z.infer<typeof patternSchema>

/** 页码（FR-LAYOUT-04 的"是否显示页码"落地时由 `layout.showPageNumbers` 决定是否排） */
export const folioSpecSchema = z.object({
  pageSize: z.enum(PAGE_SIZE_KEYS),
  rect: rectMmSchema,
  styleRef: keySchema
})
export type FolioSpec = z.infer<typeof folioSpecSchema>

/* ---------------------------------- 排版规则 ---------------------------------- */

/** 文字分档阈值（§4.2）：按"字"计的升序门限，低于 `S` 记 `none`，其余取达到的最高档 */
export const tiersSchema = z.object({
  S: z.number().int().min(1),
  M: z.number().int().min(1),
  L: z.number().int().min(1),
  XL: z.number().int().min(1)
})
export type TextTiers = z.infer<typeof tiersSchema>

/** 文字分档（§4.2.1）：按"字"计的档位标签，`none` 表示短到可以不占文字块 */
export const TEXT_TIERS = ['none', 'S', 'M', 'L', 'XL'] as const
export type TextTier = (typeof TEXT_TIERS)[number]

/** 取达到的最高档；阈值来自模板 `rules.tiers`，不在代码里写死（AGENTS.md §2.2） */
export function textTier(chars: number, tiers: TextTiers): TextTier {
  if (chars >= tiers.XL) return 'XL'
  if (chars >= tiers.L) return 'L'
  if (chars >= tiers.M) return 'M'
  if (chars >= tiers.S) return 'S'
  return 'none'
}

/** 打分权重（§4.2.2）：罚项越大越该避开，收益项是"这样排更好" */
export const weightsSchema = z.object({
  emptySlot: z.number().finite().positive(),
  orientationMismatch: z.number().finite().positive(),
  aspectMismatch: z.number().finite().positive(),
  textOverflow: z.number().finite().positive(),
  /** 收益：一次消化更多照片 */
  absorbGain: z.number().finite().positive(),
  /** 收益：重点照片进照片占比更大的页（FR-LAYOUT-02.4，乘占比后与罚项同量纲） */
  starredEmphasis: z.number().finite().positive()
})
export type LayoutWeights = z.infer<typeof weightsSchema>

export const rulesSchema = z.object({ tiers: tiersSchema, weights: weightsSchema })
export type LayoutRules = z.infer<typeof rulesSchema>

/* ---------------------------------- 模板 ---------------------------------- */

export const templateSchema = z.object({
  id: keySchema,
  name: z.string().min(1),
  fonts: z.record(keySchema, fontSpecSchema),
  styles: z.record(keySchema, styleSpecSchema),
  folio: z.array(folioSpecSchema).default([]),
  rules: rulesSchema,
  patterns: z.array(patternSchema).min(1)
})
export type Template = z.infer<typeof templateSchema>
