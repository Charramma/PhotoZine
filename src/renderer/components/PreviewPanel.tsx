import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import {
  CSS_PX_PER_MM,
  DERIVED_TIERS,
  EDITOR_PREVIEW,
  EDITOR_SNAP,
  LAYOUT_FONT_FAMILIES,
  PAGE_ELEMENTS
} from '@shared/domain/constants'
import { displayArea, pageFrame, ptToMm, snapTextCenterX } from '@shared/domain/page/geometry'
import { shootingInfoText } from '@shared/domain/photo/shootingInfo'
import type {
  DescriptionElement,
  PageElement,
  PhotoElement,
  ProjectDocument
} from '@shared/domain/project/schema'
import { userReason } from '@shared/domain/userError'
import { descriptionHtmlOf, FreePage, MagazineFonts } from '@shared/magazine'
import { cancelDerived, ensurePreviews, onDerivedProgress } from '../api/derived'
import { PHOTO_DRAG_MIME } from '../dragTypes'
import {
  runAddDescriptionElement,
  runAddPage,
  runMoveElement,
  runMovePage,
  runMovePageTo,
  runPlacePhoto,
  runRemoveElement,
  runRemovePage,
  runResizeDescription,
  runResizePhoto,
  runSetDescription,
  runSetDescriptionTypography
} from '../store/documentCommands'
import { useEditorUi } from '../store/editorUi'
import { useProjectSession } from '../store/projectSession'
import { ConfirmDialog } from './ConfirmDialog'
import { CanvasRulers } from './CanvasRulers'
import { ExportDialog } from './ExportDialog'
import { PageTextEditor, type PageTextEditorHandle, type TextFormatCommand } from './PageTextEditor'
import { PageRail } from './PageRail'
import styles from './PreviewPanel.module.css'

/**
 * 工作区（需求文档 FR-PREVIEW-01…04、FR-LAYOUT-01…05）：单页编辑视图。
 * 版面来自 `shared/magazine` 的唯一实现，预览与导出共用同一份 DOM 与 CSS（D-04）。
 *
 * 写通路只有一条：加页、拖照片、移动、缩放、字体、删元素全部经 `documentCommands`，
 * 组件不自己改文档，也不自己拼落盘路径（D-20、AGENTS.md §4.3）。
 */

type PreviewStatus =
  | { kind: 'idle' }
  | { kind: 'working'; total: number; done: number }
  | { kind: 'ready'; failures: number }
  | { kind: 'error'; reason: string }

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

const rectStyle = (rect: { x: number; y: number; w: number; h?: number }): CSSProperties => ({
  left: `${rect.x}mm`,
  top: `${rect.y}mm`,
  width: `${rect.w}mm`,
  ...(rect.h === undefined ? {} : { height: `${rect.h}mm` })
})

function statusText(status: PreviewStatus): string | null {
  switch (status.kind) {
    case 'idle':
      return null
    case 'working':
      return `正在准备预览图 ${status.done} / ${status.total}`
    case 'ready':
      return status.failures > 0 ? `${status.failures} 张照片的预览图缺失，版面留空框` : null
    case 'error':
      return `预览图准备失败：${status.reason}`
  }
}

const ICON_PATHS = {
  prev: 'M10.4 3.6 6 8l4.4 4.4',
  next: 'M5.6 3.6 10 8l-4.4 4.4',
  jump: 'M11.4 4v3.4a2.6 2.6 0 0 1-2.6 2.6H5.2M7.6 7.6 5 10l2.6 2.4',
  zoomOut: 'M4.4 8h7.2',
  zoomIn: 'M4.4 8h7.2M8 4.4v7.2',
  fit: 'M4 6.4V4h2.4M12 6.4V4H9.6M4 9.6V12h2.4M12 9.6V12H9.6',
  pageUp: 'M8 12.4V4M4.6 7.2 8 3.6l3.4 3.6',
  pageDown: 'M8 3.6V12M4.6 8.8 8 12.4l3.4-3.6',
  remove: 'M4.2 5.6h7.6M6.6 5.6V4.2h2.8v1.4M5.4 5.6l.4 6.8h4.4l.4-6.8',
  add: 'M8 4v8M4 8h8'
} as const

function Icon({ name }: { name: keyof typeof ICON_PATHS }) {
  return (
    <svg className={styles.icon} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={ICON_PATHS[name]} />
    </svg>
  )
}

type PhotoCorner = 'nw' | 'ne' | 'sw' | 'se'
/** 描述框只调宽度：左右两只边手柄，锚点是另一侧的边 */
type TextResizeSide = 'left' | 'right'

