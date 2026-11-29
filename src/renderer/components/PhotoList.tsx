import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent
} from '@dnd-kit/core'
import { useVirtualizer } from '@tanstack/react-virtual'
import { PHOTO_LIST, PZFILE_ROOT_PROJECT, PROJECT_DIRS } from '@shared/domain/constants'
import { derivedPath } from '@shared/domain/project/derivedFiles'
import { descriptionSummary } from '@shared/domain/project/description'
import {
  autoSortPhotos,
  countPhotosWithoutTime,
  movePhotoInDocument,
  sameOrder,
  sortPhotosInDocument,
  type PhotoSortBy,
  type PhotoSortSpec,
  type SortDirection
} from '@shared/domain/project/ordering'
import type { PageItem, PhotoItem } from '@shared/domain/project/schema'
import { countCharacters } from '@shared/domain/project/schema'
import { userReason } from '@shared/domain/userError'
import { pzfileUrl } from '@shared/fs/pzfileUrl'
import { cancelDerived, ensureThumbnails, onDerivedProgress } from '../api/derived'
import { useTemplate } from '../hooks/useTemplate'
import { applyDocumentCommand, runRemovePhotos, runToggleStarred } from '../store/documentCommands'
import { useEditorUi } from '../store/editorUi'
import { useProjectSession } from '../store/projectSession'
import { ConfirmDialog } from './ConfirmDialog'
import styles from './PhotoList.module.css'

/**
 * 照片列表（需求文档 FR-PHOTO-02、FR-ORDER-01/02）：只显示缩略图档、只渲染可见行，
 * 顺序变更一律经命令入口落盘（AGENTS.md §4.3、总体设计稿 D-09）。
 *
 * 对外没有 props：文档、选中项与只读降级都来自 store，调用方只管把它放进左栏。
 */

const SORT_BY_LABEL: Record<PhotoSortBy, string> = { takenAt: '拍摄时间', fileName: '文件名' }
const SORT_DIRECTION_LABEL: Record<SortDirection, string> = { asc: '升序', desc: '降序' }

/** 没有会话时的空列表：稳定的空引用，免得每次渲染都让 memo 失效 */
const NO_PHOTOS: PhotoItem[] = []

/** 每张照片被多少页引用：从 `pages` 现算，不落第二份状态（AGENTS.md §4.3） */
function usageByPhoto(pages: readonly PageItem[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const page of pages) {
    for (const slot of page.slots) {
      if (slot.photoId === null) continue
      counts.set(slot.photoId, (counts.get(slot.photoId) ?? 0) + 1)
    }
  }
  return counts
}

