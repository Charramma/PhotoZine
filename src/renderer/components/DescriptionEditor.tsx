import { useCallback, useEffect, useState, type MouseEvent } from 'react'
import { DESCRIPTION_MAX_CHARS, DESCRIPTION_WARN_CHARS } from '@shared/domain/constants'
import { countCharacters, type RichText } from '@shared/domain/project/schema'
import { runSetDescription } from '../store/documentCommands'
import { useRichTextSurface, type TextFormatCommand } from './useRichTextSurface'
import styles from './DescriptionEditor.module.css'

/**
 * 信息区里的照片描述编辑器（FR-DESC-01、FR-DESC-02）：
 * 用户没把照片放进页面时，也要能先把描述写好。真值仍是 `photo.description`，
 * 改动只经 `runSetDescription` 进撤销栈；页面上的描述元素读同一份真值。
 *
 * 输入闸门、粘贴剥离与回填策略来自 `useRichTextSurface`，与页面内就地编辑共用一份实现。
 */

const TOOL_LABEL = {
  bold: '加粗',
  italic: '斜体',
  justifyLeft: '左对齐',
  justifyCenter: '居中',
  justifyRight: '右对齐'
} as const

const TOOL_GROUPS: readonly { label: string; commands: readonly TextFormatCommand[] }[] = [
  { label: '文字样式', commands: ['bold', 'italic'] },
  { label: '段落对齐', commands: ['justifyLeft', 'justifyCenter', 'justifyRight'] }
]

/** 点工具条按钮不该把焦点从编辑区抢走，否则选区就没了 */
function keepSelection(event: MouseEvent): void {
  event.preventDefault()
}

/** 字数一句话：常态报总量，接近上限时改报剩余（FR-DESC-01：1800 起提示） */
function countHint(chars: number): { text: string; className: string | undefined } {
  const remaining = DESCRIPTION_MAX_CHARS - chars
  if (remaining < 0) return { text: `超出 ${-remaining} 字，这部分没有保存`, className: styles.over }
  if (chars >= DESCRIPTION_WARN_CHARS) {
    return { text: `${chars} / ${DESCRIPTION_MAX_CHARS} 字 · 还能写 ${remaining} 字`, className: styles.warn }
  }
  return { text: `${chars} / ${DESCRIPTION_MAX_CHARS} 字`, className: undefined }
}

interface DescriptionEditorProps {
  photoId: string
  description: RichText
  /** 可插入的"日期 · 相机"短句；两项都缺失时为 null，按钮禁用（FR-DESC-02） */
  shootingInfo: string | null
  writable: boolean
}

export function DescriptionEditor({ photoId, description, shootingInfo, writable }: DescriptionEditorProps) {
  const [notice, setNotice] = useState<string | null>(null)
  const [chars, setChars] = useState(() => countCharacters(description))

  const onCommit = useCallback(
    (next: RichText): void => {
      setChars(countCharacters(next))
      if (runSetDescription(photoId, next)) setNotice(null)
    },
    [photoId]
  )
  const onOverflow = useCallback((message: string): void => {
    setNotice(message)
  }, [])

  const { editableRef, commit, paste, format, insertText, onCompositionStart, onCompositionEnd } = useRichTextSurface({
    description,
    onCommit,
    onOverflow
  })

  // 撤销、重做或别处改了这份描述：字数行要跟着文档真值走
  useEffect(() => {
    setChars(countCharacters(description))
  }, [description])

  const insertShootingInfo = (): void => {
    if (shootingInfo === null) return
    if (!insertText(shootingInfo)) {
      setNotice(`插入拍摄信息会让描述超过 ${DESCRIPTION_MAX_CHARS} 字上限，请先删减一些文字`)
    }
  }

  const hint = countHint(chars)

  return (
    <div className={styles.shell}>
      <div className={styles.toolbar} data-smoke="desc-tools">
        {TOOL_GROUPS.map((group) => (
          <div key={group.label} className={styles.group} role="group" aria-label={group.label}>
            {group.commands.map((command) => (
              <button
                key={command}
                type="button"
                disabled={!writable}
                onMouseDown={keepSelection}
                onClick={() => format(command)}
                data-smoke={`desc-${command}`}
              >
                {TOOL_LABEL[command]}
              </button>
            ))}
          </div>
        ))}
        <div className={styles.group} role="group" aria-label="插入">
          <button
            type="button"
            disabled={!writable || shootingInfo === null}
            title={shootingInfo ?? '这张照片没有可插入的拍摄信息'}
            onMouseDown={keepSelection}
            onClick={insertShootingInfo}
            data-smoke="desc-insert-shooting"
          >
            插入拍摄信息
          </button>
        </div>
      </div>
      <div
        ref={editableRef}
        className={styles.editable}
        data-smoke="desc-editor"
        role="textbox"
        aria-multiline="true"
        aria-label="照片描述"
        contentEditable={writable}
        suppressContentEditableWarning
        onInput={commit}
        onPaste={paste}
        onBlur={commit}
        onCompositionStart={onCompositionStart}
        onCompositionEnd={onCompositionEnd}
      />
      <p className={hint.className} data-smoke="desc-count">
        {hint.text}
      </p>
      {notice !== null && (
        <p className={styles.notice} data-smoke="desc-notice">
          {notice}
        </p>
      )}
    </div>
  )
}
