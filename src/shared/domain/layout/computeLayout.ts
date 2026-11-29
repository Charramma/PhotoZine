import { DEFAULT_FOCUS, PAGE_SIZES, type PageSizeKey } from '../constants'
import { typesetChars } from '../project/capacity'
import type { OverflowApplied, PageItem, PageText, PhotoItem, ProjectDocument, SlotItem } from '../project/schema'
import { photoOrientation, textTier, type Pattern, type Template, type TextSpec, type TextTier } from '../template/schema'
import { resolveOverflow } from './overflow'

/**
 * 自动排版（总体设计稿 §4.2、需求 FR-LAYOUT-02）。纯函数、无界面、无 IO。
 *
 * 三条口径决定了它的形状：
 * - **连续前缀**：每页只取剩余序列开头的一张到几张照片，页与页之间因此不可能乱序（硬要求 1）。
 * - **锁定页是分水岭**：锁定的页原样保留，并按"它用的最靠前那张照片在原序列里的位置"把剩余照片
 *   分桶，各桶独立排版（硬要求 7、§4.2.3）。
 * - **封面照片在正文里保留一份**：它既是封面，也按顺序留在自己那一页（FR-PHOTO-05），
 *   于是同一张照片在全书出现两次 —— 这是"一张照片全书只出现一次"的唯一例外。
 * - **打分只在模板声明的权重里做**（§4.2.2）：空槽、朝向不匹配、长宽比不匹配、`clip` 截断，
 *   以及"一次消化更多照片"与"重点照片进照片占比更大的页"两个收益项。代码里不出现第二个数值来源。
 *
 * 降级链（§4.3）在判读一层落地：到 `promote` 的页换成链指定的长文版式、只带这一张照片；
 * 实际档位与生效字号写回文档（`overflowApplied` / `fontSizeUsed`），再进报告供界面与导出摘要读取。
 */

/** 规划出来的一页：锁定页原样带着它的 `PageItem` 回来，自动页只给内容 */
export type PlannedPage =
  | { kind: 'locked'; page: PageItem }
  | { kind: 'auto'; patternId: string; slots: SlotItem[]; texts: PageText[] }

export interface LayoutTextReport {
  key: string
  /** 这块文字对应的那张照片（`meta` 类文字块为 null） */
  photoId: string | null
  tier: TextTier
  /** 降级链实际停在哪一步（§4.3）；`none` 表示默认字号就放得下 */
  applied: OverflowApplied
  /** 实际使用的字号（mm）；`none` 时等于样式字号 */
  fontSizeMm: number
}

export interface LayoutPageReport {
  patternId: string
  /** 槽位顺序即阅读顺序；null 表示该槽没拿到照片（正常路径不该出现，出现即模板容纳不下） */
  photoIds: (string | null)[]
  locked: boolean
  texts: LayoutTextReport[]
}

export interface LayoutReport {
  /** 排版没能进行下去的原因；null 表示正常完成。界面据此说清"发生了什么 + 下一步"（AGENTS.md §3.10） */
  blocker: string | null
  coverPhotoId: string | null
  pages: LayoutPageReport[]
  placedPhotoIds: string[]
  unplacedPhotoIds: string[]
  lockedPreserved: number
  emptySlotTotal: number
  /** 走到 `clip` 的文字块数：导出摘要按块列，避免把"一页截两处"漏成一处 */
  clippedTextTotal: number
  /** 含截断文字的页数：导出摘要的"截断页数"与编辑器警告都读它 */
  clippedPageCount: number
}

export interface LayoutPlan {
  pages: PlannedPage[]
  report: LayoutReport
}

/** 一页的规划结果与它的判读，二者一起产出，报告不会与版面分叉 */
interface Laid {
  plan: PlannedPage
  judged: LayoutPageReport
}

const emptySlot = (): SlotItem => ({ photoId: null, focus: { x: DEFAULT_FOCUS, y: DEFAULT_FOCUS } })

/** 文字块要装的字：照片描述走富文本按字计，项目级字段是一句 plain text */
function charsOf(spec: TextSpec, document: ProjectDocument, photo: PhotoItem | null): number {
  if (spec.binding.kind === 'meta') return typesetChars({ blocks: [{ runs: [{ text: document.meta[spec.binding.metaField] }] }] })
  return photo === null ? 0 : typesetChars(photo.description)
}

