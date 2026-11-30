import { LAYOUT_FONT_FAMILIES, type LayoutFontFamily } from '../constants'

/**
 * 版面内置字体资产（AGENTS.md §3.9、§8.4）：自由版面不再从模板取字体，
 * 白名单家族与随包 woff2 在这里一一对应；新增家族必须同时补资产与许可证。
 */

export interface PageFontAsset {
  family: LayoutFontFamily
  /** 相对应用资源根的 woff2 路径 */
  file: string
  weight: number
  style: 'normal' | 'italic'
}

export const PAGE_FONTS: readonly PageFontAsset[] = [
  { family: LAYOUT_FONT_FAMILIES[0], file: 'fonts/pz-serif-400.woff2', weight: 400, style: 'normal' },
  { family: LAYOUT_FONT_FAMILIES[0], file: 'fonts/pz-serif-700.woff2', weight: 700, style: 'normal' }
]
