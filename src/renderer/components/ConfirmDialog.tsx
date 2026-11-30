import { useEffect, useRef, type ReactNode } from 'react'
import styles from './ConfirmDialog.module.css'

interface ConfirmDialogProps {
  open: boolean
  title: string
  /** 说清"会发生什么"和"能不能退回来"，不写常驻解释（AGENTS.md §4.10、§4.13） */
  description: ReactNode
  confirmLabel: string
  cancelLabel?: string
  onConfirm(): void
  onCancel(): void
}

/**
 * 危险操作前的确认门槛：用原生 `<dialog>` + `showModal()`，
 * Esc 关闭、焦点圈定、模态阻断都由浏览器提供，不再引一层弹窗库。
 *
 * 对外的约定是"受控"的：`open` 由调用方持有，选择由按钮回调直接上报，
 * 关闭统一走 `open` 变假后的 `close()`。不借 `close` 事件反推用户意图 ——
 * 事件是排队触发的，程序性关闭与用户选择混在一起会丢回调。
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = '取消',
  onConfirm,
  onCancel
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = ref.current
    if (element === null) return
    if (open && !element.open) element.showModal()
    if (!open && element.open) element.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      onCancel={(event) => {
        // Esc 由浏览器触发 cancel；交给调用方收起，关闭动作仍只走 open → close()
        event.preventDefault()
        onCancel()
      }}
    >
      <h2 className={styles.title}>{title}</h2>
      <div className={styles.body}>{description}</div>
      <div className={styles.actions}>
        <button type="button" onClick={onCancel} data-smoke="confirm-cancel">
          {cancelLabel}
        </button>
        <button type="button" className={styles.primary} onClick={onConfirm} data-smoke="confirm-ok">
          {confirmLabel}
        </button>
      </div>
    </dialog>
  )
}
