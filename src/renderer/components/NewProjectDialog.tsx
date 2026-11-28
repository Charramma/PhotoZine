import { useEffect, useRef, useState, type FormEvent } from 'react'
import { PROJECT_NAME_MAX_LENGTH } from '@shared/domain/constants'
import { userReason } from '@shared/domain/userError'
import { createProject, pickProjectParent } from '../api/project'
import styles from './NewProjectDialog.module.css'

interface NewProjectDialogProps {
  open: boolean
  onCancel(): void
  /** 建好后由顶栏决定怎么切换到新项目（可能要先保存/放弃当前项目） */
  onCreated(root: string): Promise<void>
}

const joinPath = (parent: string, name: string): string => `${parent.replace(/[\\/]+$/, '')}\\${name}`

/**
 * 新建项目（需求文档 FR-PROJ-01）：只收集"放哪、叫什么"，预检与落盘都在主进程。
 * Esc、焦点圈定、模态阻断交给原生 `<dialog>`，不引弹窗库。
 */
export function NewProjectDialog({ open, onCancel, onCreated }: NewProjectDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const escaped = useRef(false)
  const [parent, setParent] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [suggestion, setSuggestion] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const element = ref.current
    if (element === null) return
    if (open && !element.open) {
      element.returnValue = ''
      setParent('')
      setName('')
      setError(null)
      setSuggestion(null)
      setBusy(false)
      element.showModal()
    }
    if (!open && element.open) element.close()
  }, [open])

  const close = (): void => {
    if (busy) return
    onCancel()
  }

  const chooseParent = async (): Promise<void> => {
    const picked = await pickProjectParent()
    if (picked.root !== null) {
      setParent(picked.root)
      setError(null)
    }
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = name.trim()
    if (parent === '' || trimmed === '') return

    setBusy(true)
    setError(null)
    setSuggestion(null)
    try {
      const outcome = await createProject({ parent, name: trimmed })
      if (outcome.kind === 'created') {
        onCancel()
        await onCreated(outcome.root)
        return
      }
      if (outcome.kind === 'conflict') {
        setError(`「${trimmed}」已存在`)
        setSuggestion(outcome.suggestion)
        return
      }
      setError(outcome.reason)
    } catch (failure) {
      setError(userReason(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      data-smoke="new-project-dialog"
      onCancel={() => {
        escaped.current = true
      }}
      onClose={() => {
        if (escaped.current) {
          escaped.current = false
          close()
          return
        }
        // 程序性关闭（`open` 变假）不再回调；用户按"取消"走的是 `close`
      }}
    >
      <h2 className={styles.title}>新建项目</h2>
      <form className={styles.body} onSubmit={(event) => void submit(event)}>
        <label className={styles.field}>
          <span>项目名</span>
          <input
            // 对话框打开时自动聚焦到唯一必填项（原生 dialog 的焦点圈定之内）
            autoFocus
            value={name}
            maxLength={PROJECT_NAME_MAX_LENGTH}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
              setSuggestion(null)
            }}
            data-smoke="new-project-name"
            placeholder="例如：海边的夏天"
          />
        </label>

        <div className={styles.field}>
          <span>位置</span>
          <div className={styles.parentRow}>
            <code className={styles.parent} data-smoke="new-project-parent">
              {parent === '' ? '尚未选择文件夹' : parent}
            </code>
            <button type="button" onClick={() => void chooseParent()} data-smoke="new-project-pick-parent">
              选择文件夹
            </button>
          </div>
        </div>

        {parent !== '' && name.trim() !== '' && (
          <p className={styles.preview}>
            将创建到 <code>{joinPath(parent, name.trim())}</code>
          </p>
        )}

        {error !== null && (
          <p className={styles.error} role="alert" data-smoke="new-project-error">
            {error}
          </p>
        )}
        {suggestion !== null && (
          <button
            type="button"
            className={styles.suggestion}
            onClick={() => {
              setName(suggestion)
              setSuggestion(null)
              setError(null)
            }}
            data-smoke="new-project-suggestion"
          >
            改用「{suggestion}」
          </button>
        )}

        <div className={styles.actions}>
          <button type="button" onClick={close} disabled={busy} data-smoke="new-project-cancel">
            取消
          </button>
          <button
            type="submit"
            className={styles.primary}
            disabled={busy || parent === '' || name.trim() === ''}
            data-smoke="new-project-create"
          >
            {busy ? '创建中…' : '创建'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
