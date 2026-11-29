import type { ProjectDocument } from '../project/schema'

/**
 * PDF 元数据的唯一推导（需求文档 FR-EXPORT-05）：
 * 导出对话框的"将写入的元数据"与主进程 `printToPDF` 之后的写入读同一份结果，
 * 避免界面说明与实际 PDF 各写一套（AGENTS.md §5.1）。
 *
 * 不写入 GPS、源文件路径或拍摄设备信息：这些字段在导入时就没有进入文档契约，
 * 派生图也不带 EXIF（总体设计稿 §6）。
 */
export const PDF_APP_NAME = 'PhotoZine'

export interface PdfMetadata {
  title: string
  subject: string
  author: string
  creator: string
  producer: string
}

export function pdfMetadata(document: ProjectDocument): PdfMetadata {
  return {
    title: document.meta.name,
    subject: document.meta.subtitle,
    author: PDF_APP_NAME,
    creator: PDF_APP_NAME,
    producer: PDF_APP_NAME
  }
}