/** 判读结果按文字块 `key` 索引：模板校验禁止同页重复 key，查找不会歧义 */
interface Judged {
  reports: LayoutTextReport[]
  /** 任一块要求 promote 时报出落点版式 id（单图页才有这一步） */
  promoteTo: string | null
}

function judgeTexts(
  pattern: Pattern,
  photos: readonly (PhotoItem | null)[],
  template: Template,
  document: ProjectDocument,
  patterns: readonly Pattern[]
): Judged {
  const reports: LayoutTextReport[] = []
  let promoteTo: string | null = null
  for (const spec of pattern.texts) {
    const style = template.styles[spec.styleRef]
    // 模板注册表已保证 `styleRef` 可解析（`domain/template/validate.ts`），这里只为满足类型系统
    if (style === undefined) continue
    const photo = spec.binding.kind === 'photo-description' ? (photos[spec.binding.slotIndex] ?? null) : null
    const chars = charsOf(spec, document, photo)
    const resolution = resolveOverflow({ pattern, spec, style, chars, patterns, styles: template.styles })
    reports.push({
      key: spec.key,
      photoId: photo?.id ?? null,
      tier: textTier(chars, template.rules.tiers),
      applied: resolution.applied,
      fontSizeMm: resolution.fontSizeMm
    })
    promoteTo ??= resolution.promotedTo
  }
  return { reports, promoteTo }
}

/** 判读结果落成文档侧的文字块：绑不到照片的文字块不进文档（I-03 的反面，不留悬空引用） */
function buildTexts(
  pattern: Pattern,
  photos: readonly (PhotoItem | null)[],
  reports: readonly LayoutTextReport[],
  template: Template
): PageText[] {
  const byKey = new Map(reports.map((report) => [report.key, report]))
  const texts: PageText[] = []
  pattern.texts.forEach((spec) => {
    const report = byKey.get(spec.key)
    const style = template.styles[spec.styleRef]
    // 档位回写：只有真的降过级才落字段，默认字号下放得下就保持缺省（§3 空值约定）
    const overflow =
      report === undefined || report.applied === 'none'
        ? {}
        : {
            overflowApplied: report.applied,
            // 字号没变（例如 promote 到同字号的长文页）就不重复落一份
            ...(style !== undefined && report.fontSizeMm !== style.sizeMm ? { fontSizeUsed: report.fontSizeMm } : {})
          }
    if (spec.binding.kind === 'meta') {
      texts.push({ key: spec.key, kind: 'meta', metaField: spec.binding.metaField, ...overflow })
      return
    }
    const photo = photos[spec.binding.slotIndex]
    if (photo == null) return
    texts.push({ key: spec.key, kind: 'photo-description', photoId: photo.id, ...overflow })
  })
  return texts
}

/** 单页换版式的复用入口：给定版式与照片，产出文档侧文字块（含降级档位） */
export function resolvePageTexts(
  pattern: Pattern,
  photos: readonly (PhotoItem | null)[],
  document: ProjectDocument,
  template: Template,
  patterns: readonly Pattern[]
): PageText[] {
  return buildTexts(pattern, photos, judgeTexts(pattern, photos, template, document, patterns).reports, template)
}

/** 判读结果落成文档侧的槽位与文字块 */
function assemble(
  pattern: Pattern,
  photos: readonly (PhotoItem | null)[],
  reports: readonly LayoutTextReport[],
  template: Template
): Omit<PlannedPage & { kind: 'auto' }, 'kind'> {
  const slots: SlotItem[] = pattern.slots.map((_, index) => {
    const photo = photos[index]
    return photo == null ? emptySlot() : { photoId: photo.id, focus: { x: DEFAULT_FOCUS, y: DEFAULT_FOCUS } }
  })
  return { patternId: pattern.id, slots, texts: buildTexts(pattern, photos, reports, template) }
}

/** 本页照片占版面积比例（0–1）：重点照片的收益按它加权，与罚项同量纲 */
function photoCoverage(pattern: Pattern, pageSize: PageSizeKey): number {
  const page = PAGE_SIZES[pageSize]
  const area = pattern.slots.reduce((sum, slot) => sum + slot.rect.w * slot.rect.h, 0)
  return Math.min(1, area / (page.widthMm * page.heightMm))
}

