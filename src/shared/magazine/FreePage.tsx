import {
  LAYOUT_FONT_FAMILIES,
  PAGE_ELEMENTS,
  PAGE_NUMBER,
  PZFILE_ROOT_PROJECT,
  type ProjectDir
} from '@shared/domain/constants'
import { displayArea, pageFrame, ptToMm } from '@shared/domain/page/geometry'
import { derivedPath } from '@shared/domain/project/derivedFiles'
import type { DescriptionElement, PageItem, ProjectDocument } from '@shared/domain/project/schema'
import { pzfileUrl } from '@shared/fs/pzfileUrl'
import type { CSSProperties, ReactNode } from 'react'
import { MagazinePage } from './MagazinePage'
import { MagazineSlot } from './MagazineSlot'
import { MagazineText } from './MagazineText'
import { richTextHtml } from './richTextDom'
import styles from './magazine.module.css'

export interface FreePageProps {
  document: ProjectDocument
  page: PageItem
  /** 1 起的页码；页码开关打开时画在页脚 */
  pageNumber: number
  /** 取哪一档派生图：预览与打印档都由调用方给定，版面不认识“档位”这个概念 */
  imageDir: ProjectDir
  /** 派生图补齐后换一份 URL 查询串，让浏览器重新取图；打印入口不传 */
  imageVersion?: number
  /** 正在就地编辑的元素：静态文字先隐藏，避免与编辑现场叠字 */
  hiddenElementIds?: ReadonlySet<string>
  /** 编辑器叠加层（选中框、手柄、显示区参考线），落在显示区坐标系内；打印媒体下隐藏 */
  overlay?: ReactNode
}

/**
 * 文档里的一页 → 自由版面（总体设计稿 §4.1）：几何只来自 `layout` 与元素自身，
 * 照片与文字都按显示区 mm 定位。预览窗口与打印窗口共用它，不存在“预览一套、打印一套”。
 */
export function FreePage(props: FreePageProps) {
  const { document, page, pageNumber, imageDir, imageVersion, hiddenElementIds, overlay } = props
  const frame = pageFrame(document.layout.orientation)
  const area = displayArea(document.layout)
  const photoById = new Map(document.photos.map((photo) => [photo.id, photo]))

  const areaStyle = {
    left: `${area.x}mm`,
    top: `${area.y}mm`,
    width: `${area.w}mm`,
    height: `${area.h}mm`
  } as CSSProperties

  return (
    <MagazinePage widthMm={frame.widthMm} heightMm={frame.heightMm}>
      <div className={styles.displayArea} style={areaStyle} data-pz-display-area>
        {page.elements.map((element) => {
          if (hiddenElementIds?.has(element.id) === true) return null
          if (element.kind === 'photo') {
            const url = pzfileUrl(PZFILE_ROOT_PROJECT, derivedPath(imageDir, element.photoId))
            return (
              <MagazineSlot
                key={element.id}
                rect={element.rect}
                photoUrl={url === null ? null : imageVersion === undefined ? url : `${url}?v=${imageVersion}`}
                alt={photoById.get(element.photoId)?.fileName ?? ''}
              />
            )
          }
          const html = richTextHtml(photoById.get(element.photoId)?.description ?? { blocks: [] })
          return html === '' ? null : <DescriptionText key={element.id} element={element} html={html} />
        })}
        {overlay !== undefined && <div className="pz-editor-only">{overlay}</div>}
      </div>
      {document.layout.showPageNumbers && (
        <MagazineText
          rect={{
            x: 0,
            y: frame.heightMm - PAGE_NUMBER.bottomOffsetMm - ptToMm(PAGE_NUMBER.fontSizePt),
            w: frame.widthMm
          }}
          fontFamily={LAYOUT_FONT_FAMILIES[0]}
          fontSizePt={PAGE_NUMBER.fontSizePt}
          lineHeight={1.2}
          html={richTextHtml({ blocks: [{ align: 'center', runs: [{ text: String(pageNumber) }] }] })}
        />
      )}
    </MagazinePage>
  )
}

function DescriptionText({ element, html }: { element: DescriptionElement; html: string }) {
  return (
    <MagazineText
      rect={element.rect}
      fontFamily={element.fontFamily}
      fontSizePt={element.fontSizePt}
      lineHeight={PAGE_ELEMENTS.lineHeight}
      html={html}
    />
  )
}

/** 供编辑器在空描述元素上显示占位与选中框时复用同一份文字源 */
export function descriptionHtmlOf(document: ProjectDocument, photoId: string): string {
  return richTextHtml(document.photos.find((photo) => photo.id === photoId)?.description ?? { blocks: [] })
}
