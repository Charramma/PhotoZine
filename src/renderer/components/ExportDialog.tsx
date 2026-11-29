import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EXPORT_QUALITY, EXPORT_QUALITY_LABELS, type ExportQuality } from '@shared/domain/constants'
import { pdfMetadata } from '@shared/domain/export/metadata'
import { summarizeExport, type ExportSummary } from '@shared/domain/export/summary'
import type { Template } from '@shared/domain/template/schema'
import { userReason } from '@shared/domain/userError'
import type { ExportResult } from '@shared/ipc/contract'
import {
  cancelExport,
  getDefaultExportTarget,
  onExportProgress,
  openLastExport,
  pickExportPath,
  revealLastExport,
  startExport
} from '../api/export'
import { runSetExportSettings, runSetShowPageNumbers } from '../store/documentCommands'
import { useProjectSession } from '../store/projectSession'
import styles from './ExportDialog.module.css'

/**
 * 导出对话框（需求文档 FR-EXPORT-01/03/04）：摘要与警告全部从文档派生，
 * 画质/含封面/页码经 `documentCommands` 改文档（SSOT），进度走事件流，取消用 `AbortSignal`。
 */

type Phase =
  | { kind: 'idle' }
  | { kind: 'working'; stage: 'derive' | 'print'; done: number; total: number; label: string }
  | { kind: 'done'; result: Extract<ExportResult, { kind: 'done' }> }
  | { kind: 'cancelled' }
  | { kind: 'failed'; stage: string; reason: string }

const STAGE_LABEL: Record<string, string> = {
  preflight: '导出前检查',
  derive: '补齐派生图',
  print: '生成 PDF',
  merge: '合并页面',
  fonts: '检查字体',
  write: '写入文件'
}

