import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { computeLayout, sameLayout, type LayoutReport } from '@shared/domain/layout/computeLayout'
import { CSS_PX_PER_MM, DERIVED_TIERS, EDITOR_PREVIEW, PAGE_SIZES } from '@shared/domain/constants'
import { setPageLocked, setSlotFocus } from '@shared/domain/project/pages'
import type { PageItem } from '@shared/domain/project/schema'
import type { Pattern, RectMm } from '@shared/domain/template/schema'
import { userReason } from '@shared/domain/userError'
import { MagazineDocumentPage, MagazineFonts } from '@shared/magazine'
import { cancelDerived, ensurePreviews, onDerivedProgress } from '../api/derived'
import { useTemplate } from '../hooks/useTemplate'
import { applyDocumentCommand, runAutoLayout, runMovePage, runRemovePage, runSwitchPagePattern } from '../store/documentCommands'
import { useEditorUi } from '../store/editorUi'
import { useProjectSession } from '../store/projectSession'
import { ConfirmDialog } from './ConfirmDialog'
import { ExportDialog } from './ExportDialog'
import styles from './PreviewPanel.module.css'

/**
 * 页面预览（需求文档 FR-PREVIEW-01/02/03/04）：单页编辑视图，缩放只改 `transform`，
 * 版面本身仍是 `shared/magazine` 的唯一实现 —— 预览与导出因此共用同一份 DOM 与 CSS（D-04）。
 *
 * 写通路只有一条：裁切视点、锁定、自动排版、换版式全部经 `documentCommands`，
 * 组件不自己改文档，也不自己拼落盘路径（D-20、AGENTS.md §4.3）。
 */

type PreviewStatus =
  | { kind: 'idle' }
  | { kind: 'working'; total: number; done: number }
  | { kind: 'ready'; failures: number }
  | { kind: 'error'; reason: string }

interface Badge {
  key: string
  label: string
  reason: string
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

const rectStyle = (rect: RectMm): CSSProperties => ({
  left: `${rect.x}mm`,
  top: `${rect.y}mm`,
  width: `${rect.w}mm`,
  height: `${rect.h}mm`
})

/** 页角状态（FR-PREVIEW-04）：点一下就把原因说清楚，不让用户对着标记猜 */
function badgesFor(page: PageItem, pattern: Pattern | undefined, missingIds: readonly string[]): Badge[] {
  const missing = new Set(missingIds)
  const badges: Badge[] = []
  if (page.locked) {
    badges.push({ key: 'locked', label: '已锁定', reason: '这一页不参与自动排版，位置和内容保持不动' })
  }
  if (pattern === undefined) {
    badges.push({
      key: 'pattern',
      label: '版式缺失',
      reason: `当前模板里找不到版式「${page.patternId}」，请换版式或重新排版`
    })
  }
  const clipped = page.texts.filter((text) => text.overflowApplied === 'clip').length
  if (clipped > 0) {
    badges.push({
      key: 'clip',
      label: `文字截断 ${clipped} 处`,
      reason: '本页文字超出容量已截断，导出摘要会列出这些页；可缩短描述或换长文版式'
    })
  }
  const missingOnPage = page.slots.filter((slot) => slot.photoId !== null && missing.has(slot.photoId)).length
  if (missingOnPage > 0) {
    badges.push({
      key: 'missing',
      label: `照片缺失 ${missingOnPage} 张`,
      reason: '原图不在项目的 photos/ 里，版面留空框；重新导入这些照片即可恢复'
    })
  }
  return badges
}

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

export function PreviewPanel() {
  const session = useProjectSession((state) => state.session)
  const document = session?.document
  const root = session?.root ?? null
  const readOnly = session !== null && session.readOnlyReason !== null
  const writable = session !== null && session.readOnlyReason === null
  const photos = document?.photos ?? []

  // 版式会话变化时也要重跑补齐，但拖裁切视点会让 `document` 换对象，这里只认照片身份
  const photosRef = useRef(photos)
  photosRef.current = photos
  const photosKey = photos.map((photo) => `${photo.id}:${photo.fileName}`).join('\n')
  const templateId = document?.layout.templateId

  const { template, error: templateError } = useTemplate(templateId)
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>({ kind: 'idle' })
  const [imageVersion, setImageVersion] = useState(0)

  const [requestedIndex, setRequestedIndex] = useState(0)
  const [selectedSlot, setSelectedSlot] = useState<number | null>(null)
  const [focusDraft, setFocusDraft] = useState<{ x: number; y: number } | null>(null)
  const [zoom, setZoom] = useState<number>(EDITOR_PREVIEW.zoom)
  const [jumpValue, setJumpValue] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmRemovePage, setConfirmRemovePage] = useState(false)
  const [pendingReport, setPendingReport] = useState<LayoutReport | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const previewIntent = useEditorUi((state) => state.previewIntent)
  const exportRequest = useEditorUi((state) => state.exportRequest)
  const cacheEpoch = useEditorUi((state) => state.cacheEpoch)
  const consumedIntentRef = useRef(0)
  const consumedExportRef = useRef(exportRequest)

