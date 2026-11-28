import { PAGE_SIZES, PZFILE_ROOT_PROJECT, type ProjectDir } from '@shared/domain/constants'
import { clippedCapacity } from '@shared/domain/layout/overflow'
import { truncateRichText } from '@shared/domain/project/capacity'
import { derivedPath } from '@shared/domain/project/derivedFiles'
import type { PageItem, ProjectDocument, RichText } from '@shared/domain/project/schema'
import type { Template, TextSpec } from '@shared/domain/template/schema'
import { pzfileUrl } from '@shared/fs/pzfileUrl'
import type { ReactElement, ReactNode } from 'react'
import { MagazinePage } from './MagazinePage'
import { MagazineSlot } from './MagazineSlot'
import { MagazineText } from './MagazineText'
import { plainTextHtml, plainTextRichText, richTextHtml } from './richTextDom'
import styles from './magazine.module.css'

export interface MagazineDocumentPageProps {
  template: Template
  document: ProjectDocument
  page: PageItem
  /** 1 起的页码，页码块用它（页码是真值，不由版面自己数） */
  pageNumber: number
  /** 取哪一档派生图：预览与打印档都由调用方给定，版面不认识"档位"这个概念 */
  imageDir: ProjectDir
  /** 派生图补齐后换一份 URL 查询串，让浏览器重新取图；打印入口不传 */
  imageVersion?: number
  /** 编辑器叠加层（选中框、裁切手柄），落在页面坐标系内；打印媒体下由 `.pz-editor-only` 隐藏 */
  overlay?: ReactNode
}

/**
 * 文档里的一页 → 版面（总体设计稿 §4.1、D-08）：几何与样式取自模板版式，
 * 照片与文字取自文档，两者按 `patternId` 与文字块 `key` 对齐。
 * 预览窗口与打印窗口共用它，不存在"预览一套、打印一套"的排版。
 *
 * 引用失效或版式未知时按空处理，不猜内容（I-03、I-08），界面负责提示重排（FR-LAYOUT-02a）。
 */
export function MagazineDocumentPage(props: MagazineDocumentPageProps) {
  const { template, document, page, pageNumber, imageDir, imageVersion, overlay } = props

  const frame = PAGE_SIZES[document.layout.pageSize]
  const pattern = template.patterns.find((candidate) => candidate.id === page.patternId)
  const photoById = new Map(document.photos.map((photo) => [photo.id, photo]))

  if (pattern === undefined) {
    // 版式不在当前模板里（I-08 已告警）：给一张同尺寸的空页，绝不渲染半截版面或破图
    return <MagazinePage widthMm={frame.widthMm} heightMm={frame.heightMm} />
  }

  const renderText = (spec: TextSpec): ReactElement | null => {
    // 模板注册表已保证 `styleRef` / `fontKey` 可解析（`domain/template/validate.ts`），
    // 这里的收窄只为满足类型系统，正常路径上不会命中
    const style = template.styles[spec.styleRef]
    const font = style === undefined ? undefined : template.fonts[style.fontKey]
    if (style === undefined || font === undefined) return null

    const entry = page.texts.find((candidate) => candidate.key === spec.key)
    const source: RichText =
      spec.binding.kind === 'meta'
        ? plainTextRichText(document.meta[spec.binding.metaField])
        : photoById.get(page.slots[spec.binding.slotIndex]?.photoId ?? '')?.description ?? { blocks: [] }
    // 走 clip 的块按写回的字号截到容量，补省略号；其余块原样排
    const html =
      entry?.overflowApplied === 'clip'
        ? richTextHtml(truncateRichText(source, clippedCapacity(spec, style, entry?.fontSizeUsed)))
        : richTextHtml(source)
    // 没有内容的块不占位（需求 FR-INTRO-01：无导语时该块留空）
    if (html === '') return null

    return (
      <MagazineText
        rect={spec.rect}
        style={style}
        font={font}
        html={html}
        fontSizeMm={entry?.fontSizeUsed ?? style.sizeMm}
      />
    )
  }

  // 页码不压封面；其余按文档的页面尺寸取模板里对应的那一条
  const folio =
    document.layout.showPageNumbers && pattern.role !== 'cover'
      ? template.folio.find((candidate) => candidate.pageSize === document.layout.pageSize)
      : undefined
  const folioStyle = folio === undefined ? undefined : template.styles[folio.styleRef]
  const folioFont = folioStyle === undefined ? undefined : template.fonts[folioStyle.fontKey]
  // 截断是版面事实，必须在编辑器里常驻可见；打印入口加载 print.css 后整层隐藏（AGENTS.md §3.7）
  const clippedTexts = page.texts.filter((text) => text.overflowApplied === 'clip').length
  const editorOverlay =
    overlay === undefined && clippedTexts === 0 ? undefined : (
      <>
        {overlay}
        {clippedTexts > 0 ? <span className={styles.overflowNotice}>本页 {clippedTexts} 处文字超长，已截断</span> : null}
      </>
    )

  return (
    <MagazinePage widthMm={frame.widthMm} heightMm={frame.heightMm} editorOverlay={editorOverlay}>
      {pattern.slots.map((spec, index) => {
        const slot = page.slots[index]
        if (slot === undefined) return <MagazineSlot key={index} rect={spec.rect} photoUrl={null} />
        const photoId = slot.photoId
        const url = photoId === null ? null : pzfileUrl(PZFILE_ROOT_PROJECT, derivedPath(imageDir, photoId))
        return (
          <MagazineSlot
            key={index}
            rect={spec.rect}
            photoUrl={url === null ? null : imageVersion === undefined ? url : `${url}?v=${imageVersion}`}
            fit={slot.fit ?? spec.fit}
            focus={slot.focus}
            zoom={slot.zoom ?? 1}
          />
        )
      })}
      {pattern.texts.map(renderText)}
      {folio !== undefined && folioStyle !== undefined && folioFont !== undefined ? (
        <MagazineText
          rect={folio.rect}
          style={folioStyle}
          font={folioFont}
          html={plainTextHtml(String(pageNumber))}
        />
      ) : null}
    </MagazinePage>
  )
}