interface Candidate {
  pattern: Pattern
  photos: (PhotoItem | null)[]
  filled: PhotoItem[]
  judged: LayoutTextReport[]
  /** 降级链要求的 promote 落点；null 表示这一页不需要换版式 */
  promoteTo: string | null
  score: number
}

/** 一个候选版式对"接下来这几张"的打分（§4.2.2） */
function evaluate(
  pattern: Pattern,
  run: readonly PhotoItem[],
  template: Template,
  document: ProjectDocument,
  patterns: readonly Pattern[]
): Candidate {
  const photos: (PhotoItem | null)[] = pattern.slots.map((_, index) => run[index] ?? null)
  const filled = photos.filter((photo): photo is PhotoItem => photo !== null)
  const weights = template.rules.weights
  const judged = judgeTexts(pattern, photos, template, document, patterns)

  let score = weights.absorbGain * filled.length - weights.emptySlot * (pattern.slotCount - filled.length)

  pattern.slots.forEach((slot, index) => {
    const photo = photos[index]
    if (photo === null || photo === undefined) return
    if (!slot.accept.orientations.includes(photoOrientation(photo.aspect))) score -= weights.orientationMismatch
    const range = slot.accept.aspectRange
    if (range !== undefined && (photo.aspect < range.min || photo.aspect > range.max)) {
      // 区间外的偏离按对数距离计（§4.2.2）；落在版式自己声明的区间内不罚
      score -= weights.aspectMismatch * Math.abs(Math.log(photo.aspect / (slot.rect.w / slot.rect.h)))
    }
  })

  // 只有真的截断才罚：promote 是链内的合法出路，代价已经由"少消化照片"体现（absorbGain）
  if (judged.reports.some((text) => text.applied === 'clip')) score -= weights.textOverflow
  if (filled.some((photo) => photo.starred === true)) score += weights.starredEmphasis * photoCoverage(pattern, pattern.pageSize)

  return { pattern, photos, filled, judged: judged.reports, promoteTo: judged.promoteTo, score }
}

function layOutPage(candidate: Candidate, template: Template): Laid {
  return {
    plan: { kind: 'auto', ...assemble(candidate.pattern, candidate.photos, candidate.judged, template) },
    judged: {
      patternId: candidate.pattern.id,
      photoIds: candidate.photos.map((photo) => photo?.id ?? null),
      locked: false,
      texts: candidate.judged
    }
  }
}

/**
 * promote 落地的重排：换成链指定的长文版式、只带这一张照片。
 * 目标页自己的判定若仍是 clip，就保留 clip（导出摘要要数得到截断页）；
 * 其余情况记 promote —— 它是这一页实际走的那一步。
 */
function promotePage(candidate: Candidate, patterns: readonly Pattern[], template: Template, document: ProjectDocument): Laid {
  const photo = candidate.filled[0]
  const target = patterns.find((pattern) => pattern.id === candidate.promoteTo)
  if (photo === undefined || target === undefined) return layOutPage(candidate, template)
  const promoted = evaluate(target, [photo], template, document, patterns)
  const judged = promoted.judged.map((text) =>
    text.photoId === photo.id && text.applied !== 'clip' ? { ...text, applied: 'promote' as const } : text
  )
  return layOutPage({ ...promoted, judged, promoteTo: null }, template)
}

/** 桶内贪心：每轮取当前最优版式，直到这个桶清空；同分取模板里先声明的那个，结果因此可复现 */
function planBucket(bucket: readonly PhotoItem[], patterns: readonly Pattern[], template: Template, document: ProjectDocument): Laid[] {
  const pages: Laid[] = []
  let offset = 0
  while (offset < bucket.length) {
    let best: Candidate | null = null
    for (const pattern of patterns) {
      const candidate = evaluate(pattern, bucket.slice(offset), template, document, patterns)
      if (candidate.filled.length === 0) continue
      if (best === null || candidate.score > best.score) best = candidate
    }
    if (best === null) break
    pages.push(best.promoteTo === null ? layOutPage(best, template) : promotePage(best, patterns, template, document))
    offset += best.filled.length
  }
  return pages
}