export function PhotoList() {
  const session = useProjectSession((state) => state.session)
  const selectedId = useEditorUi((state) => state.selectedPhotoId)
  const selectPhoto = useEditorUi((state) => state.selectPhoto)
  const cacheEpoch = useEditorUi((state) => state.cacheEpoch)
  const removePhotoRequest = useEditorUi((state) => state.removePhotoRequest)
  const photos = useMemo(() => session?.document.photos ?? NO_PHOTOS, [session])
  const writable = session !== null && session.readOnlyReason === null
  const { template } = useTemplate(session?.document.layout.templateId)

  // 补齐缩略图只认照片身份：文档对象会因裁切/锁定等操作换引用，但照片清单没变就不该重跑
  const photosRef = useRef(photos)
  photosRef.current = photos
  const photosKey = photos.map((photo) => `${photo.id}:${photo.fileName}`).join('\n')

  const [spec, setSpec] = useState<PhotoSortSpec>({ by: 'takenAt', direction: 'asc' })
  const [notice, setNotice] = useState<string | null>(null)
  /** 确认框只对"用户点了自动排序且顺序确实会变"打开，执行用的是这份快照 */
  const [pendingSort, setPendingSort] = useState<PhotoSortSpec | null>(null)
  const [pendingRemove, setPendingRemove] = useState<PhotoItem | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [overIndex, setOverIndex] = useState<number | null>(null)
  const [thumbVersion, setThumbVersion] = useState(0)
  const [thumbProgress, setThumbProgress] = useState<{ done: number; total: number } | null>(null)
  const consumedRemoveRef = useRef(removePhotoRequest)

  const scrollRef = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: photos.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => PHOTO_LIST.rowHeightPx,
    overscan: PHOTO_LIST.overscan
  })
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  const missingIds = useMemo(() => new Set(session?.missingPhotoIds ?? []), [session])
  const usage = useMemo(() => usageByPhoto(session?.document.pages ?? []), [session])
  const selectedIndex = photos.findIndex((photo) => photo.id === selectedId)

  // 缩略图缺失即重建（T4-CACHE、FR-PHOTO-06）：批量清理缓存或换项目后由这里补齐，
  // 只读会话不生成缓存（AGENTS.md §3.6）；进度走事件流，界面不轮询。
  useEffect(() => {
    const root = session?.root
    if (root === undefined || !writable || photosKey === '') return
    const requestId = crypto.randomUUID()
    let active = true
    const stop = onDerivedProgress((progress) => {
      if (progress.tier !== 'thumb' || progress.requestId !== requestId) return
      if (active) setThumbProgress({ done: progress.done, total: progress.total })
    })
    setThumbProgress({ done: 0, total: photosRef.current.length })
    void ensureThumbnails({
      requestId,
      root,
      photos: photosRef.current.map((photo) => ({ id: photo.id, fileName: photo.fileName }))
    })
      .then((result) => {
        if (!active) return
        setThumbProgress(null)
        if (result.kind === 'done') {
          // 首轮取图可能已经 404，递增版本让 `<img>` 重新请求
          setThumbVersion((version) => version + 1)
          if (result.failures.length > 0) {
            setNotice(`有 ${result.failures.length} 张照片的缩略图生成失败：${result.failures[0]?.reason ?? ''}`)
          }
        }
      })
      .catch((error: unknown) => {
        if (!active) return
        setThumbProgress(null)
        setNotice(`缩略图补齐失败：${userReason(error)}`)
      })
    return () => {
      active = false
      stop()
      void cancelDerived(requestId, 'thumb')
    }
  }, [session?.root, writable, photosKey, cacheEpoch])

  // `Delete` 与行内按钮共用一个确认框：消费意图后只弹一次
  useEffect(() => {
    if (removePhotoRequest === consumedRemoveRef.current) return
    consumedRemoveRef.current = removePhotoRequest
    if (!writable) return
    const target = photos.find((photo) => photo.id === useEditorUi.getState().selectedPhotoId)
    if (target !== undefined) setPendingRemove(target)
  }, [removePhotoRequest, photos, writable])

  // 键盘连续移动时别让选中项跑出视野（FR-ORDER-01 的可访问性前提）
  useEffect(() => {
    const range = virtualizer.range
    if (selectedIndex < 0 || range === null) return
    if (selectedIndex < range.startIndex || selectedIndex > range.endIndex) {
      virtualizer.scrollToIndex(selectedIndex, { align: 'auto' })
    }
  }, [selectedIndex, virtualizer])

  const stopDrag = useCallback((): void => {
    setActiveId(null)
    setOverIndex(null)
  }, [])

  const onDragStart = useCallback((event: DragStartEvent): void => {
    setActiveId(String(event.active.id))
  }, [])

  const onDragOver = useCallback((event: DragOverEvent): void => {
    setOverIndex(event.over === null ? null : Number(event.over.id))
  }, [])

  const onDragEnd = useCallback(
    (event: DragEndEvent): void => {
      const over = event.over
      stopDrag()
      if (over === null) return
      const from = photos.findIndex((photo) => photo.id === event.active.id)
      if (from < 0) return
      const to = Number(over.id)
      const moved = photos[from]
      setNotice(
        applyDocumentCommand((document) => movePhotoInDocument(document, from, to), {
          label: `移动「${moved?.fileName ?? '照片'}」`
        })
          ? `第 ${from + 1} 张已移到第 ${to + 1} 张的位置`
          : null
      )
    },
    [photos, stopDrag]
  )

  const requestSort = useCallback((): void => {
    const sorted = autoSortPhotos(photos, spec)
    if (sameOrder(photos, sorted)) {
      setNotice(`已经是按${SORT_BY_LABEL[spec.by]}${SORT_DIRECTION_LABEL[spec.direction]}的顺序`)
      return
    }
    setNotice(null)
    setPendingSort(spec)
  }, [photos, spec])

  const applySort = useCallback((): void => {
    if (pendingSort === null) return
    const label = `已按${SORT_BY_LABEL[pendingSort.by]}${SORT_DIRECTION_LABEL[pendingSort.direction]}重排 ${photos.length} 张`
    const withoutTime = countPhotosWithoutTime(photos)
    if (
      applyDocumentCommand((document) => sortPhotosInDocument(document, pendingSort), {
        label: `按${SORT_BY_LABEL[pendingSort.by]}排序`
      })
    ) {
      setNotice(withoutTime > 0 ? `${label}，其中 ${withoutTime} 张读不出拍摄时间排在最后` : label)
    }
    setPendingSort(null)
  }, [pendingSort, photos])

  const toggleStar = useCallback((photo: PhotoItem): void => {
    runToggleStarred(photo.id)
  }, [])

  const removeConfirmed = useCallback((): void => {    const target = pendingRemove
    setPendingRemove(null)
    if (target === null) return
    if (template === null) {
      setNotice('版面模板还没准备好，暂时无法移除照片，请稍后重试')
      return
    }
    const outcome = runRemovePhotos([target.id], template)
    if (outcome.kind === 'removed') {
      if (useEditorUi.getState().selectedPhotoId === target.id) selectPhoto(null)
      setNotice(`已移除「${target.fileName}」，未锁定的页已重新排版；可用 Ctrl+Z 撤销`)
    } else if (outcome.kind === 'refused') {
      setNotice(outcome.reason)
    }
  }, [pendingRemove, template, selectPhoto])

  if (session === null) return <p className={styles.hint}>先打开项目文件夹</p>

  const withoutTime = countPhotosWithoutTime(photos)
  const activePhoto = photos.find((photo) => photo.id === activeId) ?? null

  return (
    <div className={styles.shell}>
      <div className={styles.toolbar} data-smoke="photo-sort-bar">
        <div className={styles.group} role="group" aria-label="排序依据">
          {(Object.keys(SORT_BY_LABEL) as PhotoSortBy[]).map((by) => (
            <button
              key={by}
              type="button"
              className={spec.by === by ? styles.on : undefined}
              aria-pressed={spec.by === by}
              onClick={() => setSpec((current) => ({ ...current, by }))}
              data-smoke={`sort-by-${by}`}
            >
              {SORT_BY_LABEL[by]}
            </button>
          ))}
        </div>
        <div className={styles.group} role="group" aria-label="排序方向">
          {(Object.keys(SORT_DIRECTION_LABEL) as SortDirection[]).map((direction) => (
            <button
              key={direction}
              type="button"
              className={spec.direction === direction ? styles.on : undefined}
              aria-pressed={spec.direction === direction}
              onClick={() => setSpec((current) => ({ ...current, direction }))}
              data-smoke={`sort-direction-${direction}`}
            >
              {SORT_DIRECTION_LABEL[direction]}
            </button>
          ))}
        </div>
        <button type="button" onClick={requestSort} disabled={!writable || photos.length < 2} data-smoke="sort-apply">
          自动排序
        </button>
      </div>

      {notice !== null && (
        <p className={styles.notice} data-smoke="sort-notice">
          {notice}
        </p>
      )}
      {thumbProgress !== null && (
        <p className={styles.notice} data-smoke="thumb-status">
          {`正在补齐缩略图 ${thumbProgress.done} / ${thumbProgress.total}`}
        </p>
      )}

      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={stopDrag}
      >
        <div ref={scrollRef} className={styles.scroll} data-smoke="photo-list">
          <ul className={styles.canvas} style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((row) => {
              const photo = photos[row.index]
              if (photo === undefined) return null
              return (
                <PhotoRow
                  key={photo.id}
                  photo={photo}
                  index={row.index}
                  top={row.start}
                  selected={photo.id === selectedId}
                  missing={missingIds.has(photo.id)}
                  pageCount={usage.get(photo.id) ?? 0}
                  dragging={photo.id === activeId}
                  insertTarget={overIndex === row.index && activeId !== photo.id}
                  writable={writable}
                  thumbVersion={thumbVersion}
                  onSelect={selectPhoto}
                  onToggleStar={toggleStar}
                  onRemove={setPendingRemove}
                />
              )
            })}
          </ul>
          {photos.length === 0 && (
            <p className={styles.hint}>还没有照片，导入后在这里拖拽或用 Alt+↑/↓ 调整顺序</p>
          )}
        </div>
        <DragOverlay>
          {activePhoto === null ? null : <Ghost photo={activePhoto} index={photos.indexOf(activePhoto)} />}
        </DragOverlay>
      </DndContext>

      <ConfirmDialog
        open={pendingSort !== null}
        title="自动排序会覆盖手动顺序"
        description={
          pendingSort === null ? null : (
            <>
              <p>
                {`将按${SORT_BY_LABEL[pendingSort.by]}${SORT_DIRECTION_LABEL[pendingSort.direction]}重排全部 ${photos.length} 张照片，你手动调整过的顺序会被覆盖。`}
                可以用 Ctrl+Z 撤销这次改动。
              </p>
              {pendingSort.by === 'takenAt' && withoutTime > 0 && (
                <p>{`另有 ${withoutTime} 张读不出拍摄时间，将按导入顺序排在最后。`}</p>
              )}
            </>
          )
        }
        confirmLabel="开始排序"
        onConfirm={applySort}
        onCancel={() => setPendingSort(null)}
      />

      <ConfirmDialog
        open={pendingRemove !== null}
        title="移除照片"
        description={
          pendingRemove === null ? null : (
            <>
              <p>
                {`将从项目里移除「${pendingRemove.fileName}」`}
                {countCharacters(pendingRemove.description) > 0
                  ? `，它的 ${countCharacters(pendingRemove.description)} 字描述也会一并移除。`
                  : '。'}
              </p>
              <p>
                项目内的照片拷贝会在关闭项目时移入系统回收站，你源文件夹里的原文件不会被动。可以用 Ctrl+Z
                撤销这次移除。
              </p>
            </>
          )
        }
        confirmLabel="移除"
        onConfirm={removeConfirmed}
        onCancel={() => setPendingRemove(null)}
      />
    </div>
  )
}