const formatMb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)}MB`

interface ExportDialogProps {
  open: boolean
  template: Template
  onClose: () => void
}

export function ExportDialog({ open, template, onClose }: ExportDialogProps) {
  const session = useProjectSession((state) => state.session)
  const document = session?.document
  const root = session?.root ?? null
  const readOnly = session !== null && session.readOnlyReason !== null

  const dialogRef = useRef<HTMLDialogElement>(null)
  const requestRef = useRef<string | null>(null)
  const stopProgressRef = useRef<(() => void) | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [fileError, setFileError] = useState<string | null>(null)

  const working = phase.kind === 'working'

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog === null) return
    if (open && !dialog.open) {
      dialog.showModal()
      setFileError(null)
    }
    if (!open && dialog.open) dialog.close()
  }, [open])

  const projectName = document?.meta.name

  useEffect(() => {
    if (!open || root === null || projectName === undefined) return
    let active = true
    setPhase({ kind: 'idle' })
    void getDefaultExportTarget(root, projectName)
      .then((result) => {
        if (active) setTarget(result.path)
      })
      .catch((error: unknown) => {
        if (active) setPhase({ kind: 'failed', stage: 'preflight', reason: userReason(error) })
      })
    return () => {
      active = false
    }
  }, [open, root, projectName])

  useEffect(
    () => () => {
      stopProgressRef.current?.()
      if (requestRef.current !== null) void cancelExport(requestRef.current)
    },
    []
  )

  const summary = useMemo<ExportSummary | null>(() => {
    if (document === undefined) return null
    return summarizeExport(document, template, session?.missingPhotoIds ?? [])
  }, [document, template, session?.missingPhotoIds])

  // 与主进程写进 PDF 的那一份同源（FR-EXPORT-05），导出前就能确认实际会写什么
  const metadata = useMemo(() => (document === undefined ? null : pdfMetadata(document)), [document])

  const pages = document?.pages ?? []
  const hasCover = pages.some(
    (page) => template.patterns.find((pattern) => pattern.id === page.patternId)?.role === 'cover'
  )
  const coverPages = pages.filter(
    (page) => template.patterns.find((pattern) => pattern.id === page.patternId)?.role === 'cover'
  )

  const choosePath = useCallback(async () => {
    if (target === null) return
    const picked = await pickExportPath(target)
    if (picked.path !== null) setTarget(picked.path)
  }, [target])

  const start = useCallback(async () => {
    if (document === undefined || root === null || target === null) return
    const requestId = crypto.randomUUID()
    requestRef.current = requestId
    setPhase({ kind: 'working', stage: 'derive', done: 0, total: 0, label: '准备中' })
    const stop = onExportProgress((progress) => {
      if (progress.requestId !== requestId) return
      setPhase({ kind: 'working', stage: progress.stage, done: progress.done, total: progress.total, label: progress.label })
    })
    stopProgressRef.current = stop
    try {
      const result = await startExport({ requestId, root, document, outputPath: target })
      if (result.kind === 'done') setPhase({ kind: 'done', result })
      else if (result.kind === 'cancelled') setPhase({ kind: 'cancelled' })
      else setPhase({ kind: 'failed', stage: result.stage, reason: result.reason })
    } catch (error) {
      setPhase({ kind: 'failed', stage: 'write', reason: userReason(error) })
    } finally {
      stop()
      stopProgressRef.current = null
      requestRef.current = null
    }
  }, [document, root, target])

  const cancel = useCallback(() => {
    if (requestRef.current !== null) void cancelExport(requestRef.current)
  }, [])

  const openFile = useCallback(async (): Promise<void> => {
    const outcome = await openLastExport()
    setFileError(outcome.opened ? null : '系统里没有能打开 PDF 的程序，可以改用「打开所在文件夹」')
  }, [])

  const close = useCallback(() => {
    if (working) return
    onClose()
  }, [onClose, working])

  const quality = document?.export.quality ?? 'dpi300'

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      data-smoke="export-dialog"
      onCancel={(event) => {
        if (working) {
          event.preventDefault()
          return
        }
        onClose()
      }}
      onClose={onClose}
    >
      <h2 className={styles.title}>导出 PDF</h2>

      {document === undefined || summary === null ? (
        <p className={styles.muted}>项目尚未就绪</p>
      ) : (
        <>
          <div className={styles.grid}>
            <label className={styles.field}>
              画质
              <select
                value={quality}
                disabled={working || readOnly}
                onChange={(event) => runSetExportSettings({ quality: event.target.value as ExportQuality })}
                data-smoke="export-quality"
              >
                {EXPORT_QUALITY.map((item) => (
                  <option key={item} value={item}>
                    {EXPORT_QUALITY_LABELS[item]}
                  </option>
                ))}
              </select>
            </label>

            {hasCover && (
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={document.export.includeCover}
                  disabled={working || readOnly}
                  onChange={(event) => runSetExportSettings({ includeCover: event.target.checked })}
                  data-smoke="export-include-cover"
                />
                包含封面页（{coverPages.length} 页）
              </label>
            )}

            <label className={styles.check}>
              <input
                type="checkbox"
                checked={document.layout.showPageNumbers}
                disabled={working || readOnly}
                onChange={(event) => runSetShowPageNumbers(event.target.checked)}
                data-smoke="export-page-numbers"
              />
              显示页码
            </label>
          </div>

          <div className={styles.path}>
            <span className={styles.pathLabel}>输出</span>
            <span className={styles.pathText} title={target ?? ''} data-smoke="export-path">
              {target ?? '正在准备…'}
            </span>
            <button type="button" onClick={choosePath} disabled={working || target === null} data-smoke="export-change-path">
              更改…
            </button>
          </div>

          <dl className={styles.summary}>
            <div>
              <dt>页数</dt>
              <dd data-smoke="export-pages">{summary.pages}</dd>
            </div>
            <div>
              <dt>照片</dt>
              <dd>{summary.photos}</dd>
            </div>
            <div>
              <dt>预计体积</dt>
              <dd data-smoke="export-estimate">
                {formatMb(summary.bytesLow)} – {formatMb(summary.bytesHigh)}
              </dd>
            </div>
          </dl>

          {metadata !== null && (
            <section className={styles.metadata} data-smoke="export-metadata">
              <h3>将写入的 PDF 元数据</h3>
              <dl>
                <div>
                  <dt>标题</dt>
                  <dd>{metadata.title}</dd>
                </div>
                <div>
                  <dt>副标题</dt>
                  <dd>{metadata.subject === '' ? '（空）' : metadata.subject}</dd>
                </div>
                <div>
                  <dt>作者</dt>
                  <dd>{metadata.author}</dd>
                </div>
                <div>
                  <dt>生产者</dt>
                  <dd>{metadata.producer}</dd>
                </div>
              </dl>
              <p className={styles.muted}>不含 GPS、源文件路径与拍摄设备信息。</p>
            </section>
          )}

          {summary.warnings.length > 0 && (
            <ul className={styles.warnings} data-smoke="export-warnings">
              {summary.warnings.map((warning) => (
                <li key={warning.kind}>{warning.message}</li>
              ))}
            </ul>
          )}

          {phase.kind === 'working' && (
            <div className={styles.progress} data-smoke="export-progress">
              <span>
                {STAGE_LABEL[phase.stage] ?? phase.stage}
                {phase.total > 0 ? ` ${phase.done} / ${phase.total}` : ''}
                {phase.label !== '' ? ` · ${phase.label}` : ''}
              </span>
              <progress value={phase.total > 0 ? phase.done : undefined} max={phase.total > 0 ? phase.total : undefined} />
            </div>
          )}

          {phase.kind === 'done' && (
            <div className={styles.result} data-smoke="export-result" data-export-path={phase.result.path}>
              <p>
                已导出 {phase.result.pages} 页，{formatMb(phase.result.bytes)}。
              </p>
              <p className={styles.muted}>
                字体 {phase.result.fonts.length} 种均已嵌入；{phase.result.path}
              </p>
            </div>
          )}

          {phase.kind === 'failed' && (
            <div className={styles.failure} data-smoke="export-result">
              <p>{STAGE_LABEL[phase.stage] ?? phase.stage}失败：{phase.reason}</p>
            </div>
          )}

          {phase.kind === 'cancelled' && (
            <p className={styles.muted} data-smoke="export-result">
              已取消导出，磁盘上没有留下半成品。
            </p>
          )}

          <footer className={styles.footer}>
            {phase.kind === 'done' ? (
              <>
                <button type="button" onClick={() => void openFile()} data-smoke="export-open-file">
                  用默认程序打开
                </button>
                <button
                  type="button"
                  onClick={() => void revealLastExport()}
                  data-smoke="export-reveal"
                >
                  打开所在文件夹
                </button>
                <button type="button" onClick={close} data-smoke="export-close">
                  完成
                </button>
              </>
            ) : working ? (
              <button type="button" onClick={cancel} data-smoke="export-cancel">
                取消导出
              </button>
            ) : (
              <>
                <button type="button" onClick={close} data-smoke="export-close">
                  关闭
                </button>
                <button
                  type="button"
                  className={styles.primary}
                  onClick={() => void start()}
                  disabled={readOnly || target === null || summary.pages === 0}
                  data-smoke="export-start"
                >
                  开始导出
                </button>
              </>
            )}
          </footer>

          {fileError !== null && (
            <p className={styles.error} role="alert" data-smoke="export-open-error">
              {fileError}
            </p>
          )}
        </>
      )}
    </dialog>
  )
}
