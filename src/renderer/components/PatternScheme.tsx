import type { CSSProperties } from 'react'
import { PAGE_SIZES, type PageSizeKey } from '@shared/domain/constants'
import type { Pattern, RectMm } from '@shared/domain/template/schema'
import styles from './PatternScheme.module.css'

interface PatternSchemeProps {
  pattern: Pattern
  pageSize: PageSizeKey
}

/**
 * 版式示意（FR-LAYOUT-01）：按模板声明的 mm 矩形等比缩成一个小页面，
 * 照片槽画实心块、文字块画浅色条。几何全部来自模板配置，组件不持有任何数值。
 */
export function PatternScheme({ pattern, pageSize }: PatternSchemeProps) {
  const page = PAGE_SIZES[pageSize]
  const place = (rect: RectMm): CSSProperties => ({
    left: `${(rect.x / page.widthMm) * 100}%`,
    top: `${(rect.y / page.heightMm) * 100}%`,
    width: `${(rect.w / page.widthMm) * 100}%`,
    height: `${(rect.h / page.heightMm) * 100}%`
  })

  return (
    <figure className={styles.item} data-smoke="pattern-scheme">
      <span className={styles.page} style={{ aspectRatio: `${page.widthMm} / ${page.heightMm}` }}>
        {pattern.texts.map((text) => (
          <span key={text.key} className={styles.text} style={place(text.rect)} />
        ))}
        {pattern.slots.map((slot, index) => (
          <span key={index} className={styles.slot} style={place(slot.rect)} />
        ))}
      </span>
      <figcaption className={styles.name} title={pattern.name}>
        {pattern.name}
      </figcaption>
    </figure>
  )
}
