import type { CSSProperties } from 'react'
import type { LayoutFontFamily } from '@shared/domain/constants'
import type { TextRectMm } from '@shared/domain/project/schema'
import { ptToMm } from '@shared/domain/page/geometry'
import styles from './magazine.module.css'

export interface MagazineTextProps {
  /** 显示区坐标系里的矩形；高度由内容决定，不传 h */
  rect: TextRectMm
  fontFamily: LayoutFontFamily
  fontSizePt: number
  lineHeight: number
  /** 由 `richTextHtml` / `plainTextHtml` 产出的规范标记串（唯一映射，正文已转义） */
  html: string
}

/**
 * 文字块。几何与字体来自文档里的自由版面设置，组件不持有任何版面数值。
 * 字体族只可能是内置白名单（`LAYOUT_FONT_FAMILIES`），未加载成功时按 CSS 回落到衬线。
 */
export function MagazineText(props: MagazineTextProps) {
  const { rect, fontFamily, fontSizePt, lineHeight, html } = props

  const boxStyle = {
    left: `${rect.x}mm`,
    top: `${rect.y}mm`,
    width: `${rect.w}mm`,
    '--pz-font-size': `${ptToMm(fontSizePt)}mm`,
    '--pz-line-height': String(lineHeight),
    '--pz-align': 'left',
    '--pz-letter-spacing': '0mm',
    '--pz-font-family': `"${fontFamily}"`,
    '--pz-font-weight': '400'
  } as CSSProperties

  return <div className={`${styles.text} pz-text`} style={boxStyle} dangerouslySetInnerHTML={{ __html: html }} />
}
