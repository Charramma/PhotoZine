import type { CSSProperties } from 'react'
import styles from './magazine.module.css'
import type { FocusPoint } from './types'
import type { RectMm } from '@shared/domain/template/schema'

export interface MagazineSlotProps {
  rect: RectMm
  photoUrl: string | null
  alt?: string
  fit?: 'cover' | 'contain'
  focus?: FocusPoint
  /** 裁切缩放（D-10）：1 表示刚好铺满，大于 1 由 `focus` 定点放大 */
  zoom?: number
}

/**
 * 图片槽位。`fit`、`focus` 与 `zoom` 直接落到 CSS，
 * 因此屏幕预览与 PDF 打印的裁切结果必然一致（总体设计稿 D-10）。
 *
 * 取图路径由调用方给的 `photoUrl` 决定，槽位本身不认识档位；
 * 派生图缺失（缓存被清理）时图片取不到就留空框，不显示破图（AGENTS.md §5.5）。
 */
export function MagazineSlot(props: MagazineSlotProps) {
  const { rect, photoUrl, alt = '', fit = 'cover', focus = { x: 0.5, y: 0.5 }, zoom = 1 } = props

  const boxStyle = {
    left: `${rect.x}mm`,
    top: `${rect.y}mm`,
    width: `${rect.w}mm`,
    height: `${rect.h}mm`
  } as CSSProperties

  const imageStyle = {
    '--pz-fit': fit,
    '--pz-focus': `${Math.round(focus.x * 100)}% ${Math.round(focus.y * 100)}%`,
    '--pz-zoom': String(zoom)
  } as CSSProperties

  return (
    <div className={`${styles.slot} pz-slot`} style={boxStyle}>
      {photoUrl ? (
        <img className={styles.slotImage} style={imageStyle} src={photoUrl} alt={alt} decoding="async" />
      ) : null}
    </div>
  )
}
