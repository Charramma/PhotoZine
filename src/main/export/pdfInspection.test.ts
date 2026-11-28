import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { inspectPdfFonts, pageContentBytes } from './pdfInspection'

/** PDF 自检测契约：字体是否嵌入/在白名单、页有没有画出内容（总体设计稿 §4.5） */

async function blankPdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  pdf.addPage([595, 842])
  return pdf.save()
}

/**
 * 造一个 Chromium 实际产出的那种 Type3 字体页：`BaseFont` 缺席、名字在描述符上、
 * 字形轮廓放在 `CharProcs` 里。`charProcs` 为空对应"没有字形数据"的坏字体。
 */
async function type3Pdf(name: string, charProcs: boolean): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const context = pdf.context
  const page = pdf.addPage([595, 842])
  const font = context.obj({
    Type: PDFName.of('Font'),
    Subtype: PDFName.of('Type3'),
    FontBBox: [0, 0, 1000, 1000],
    FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    FirstChar: 65,
    LastChar: 65,
    Widths: [500],
    Encoding: context.obj({ Type: PDFName.of('Encoding'), Differences: context.obj([65, PDFName.of('glyph')]) }),
    CharProcs: charProcs ? context.obj({ glyph: context.flateStream('0 0 m 10 10 l S') }) : context.obj({}),
    FontDescriptor: context.obj({ Type: PDFName.of('FontDescriptor'), FontName: PDFName.of(name) })
  })
  page.node.set(PDFName.of('Resources'), context.obj({ Font: context.obj({ F1: font }) }))
  return pdf.save()
}

describe('inspectPdfFonts', () => {
  it('空白 PDF 没有字体资源', async () => {
    const fonts = await inspectPdfFonts(await blankPdf())

    expect(fonts.names).toEqual([])
    expect(fonts.unembedded).toEqual([])
    expect(fonts.foreign).toEqual([])
  })

  it('未嵌入的标准字体同时进入未嵌入与白名单之外两组', async () => {
    const pdf = await PDFDocument.create()
    const page = pdf.addPage([595, 842])
    const font = await pdf.embedFont(StandardFonts.Helvetica)
    page.drawText('Hello', { x: 40, y: 700, size: 24, font, color: rgb(0, 0, 0) })

    const fonts = await inspectPdfFonts(await pdf.save())

    expect(fonts.names.some((name) => name.includes('Helvetica'))).toBe(true)
    expect(fonts.unembedded.some((name) => name.includes('Helvetica'))).toBe(true)
    expect(fonts.foreign.some((name) => name.includes('Helvetica'))).toBe(true)
  })

  it('Type3 字体以 CharProcs 为字形数据，算已嵌入且按描述符名字进白名单', async () => {
    const fonts = await inspectPdfFonts(await type3Pdf('AAAAAA+NotoSerifSC-Regular', true))

    expect(fonts.names).toEqual(['NotoSerifSC-Regular'])
    expect(fonts.unembedded).toEqual([])
    expect(fonts.foreign).toEqual([])
  })

  it('Type3 没有 CharProcs 时算未嵌入', async () => {
    const fonts = await inspectPdfFonts(await type3Pdf('AAAAAA+NotoSerifSC-Regular', false))

    expect(fonts.unembedded).toEqual(['NotoSerifSC-Regular'])
  })

  it('描述符名字不在内置名单内时算外来自系统字体', async () => {
    const fonts = await inspectPdfFonts(await type3Pdf('BBBBBB+SimSun', true))

    expect(fonts.foreign).toEqual(['SimSun'])
  })
})

describe('pageContentBytes', () => {
  it('空白页为 0，画出文字后大于 0', async () => {
    const blank = await PDFDocument.load(await blankPdf())
    expect(pageContentBytes(blank, 0)).toBe(0)

    const pdf = await PDFDocument.create()
    const page = pdf.addPage([595, 842])
    const font = await pdf.embedFont(StandardFonts.Helvetica)
    page.drawText('text', { x: 40, y: 700, size: 24, font, color: rgb(0, 0, 0) })
    const drawn = await PDFDocument.load(await pdf.save())
    expect(pageContentBytes(drawn, 0)).toBeGreaterThan(0)
  })
})