interface RowProps {
  photo: PhotoItem
  index: number
  top: number
  selected: boolean
  missing: boolean
  pageCount: number
  dragging: boolean
  insertTarget: boolean
  writable: boolean
  thumbVersion: number
  onSelect(photoId: string): void
  onToggleStar(photo: PhotoItem): void
  onRemove(photo: PhotoItem): void
}

function PhotoRow(props: RowProps) {
  const { photo, index, top, selected, missing, pageCount, dragging, insertTarget, writable, thumbVersion, onSelect, onToggleStar, onRemove } =
    props
  const drag = useDraggable({ id: photo.id, disabled: !writable })
  const drop = useDroppable({ id: index, disabled: !writable })
  const { setNodeRef: setDragNodeRef } = drag
  const { setNodeRef: setDropNodeRef } = drop

  // 拖拽测量的节点必须是整行（幽灵跟行同尺寸），激活只在手柄上，所以两个 ref 挂在同一个节点
  const setNodeRef = useCallback(
    (node: HTMLLIElement | null) => {
      setDragNodeRef(node)
      setDropNodeRef(node)
    },
    [setDragNodeRef, setDropNodeRef]
  )

  return (
    <li
      ref={setNodeRef}
      className={[styles.row, selected && styles.selected, dragging && styles.dragging, insertTarget && styles.target].filter(Boolean).join(' ')}
      style={{ top, height: PHOTO_LIST.rowHeightPx }}
      data-photo-index={index}
      data-photo-id={photo.id}
      data-photo-name={photo.fileName}
    >
      <button
        type="button"
        className={styles.handle}
        {...drag.attributes}
        {...drag.listeners}
        aria-label={`拖动第 ${index + 1} 张`}
        data-smoke="photo-handle"
      />
      <button type="button" className={styles.pick} onClick={() => onSelect(photo.id)} aria-pressed={selected} data-smoke="photo-pick">
        <RowBody photo={photo} index={index} missing={missing} pageCount={pageCount} thumbVersion={thumbVersion} />
      </button>
      <button
        type="button"
        className={[styles.star, photo.starred === true && styles.starOn].filter(Boolean).join(' ')}
        onClick={() => onToggleStar(photo)}
        disabled={!writable}
        aria-pressed={photo.starred === true}
        aria-label={
          photo.starred === true ? `取消「${photo.fileName}」的重点标记` : `把「${photo.fileName}」标记为重点`
        }
        title={photo.starred === true ? '取消重点标记' : '标记为重点'}
        data-smoke="photo-star"
      >
        ★
      </button>
      <button
        type="button"
        className={styles.remove}
        onClick={() => onRemove(photo)}
        disabled={!writable}
        aria-label={`移除「${photo.fileName}」`}
        title="移除照片"
        data-smoke="photo-remove"
      />
    </li>
  )
}