/** 封面页：版式恒取模板里第一个匹配当前尺寸的 `role: cover`（§4.2.4），不参与打分 */
function planCover(
  pattern: Pattern,
  coverPhoto: PhotoItem,
  template: Template,
  document: ProjectDocument,
  patterns: readonly Pattern[]
): Laid {
  const photos: (PhotoItem | null)[] = pattern.slots.map((_, index) => (index === 0 ? coverPhoto : null))
  const judged = judgeTexts(pattern, photos, template, document, patterns)
  return {
    plan: { kind: 'auto', ...assemble(pattern, photos, judged.reports, template) },
    judged: {
      patternId: pattern.id,
      photoIds: photos.map((photo) => photo?.id ?? null),
      locked: false,
      texts: judged.reports
    }
  }
}

/** 锁定页用的最靠前那张照片在原序列里的下标，它就是这道墙的位置；引用不到序列里的照片就贴着前一道墙 */
function wallIndex(locked: PageItem, indexOfPhoto: Map<string, number>, previous: number): number {
  const used = locked.slots
    .map((slot) => slot.photoId)
    .flatMap((photoId) => (photoId === null ? [] : [indexOfPhoto.get(photoId) ?? previous]))
  if (used.length === 0) return previous
  return Math.max(previous, Math.min(...used))
}

/** 每张照片落在第几道墙之后：墙之前的照片进前一段，之后的进后一段（相对顺序因此保持） */
function bucketize(pool: readonly PhotoItem[], walls: readonly number[], indexOfPhoto: Map<string, number>): PhotoItem[][] {
  const buckets: PhotoItem[][] = walls.map(() => [])
  buckets.push([])
  for (const photo of pool) {
    const index = indexOfPhoto.get(photo.id) ?? 0
    const bucket = walls.filter((wall) => index >= wall).length
    buckets[bucket]?.push(photo)
  }
  return buckets
}

export function computeLayout(document: ProjectDocument, template: Template): LayoutPlan {
  const pageSize = document.layout.pageSize
  const available = template.patterns.filter((pattern) => pattern.pageSize === pageSize)
  // 封面版式只当封面用：它绑的是项目名与副题，进了正文就是每页重复一次书名
  const coverPattern = available.find((pattern) => pattern.role === 'cover')
  const patterns = available.filter((pattern) => pattern.role !== 'cover')
  const photos = document.photos
  const indexOfPhoto = new Map(photos.map((photo, index) => [photo.id, index]))
  const lockedPages = document.pages.filter((page) => page.locked)
  const usedByLocked = new Set(
    lockedPages.flatMap((page) => page.slots.map((slot) => slot.photoId)).filter((photoId): photoId is string => photoId !== null)
  )
  const preserved = lockedPages.map<Laid>((page) => ({
    plan: { kind: 'locked', page },
    judged: { patternId: page.patternId, photoIds: page.slots.map((slot) => slot.photoId), locked: true, texts: [] }
  }))

  if (available.length === 0) {
    return {
      pages: preserved.map((laid) => laid.plan),
      report: {
        blocker: `模板「${template.name}」没有 ${pageSize} 的版式，换模板或改页面尺寸后才能自动排版`,
        coverPhotoId: null,
        pages: preserved.map((laid) => laid.judged),
        placedPhotoIds: [...usedByLocked],
        unplacedPhotoIds: photos.map((photo) => photo.id).filter((id) => !usedByLocked.has(id)),
        lockedPreserved: lockedPages.length,
        emptySlotTotal: 0,
        clippedTextTotal: 0,
        clippedPageCount: 0
      }
    }
  }

  // 封面：未设 `coverPhotoId` 回落首张（§4.2.4）。
  //
  // 封面照片**不从正文序列里扣掉**：它既上第 1 页封面（文字是项目名与副标题），也留在它自己
  // 那一页（文字是它的描述）。扣掉的话，被设成封面的那张照片的描述就再没有地方显示 ——
  // 这正是 FR-PHOTO-05 要解决的事。同一张照片因此是全书唯一允许出现两次的照片。
  //
  // 例外是"锁定页已经占着封面版式"：那一页就是这本书的脸（用户手改优先），再排一张只会得到
  // 两张封面，所以这里不再另排封面页。它的照片也因此留在锁定页里，不进正文池（照旧规则）。
  const lockedCover = coverPattern === undefined ? undefined : lockedPages.find((page) => page.patternId === coverPattern.id)
  const coverCandidate = lockedCover !== undefined ? null : (document.meta.coverPhotoId ?? (photos[0]?.id ?? null))
  const coverPhoto = coverCandidate === null ? null : photos.find((photo) => photo.id === coverCandidate) ?? null
  const cover = coverPhoto !== null && coverPattern !== undefined ? planCover(coverPattern, coverPhoto, template, document, patterns) : null

  // 池子里只扣锁定页占用的照片：它们已经在锁定页里出现过，不能再被自动页排一次
  const pool = photos.filter((photo) => !usedByLocked.has(photo.id))
  const walls: number[] = []
  for (const locked of lockedPages) walls.push(wallIndex(locked, indexOfPhoto, walls[walls.length - 1] ?? 0))

  const buckets = bucketize(pool, walls, indexOfPhoto)
  const laid: Laid[] = []
  if (cover !== null) laid.push(cover)
  buckets.forEach((bucket, index) => {
    laid.push(...planBucket(bucket, patterns, template, document))
    const locked = preserved[index]
    if (locked !== undefined) laid.push(locked)
  })

  const placed = new Set(laid.flatMap((page) => page.judged.photoIds).filter((photoId): photoId is string => photoId !== null))
  const pages = laid.map((page) => page.plan)
  const report: LayoutReport = {
    blocker: null,
    coverPhotoId: cover?.judged.photoIds[0] ?? null,
    pages: laid.map((page) => page.judged),
    placedPhotoIds: photos.filter((photo) => placed.has(photo.id)).map((photo) => photo.id),
    unplacedPhotoIds: photos.filter((photo) => !placed.has(photo.id)).map((photo) => photo.id),
    lockedPreserved: lockedPages.length,
    emptySlotTotal: pages.reduce(
      (sum, page) => sum + (page.kind === 'auto' ? page.slots : page.page.slots).filter((slot) => slot.photoId === null).length,
      0
    ),
    clippedTextTotal: laid.reduce((sum, page) => sum + page.judged.texts.filter((text) => text.applied === 'clip').length, 0),
    clippedPageCount: laid.filter((page) => page.judged.texts.some((text) => text.applied === 'clip')).length
  }

  return { pages, report }
}

