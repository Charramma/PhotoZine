import { useVirtualizer } from '@tanstack/react-virtual'
import { CSS_PX_PER_MM, EDITOR_PAGE_RAIL, PROJECT_DIRS } from '@shared/domain/constants'
import { pageFrame } from '@shared/domain/page/geometry'
import type { ProjectDocument } from '@shared/domain/project/schema'
import { FreePage } from '@shared/magazine'
import { memo, useEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import styles from './PageRail.module.css'

interface PageRailProps {
  document: ProjectDocument
  /** 当前页下标；缩略图高亮并自动滚进视野 */
  pageIndex: number
  /** 预览档补齐后递增，缩略图里的照片跟着换 URL */
  imageVersion: number
  writable: boolean
  onSelect(index: number): void
  /** 把某页移动到目标下标（0 起），由调用方写入文档命令队列 */
  onReorder(pageId: string, targetIndex: number): void
}

/**
 * 工作区页面缩略图（像 PDF 阅读器的页面栏）：点一张跳到该页，拖动调整页序。
 * 缩略图直接复用 `FreePage` 与缩略图派生档，不另做一套页面渲染；
 * 只是把整页按页宽等比缩到固定像素宽度，排版与打印仍是同一份实现。
 */
function PageRailImpl({ document, pageIndex, imageVersion, writable, onSelect, onReorder }: PageRailProps) {
  const listRef = useRef<HTMLOListElement>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)

  const frame = pageFrame(document.layout.orientation)
  const scale = EDITOR_PAGE_RAIL.thumbWidthPx / (frame.widthMm * CSS_PX_PER_MM)
  const frameStyle = {
    '--pz-page-w': `${frame.widthMm}mm`,
    '--pz-page-h': `${frame.heightMm}mm`,
    '--pz-rail-zoom': scale
  } as CSSProperties

  // 行高由页宽等比换算：虚拟滚动要求固定行高，朝向变化时重新测量（AGENTS.md §4.9）
  const rowHeight = EDITOR_PAGE_RAIL.thumbWidthPx * (frame.heightMm / frame.widthMm) + EDITOR_PAGE_RAIL.rowGapPx
  const virtualizer = useVirtualizer({
    count: document.pages.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => rowHeight,
    overscan: EDITOR_PAGE_RAIL.overscan
  })

  useEffect(() => {
    virtualizer.measure()
  }, [rowHeight, virtualizer])

  // 翻页后让当前页缩略图留在视野里；被虚拟化掉的页也要滚得到
  useEffect(() => {
    if (document.pages.length === 0) return
    virtualizer.scrollToIndex(pageIndex, { align: 'auto' })
  }, [pageIndex, document.pages.length, virtualizer])

  const finishDrag = (): void => {
    setDraggingId(null)
    setDropIndex(null)
  }

  const startDrag = (event: DragEvent<HTMLButtonElement>, pageId: string): void => {
    if (!writable) {
      event.preventDefault()
      return
    }
    setDraggingId(pageId)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', pageId)
  }

  const dragOverItem = (event: DragEvent<HTMLButtonElement>, index: number): void => {
    if (!writable || draggingId === null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const box = event.currentTarget.getBoundingClientRect()
    setDropIndex(event.clientY < box.top + box.height / 2 ? index : index + 1)
  }

  const drop = (event: DragEvent<HTMLButtonElement>, index: number): void => {
    event.preventDefault()
    if (!writable || draggingId === null) {
      finishDrag()
      return
    }
    const box = event.currentTarget.getBoundingClientRect()
    const from = document.pages.findIndex((page) => page.id === draggingId)
    let target = event.clientY < box.top + box.height / 2 ? index : index + 1
    if (from >= 0) {
      if (target > from) target -= 1
      target = Math.min(Math.max(target, 0), document.pages.length - 1)
      if (target !== from) onReorder(draggingId, target)
    }
    finishDrag()
  }

  return (
    <ol
      ref={listRef}
      className={styles.rail}
      aria-label="页面缩略图"
      data-smoke="page-rail"
      onDragLeave={(event) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        setDropIndex(null)
      }}
      onDragOver={(event) => {
        if (writable && draggingId !== null) event.preventDefault()
      }}
    >
      {virtualizer.getVirtualItems().map((row) => {
        const page = document.pages[row.index]
        if (page === undefined) return null
        const index = row.index
        return (
        <li
          key={page.id}
          className={styles.item}
          style={{
            ...frameStyle,
            position: 'absolute',
            top: row.start,
            left: '50%',
            transform: 'translateX(-50%)'
          }}
          data-drop-before={dropIndex === index ? 'true' : undefined}
          data-drop-after={dropIndex === document.pages.length && index === document.pages.length - 1 ? 'true' : undefined}
        >
          <button
            type="button"
            className={`${styles.thumb} ${pageIndex === index ? styles.active : ''}`}
            aria-current={pageIndex === index ? 'page' : undefined}
            aria-label={`第 ${index + 1} 页`}
            onClick={() => onSelect(index)}
            draggable={writable}
            onDragStart={(event) => startDrag(event, page.id)}
            onDragOver={(event) => dragOverItem(event, index)}
            onDrop={(event) => drop(event, index)}
            onDragEnd={finishDrag}
            data-smoke="page-thumb"
            data-page-index={index}
          >
            <span className={styles.number} aria-hidden="true">
              {index + 1}
            </span>
            <span className={styles.frame}>
              <span className={styles.scaled}>
                <FreePage
                  document={document}
                  page={page}
                  pageNumber={index + 1}
                  imageDir={PROJECT_DIRS.thumbnails}
                  imageVersion={imageVersion}
                />
              </span>
            </span>
          </button>
        </li>
        )
      })}
    </ol>
  )
}

/** 页多时只渲染可见缩略图：页面数只影响滚动高度，不影响 DOM 规模 */
export const PageRail = memo(PageRailImpl)
