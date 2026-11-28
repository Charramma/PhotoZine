import { DEFAULT_FOCUS, PAGE_SIZES, type PageSizeKey } from '../constants'
import { estimateCapacity, typesetChars } from '../project/capacity'
import type { PageItem, PageText, PhotoItem, ProjectDocument, SlotItem } from '../project/schema'
import { photoOrientation, textTier, type Pattern, type Template, type TextSpec, type TextTier } from '../template/schema'

/**
 * 自动排版（总体设计稿 §4.2、需求 FR-LAYOUT-02）。纯函数、无界面、无 IO。
 *
 * 三条口径决定了它的形状：
 * - **连续前缀**：每页只取剩余序列开头的一张到几张照片，页与页之间因此不可能乱序（硬要求 1）。
 * - **锁定页是分水岭**：锁定的页原样保留，并按"它用的最靠前那张照片在原序列里的位置"把剩余照片
 *   分桶，各桶独立排版（硬要求 7、§4.2.3）。
 * - **打分只在模板声明的权重里做**（§4.2.2）：空槽、朝向不匹配、长宽比不匹配、缩到下限仍装不下，
 *   以及"一次消化更多照片"与"重点照片进照片占比更大的页"两个收益项。代码里不出现第二个数值来源。
 *
 * 分档（§4.2.1）是**结果的描述**而不是打分的输入：真正约束版式的是文字块容量；
 * 档位与"要不要缩、缩到下限够不够"一起进报告，供界面提示与 T8 的降级链接手。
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
  /** 超出模板声明容量，需要走 shrink */
  needsShrink: boolean
  /** 缩到 `overflow.minSizeMm` 仍装不下，降级链会走到 promote 或 clip（T8） */
  beyondShrink: boolean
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
  beyondShrinkTotal: number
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

function judgeTexts(pattern: Pattern, photos: readonly (PhotoItem | null)[], template: Template, document: ProjectDocument): LayoutTextReport[] {
  return pattern.texts.map((spec) => {
    const photo = spec.binding.kind === 'photo-description' ? (photos[spec.binding.slotIndex] ?? null) : null
    const chars = charsOf(spec, document, photo)
    const style = template.styles[spec.styleRef]
    // 缩到下限还能装多少字：按 §4.4 公式现算（`capacity` 只声明了默认字号下的量）
    const shrinkCapacity =
      style === undefined
        ? spec.capacity
        : estimateCapacity({
            widthMm: spec.rect.w,
            heightMm: spec.rect.h,
            sizeMm: pattern.overflow.minSizeMm,
            lineHeight: style.lineHeight,
            letterSpacingMm: style.letterSpacingMm
          })
    return {
      key: spec.key,
      photoId: photo?.id ?? null,
      tier: textTier(chars, template.rules.tiers),
      needsShrink: chars > spec.capacity,
      beyondShrink: chars > Math.max(spec.capacity, shrinkCapacity)
    }
  })
}

/** 判读结果落成文档侧的槽位与文字块：绑不到照片的文字块不进文档（I-03 的反面，不留悬空引用） */
function assemble(pattern: Pattern, photos: readonly (PhotoItem | null)[]): Omit<PlannedPage & { kind: 'auto' }, 'kind'> {
  const slots: SlotItem[] = pattern.slots.map((_, index) => {
    const photo = photos[index]
    return photo == null ? emptySlot() : { photoId: photo.id, focus: { x: DEFAULT_FOCUS, y: DEFAULT_FOCUS } }
  })
  const texts: PageText[] = []
  pattern.texts.forEach((spec) => {
    if (spec.binding.kind === 'meta') {
      texts.push({ key: spec.key, kind: 'meta', metaField: spec.binding.metaField })
      return
    }
    const photo = photos[spec.binding.slotIndex]
    if (photo == null) return
    texts.push({ key: spec.key, kind: 'photo-description', photoId: photo.id })
  })
  return { patternId: pattern.id, slots, texts }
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
  score: number
}

