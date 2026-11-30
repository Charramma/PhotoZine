import { forwardRef, useImperativeHandle, type CSSProperties } from 'react'
import { ptToMm } from '@shared/domain/page/geometry'
import { PAGE_ELEMENTS, type LayoutFontFamily } from '@shared/domain/constants'
import type { RichText, TextRectMm } from '@shared/domain/project/schema'
import { useRichTextSurface, type TextFormatCommand } from './useRichTextSurface'
import styles from './PageTextEditor.module.css'

/**
 * 页面内就地编辑照片描述（FR-DESC-01/D-07）：contenteditable 是唯一编辑现场，
 * 契约与 DOM 的映射仍只经 `richTextDom`；输入闸门与回填策略来自 `useRichTextSurface`。
 *
 * 工具条由 `PreviewPanel` 渲染，通过 ref 施加格式与插入动作：点按钮不抢焦点。
 */

export type { TextFormatCommand }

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

export const PageTextEditor = forwardRef<PageTextEditorHandle, PageTextEditorProps>(function PageTextEditor(
  props,
  ref
) {
  const { elementId, description, rect, fontFamily, fontSizePt, writable, onCommit, onDone, onOverflow } = props
  const { editableRef, commit, paste, format, insertText, onCompositionStart, onCompositionEnd } = useRichTextSurface({
    description,
    onCommit,
    onOverflow
  })

  useImperativeHandle(
    ref,
    () => ({
      focus: () => editableRef.current?.focus(),
      format,
      insertText
    }),
    [editableRef, format, insertText]
  )

  const style = {
    left: `${rect.x}mm`,
    top: `${rect.y}mm`,
    width: `${rect.w}mm`,
    fontFamily: `"${fontFamily}"`,
    fontSize: `${ptToMm(fontSizePt)}mm`,
    lineHeight: String(PAGE_ELEMENTS.lineHeight)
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
      onPaste={paste}
      onBlur={commit}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          editableRef.current?.blur()
          onDone()
        }
      }}
      onCompositionStart={onCompositionStart}
      onCompositionEnd={onCompositionEnd}
    />
  )
})