export function PreviewPanel() {
  const session = useProjectSession((state) => state.session)
  const document = session?.document
  const root = session?.root ?? null
  const readOnly = session !== null && session.readOnlyReason !== null
  const writable = session !== null && session.readOnlyReason === null
  const photos = document?.photos ?? []
  const missingPhotoIds = session?.missingPhotoIds ?? []

  const photosRef = useRef(photos)
  photosRef.current = photos
  const photosKey = photos.map((photo) => `${photo.id}:${photo.fileName}`).join('\n')

  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>({ kind: 'idle' })
  const [imageVersion, setImageVersion] = useState(0)
  const [requestedIndex, setRequestedIndex] = useState(0)
  const [zoom, setZoom] = useState<number>(EDITOR_PREVIEW.zoom)
  const [jumpValue, setJumpValue] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmRemovePage, setConfirmRemovePage] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [editingElementId, setEditingElementId] = useState<string | null>(null)
  /** 吸附命中时中轴线的位置（显示区 mm）；未命中为 null */
  const [snapGuideX, setSnapGuideX] = useState<number | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const gestureCleanupRef = useRef<(() => void) | null>(null)
  const textEditorRef = useRef<PageTextEditorHandle>(null)

  const selectedElement = useEditorUi((state) => state.selectedElement)
  const selectElement = useEditorUi((state) => state.selectElement)
  const clearElementSelection = useEditorUi((state) => state.clearElementSelection)
  const selectPhoto = useEditorUi((state) => state.selectPhoto)
  const previewIntent = useEditorUi((state) => state.previewIntent)
  const exportRequest = useEditorUi((state) => state.exportRequest)
  const removeElementRequest = useEditorUi((state) => state.removeElementRequest)
  const cacheEpoch = useEditorUi((state) => state.cacheEpoch)
  const consumedIntentRef = useRef(0)
  const consumedExportRef = useRef(exportRequest)
  const consumedRemoveRef = useRef(removeElementRequest)

  // 预览档按需补齐（FR-PREVIEW-01）：只读会话不生成缓存，进度走事件流
  useEffect(() => {
    if (root === null || readOnly || photosKey === '') {
      setPreviewStatus({ kind: 'idle' })
      return
    }
    const requestId = crypto.randomUUID()
    let active = true
    // 同 PhotoList：完成之后到达的进度事件必须忽略，否则进度条会停在半途
    let settled = false
    const stop = onDerivedProgress((progress) => {
      if (progress.tier !== 'preview') return
      if (active && !settled && progress.requestId === requestId) {
        setPreviewStatus({ kind: 'working', total: progress.total, done: progress.done })
      }
    })
    setPreviewStatus({ kind: 'working', total: photosRef.current.length, done: 0 })
    void ensurePreviews({
      requestId,
      root,
      photos: photosRef.current.map((photo) => ({ id: photo.id, fileName: photo.fileName }))
    })
      .then((result) => {
        if (!active) return
        settled = true
        stop()
        if (result.kind === 'done') {
          setPreviewStatus({ kind: 'ready', failures: result.failures.length })
          if (result.failures.length > 0) {
            setNotice(`有 ${result.failures.length} 张照片的预览图生成失败：${result.failures[0]?.reason ?? ''}`)
          }
          setImageVersion((version) => version + 1)
        } else if (result.kind === 'refused') {
          setPreviewStatus({ kind: 'error', reason: result.reason })
        } else {
          setPreviewStatus({ kind: 'idle' })
        }
      })
      .catch((error: unknown) => {
        if (!active) return
        settled = true
        stop()
        setPreviewStatus({ kind: 'error', reason: userReason(error) })
      })
    return () => {
      active = false
      stop()
      void cancelDerived(requestId, 'preview')
    }
  }, [root, readOnly, photosKey, cacheEpoch])

  const frame = pageFrame(document?.layout.orientation ?? 'portrait')
  const area = useMemo(
    () => displayArea(document?.layout ?? { orientation: 'portrait', marginsMm: { top: 0, right: 0, bottom: 0, left: 0 } }),
    [document?.layout]
  )
  const pages = document?.pages ?? []
  const pageCount = pages.length
  const railVisible = pageCount > 0
  const pageIndex = pageCount === 0 ? 0 : Math.min(requestedIndex, pageCount - 1)
  const page = pages[pageIndex]
  const pageId = page?.id

  const selection = page !== undefined && selectedElement?.pageId === page.id ? selectedElement : null
  const selected = page?.elements.find((element) => element.id === selection?.elementId)
  const editingElement = editingElementId === null ? undefined : page?.elements.find((element) => element.id === editingElementId)

  // 换页后编辑现场与正在进行的拖拽手势都不再成立
  useEffect(() => {
    setEditingElementId(null)
    gestureCleanupRef.current?.()
  }, [pageId])

  // 选择落在别的页（或页被删空）时，旧选择不再成立；同一页内的选中切换不打断就地编辑
  useEffect(() => {
    if (pageId === undefined) clearElementSelection()
    else if (selectedElement !== null && selectedElement.pageId !== pageId) clearElementSelection()
  }, [pageId, selectedElement, clearElementSelection])

  useEffect(() => () => gestureCleanupRef.current?.(), [])

  useEffect(() => {
    if (editingElementId === null) return
    const frameId = requestAnimationFrame(() => textEditorRef.current?.focus())
    return () => cancelAnimationFrame(frameId)
  }, [editingElementId])

  useEffect(() => {
    if (editingElementId === null) return
    if (selection?.elementId !== editingElementId) setEditingElementId(null)
  }, [editingElementId, selection?.elementId])

  const fitToWindow = useCallback(() => {
    const stage = stageRef.current
    if (stage === null) return
    const box = stage.getBoundingClientRect()
    const pageWidth = frame.widthMm * CSS_PX_PER_MM
    const pageHeight = frame.heightMm * CSS_PX_PER_MM
    const scale = Math.min(
      (box.width - EDITOR_PREVIEW.fitPaddingPx) / pageWidth,
      (box.height - EDITOR_PREVIEW.fitPaddingPx) / pageHeight
    )
    setZoom(clamp(scale, EDITOR_PREVIEW.minZoom, EDITOR_PREVIEW.maxZoom))
  }, [frame.heightMm, frame.widthMm])

  useEffect(() => {
    fitToWindow()
    // 缩略图栏出现/消失会改变画布可用宽度，需要重新适配一次；后续加页不打断用户缩放
  }, [fitToWindow, railVisible])

  const gotoPage = useCallback(
    (next: number) => {
      setRequestedIndex(clamp(next, 0, Math.max(pageCount - 1, 0)))
    },
    [pageCount]
  )

  useEffect(() => {
    if (previewIntent === null || previewIntent.seq === consumedIntentRef.current) return
    consumedIntentRef.current = previewIntent.seq
    if (previewIntent.kind === 'step') {
      gotoPage(pageIndex + previewIntent.delta)
    } else {
      setZoom((value) =>
        clamp(
          value + previewIntent.delta * EDITOR_PREVIEW.zoomStep,
          EDITOR_PREVIEW.minZoom,
          EDITOR_PREVIEW.maxZoom
        )
      )
    }
  }, [previewIntent, gotoPage, pageIndex])

  useEffect(() => {
    if (exportRequest === consumedExportRef.current) return
    consumedExportRef.current = exportRequest
    if (writable) setExportOpen(true)
  }, [exportRequest, writable])

  // `Delete` 先删版面元素；没有元素选中时才轮到素材区照片（键位表只发意图）
  useEffect(() => {
    if (removeElementRequest === consumedRemoveRef.current) return
    consumedRemoveRef.current = removeElementRequest
    if (selectedElement === null) return
    if (runRemoveElement(selectedElement.pageId, selectedElement.elementId)) {
      clearElementSelection()
      setEditingElementId(null)
      setNotice('已从本页删除该元素，可 Ctrl+Z 撤销')
    }
  }, [removeElementRequest, selectedElement, clearElementSelection])

  const jumpToPage = useCallback(() => {
    const trimmed = jumpValue.trim()
    // 空串与小数都不猜：跳页只接受明确的整数页码
    if (trimmed === '') return
    const target = Number(trimmed)
    if (!Number.isInteger(target)) return
    gotoPage(target - 1)
    setJumpValue('')
  }, [gotoPage, jumpValue])

  const areaElement = (): HTMLElement | null =>
    stageRef.current?.querySelector<HTMLElement>('[data-pz-display-area]') ?? null

  const pxPerMm = useCallback((): number => {
    const element = areaElement()
    if (element === null || area.w <= 0) return CSS_PX_PER_MM
    const width = element.getBoundingClientRect().width
    return width > 0 ? width / area.w : CSS_PX_PER_MM
  }, [area.w])

  const clearWorkspaceSelection = useCallback(() => {
    setEditingElementId(null)
    clearElementSelection()
    selectPhoto(null)
  }, [clearElementSelection, selectPhoto])

  const startMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>, element: PageElement) => {
      event.stopPropagation()
      if (page === undefined) return
      selectElement(page.id, element.id)
      if (!writable || editingElementId !== null) return

      const startX = event.clientX
      const startY = event.clientY
      const originX = element.rect.x
      const originY = element.rect.y
      const scale = pxPerMm()
      // 描述框吸附到同一张照片的中心：让照片与描述保持轴对称（EDITOR_SNAP）
      const pairedPhoto =
        element.kind === 'description'
          ? page.elements.find(
              (candidate): candidate is PhotoElement =>
                candidate.kind === 'photo' && candidate.photoId === element.photoId
            )
          : undefined
      const pairCenterX = pairedPhoto === undefined ? null : pairedPhoto.rect.x + pairedPhoto.rect.w / 2
      let moved = false
      const move = (moveEvent: PointerEvent): void => {
        // 死区按屏幕像素判定：换算成毫米会随缩放变化，缩小视图里会变得过于敏感
        const pxDx = moveEvent.clientX - startX
        const pxDy = moveEvent.clientY - startY
        if (!moved && Math.abs(pxDx) < EDITOR_PREVIEW.dragStartPx && Math.abs(pxDy) < EDITOR_PREVIEW.dragStartPx) return
        moved = true
        const dx = pxDx / scale
        const dy = pxDy / scale
        const position =
          pairCenterX === null
            ? { x: originX + dx, y: originY + dy }
            : snapTextCenterX(
                { x: originX + dx, y: originY + dy, w: element.rect.w },
                pairCenterX,
                EDITOR_SNAP.centerThresholdMm
              )
        // 只有真的对齐到照片中心才亮中轴线：拖动结果本身没变就不提示
        setSnapGuideX(pairCenterX !== null && position.x !== originX + dx ? pairCenterX : null)
        runMoveElement(page.id, element.id, position, `move:${page.id}:${element.id}`)
      }
      const finish = (): void => {
        setSnapGuideX(null)
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        gestureCleanupRef.current = null
      }
      gestureCleanupRef.current = finish
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    },
    [editingElementId, page, pxPerMm, selectElement, writable]
  )

  const startResize = useCallback(
    (event: ReactPointerEvent<HTMLElement>, element: PhotoElement, corner: PhotoCorner) => {
      event.stopPropagation()
      event.preventDefault()
      if (page === undefined || document === undefined) return
      selectElement(page.id, element.id)
      if (!writable) return

      const photo = document.photos.find((candidate) => candidate.id === element.photoId)
      const aspect = photo?.aspect ?? 1
      const startX = event.clientX
      const origin = element.rect
      const scale = pxPerMm()

      const move = (moveEvent: PointerEvent): void => {
        const dx = (moveEvent.clientX - startX) / scale
        // 角手柄按水平位移求宽度：高度由照片宽高比派生，纵向只影响上下锚点
        let width = corner === 'sw' || corner === 'nw' ? origin.w - dx : origin.w + dx
        width = Math.max(PAGE_ELEMENTS.photoMinWidthMm, width)
        const height = width / aspect
        const x = corner === 'sw' || corner === 'nw' ? origin.x + origin.w - width : origin.x
        const y = corner === 'ne' || corner === 'nw' ? origin.y + origin.h - height : origin.y
        runResizePhoto(page.id, element.id, { x, y, w: width }, `resize:${page.id}:${element.id}`)
      }
      const finish = (): void => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        gestureCleanupRef.current = null
      }
      gestureCleanupRef.current = finish
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    },
    [document, page, pxPerMm, selectElement, writable]
  )

  /**
   * 描述框宽度（FR-LAYOUT-03）：拖左边改宽度同时改 x，拖右边只改宽度；高度由内容决定，
   * 所以这里只像照片那样按水平位移求解，不参与纵向。
   */
  const startResizeText = useCallback(
    (event: ReactPointerEvent<HTMLElement>, element: DescriptionElement, side: TextResizeSide) => {
      event.stopPropagation()
      event.preventDefault()
      if (page === undefined) return
      selectElement(page.id, element.id)
      if (!writable) return

      const startX = event.clientX
      const origin = element.rect
      const scale = pxPerMm()

      const move = (moveEvent: PointerEvent): void => {
        const dx = (moveEvent.clientX - startX) / scale
        const width = side === 'left' ? origin.w - dx : origin.w + dx
        const x = side === 'left' ? origin.x + origin.w - width : origin.x
        runResizeDescription(page.id, element.id, { x, y: origin.y, w: width }, `resize-text:${page.id}:${element.id}`)
      }
      const finish = (): void => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        gestureCleanupRef.current = null
      }
      gestureCleanupRef.current = finish
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    },
    [page, pxPerMm, selectElement, writable]
  )

  const enterEditing = useCallback(
    (element: PageElement) => {
      if (page === undefined || element.kind !== 'description') return
      selectElement(page.id, element.id)
      setEditingElementId(element.id)
      setNotice(null)
    },
    [page, selectElement]
  )

  const addPage = useCallback(() => {
    const outcome = runAddPage()
    if (outcome.kind === 'applied') {
      setRequestedIndex(pages.length)
      clearElementSelection()
      setEditingElementId(null)
      setNotice('已新增空白页，把照片拖进来开始排版')
    } else {
      setNotice(outcome.reason)
    }
  }, [clearElementSelection, pages.length])

  const moveCurrentPage = useCallback(
    (delta: -1 | 1) => {
      if (page === undefined) return
      if (!runMovePage(page.id, delta)) return
      setRequestedIndex(clamp(pageIndex + delta, 0, Math.max(pageCount - 1, 0)))
      setNotice(delta < 0 ? '本页已上移，可 Ctrl+Z 撤销' : '本页已下移，可 Ctrl+Z 撤销')
    },
    [page, pageCount, pageIndex]
  )

  /** 缩略图拖拽排序：文档里的 pages 数组就是唯一顺序真值，视图跟着被拖的页走 */
  const reorderPage = useCallback(
    (pageId: string, targetIndex: number) => {
      if (!runMovePageTo(pageId, targetIndex)) return
      setRequestedIndex(clamp(targetIndex, 0, Math.max(pageCount - 1, 0)))
      setNotice('页面顺序已调整，可 Ctrl+Z 撤销')
    },
    [pageCount]
  )

  const removeCurrentPage = useCallback(() => {
    setConfirmRemovePage(false)
    if (page === undefined) return
    if (runRemovePage(page.id)) {
      setEditingElementId(null)
      setNotice('已删除本页；照片仍留在项目里，可以用 Ctrl+Z 撤销')
    }
  }, [page])

  const handleDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.preventDefault()
      if (page === undefined || !writable) return
      const photoId = event.dataTransfer.getData(PHOTO_DRAG_MIME)
      if (photoId === '') return
      const box = areaElement()?.getBoundingClientRect()
      if (box === undefined) return
      const scale = pxPerMm()
      const center = { x: (event.clientX - box.left) / scale, y: (event.clientY - box.top) / scale }
      if (runPlacePhoto(page.id, photoId, center)) {
        setNotice('照片已放入本页，可拖动位置、拉角缩放')
      }
    },
    [page, pxPerMm, writable]
  )

  const applyTextFormat = (command: TextFormatCommand) => {
    textEditorRef.current?.format(command)
  }

  const insertShootingInfo = () => {
    if (selected?.kind !== 'description' || document === undefined) return
    const photo = document.photos.find((candidate) => candidate.id === selected.photoId)
    const text = photo === undefined ? null : shootingInfoText(photo)
    if (text === null) return
    if (textEditorRef.current?.insertText(text) === false) {
      setNotice('插入拍摄信息会让描述超过字数上限，请先删减一些文字')
    }
  }

  const frameStyle = {
    '--pz-page-w': `${frame.widthMm}mm`,
    '--pz-page-h': `${frame.heightMm}mm`,
    '--pz-preview-zoom': zoom
  } as CSSProperties

  const status = statusText(previewStatus)
  const missingOnPage =
    page === undefined
      ? 0
      : new Set(
          page.elements
            .filter((element) => missingPhotoIds.includes(element.photoId))
            .map((element) => element.photoId)
        ).size

  const overlay =
    page === undefined || document === undefined ? null : (
      <div className={styles.editorLayer}>
        <div className={styles.canvasBackdrop} onPointerDown={clearWorkspaceSelection} data-smoke="preview-canvas" />
        <div className={styles.guide} aria-hidden="true" />
        {snapGuideX !== null && (
          <div
            className={styles.snapGuide}
            style={{ left: `${snapGuideX}mm` }}
            aria-hidden="true"
            data-smoke="snap-guide"
          />
        )}
        {page.elements.map((element) =>
          element.id === editingElementId ? null : (
            <ElementBox
              key={element.id}
              document={document}
              element={element}
              selected={selection?.elementId === element.id}
              writable={writable}
              onPointerDown={(event) => startMove(event, element)}
              onDoubleClick={() => enterEditing(element)}
              onResize={(event, corner) => {
                if (element.kind === 'photo') startResize(event, element, corner)
              }}
              onResizeText={(event, side) => {
                if (element.kind === 'description') startResizeText(event, element, side)
              }}
            />
          )
        )}
        {editingElement !== undefined && editingElement.kind === 'description' && document !== undefined && (
          <PageTextEditor
            ref={textEditorRef}
            elementId={editingElement.id}
            description={document.photos.find((photo) => photo.id === editingElement.photoId)?.description ?? { blocks: [] }}
            rect={editingElement.rect}
            fontFamily={editingElement.fontFamily}
            fontSizePt={editingElement.fontSizePt}
            writable={writable}
            onCommit={(next) => {
              runSetDescription(editingElement.photoId, next)
            }}
            onDone={() => setEditingElementId(null)}
            onOverflow={setNotice}
          />
        )}
      </div>
    )

  return (
    <section className={styles.panel} data-smoke="preview-panel">
      <div className={styles.toolbar}>
        <div className={styles.bar}>
          <button
            type="button"
            className={`${styles.action} ${styles.strongAction}`}
            onClick={addPage}
            disabled={!writable}
            data-smoke="preview-add-page"
          >
            <Icon name="add" />
            新增页面
          </button>

          <span className={styles.divider} aria-hidden="true" />

          {page !== undefined && (
            <>
              <button
                type="button"
                className={styles.iconButton}
                onClick={() => moveCurrentPage(-1)}
                disabled={!writable || pageIndex === 0}
                title="上移本页"
                aria-label="上移本页"
                data-smoke="preview-page-up"
              >
                <Icon name="pageUp" />
              </button>
              <button
                type="button"
                className={styles.iconButton}
                onClick={() => moveCurrentPage(1)}
                disabled={!writable || pageIndex >= pageCount - 1}
                title="下移本页"
                aria-label="下移本页"
                data-smoke="preview-page-down"
              >
                <Icon name="pageDown" />
              </button>
              <button
                type="button"
                className={`${styles.iconButton} ${styles.danger}`}
                onClick={() => setConfirmRemovePage(true)}
                disabled={!writable}
                title="删除本页（可撤销）"
                aria-label="删除本页"
                data-smoke="preview-page-delete"
              >
                <Icon name="remove" />
              </button>
            </>
          )}

          <div className={`${styles.group} ${styles.pushRight}`}>
            <button
              type="button"
              className={`${styles.action} ${styles.primary}`}
              onClick={() => setExportOpen(true)}
              disabled={!writable || pageCount === 0}
              data-smoke="export-open"
            >
              导出 PDF
            </button>
          </div>
        </div>

        {selected !== undefined && page !== undefined && (
          <div className={styles.formatBar} data-smoke="preview-element-tools">
            <span className={styles.elementLabel}>
              {selected.kind === 'photo' ? '照片' : '描述'}
              {selected.kind === 'description' && editingElementId !== selected.id ? '（双击编辑）' : ''}
            </span>
            {selected.kind === 'description' && (
              <>
                <select
                  className={styles.switch}
                  value={selected.fontFamily}
                  disabled={!writable}
                  aria-label="描述字体"
                  onChange={(event) =>
                    runSetDescriptionTypography(page.id, selected.id, {
                      fontFamily: event.target.value as DescriptionElement['fontFamily']
                    })
                  }
                  data-smoke="preview-font-family"
                >
                  {LAYOUT_FONT_FAMILIES.map((family) => (
                    <option key={family} value={family}>
                      {family}
                    </option>
                  ))}
                </select>
                <label className={styles.sizeField}>
                  字号
                  <input
                    type="number"
                    min={6}
                    max={36}
                    value={selected.fontSizePt}
                    disabled={!writable}
                    onChange={(event) =>
                      runSetDescriptionTypography(page.id, selected.id, {
                        fontSizePt: Number(event.target.value)
                      })
                    }
                    data-smoke="preview-font-size"
                  />
                  pt
                </label>
                <div className={styles.group} role="group" aria-label="文字样式">
                  {(
                    [
                      ['bold', '加粗'],
                      ['italic', '斜体'],
                      ['justifyLeft', '左对齐'],
                      ['justifyCenter', '居中'],
                      ['justifyRight', '右对齐']
                    ] as const
                  ).map(([command, label]) => (
                    <button
                      key={command}
                      type="button"
                      className={styles.action}
                      disabled={!writable || editingElementId !== selected.id}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyTextFormat(command)}
                      data-smoke={`preview-text-${command}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className={styles.action}
                  disabled={!writable || editingElementId !== selected.id}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={insertShootingInfo}
                  data-smoke="preview-insert-shooting"
                >
                  插入拍摄信息
                </button>
              </>
            )}
            {selected.kind === 'photo' &&
              !page.elements.some(
                (element) => element.kind === 'description' && element.photoId === selected.photoId
              ) && (
                <button
                  type="button"
                  className={styles.action}
                  disabled={!writable}
                  onClick={() => runAddDescriptionElement(page.id, selected.photoId)}
                  data-smoke="preview-add-description"
                >
                  添加描述
                </button>
              )}
            <button
              type="button"
              className={`${styles.action} ${styles.danger}`}
              disabled={!writable}
              onClick={() => {
                if (page === undefined) return
                if (runRemoveElement(page.id, selected.id)) {
                  clearElementSelection()
                  setEditingElementId(null)
                  setNotice('已从本页删除该元素，可 Ctrl+Z 撤销')
                }
              }}
              data-smoke="preview-remove-element"
            >
              删除元素
            </button>
          </div>
        )}

        {status !== null && (
          <span className={styles.status} data-smoke="preview-status">
            <span
              className={styles.statusDot}
              data-tone={
                previewStatus.kind === 'error' ? 'error' : previewStatus.kind === 'working' ? 'busy' : 'warn'
              }
              aria-hidden="true"
            />
            {status}
          </span>
        )}
      </div>

      {missingOnPage > 0 && (
        <div className={styles.badges}>
          <button
            type="button"
            className={styles.badge}
            onClick={() => setNotice('原图不在项目的 photos/ 里，版面留空框；重新导入这些照片即可恢复')}
          >
            {`照片缺失 ${missingOnPage} 张`}
          </button>
        </div>
      )}

      {notice !== null && (
        <p className={styles.notice} data-smoke="preview-notice">
          {notice}
        </p>
      )}

      <div className={styles.workspace}>
        {railVisible && document !== undefined && (
          <PageRail
            document={document}
            pageIndex={pageIndex}
            imageVersion={imageVersion}
            writable={writable}
            onSelect={gotoPage}
            onReorder={reorderPage}
          />
        )}

        <div
          className={styles.stage}
          ref={stageRef}
          onPointerDown={clearWorkspaceSelection}
          onDragOver={(event) => {
            if (writable) event.preventDefault()
          }}
          onDrop={handleDrop}
          data-smoke="preview-stage"
        >
          {session === null ? (
            <p className={styles.hint}>先打开项目文件夹</p>
          ) : document === undefined ? (
            <p className={styles.hint}>正在读取项目</p>
          ) : pageCount === 0 ? (
            <div className={styles.hint}>
              <p>还没有页面。</p>
              <p>点上方「新增页面」，再把左边的照片拖进来开始排版。</p>
            </div>
          ) : page === undefined ? (
            <p className={styles.hint}>这一页不存在，可能刚被删除，请翻页</p>
          ) : (
            <div
              className={styles.scaler}
              style={frameStyle}
              data-smoke="preview-page"
              ref={pageRef}
            >
              <div className={styles.scaled}>
                <FreePage
                  document={document}
                  page={page}
                  pageNumber={pageIndex + 1}
                  imageDir={DERIVED_TIERS.preview}
                  imageVersion={imageVersion}
                  hiddenElementIds={editingElementId === null ? undefined : new Set([editingElementId])}
                  overlay={overlay}
                />
              </div>
            </div>
          )}
        </div>
        {page !== undefined && document !== undefined && (
          <CanvasRulers stageRef={stageRef} pageRef={pageRef} widthMm={frame.widthMm} />
        )}
      </div>

      <div className={styles.footer}>
        <div className={styles.pager}>
          <div className={styles.segmented}>
            <button
              type="button"
              onClick={() => gotoPage(pageIndex - 1)}
              disabled={pageCount === 0 || pageIndex === 0}
              title="上一页（←）"
              aria-label="上一页"
              data-smoke="preview-prev"
            >
              <Icon name="prev" />
            </button>
            <span className={styles.counter} data-smoke="preview-page-counter">
              {'第 '}
              <strong className={styles.counterNow}>{pageCount === 0 ? 0 : pageIndex + 1}</strong>
              {` / ${pageCount} 页`}
            </span>
            <button
              type="button"
              onClick={() => gotoPage(pageIndex + 1)}
              disabled={pageCount === 0 || pageIndex >= pageCount - 1}
              title="下一页（→）"
              aria-label="下一页"
              data-smoke="preview-next"
            >
              <Icon name="next" />
            </button>
          </div>

          <div className={styles.jumpGroup}>
            <label className={styles.jumpLabel} title="输入页码，按 Enter 或右侧按钮跳转">
              跳至
              <input
                className={styles.jump}
                type="number"
                min={1}
                max={Math.max(pageCount, 1)}
                value={jumpValue}
                placeholder={pageCount === 0 ? '' : String(pageIndex + 1)}
                onChange={(event) => setJumpValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') jumpToPage()
                }}
                data-smoke="preview-jump"
              />
              页
            </label>
            <button
              type="button"
              className={styles.iconButton}
              onClick={jumpToPage}
              disabled={pageCount === 0}
              title="跳到这一页"
              aria-label="跳到这一页"
              data-smoke="preview-jump-go"
            >
              <Icon name="jump" />
            </button>
          </div>
        </div>

        <div className={styles.viewGroup}>
          <div className={styles.segmented}>
            <button
              type="button"
              onClick={() => setZoom((value) => clamp(value - EDITOR_PREVIEW.zoomStep, EDITOR_PREVIEW.minZoom, EDITOR_PREVIEW.maxZoom))}
              disabled={zoom <= EDITOR_PREVIEW.minZoom}
              title="缩小（Ctrl+-）"
              aria-label="缩小"
              data-smoke="preview-zoom-out"
            >
              <Icon name="zoomOut" />
            </button>
            <span className={styles.zoom} data-smoke="preview-zoom">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((value) => clamp(value + EDITOR_PREVIEW.zoomStep, EDITOR_PREVIEW.minZoom, EDITOR_PREVIEW.maxZoom))}
              disabled={zoom >= EDITOR_PREVIEW.maxZoom}
              title="放大（Ctrl+=）"
              aria-label="放大"
              data-smoke="preview-zoom-in"
            >
              <Icon name="zoomIn" />
            </button>
          </div>
          <button
            type="button"
            className={styles.iconButton}
            onClick={fitToWindow}
            title="适应窗口：把整页缩放到舞台大小"
            aria-label="适应窗口"
            data-smoke="preview-fit"
          >
            <Icon name="fit" />
          </button>
          <button
            type="button"
            className={styles.action}
            onClick={() => setZoom(1)}
            title="实际大小：回到 1:1 的比例"
            aria-label="实际大小"
            data-smoke="preview-actual-size"
          >
            1:1
          </button>
        </div>
      </div>

      <MagazineFonts />

      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} />

      <ConfirmDialog
        open={confirmRemovePage}
        title="删除这一页？"
        description="页面上的照片与描述仍留在素材区，之后可以重新拖回版面。可以用 Ctrl+Z 撤销。"
        confirmLabel="删除本页"
        onConfirm={removeCurrentPage}
        onCancel={() => setConfirmRemovePage(false)}
      />
    </section>
  )
}

interface ElementBoxProps {
  document: ProjectDocument
  element: PageElement
  selected: boolean
  writable: boolean
  onPointerDown(event: ReactPointerEvent<HTMLElement>): void
  onDoubleClick(): void
  onResize(event: ReactPointerEvent<HTMLElement>, corner: PhotoCorner): void
  onResizeText(event: ReactPointerEvent<HTMLElement>, side: TextResizeSide): void
}

/** 版面元素的编辑器叠加层：照片给四角手柄，描述给左右宽度手柄与双击入口 */
function ElementBox(props: ElementBoxProps) {
  const { document, element, selected, writable, onPointerDown, onDoubleClick, onResize, onResizeText } = props
  const className = `${styles.elementBox} ${selected ? styles.elementSelected : ''}`

  if (element.kind === 'photo') {
    return (
      <div
        className={`${className} ${styles.photoBox}`}
        style={rectStyle(element.rect)}
        role="button"
        tabIndex={0}
        aria-label="照片元素"
        aria-pressed={selected}
        onPointerDown={onPointerDown}
        data-smoke="preview-element"
        data-element-kind="photo"
      >
        {selected && writable && (
          <>
            {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
              <span
                key={corner}
                className={`${styles.handle} ${styles[`handle${corner.toUpperCase()}`]}`}
                title="拖动角点等比缩放"
                data-smoke={`preview-handle-${corner}`}
                onPointerDown={(event) => onResize(event, corner)}
              />
            ))}
          </>
        )}
      </div>
    )
  }

  const html = descriptionHtmlOf(document, element.photoId)
  return (
    <div
      className={`${className} ${styles.textBox}`}
      style={rectStyle(element.rect)}
      role="button"
      tabIndex={0}
      aria-label="描述元素"
      aria-pressed={selected}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      data-smoke="preview-element"
      data-element-kind="description"
    >
      {selected && writable && (
        <>
          {(['left', 'right'] as const).map((side) => (
            <span
              key={side}
              className={`${styles.handle} ${side === 'left' ? styles.handleW : styles.handleE}`}
              title="拖动调整描述宽度"
              data-smoke={`preview-text-handle-${side}`}
              onPointerDown={(event) => onResizeText(event, side)}
            />
          ))}
        </>
      )}
      {html === '' ? (
        <span className={styles.textPlaceholder} style={{ fontSize: `${ptToMm(element.fontSizePt)}mm` }}>
          双击写描述
        </span>
      ) : (
        <div
          className={`${styles.textMirror} pz-text`}
          style={{
            fontFamily: `"${element.fontFamily}"`,
            fontSize: `${ptToMm(element.fontSizePt)}mm`,
            lineHeight: PAGE_ELEMENTS.lineHeight
          }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
    </div>
  )
}