/** 一个候选版式对"接下来这几张"的打分（§4.2.2） */
function evaluate(pattern: Pattern, run: readonly PhotoItem[], template: Template, document: ProjectDocument): Candidate {
  const photos: (PhotoItem | null)[] = pattern.slots.map((_, index) => run[index] ?? null)
  const filled = photos.filter((photo): photo is PhotoItem => photo !== null)
  const weights = template.rules.weights
  const judged = judgeTexts(pattern, photos, template, document)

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

  if (judged.some((text) => text.beyondShrink)) score -= weights.textOverflow
  if (filled.some((photo) => photo.starred === true)) score += weights.starredEmphasis * photoCoverage(pattern, pattern.pageSize)

  return { pattern, photos, filled, judged, score }
}

function layOutPage(candidate: Candidate): Laid {
  return {
    plan: { kind: 'auto', ...assemble(candidate.pattern, candidate.photos) },
    judged: {
      patternId: candidate.pattern.id,
      photoIds: candidate.photos.map((photo) => photo?.id ?? null),
      locked: false,
      texts: candidate.judged
    }
  }
}

/** 桶内贪心：每轮取当前最优版式，直到这个桶清空；同分取模板里先声明的那个，结果因此可复现 */
function planBucket(bucket: readonly PhotoItem[], patterns: readonly Pattern[], template: Template, document: ProjectDocument): Laid[] {
  const pages: Laid[] = []
  let offset = 0
  while (offset < bucket.length) {
    let best: Candidate | null = null
    for (const pattern of patterns) {
      const candidate = evaluate(pattern, bucket.slice(offset), template, document)
      if (candidate.filled.length === 0) continue
      if (best === null || candidate.score > best.score) best = candidate
    }
    if (best === null) break
    pages.push(layOutPage(best))
    offset += best.filled.length
  }
  return pages
}

/** 封面页：版式恒取模板里第一个匹配当前尺寸的 `role: cover`（§4.2.4），不参与打分 */
function planCover(pattern: Pattern, coverPhoto: PhotoItem, template: Template, document: ProjectDocument): Laid {
  const photos: (PhotoItem | null)[] = pattern.slots.map((_, index) => (index === 0 ? coverPhoto : null))
  return {
    plan: { kind: 'auto', ...assemble(pattern, photos) },
    judged: {
      patternId: pattern.id,
      photoIds: photos.map((photo) => photo?.id ?? null),
      locked: false,
      texts: judgeTexts(pattern, photos, template, document)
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
        beyondShrinkTotal: 0
      }
    }
  }

  // 封面：未设 `coverPhotoId` 回落首张（§4.2.4）；已被锁定页用掉的图不当封面，也不在内页重复出现
  const coverCandidate = document.meta.coverPhotoId ?? (photos[0]?.id ?? null)
  const coverPhoto =
    coverCandidate !== null && !usedByLocked.has(coverCandidate) ? photos.find((photo) => photo.id === coverCandidate) ?? null : null
  const cover = coverPhoto !== null && coverPattern !== undefined ? planCover(coverPattern, coverPhoto, template, document) : null

  // 从池子里扣掉的是"封面页真的用了的那几张"，而不是"那张候选封面图"：
  // 没有封面版式时它照样参与正文排版，不会凭空少一张
  const usedByCover = new Set(cover?.judged.photoIds.filter((photoId): photoId is string => photoId !== null) ?? [])
  const pool = photos.filter((photo) => !usedByCover.has(photo.id) && !usedByLocked.has(photo.id))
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
    beyondShrinkTotal: laid.reduce((sum, page) => sum + page.judged.texts.filter((text) => text.beyondShrink).length, 0)
  }

  return { pages, report }
}

/** 结构等价判定：忽略页 id（每次重排都会换新 id），只比版式、槽位取图与文字块绑定 */
function sameText(left: PageText, right: PageText | undefined): boolean {
  if (right === undefined || left.key !== right.key || left.kind !== right.kind) return false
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
