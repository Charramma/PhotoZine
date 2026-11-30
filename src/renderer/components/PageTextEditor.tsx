import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  type ClipboardEvent,
  type CSSProperties
} from 'react'
import { DESCRIPTION_MAX_CHARS, type LayoutFontFamily } from '@shared/domain/constants'
import { ptToMm } from '@shared/domain/page/geometry'
import { sameRichText } from '@shared/domain/project/description'
import { countCharacters, type RichText, type TextRectMm } from '@shared/domain/project/schema'
import { parseRichText, renderRichText } from '@shared/magazine/richTextDom'
import styles from './PageTextEditor.module.css'

/**
 * 页面内就地编辑照片描述（FR-DESC-01/D-07）：contenteditable 是唯一编辑现场，
 * 契约与 DOM 的映射仍只经 `richTextDom`。输入期不回填 DOM，避免中文组字被打断。
 *
 * 工具条由 `PreviewPanel` 渲染，通过 ref 施加格式与插入动作：点按钮不抢焦点。
 */

export type TextFormatCommand = 'bold' | 'italic' | 'justifyLeft' | 'justifyCenter' | 'justifyRight'

export interface PageTextEditorHandle {
  focus(): void
  format(command: TextFormatCommand): void
  /** 在光标处插入纯文本；超过字数上限返回 false 并保持现场不变 */
  insertText(text: string): boolean
}

interface PageTextEditorProps {
  elementId: string
  description: RichText
  rect: TextRectMm
  fontFamily: LayoutFontFamily
  fontSizePt: number
  writable: boolean
  onCommit(next: RichText): void
  onDone(): void
  onOverflow(message: string): void
}

const SUPPORTED_FORMAT = new Set<string>([
  'formatBold',
  'formatItalic',
  'justifyLeft',
  'justifyCenter',
  'justifyRight'
])

export const PageTextEditor = forwardRef<PageTextEditorHandle, PageTextEditorProps>(function PageTextEditor(
  props,
  ref
) {
  const { elementId, description, rect, fontFamily, fontSizePt, writable, onCommit, onDone, onOverflow } = props
  const editableRef = useRef<HTMLDivElement>(null)
  const seededRef = useRef(false)
  const composingRef = useRef(false)
  const charsRef = useRef(countCharacters(description))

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

  useEffect(() => {
    const element = editableRef.current
    if (element === null || composingRef.current) return
    if (seededRef.current && sameRichText(parseRichText(element), description)) return
    seededRef.current = true
    renderRichText(element, description)
    charsRef.current = countCharacters(description)
  }, [description])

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
      const incoming = event.isComposing ? 0 : (event.data ?? '').replace(/[\r\n]/g, '').length
      if (incoming > 0 && charsRef.current + incoming > DESCRIPTION_MAX_CHARS) {
        event.preventDefault()
        onOverflow(`描述最多 ${DESCRIPTION_MAX_CHARS} 字，请删减后再输入`)
      }
    }
    element.addEventListener('beforeinput', gate)
    return () => element.removeEventListener('beforeinput', gate)
  }, [onOverflow])

  const onPaste = useCallback(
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

  useImperativeHandle(
    ref,
    () => ({
      focus: () => editableRef.current?.focus(),
      format: (command) => {
        editableRef.current?.focus()
        document.execCommand(command)
        commit()
      },
      insertText: (text) => {
        if (charsRef.current + text.length > DESCRIPTION_MAX_CHARS) return false
        editableRef.current?.focus()
        document.execCommand('insertText', false, text)
        commit()
        return true
      }
    }),
    [commit]
  )

  const style = {
    left: `${rect.x}mm`,
    top: `${rect.y}mm`,
    width: `${rect.w}mm`,
    fontFamily: `"${fontFamily}"`,
    fontSize: `${ptToMm(fontSizePt)}mm`,
    lineHeight: '1.6'
  } as CSSProperties

  return (
    <div
      key={elementId}
      ref={editableRef}
      className={styles.editor}
      style={style}
      data-smoke="page-text-editor"
      role="textbox"
      aria-multiline="true"
      aria-label="照片描述"
      contentEditable={writable}
      suppressContentEditableWarning
      onInput={commit}
      onPaste={onPaste}
      onBlur={() => {
        commit()
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          editableRef.current?.blur()
          onDone()
        }
      }}
      onCompositionStart={() => {
        composingRef.current = true
      }}
      onCompositionEnd={() => {
        composingRef.current = false
      }}
    />
  )
})