/** 一行的内容（FR-PHOTO-02）：序号 · 缩略图 · 文件名与描述首行摘要 · 徽标 */
function RowBody({
  photo,
  index,
  missing,
  pageCount,
  thumbVersion
}: Pick<RowProps, 'photo' | 'index' | 'missing' | 'pageCount' | 'thumbVersion'>) {
  const summary = descriptionSummary(photo.description, PHOTO_LIST.summaryMaxChars)
  return (
    <>
      <span className={styles.order}>{index + 1}</span>
      <Thumbnail photo={photo} version={thumbVersion} />
      <span className={styles.meta}>
        <span className={styles.name} title={photo.fileName}>
          {photo.fileName}
        </span>
        <span className={summary === '' ? styles.empty : styles.summary}>{summary === '' ? '（无描述）' : summary}</span>
      </span>
      <span className={styles.badges}>
        {photo.starred === true && <em className={styles.badge}>重点</em>}
        {missing && <em className={styles.badgeWarn}>缺失</em>}
        {pageCount > 0 && <em className={styles.badgePage}>{`${pageCount} 页`}</em>}
      </span>
    </>
  )
}

/** 拖拽时跟随指针的幽灵：只表达"这是哪一张"，不重复一行的交互 */
function Ghost({ photo, index }: { photo: PhotoItem; index: number }) {
  return (
    <div className={styles.ghost} data-smoke="photo-ghost">
      <span className={styles.order}>{index + 1}</span>
      <Thumbnail photo={photo} version={0} />
      <span className={styles.name}>{photo.fileName}</span>
    </div>
  )
}

/**
 * 缩略图只取 `thumbnails/` 档（AGENTS.md §4.9）。文件缺失时留占位不显示破图，
 * 由列表的补齐任务重建；`version` 变化时换查询串让浏览器重新取一次（FR-PHOTO-06）。
 */
function Thumbnail({ photo, version }: { photo: PhotoItem; version: number }) {
  const url = pzfileUrl(PZFILE_ROOT_PROJECT, derivedPath(PROJECT_DIRS.thumbnails, photo.id))
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [version])
  if (url === null || failed) return <span className={styles.thumb} />
  return (
    <span className={styles.thumb}>
      <img
        key={version}
        className={styles.thumbImage}
        src={`${url}?v=${version}`}
        alt=""
        width={PHOTO_LIST.thumbEdgePx}
        height={PHOTO_LIST.thumbEdgePx}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    </span>
  )
}
