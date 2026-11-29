import { useCallback, useEffect, useRef, useState } from 'react'
import type { PhotoSortBy, PhotoSortSpec, SortDirection } from '@shared/domain/project/ordering'
import styles from './SortMenu.module.css'

/**
 * 排序菜单（FR-ORDER-02）：列表顶部只留一个按钮，显示当前排序，点开才展开依据、方向与自动排序。
 *
 * 五个常驻按钮会反复挤压照片列表的宽度，而排序是低频操作 —— 折叠成一处既省地方，
 * 也让当前排序状态在收起时依然看得见（按钮文案就是"拍摄时间 ↑"这样的现状）。
 * 展开层用原生 popover：点外面自动收起、Esc 直接关，不需要自己写全局监听与 z-index。
 */

export const SORT_BY_LABEL: Record<PhotoSortBy, string> = { takenAt: '拍摄时间', fileName: '文件名' }
export const SORT_DIRECTION_LABEL: Record<SortDirection, string> = { asc: '升序', desc: '降序' }

const MENU_ID = 'pz-sort-menu'

interface SortMenuProps {
  spec: PhotoSortSpec
  onChange(spec: PhotoSortSpec): void
  onAutoSort(): void
  /** 照片不足两张或只读时，自动排序没有意义 */
  autoSortDisabled: boolean
}

export function SortMenu({ spec, onChange, onAutoSort, autoSortDisabled }: SortMenuProps) {
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)

  // 点外面、按 Esc 都由 popover 自己关；这里只把开放状态同步给按钮，供无障碍属性使用
  useEffect(() => {
    const element = panel.current
    if (element === null) return
    const sync = (): void => setOpen(element.matches(':popover-open'))
    element.addEventListener('toggle', sync)
    return () => element.removeEventListener('toggle', sync)
  }, [])

  const toggle = useCallback((): void => {
    const element = panel.current
    if (element === null) return
    if (element.matches(':popover-open')) element.hidePopover()
    else element.showPopover()
  }, [])

  const pick = useCallback(
    (patch: Partial<PhotoSortSpec>): void => onChange({ ...spec, ...patch }),
    [onChange, spec]
  )

  const autoSort = useCallback((): void => {
    panel.current?.hidePopover()
    onAutoSort()
  }, [onAutoSort])

  const directionArrow = spec.direction === 'asc' ? '↑' : '↓'

  return (
    <div className={styles.menu}>
      <button
        type="button"
        className={styles.trigger}
        onClick={toggle}
        aria-expanded={open}
        aria-controls={MENU_ID}
        aria-label={`排序：按${SORT_BY_LABEL[spec.by]}${SORT_DIRECTION_LABEL[spec.direction]}`}
        data-smoke="sort-trigger"
      >
        {SORT_BY_LABEL[spec.by]}
        <span className={styles.direction}>{directionArrow}</span>
        <span className={styles.chevron} aria-hidden>
          ▾
        </span>
      </button>

      <div
        id={MENU_ID}
        ref={panel}
        popover="auto"
        className={styles.panel}
        aria-label="排序"
        data-smoke="sort-menu"
      >
        <div className={styles.section} role="group" aria-label="排序依据">
          {(Object.keys(SORT_BY_LABEL) as PhotoSortBy[]).map((by) => (
            <button
              key={by}
              type="button"
              className={styles.item}
              aria-pressed={spec.by === by}
              onClick={() => pick({ by })}
              data-smoke={`sort-by-${by}`}
            >
              {SORT_BY_LABEL[by]}
            </button>
          ))}
        </div>

        <div className={styles.section} role="group" aria-label="排序方向">
          {(Object.keys(SORT_DIRECTION_LABEL) as SortDirection[]).map((direction) => (
            <button
              key={direction}
              type="button"
              className={styles.item}
              aria-pressed={spec.direction === direction}
              onClick={() => pick({ direction })}
              data-smoke={`sort-direction-${direction}`}
            >
              {SORT_DIRECTION_LABEL[direction]}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={styles.apply}
          onClick={autoSort}
          disabled={autoSortDisabled}
          data-smoke="sort-apply"
        >
          自动排序
        </button>
      </div>
    </div>
  )
}