  // 预览档按需补齐（FR-PREVIEW-01）：只读会话不生成缓存，进度走事件流
  useEffect(() => {
    if (root === null || readOnly || photosKey === '') {
      setPreviewStatus({ kind: 'idle' })
      return
    }
    const requestId = crypto.randomUUID()
    let active = true
    const stop = onDerivedProgress((progress) => {
      if (progress.tier !== 'preview') return
      if (active && progress.requestId === requestId) {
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
        if (result.kind === 'done') {
          setPreviewStatus({ kind: 'ready', failures: result.failures.length })
          if (result.failures.length > 0) {
            setNotice(`有 ${result.failures.length} 张照片的预览图生成失败：${result.failures[0]?.reason ?? ''}`)
          }
          // 首轮取图可能已经 404，换一个查询串让浏览器重新取一次
          setImageVersion((version) => version + 1)
        } else if (result.kind === 'refused') {
          setPreviewStatus({ kind: 'error', reason: result.reason })
        } else {
          setPreviewStatus({ kind: 'idle' })
        }
      })
      .catch((error: unknown) => {
        if (active) setPreviewStatus({ kind: 'error', reason: userReason(error) })
      })
    return () => {
      active = false
      stop()
      void cancelDerived(requestId, 'preview')
    }
  }, [root, readOnly, photosKey, cacheEpoch])

  const pageSizeKey = document?.layout.pageSize ?? 'A4-portrait'
  const frame = PAGE_SIZES[pageSizeKey]
  const pages = document?.pages ?? []
  const pageCount = pages.length
  const pageIndex = pageCount === 0 ? 0 : Math.min(requestedIndex, pageCount - 1)
  const page = pages[pageIndex]
  const pattern = template?.patterns.find((candidate) => candidate.id === page?.patternId)

  // 翻页或换版式后旧槽位选择不再成立
  useEffect(() => {
    setSelectedSlot(null)
    setFocusDraft(null)
    dragCleanupRef.current?.()
  }, [page?.id])

  // 组件卸载时把还在窗口上的拖拽监听摘掉
  useEffect(() => () => dragCleanupRef.current?.(), [])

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
  }, [fitToWindow])

  const gotoPage = useCallback(
    (next: number) => {
      setRequestedIndex(clamp(next, 0, Math.max(pageCount - 1, 0)))
    },
    [pageCount]
  )

  // 键位表的翻页/缩放意图（`←/→`、`Ctrl+ +/-`）：消费后记下序号，重复渲染不会重放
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

  // `Ctrl+E` 与顶栏按钮共用同一个导出对话框；只读会话不打开
  useEffect(() => {
    if (exportRequest === consumedExportRef.current) return
    consumedExportRef.current = exportRequest
    if (writable) setExportOpen(true)
  }, [exportRequest, writable])

  const jumpToPage = useCallback(() => {
    const target = Number(jumpValue)
    if (!Number.isFinite(target)) return
    gotoPage(Math.trunc(target) - 1)
    setJumpValue('')
  }, [gotoPage, jumpValue])

  const startDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, slotIndex: number) => {
      event.stopPropagation()
      if (page === undefined) return
      const box = event.currentTarget.parentElement?.getBoundingClientRect()
      if (box === undefined) return

      const pageId = page.id
      const commit = (clientX: number, clientY: number): void => {
        const focus = {
          x: clamp((clientX - box.left) / box.width, 0, 1),
          y: clamp((clientY - box.top) / box.height, 0, 1)
        }
        setFocusDraft(focus)
        applyDocumentCommand((current) => setSlotFocus(current, pageId, slotIndex, focus), {
          label: '调整裁切',
          // 拖动过程每帧都写回，合并成一步；换页或换槽位就是另一步
          mergeKey: `focus:${pageId}:${slotIndex}`
        })
      }

      setSelectedSlot(slotIndex)
      commit(event.clientX, event.clientY)

      const move = (moveEvent: PointerEvent): void => commit(moveEvent.clientX, moveEvent.clientY)
      const finish = (): void => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        dragCleanupRef.current = null
        setFocusDraft(null)
      }
      dragCleanupRef.current = finish
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    },
    [page]
  )

  const toggleLock = useCallback(() => {
    if (page === undefined) return
    applyDocumentCommand((current) => setPageLocked(current, page.id, !page.locked), {
      label: page.locked ? '解锁页面' : '锁定页面'
    })
  }, [page])

  /** 页面管理（FR-LAYOUT-05）：移动后让视图跟着被移动的这一页走 */
  const moveCurrentPage = useCallback(
    (delta: -1 | 1) => {
      if (page === undefined) return
      if (!runMovePage(page.id, delta)) return
      setRequestedIndex(clamp(pageIndex + delta, 0, Math.max(pageCount - 1, 0)))
      setNotice(delta < 0 ? '本页已上移，可 Ctrl+Z 撤销' : '本页已下移，可 Ctrl+Z 撤销')
    },
    [page, pageCount, pageIndex]
  )

  const removeCurrentPage = useCallback(() => {
    setConfirmRemovePage(false)
    if (page === undefined) return
    if (runRemovePage(page.id)) {
      setNotice('已删除本页；照片仍留在项目里，可以用 Ctrl+Z 撤销')
    }
  }, [page])

  const requestAutoLayout = useCallback(() => {
    if (document === undefined || template === null) return
    const plan = computeLayout(document, template)
    if (plan.report.blocker !== null) {
      setNotice(plan.report.blocker)
      return
    }
    // 已经就是当前顺序的排版结果时不弹确认框，免得用户确认了一件不会发生的事
    if (sameLayout(document, plan.pages)) {
      setNotice('版面已经是当前顺序的排版结果')
      return
    }
    setPendingReport(plan.report)
  }, [document, template])

  const applyAutoLayout = useCallback(() => {
    setPendingReport(null)
    if (template === null) return
    const outcome = runAutoLayout(template)
    if (outcome.kind === 'applied') {
      const { pages: laidPages, clippedPageCount } = outcome.report
      setNotice(
        clippedPageCount > 0
          ? `已排成 ${laidPages.length} 页，其中 ${clippedPageCount} 页有文字截断，需逐页处理`
          : `已排成 ${laidPages.length} 页`
      )
      setRequestedIndex(0)
    } else if (outcome.kind === 'unchanged') {
      setNotice('版面已经是当前顺序的排版结果')
    } else {
      setNotice(outcome.reason)
    }
  }, [template])

  const switchPattern = useCallback(
    (nextPatternId: string) => {
      if (nextPatternId === '' || page === undefined || template === null) return
      const name = template.patterns.find((candidate) => candidate.id === nextPatternId)?.name ?? nextPatternId
      const result = runSwitchPagePattern(page.id, nextPatternId, template)
      if (result.ok) {
        setNotice(
          result.displacedPhotoIds.length > 0
            ? `已换成「${name}」，${result.displacedPhotoIds.length} 张照片回到序列重排，本页已锁定`
            : `已换成「${name}」，本页已锁定`
        )
      } else {
        setNotice(result.reason)
      }
    },
    [page, template]
  )

  const badges = useMemo(
    () => (page === undefined ? [] : badgesFor(page, pattern, session?.missingPhotoIds ?? [])),
    [page, pattern, session?.missingPhotoIds]
  )

  const switchOptions = useMemo(() => {
    if (template === null || page === undefined || pattern === undefined || pattern.role === 'cover') return []
    return template.patterns.filter(
      (candidate) =>
        candidate.pageSize === pageSizeKey && candidate.role !== 'cover' && candidate.id !== page.patternId
    )
  }, [template, page, pattern, pageSizeKey])

  const status = statusText(previewStatus)
  const overlay =
    pattern === undefined || page === undefined ? null : (
      <div className={styles.slotLayer}>
        {pattern.slots.map((spec, index) => {
          const slot = page.slots[index]
          const selected = selectedSlot === index
          const focus = selected && focusDraft !== null ? focusDraft : slot?.focus
          return (
            <div
              key={index}
              role="button"
              tabIndex={0}
              aria-label={`第 ${index + 1} 个图位`}
              aria-pressed={selected}
              className={selected ? `${styles.slotBox} ${styles.slotSelected}` : styles.slotBox}
              style={rectStyle(spec.rect)}
              data-smoke={`preview-slot-${index}`}
              onPointerDown={() => setSelectedSlot(index)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') setSelectedSlot(index)
              }}
            >
              {selected && focus !== undefined ? (
                <span
                  className={styles.focusHandle}
                  style={{ left: `${focus.x * 100}%`, top: `${focus.y * 100}%` }}
                  title="拖动调整裁切视点"
                  data-smoke="preview-focus-handle"
                  onPointerDown={writable ? (event) => startDrag(event, index) : undefined}
                />
              ) : null}
            </div>
          )
        })}
      </div>
    )

  return (
    <section className={styles.panel} data-smoke="preview-panel">
      <div className={styles.toolbar}>
        <div className={styles.group}>
          <button
            type="button"
            onClick={() => gotoPage(pageIndex - 1)}
            disabled={pageCount === 0 || pageIndex === 0}
            data-smoke="preview-prev"
          >
            上一页
          </button>
          <span className={styles.counter} data-smoke="preview-page-counter">
            第 {pageCount === 0 ? 0 : pageIndex + 1} / {pageCount} 页
          </span>
          <button
            type="button"
            onClick={() => gotoPage(pageIndex + 1)}
            disabled={pageCount === 0 || pageIndex >= pageCount - 1}
            data-smoke="preview-next"
          >
            下一页
          </button>
        </div>

        <div className={styles.group}>
          <label className={styles.jumpLabel}>
            跳页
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
          </label>
          <button type="button" onClick={jumpToPage} disabled={pageCount === 0} data-smoke="preview-jump-go">
            前往
          </button>
        </div>

        <div className={styles.group}>
          <button
            type="button"
            onClick={() => setZoom((value) => clamp(value - EDITOR_PREVIEW.zoomStep, EDITOR_PREVIEW.minZoom, EDITOR_PREVIEW.maxZoom))}
            disabled={zoom <= EDITOR_PREVIEW.minZoom}
            data-smoke="preview-zoom-out"
          >
            缩小
          </button>
          <span className={styles.zoom} data-smoke="preview-zoom">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((value) => clamp(value + EDITOR_PREVIEW.zoomStep, EDITOR_PREVIEW.minZoom, EDITOR_PREVIEW.maxZoom))}
            disabled={zoom >= EDITOR_PREVIEW.maxZoom}
            data-smoke="preview-zoom-in"
          >
            放大
          </button>
          <button type="button" onClick={fitToWindow} data-smoke="preview-fit">
            适应窗口
          </button>
          <button type="button" onClick={() => setZoom(1)} data-smoke="preview-actual-size">
            实际大小
          </button>
        </div>

        <div className={styles.group}>
          <button
            type="button"
            onClick={requestAutoLayout}
            disabled={!writable || template === null || photos.length === 0}
            data-smoke="preview-auto-layout"
          >
            自动排版
          </button>
          {switchOptions.length > 0 && (
            <select
              className={styles.switch}
              value=""
              onChange={(event) => switchPattern(event.target.value)}
              disabled={!writable}
              data-smoke="preview-switch-pattern"
            >
              <option value="">换版式…</option>
              {switchOptions.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          )}
          {page !== undefined && (
            <button type="button" onClick={toggleLock} disabled={!writable} data-smoke="preview-lock">
              {page.locked ? '解除锁定' : '锁定本页'}
            </button>
          )}
          {page !== undefined && (
            <>
              <button
                type="button"
                onClick={() => moveCurrentPage(-1)}
                disabled={!writable || pageIndex === 0}
                data-smoke="preview-page-up"
              >
                上移本页
              </button>
              <button
                type="button"
                onClick={() => moveCurrentPage(1)}
                disabled={!writable || pageIndex >= pageCount - 1}
                data-smoke="preview-page-down"
              >
                下移本页
              </button>
              <button
                type="button"
                onClick={() => setConfirmRemovePage(true)}
                disabled={!writable}
                data-smoke="preview-page-delete"
              >
                删除本页
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setExportOpen(true)}
            disabled={!writable || template === null || pageCount === 0}
            data-smoke="export-open"
          >
            导出 PDF
          </button>
        </div>

        {status !== null && (
          <span className={styles.status} data-smoke="preview-status">
            {status}
          </span>
        )}
      </div>

      {badges.length > 0 && (
        <div className={styles.badges}>
          {badges.map((badge) => (
            <button
              key={badge.key}
              type="button"
              className={styles.badge}
              title={badge.reason}
              onClick={() => setNotice(badge.reason)}
              data-smoke={`preview-badge-${badge.key}`}
            >
              {badge.label}
            </button>
          ))}
        </div>
      )}

      {notice !== null && (
        <p className={styles.notice} data-smoke="preview-notice">
          {notice}
        </p>
      )}

      <div className={styles.stage} ref={stageRef} data-smoke="preview-stage">
        {session === null ? (
          <p className={styles.hint}>先打开项目文件夹</p>
        ) : templateError !== null ? (
          <p className={styles.error}>{templateError}</p>
        ) : template === null ? (
          <p className={styles.hint}>正在读取模板</p>
        ) : pageCount === 0 ? (
          <p className={styles.hint}>还没有页面，点上方「自动排版」生成初稿</p>
        ) : page === undefined || document === undefined ? (
          <p className={styles.hint}>这一页不存在，可能刚被重排，请翻页</p>
        ) : (
          <div
            className={styles.scaler}
            style={
              {
                '--pz-page-w': `${frame.widthMm}mm`,
                '--pz-page-h': `${frame.heightMm}mm`,
                '--pz-preview-zoom': zoom
              } as CSSProperties
            }
            data-smoke="preview-page"
          >
            <div className={styles.scaled}>
              <MagazineDocumentPage
                template={template}
                document={document}
                page={page}
                pageNumber={pageIndex + 1}
                imageDir={DERIVED_TIERS.preview}
                imageVersion={imageVersion}
                overlay={overlay}
              />
            </div>
          </div>
        )}
      </div>

      {template !== null && <MagazineFonts fonts={template.fonts} />}

      {template !== null && (
        <ExportDialog open={exportOpen} template={template} onClose={() => setExportOpen(false)} />
      )}

      <ConfirmDialog
        open={pendingReport !== null}
        title="自动排版会重排页面"
        description={
          pendingReport === null ? null : (
            <>
              <p>
                {`将按当前顺序排成 ${pendingReport.pages.length} 页`}
                {pendingReport.lockedPreserved > 0
                  ? `，其中 ${pendingReport.lockedPreserved} 页已锁定、保持不动。`
                  : '。'}
                可以用 Ctrl+Z 撤销这次改动。
              </p>
              {pendingReport.clippedPageCount > 0 && (
                <p>{`有 ${pendingReport.clippedPageCount} 页的文字会超出容量被截断，排版后请逐页处理。`}</p>
              )}
              {pendingReport.unplacedPhotoIds.length > 0 && (
                <p>{`有 ${pendingReport.unplacedPhotoIds.length} 张照片排不进版面，请减少照片或换模板。`}</p>
              )}
            </>
          )
        }
        confirmLabel="开始排版"
        onConfirm={applyAutoLayout}
        onCancel={() => setPendingReport(null)}
      />

      <ConfirmDialog
        open={confirmRemovePage}
        title="删除这一页"
        description={
          <p>
            {`第 ${pageIndex + 1} 页将从杂志里移除；页上的照片仍留在项目里，可以重新排版或换页放置。可以用 Ctrl+Z 撤销这次删除。`}
          </p>
        }
        confirmLabel="删除"
        onConfirm={removeCurrentPage}
        onCancel={() => setConfirmRemovePage(false)}
      />
    </section>
  )
}
