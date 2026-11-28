import type { CSSProperties } from 'react'
import type { FontSpec, RectMm, StyleSpec } from '@shared/domain/template/schema'
import styles from './magazine.module.css'

export interface MagazineTextProps {
  rect: RectMm
  style: StyleSpec
  font: FontSpec
  /** 由 `richTextHtml` / `plainTextHtml` 产出的规范标记串（唯一映射，正文已转义） */
  html: string
  /** 溢出降级链生效后的字号（§4.3）；缺省用样式自己的字号 */
  fontSizeMm?: number
}

/**
 * 文字块。几何、字号、行高、字距与对齐全部来自模板样式（D-08），组件本身不持有任何数值 ——
 * 版面里没有第二份字号可以走样。字体族只可能是模板 `fonts` 里白名单内的家族（§4.5），
 * 未加载成功时按 CSS 回落到衬线，与 AGENTS.md §3.9 的口径一致。
 */
export function MagazineText(props: MagazineTextProps) {
  const { rect, style, font, html, fontSizeMm = style.sizeMm } = props

  const boxStyle = {
    left: `${rect.x}mm`,
    top: `${rect.y}mm`,
    width: `${rect.w}mm`,
    height: `${rect.h}mm`,
    '--pz-font-size': `${fontSizeMm}mm`,
    '--pz-line-height': String(style.lineHeight),
    '--pz-align': style.align,
    '--pz-letter-spacing': `${style.letterSpacingMm}mm`,
    '--pz-font-family': `"${font.family}"`,
    '--pz-font-weight': String(font.weight)
  } as CSSProperties

  return <div className={`${styles.text} pz-text`} style={boxStyle} dangerouslySetInnerHTML={{ __html: html }} />
}
