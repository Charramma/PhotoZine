import { IMAGE_PIPELINE, PRINT_DERIVED } from '../constants'
import type { ProjectDocument } from '../project/schema'

/**
 * 打印档的档位求值（总体设计稿 §5、AGENTS.md §6.2）：
 * `needPx = max over placements(照片元素宽 mm × 11.811)`，取首个 ≥ 需要的离散长边档位；
 * 超过最大档位时用原图档（不缩放，但受 `IMAGE_PIPELINE.maxPixels` 约束）。
 * 纯函数、无文件依赖，导出摘要与主进程补齐共用同一份口径。
 */

/** 原图档的长边上限：把 40MP 预算折算成方形长边，超过就等比降采样（不放大） */
export const PRINT_MAX_LONG_EDGE = Math.floor(Math.sqrt(IMAGE_PIPELINE.maxPixels))

export type PrintTier = (typeof PRINT_DERIVED.tiersPx)[number] | 'original'

export function choosePrintTier(needPx: number): PrintTier {
  // 像素数是整数：210mm 满版算出来 2480.31，按 2480 计（299.96DPI，肉眼与打印无差），
  // 否则满版会无谓地跳到 3200，整本体积随之变大
  const required = Math.floor(needPx)
  for (const tier of PRINT_DERIVED.tiersPx) {
    if (required <= tier) return tier
  }
  return 'original'
}

/** 每张照片在所有页面照片元素里的最大宽度需求（mm → 300DPI 像素）；没进版面的照片不给结果 */
export function printNeedPxByPhoto(document: ProjectDocument): Map<string, number> {
  const needs = new Map<string, number>()
  for (const page of document.pages) {
    for (const element of page.elements) {
      if (element.kind !== 'photo') continue
      const need = element.rect.w * PRINT_DERIVED.pxPerMm
      const current = needs.get(element.photoId) ?? 0
      if (need > current) needs.set(element.photoId, need)
    }
  }
  return needs
}
