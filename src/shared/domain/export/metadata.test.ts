import { describe, expect, it } from 'vitest'
import { makeDocument } from '../project/__fixtures__/document'
import { PDF_APP_NAME, pdfMetadata } from './metadata'

/** 导出对话框与主进程共用同一份元数据推导（FR-EXPORT-05） */
describe('pdfMetadata', () => {
  it('标题取项目名，副标题取 meta.subtitle，作者与生产者是应用名', () => {
    const document = makeDocument({ meta: { ...makeDocument().meta, name: '夏日纪行', subtitle: '海边的十天' } })

    expect(pdfMetadata(document)).toEqual({
      title: '夏日纪行',
      subject: '海边的十天',
      author: PDF_APP_NAME,
      creator: PDF_APP_NAME,
      producer: PDF_APP_NAME
    })
  })

  it('副标题可以为空，不做兜底文案', () => {
    const document = makeDocument()

    expect(pdfMetadata(document).subject).toBe('')
  })
})
