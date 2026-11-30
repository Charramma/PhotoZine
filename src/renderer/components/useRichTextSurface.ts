import { useCallback, useEffect, useRef, type ClipboardEvent } from 'react'
import { DESCRIPTION_MAX_CHARS } from '@shared/domain/constants'
import { sameRichText } from '@shared/domain/project/description'
import { countCharacters, type RichText } from '@shared/domain/project/schema'
import { parseRichText, renderRichText } from '@shared/magazine/richTextDom'

/**
 * 富文本编辑现场的共用行为（FR-DESC-01、D-07）：页面内就地编辑与信息区的描述编辑器
 * 共用这一份输入闸门、粘贴剥离、组字处理与回填策略，避免两套"能编辑的 DOM"各自实现。
 *
 * 受控方式：**输入期不回填 DOM**。外部变更（撤销、换照片、插入拍摄信息）才重建，
 * 中文组字过程不会被踩；落盘回写换了对象引用也不会把光标弹走。
 */

export type TextFormatCommand = 'bold' | 'italic' | 'justifyLeft' | 'justifyCenter' | 'justifyRight'

/** 能力集之内浏览器自己实现的格式动作（Ctrl+B/I 也在其中，默认行为正是我们要的） */
const SUPPORTED_FORMAT = new Set<string>(['formatBold', 'formatItalic', 'justifyLeft', 'justifyCenter', 'justifyRight'])

interface RichTextSurfaceOptions {
  description: RichText
  onCommit(next: RichText): void
  onOverflow(message: string): void
}

export function useRichTextSurface({ description, onCommit, onOverflow }: RichTextSurfaceOptions) {
  const editableRef = useRef<HTMLDivElement>(null)
  const seededRef = useRef(false)
  const composingRef = useRef(false)
  /** 编辑现场的字数：闸门要读"此刻"的值，不等 React 重渲染 */
  const charsRef = useRef(countCharacters(description))

  /** 编辑现场 → 契约 → 调用方；越界内容绝不进 store（落盘契约同样按这个上限校验） */
  const commit = useCallback((): void => {
    const element = editableRef.current
    if (element === null) return
    const next = parseRichText(element)
    const typed = countCharacters(next)
    charsRef.current = typed
    if (typed > DESCRIPTION_MAX_CHARS) {
      onOverflow(`描述已有 ${typed} 字，超过 ${DESCRIPTION_MAX_CHARS} 字上限，多出的部分不会保存，请删减后再继续`)
      return
    }
    onCommit(next)
  }, [onCommit, onOverflow])

  // 只有"store 里的这份与 DOM 不一样"才重建：输入期不踩组字，也不弹走光标
  useEffect(() => {
    const element = editableRef.current
    if (element === null || composingRef.current) return
    if (seededRef.current && sameRichText(parseRichText(element), description)) return
    seededRef.current = true
    renderRichText(element, description)
    charsRef.current = countCharacters(description)
  }, [description])

  /**
   * 输入闸门用原生 `beforeinput`：React 的 `onBeforeInput` 在 Chromium 里是 `textInput` 的替身，
   * Ctrl+U 这类格式命令根本不经过它，闸门会漏掉要拦的那一半。
   */
  useEffect(() => {
    const element = editableRef.current
    if (element === null) return
    const gate = (event: InputEvent): void => {
      const type = event.inputType
      if (
        (type.startsWith('format') || type.startsWith('justify') || type === 'indent' || type === 'outdent') &&
        !SUPPORTED_FORMAT.has(type)
      ) {
        event.preventDefault()
        onOverflow('描述只用段落、加粗、斜体与左中右对齐，这种样式进不了项目文件')
        return
      }
      // 组字过程中的事件不拦（拦在中间会打断输入会话，越界由提交那一步拒绝并说明）；
      // 换行与段落切分不占字数，所以只数将要落进来的字符
      const incoming = event.isComposing ? 0 : (event.data ?? '').replace(/[\r\n]/g, '').length
      if (incoming > 0 && charsRef.current + incoming > DESCRIPTION_MAX_CHARS) {
        event.preventDefault()
        onOverflow(`描述最多 ${DESCRIPTION_MAX_CHARS} 字，请删减后再输入`)
      }
    }
    element.addEventListener('beforeinput', gate)
    return () => element.removeEventListener('beforeinput', gate)
  }, [onOverflow])

  /** 粘贴只取纯文本并保留段落切分：带样式的 HTML 一律不进编辑现场 */
  const paste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>): void => {
      event.preventDefault()
      const lines = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n').split('\n')
      const incoming = lines.join('').length
      if (incoming === 0) return
      if (charsRef.current + incoming > DESCRIPTION_MAX_CHARS) {
        onOverflow(`这些内容会让描述超过 ${DESCRIPTION_MAX_CHARS} 字上限，请减少要粘贴的文字`)
        return
      }
      for (const [line, text] of lines.entries()) {
        if (line > 0) document.execCommand('insertParagraph')
        if (text !== '') document.execCommand('insertText', false, text)
      }
      commit()
    },
    [commit, onOverflow]
  )

  const format = useCallback(
    (command: TextFormatCommand): void => {
      editableRef.current?.focus()
      document.execCommand(command)
      commit()
    },
    [commit]
  )

  /** 在光标处插入纯文本；超过字数上限返回 false 并保持现场不变 */
  const insertText = useCallback(
    (text: string): boolean => {
      if (charsRef.current + text.length > DESCRIPTION_MAX_CHARS) return false
      editableRef.current?.focus()
      document.execCommand('insertText', false, text)
      commit()
      return true
    },
    [commit]
  )

  const onCompositionStart = useCallback((): void => {
    composingRef.current = true
  }, [])

  const onCompositionEnd = useCallback((): void => {
    composingRef.current = false
  }, [])

  return { editableRef, commit, paste, format, insertText, onCompositionStart, onCompositionEnd }
}
