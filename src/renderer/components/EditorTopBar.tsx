import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { OpenOutcome } from '@shared/ipc/contract'
import type { Issue } from '@shared/domain/project/invariants'
import { userReason } from '@shared/domain/userError'
import { onMenuCommand } from '../api/menu'
import { closeProject, openProject, pickProjectFolder } from '../api/project'
import { runRedo, runUndo } from '../store/documentCommands'
import { redoLabelOf, undoLabelOf, useDocumentHistory } from '../store/documentHistory'
import { useEditorUi } from '../store/editorUi'
import { flushSave } from '../store/saveCoordinator'
import { useProjectSession, type ProjectSession } from '../store/projectSession'
import { NewProjectDialog } from './NewProjectDialog'
import { SettingsDialog } from './SettingsDialog'
import styles from './EditorTopBar.module.css'

/** 打开结果里"没有可编辑会话"的那些情形，翻译成一句人话（AGENTS.md §3.10） */
function rejectionOf(outcome: OpenOutcome): string | null {
  switch (outcome.kind) {
    case 'opened':
      return null
    case 'not-a-project':
      return '这个文件夹里没有 project.json，不是 PhotoZine 项目'
    case 'already-open':
      return '这个项目已经在当前窗口里打开着'
    case 'newer-version':
      return `项目的文件版本是 v${outcome.version}，高于本应用，已按只读处理，请先升级应用`
    case 'corrupt':
      return '项目文件已损坏或格式不正确，无法打开。请从备份恢复 project.json，或新建项目重新导入照片'
  }
}

/** 同一句话可能对应多个元素：界面只按文案合并计数，路径与规则编号只留在日志里 */
function noticeGroups(notices: readonly Issue[]): { message: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const notice of notices) counts.set(notice.message, (counts.get(notice.message) ?? 0) + 1)
  return [...counts].map(([message, count]) => ({ message, count }))
}

const SAVED_TIME = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })

/**
 * 保存状态一句话说清"改动在不在磁盘上"（需求文档 FR-EDIT-02）：
 * 失败排在"未保存"前面，因为它解释了为什么还没写进去。
 */
function saveHint(session: ProjectSession): { text: string; className: string | undefined } | null {
  if (session.saveState.kind === 'error') {
    return { text: `保存失败：${session.saveState.reason}`, className: styles.saveFail }
  }
  if (session.dirty) return { text: '改动尚未写入项目文件', className: styles.savePending }
  if (session.saveState.kind === 'saved') {
    return { text: `已保存 ${SAVED_TIME.format(session.saveState.at)}`, className: styles.saveOk }
  }
  return null
}

/**
 * 顶栏（需求文档 §6.2）：项目身份、撤销/重做与保存状态常驻，
 * 打开/关闭项目的两个入口也在这里 —— 左栏因此只剩照片与描述等编辑内容。
 */
