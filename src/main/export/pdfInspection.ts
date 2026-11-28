import { LAYOUT_FONT_EMBED_NAMES } from '@shared/domain/constants'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream } from 'pdf-lib'

/**
 * 导出后的 PDF 自检（总体设计稿 §4.5、D-18）：
 * 字体必须全部嵌入且仍是内置字体，页内容流不能为空。
 *
 * 为什么不等用户换机才发现：`printToPDF` 在缺字时静默回落到系统字体，
 * 本机预览正常、打印店字形不一致；字体不嵌入则换机重排。
 *
 * Chromium 把 CFF/WOFF2 字形以 **Type3** 写进 PDF（字形轮廓在 `CharProcs` 里，各自带 `ToUnicode`），
 * 此时没有 `FontFile*`，字体名也不在 `BaseFont` 而在 `FontDescriptor.FontName`。
 * Type3 的嵌入性是它自带的（每个字形就是一段内容流），所以判定看 `CharProcs`，名字看描述符。
 */

export interface FontInspection {
  /** 去掉了子集前缀的字体名，供结果页展示 */
  names: string[]
  /** 没有字形数据（Type3 看 `CharProcs`，其余看 `FontFile*`）的字体 */
  unembedded: string[]
  /** 不在内置字体名单内的字体，说明有字形回落到了系统字体 */
  foreign: string[]
}

const SUBSET_PREFIX = /^[A-Z]{6}\+/
const normalize = (name: string): string => name.toLowerCase().replace(/[\s-]/g, '')

const ALLOWED = LAYOUT_FONT_EMBED_NAMES.map(normalize)

const EMBED_KEYS = [PDFName.of('FontFile'), PDFName.of('FontFile2'), PDFName.of('FontFile3')]

const nameText = (value: unknown): string | null =>
  value instanceof PDFName ? value.decodeText().replace(SUBSET_PREFIX, '') : null

function descriptorOf(font: PDFDict, pdf: PDFDocument): PDFDict | undefined {
  const direct = pdf.context.lookup(font.get(PDFName.of('FontDescriptor')))
  if (direct instanceof PDFDict) return direct

  // Type0 复合字体的描述符挂在 DescendantFonts[0] 上
  const descendants = pdf.context.lookup(font.get(PDFName.of('DescendantFonts')))
  if (descendants instanceof PDFArray) {
    const first = pdf.context.lookup(descendants.get(0))
    if (first instanceof PDFDict) {
      const nested = pdf.context.lookup(first.get(PDFName.of('FontDescriptor')))
      if (nested instanceof PDFDict) return nested
    }
  }
  return undefined
}

function subtypeOf(font: PDFDict, pdf: PDFDocument): string | null {
  const subtype = pdf.context.lookup(font.get(PDFName.of('Subtype')))
  return subtype instanceof PDFName ? subtype.decodeText() : null
}

function glyphProcCount(font: PDFDict, pdf: PDFDocument): number {
  const charProcs = pdf.context.lookup(font.get(PDFName.of('CharProcs')))
  return charProcs instanceof PDFDict ? [...charProcs.entries()].length : 0
}

/** 字体名优先取 BaseFont；Type3 没有 BaseFont，名字在描述符的 FontName 上 */
function fontNameOf(font: PDFDict, pdf: PDFDocument, descriptor: PDFDict | undefined): string {
  const base = nameText(pdf.context.lookup(font.get(PDFName.of('BaseFont'))))
  if (base !== null) return base
  const nested =
    descriptor === undefined ? null : nameText(pdf.context.lookup(descriptor.get(PDFName.of('FontName'))))
  return nested ?? '未知字体'
}

export async function inspectPdfFonts(bytes: Uint8Array): Promise<FontInspection> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false })
  const names = new Set<string>()
  const unembedded = new Set<string>()
  const foreign = new Set<string>()

  for (const page of pdf.getPages()) {
    const resources = page.node.Resources()
    if (resources === undefined) continue
    const fonts = pdf.context.lookup(resources.get(PDFName.of('Font')))
    if (!(fonts instanceof PDFDict)) continue

    for (const [, value] of fonts.entries()) {
      const font = pdf.context.lookup(value)
      if (!(font instanceof PDFDict)) continue
      const descriptor = descriptorOf(font, pdf)
      const name = fontNameOf(font, pdf, descriptor)
      names.add(name)

      const embedded =
        subtypeOf(font, pdf) === 'Type3'
          ? glyphProcCount(font, pdf) > 0
          : descriptor !== undefined && EMBED_KEYS.some((key) => descriptor.has(key))
      if (!embedded) unembedded.add(name)
      if (!ALLOWED.includes(normalize(name))) foreign.add(name)
    }
  }

  return { names: [...names], unembedded: [...unembedded], foreign: [...foreign] }
}

/** 页内容流字节数：0 表示这一页没画出任何东西（空白页自检） */
export function pageContentBytes(pdf: PDFDocument, pageIndex: number): number {
  const page = pdf.getPage(pageIndex)
  const contents = pdf.context.lookup(page.node.get(PDFName.of('Contents')))
  const sizeOf = (object: unknown): number =>
    object instanceof PDFStream ? object.getContents().length : 0

  if (contents instanceof PDFArray) {
    return contents.asArray().reduce<number>((total, item) => total + sizeOf(pdf.context.lookup(item)), 0)
  }
  return sizeOf(contents)
}
