import { useCallback, useEffect, useRef, useState } from 'react'
import { userReason } from '@shared/domain/userError'
import type { ProjectUsage } from '@shared/ipc/contract'
import { clearProjectCache, getProjectUsage } from '../api/cache'
import { exportDiagnostics } from '../api/diag'
import { closeProject, deleteProject } from '../api/project'
import { useEditorUi } from '../store/editorUi'
import { useProjectSession } from '../store/projectSession'
import { flushSave } from '../store/saveCoordinator'
import { ConfirmDialog } from './ConfirmDialog'
import styles from './SettingsDialog.module.css'

interface SettingsDialogProps {
  open: boolean
  onClose(): void
}

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  const mb = bytes / 1024 ** 2
  return mb < 1024 ? `${mb.toFixed(1)} MB` : `${(mb / 1024).toFixed(2)} GB`
}

/**
 * 设置与项目处置（FR-SET-02/03、FR-EDIT-04、FR-PROJ-05）：
 * 缓存占用与清理、诊断包导出、删除项目。删除前必须先关闭项目 —— 先 `flushSave` 收口，
 * 再由主进程验名与项目锁；永久删除在输入名之外再要一次独立确认。
 */
export function SettingsDialog({ open, onClose }: SettingsDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const escaped = useRef(false)
  const session = useProjectSession((state) => state.session)
  const [usage, setUsage] = useState<ProjectUsage | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [confirmPermanent, setConfirmPermanent] = useState(false)
  const [confirmName, setConfirmName] = useState('')
  const [permanent, setPermanent] = useState(false)

  const refresh = useCallback(async (): Promise<void> => {
    const root = useProjectSession.getState().session?.root
    if (root === undefined) {
      setUsage(null)
      return
    }
    try {
      setUsage(await getProjectUsage(root))
    } catch (failure) {
      setError(userReason(failure))
    }
  }, [])

  useEffect(() => {
    const element = ref.current
    if (element === null) return
    if (open && !element.open) {
      element.returnValue = ''
      setError(null)
      setNotice(null)
      setBusy(false)
      setConfirmClear(false)
      setConfirmPermanent(false)
      setConfirmName('')
      setPermanent(false)
      void refresh()
      element.showModal()
    }
    if (!open && element.open) element.close()
  }, [open, refresh])

  const clearCache = async (): Promise<void> => {
    setConfirmClear(false)
    const root = useProjectSession.getState().session?.root
    if (root === undefined) return
    setBusy(true)
    setError(null)
    try {
      const outcome = await clearProjectCache(root)
      if (outcome.kind === 'cleared') {
        setNotice(`已清理 ${formatBytes(outcome.clearedBytes)}，缩略图与预览会自动重建`)
        // 让列表与预览重新取图并补齐缺失的派生档
        useEditorUi.getState().bumpCacheEpoch()
        await refresh()
      } else {
        setError(outcome.reason)
      }
    } catch (failure) {
      setError(userReason(failure))
    } finally {
      setBusy(false)
    }
  }

  const exportLog = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const outcome = await exportDiagnostics()
      if (outcome.kind === 'exported') setNotice(`诊断包已保存到 ${outcome.path}`)
      else if (outcome.kind === 'failed') setError(outcome.reason)
    } catch (failure) {
      setError(userReason(failure))
    } finally {
      setBusy(false)
    }
  }

  const removeProject = async (isPermanent: boolean): Promise<void> => {
    setConfirmPermanent(false)
    const current = useProjectSession.getState().session
    if (current === null) return
    if (confirmName.trim() !== current.document.meta.name) {
      setError('输入的项目名不匹配，已取消删除')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await flushSave()
      if (useProjectSession.getState().session?.dirty === true) {
        setError('改动还没写入项目文件，已取消删除，请先解决保存失败')
        return
      }
      await closeProject(current.root)
      const outcome = await deleteProject({
        root: current.root,
        name: current.document.meta.name,
        permanent: isPermanent
      })
      if (outcome.kind === 'deleted') {
        onClose()
        return
      }
      setError(outcome.reason)
    } catch (failure) {
      setError(userReason(failure))
    } finally {
      setBusy(false)
    }
  }

  const nameMatches = session !== null && confirmName.trim() === session.document.meta.name

  return (
    <>
      <dialog
        ref={ref}
        className={styles.dialog}
        data-smoke="settings-dialog"
        onCancel={() => {
          escaped.current = true
        }}
        onClose={() => {
          if (escaped.current) {
            escaped.current = false
            onClose()
          }
        }}
      >
        <h2 className={styles.title}>设置</h2>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>缓存</h3>
          {session === null ? (
            <p className={styles.muted}>打开项目后可查看缓存占用与清理</p>
          ) : (
            <>
              <p className={styles.muted} data-smoke="settings-cache">
                {usage === null
                  ? '正在统计缓存占用'
                  : `缓存 ${formatBytes(usage.cacheBytes)}（${usage.cacheFiles} 个文件），整个项目 ${formatBytes(usage.totalBytes)}`}
              </p>
              <div className={styles.row}>
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  disabled={busy || usage === null || usage.cacheFiles === 0}
                  data-smoke="settings-clear"
                >
                  清理派生图缓存
                </button>
              </div>
            </>
          )}
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>诊断</h3>
          <div className={styles.row}>
            <button type="button" onClick={() => void exportLog()} disabled={busy} data-smoke="settings-export-diag">
              导出诊断日志
            </button>
            <span className={styles.muted}>不含照片内容、GPS 与源文件路径</span>
          </div>
        </section>

        {session !== null && (
          <section className={styles.section}>
            <h3 className={styles.sectionTitle}>删除项目</h3>
            <dl className={styles.summary}>
              <div>
                <dt>项目名</dt>
                <dd data-smoke="settings-project-name">{session.document.meta.name}</dd>
              </div>
              <div>
                <dt>照片数</dt>
                <dd>{session.document.photos.length} 张</dd>
              </div>
              <div>
                <dt>磁盘占用</dt>
                <dd>{usage === null ? '统计中' : formatBytes(usage.totalBytes)}</dd>
              </div>
              <div>
                <dt>完整路径</dt>
                <dd className={styles.mono}>{session.root}</dd>
              </div>
            </dl>
            <label className={styles.field}>
              <span>输入项目名确认</span>
              <input
                value={confirmName}
                onChange={(event) => {
                  setConfirmName(event.target.value)
                  setError(null)
                }}
                disabled={busy}
                data-smoke="settings-delete-name"
                placeholder={session.document.meta.name}
              />
            </label>
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={permanent}
                onChange={(event) => setPermanent(event.target.checked)}
                disabled={busy}
                data-smoke="settings-delete-permanent"
              />
              永久删除（不进入回收站，无法恢复）
            </label>
            <p className={styles.muted}>移入系统回收站后可在回收站还原；应用内不能撤销这一步。</p>
            <div className={styles.row}>
              <button
                type="button"
                className={styles.danger}
                onClick={() => {
                  if (permanent) setConfirmPermanent(true)
                  else void removeProject(false)
                }}
                disabled={busy || !nameMatches}
                data-smoke="settings-delete-go"
              >
                {permanent ? '永久删除' : '移入回收站'}
              </button>
            </div>
          </section>
        )}

        {error !== null && (
          <p className={styles.error} role="alert" data-smoke="settings-error">
            {error}
          </p>
        )}
        {notice !== null && (
          <p className={styles.notice} data-smoke="settings-notice">
            {notice}
          </p>
        )}

        <div className={styles.actions}>
          <button type="button" onClick={onClose} disabled={busy} data-smoke="settings-close">
            关闭
          </button>
        </div>
      </dialog>

      <ConfirmDialog
        open={confirmClear}
        title="清理派生图缓存"
        description={
          <p>
            将删除所有缩略图与预览图，腾出空间后会自动按需重建。你的照片、描述与排版不会受影响。
          </p>
        }
        confirmLabel="清理"
        onConfirm={() => void clearCache()}
        onCancel={() => setConfirmClear(false)}
      />

      <ConfirmDialog
        open={confirmPermanent}
        title="永久删除项目"
        description={
          session === null ? null : (
            <p>
              {`将永久删除项目「${session.document.meta.name}」及其全部照片拷贝，不能从回收站恢复。`}
            </p>
          )
        }
        confirmLabel="永久删除"
        onConfirm={() => void removeProject(true)}
        onCancel={() => setConfirmPermanent(false)}
      />
    </>
  )
}