/** 结构等价判定：忽略页 id（每次重排都会换新 id），只比版式、槽位取图与文字块绑定（含降级档位） */
function sameText(left: PageText, right: PageText | undefined): boolean {
  if (right === undefined || left.key !== right.key || left.kind !== right.kind) return false
  if ((left.overflowApplied ?? 'none') !== (right.overflowApplied ?? 'none')) return false
  if (left.fontSizeUsed !== right.fontSizeUsed) return false
  if (left.kind === 'meta') return right.kind === 'meta' && left.metaField === right.metaField
  return right.kind === 'photo-description' && left.photoId === right.photoId
}

export function sameLayout(document: ProjectDocument, pages: readonly PlannedPage[]): boolean {
  if (document.pages.length !== pages.length) return false
  return pages.every((page, index) => {
    const current = document.pages[index]
    if (current === undefined) return false
    const slots = page.kind === 'auto' ? page.slots : page.page.slots
    const texts = page.kind === 'auto' ? page.texts : page.page.texts
    const patternId = page.kind === 'auto' ? page.patternId : page.page.patternId
    return (
      current.patternId === patternId &&
      current.locked === (page.kind === 'locked') &&
      current.slots.length === slots.length &&
      current.slots.every((slot, slotIndex) => slot.photoId === (slots[slotIndex]?.photoId ?? null)) &&
      current.texts.length === texts.length &&
      current.texts.every((text, textIndex) => sameText(text, texts[textIndex]))
    )
  })
}

/**
 * 把规划结果落成新文档：只动 `pages` 一个键，其余原样（AGENTS.md §5.2、D-09）。
 * 结构上没有任何变化就返回 null，调用方据此不标脏、不写盘（D-20）。
 */
export function autoLayoutDocument(
  document: ProjectDocument,
  template: Template,
  newPageId: () => string
): { document: ProjectDocument; report: LayoutReport } | null {
  const plan = computeLayout(document, template)
  if (plan.report.blocker !== null || sameLayout(document, plan.pages)) return null
  const pages: PageItem[] = plan.pages.map((page) =>
    page.kind === 'locked'
      ? page.page
      : { id: newPageId(), patternId: page.patternId, locked: false, slots: page.slots, texts: page.texts }
  )
  return { document: { ...document, pages }, report: plan.report }
}