function EditorTopBarImpl() {
  const session = useProjectSession((state) => state.session)
  const undoLabel = useDocumentHistory(undoLabelOf)
  const redoLabel = useDocumentHistory(redoLabelOf)
  const requestCreateProject = useEditorUi((state) => state.requestCreateProject)
  const createRequest = useEditorUi((state) => state.createProjectRequest)
  const [rejection, setRejection] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const consumedCreateRef = useRef(createRequest)

  const writable = session !== null && session.readOnlyReason === null

  /** 切换项目前先把待写内容收口，再释放锁：防抖窗口里的改动不能被静默丢掉（总体设计稿 §7） */
  const discardCurrent = useCallback(async (): Promise<boolean> => {
    const current = useProjectSession.getState().session
    if (current === null) return true
    await flushSave()
    const after = useProjectSession.getState().session
    if (after?.dirty === true && !window.confirm('改动没能写入项目文件，确定放弃并关闭？')) return false
    await closeProject(current.root)
    return true
  }, [])

  /** 会话本身由主进程广播、界面镜像（`api/project` 的 `startSessionMirror`），这里只请求与说明结果 */
  const choose = useCallback(async (): Promise<void> => {
    try {
      const picked = await pickProjectFolder()
      if (picked.root === null || !(await discardCurrent())) return
      const outcome = await openProject(picked.root)
      setRejection(rejectionOf(outcome))
    } catch (error) {
      setRejection(userReason(error))
    }
  }, [discardCurrent])

  const close = useCallback(async (): Promise<void> => {
    try {
      await discardCurrent()
      setRejection(null)
    } catch (error) {
      setRejection(userReason(error))
    }
  }, [discardCurrent])

  // 新建成功后先收口当前项目，再打开新项目：失败时新文件夹仍然是一个可用的空项目
  const created = useCallback(
    async (root: string): Promise<void> => {
      try {
        if (!(await discardCurrent())) return
        const outcome = await openProject(root)
        setRejection(rejectionOf(outcome))
      } catch (error) {
        setRejection(userReason(error))
      }
    },
    [discardCurrent]
  )

  // `Ctrl+N` 与顶栏按钮共用同一个对话框；消费后记下序号，重复渲染不重开
  useEffect(() => {
    if (createRequest === consumedCreateRef.current) return
    consumedCreateRef.current = createRequest
    setCreateOpen(true)
  }, [createRequest])

  useEffect(
    () => {
      const opened = onMenuCommand('open-project', () => void choose())
      const closed = onMenuCommand('close-project', () => void close())
      return () => {
        opened()
        closed()
      }
    },
    [choose, close]
  )

  const hint = session === null ? null : saveHint(session)

  return (
    <>
      <header className={styles.bar}>
        <div className={styles.row}>
        <span className={styles.brand}>PhotoZine</span>

        {session === null ? (
          <>
            <button type="button" onClick={() => void choose()} data-smoke="pick-project">
              打开项目文件夹
            </button>
            <button type="button" onClick={requestCreateProject} data-smoke="create-project">
              新建项目
            </button>
          </>
        ) : (
          <>
            <div className={styles.identity}>
              <strong data-smoke="project-name">{session.document.meta.name}</strong>
              <span className={styles.path} title={session.root}>
                {session.root}
              </span>
            </div>
            <span className={styles.count} data-smoke="photo-count">
              {session.document.photos.length} 张照片
            </span>
            {hint !== null && (
              <span className={hint.className} data-smoke="save-state">
                {hint.text}
              </span>
            )}
            <div className={styles.group} role="group" aria-label="撤销与重做">
              <button
                type="button"
                onClick={() => runUndo()}
                disabled={!writable || undoLabel === null}
                data-smoke="undo"
                data-action-label={undoLabel ?? ''}
              >
                {undoLabel === null ? '撤销' : `撤销 ${undoLabel}`}
              </button>
              <button
                type="button"
                onClick={() => runRedo()}
                disabled={!writable || redoLabel === null}
                data-smoke="redo"
                data-action-label={redoLabel ?? ''}
              >
                {redoLabel === null ? '重做' : `重做 ${redoLabel}`}
              </button>
            </div>
            <button type="button" onClick={() => void close()} data-smoke="close-project">
              关闭
            </button>
          </>
        )}
        <button type="button" onClick={() => setSettingsOpen(true)} data-smoke="open-settings">
          设置
        </button>
      </div>

      {rejection !== null && <p className={styles.rejection}>{rejection}</p>}
      {session?.readOnlyReason != null && <p className={styles.readOnly}>{session.readOnlyReason}</p>}
      {session !== null && session.notices.length > 0 && (
        <ul className={styles.notices}>
          {noticeGroups(session.notices).map((notice) => (
            <li key={notice.message} data-smoke="project-notice">
              {notice.message}
              {notice.count > 1 ? `（共 ${notice.count} 处）` : ''}
            </li>
          ))}
        </ul>
      )}
      </header>

      <NewProjectDialog
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onCreated={created}
      />

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </>
  )
}

/** 无 props、状态全部来自 store：memo 挡掉父组件因文档变化引起的重渲染 */
export const EditorTopBar = memo(EditorTopBarImpl)
