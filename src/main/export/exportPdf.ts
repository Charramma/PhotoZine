import { access, mkdir, rename, rm, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { EXPORT_PIPELINE, PROJECT_DIRS } from '@shared/domain/constants'
import { pdfMetadata } from '@shared/domain/export/metadata'
import { choosePrintTier, printNeedPxByPhoto } from '@shared/domain/export/printTiers'
import { estimateExportBytes } from '@shared/domain/export/summary'
import { defaultExportFileName } from '@shared/domain/export/naming'
import type { PhotoItem, ProjectDocument } from '@shared/domain/project/schema'
import { userReason } from '@shared/domain/userError'
import type { ExportInput, ExportProgress, ExportResult } from '@shared/ipc/contract'
import { PDFDocument } from 'pdf-lib'
import { shell, type BrowserWindow } from 'electron'
import { beginWriteAccess } from '../fs/projectStore'
import { projectPath } from '../fs/projectPath'
import { ensureDerivedImages } from '../image/derivedImages'
import { ensurePrintImages, type PrintPhoto } from '../image/printImages'
import { createExportPrintWindow, loadPrintWindowEntry } from '../windows'
import { disposePrintWindow, preparePrintWindow, waitForPrintReady } from '../printWindowState'
import { inspectPdfFonts, pageContentBytes } from './pdfInspection'

/**
 * 导出流水线（总体设计稿 §6、需求文档 FR-EXPORT-01…05）：
 * 预检 → 补齐派生档（进度/可取消）→ 离屏打印窗口分批 `printToPDF` → pdf-lib 合并 →
 * 字体与空白页自检 → 临时文件改名落盘。
 *
 * 批次不是"一次打印整本"：每批把区间外的页设成 `display:none`，PDF 只收可见页。
 * 这样做是因为 Electron 的 `printToPDF` 没有页区间参数；副作用是窗口复用、图片只解码一次。
 * 合并后的 PDF 放在内存里，成功才写 `.tmp` 再改名 —— 取消或失败都不会在磁盘留下半成品。
 */

const running = new Map<string, AbortController>()
let lastExportPath: string | null = null

const exists = (file: string): Promise<boolean> => access(file).then(() => true, () => false)

/** 默认输出目标：项目 `export/` 下的"项目名-时间戳.pdf"（FR-EXPORT-04） */
export function defaultExportTarget(root: string, projectName: string, at: Date): string {
  return projectPath(root, `${PROJECT_DIRS.export}/${defaultExportFileName(projectName, at)}`)
}

function withPdfExtension(file: string): string {
  return /\.pdf$/i.test(file) ? file : `${file}.pdf`
}

/** 多次导出撞名时追加序号，绝不覆盖已有文件（FR-EXPORT-04） */
async function uniqueOutputPath(file: string): Promise<string> {
  if (!(await exists(file))) return file
  const parsed = path.parse(file)
  for (let index = 2; index < 1000; index += 1) {
    const candidate = path.join(parsed.dir, `${parsed.name} (${index})${parsed.ext}`)
    if (!(await exists(candidate))) return candidate
  }
  throw new Error('同名 PDF 太多，请换一个文件名')
}

function photosIn(document: ProjectDocument): PhotoItem[] {
  const ids = new Set<string>()
  for (const page of document.pages) {
    for (const element of page.elements) {
      if (element.kind === 'photo') ids.add(element.photoId)
    }
  }
  return document.photos.filter((photo) => ids.has(photo.id))
}

interface DiskPreflight {
  ok: boolean
  reason?: string
}

async function checkDiskSpace(directory: string, estimatedHighBytes: number): Promise<DiskPreflight> {
  try {
    const info = await statfs(directory)
    const free = info.bavail * info.bsize
    const need = estimatedHighBytes * EXPORT_PIPELINE.diskMarginFactor
    if (free < need) {
      return {
        ok: false,
        reason: `磁盘剩余空间不足：预计需要 ${Math.ceil(need / 1024 / 1024)}MB，当前可用 ${Math.floor(free / 1024 / 1024)}MB，请清理后重试或改用屏幕档`
      }
    }
    return { ok: true }
  } catch {
    // 个别网络盘不支持 statfs：不因为探测不了就把导出挡死，后面的写入会给出真实错误
    return { ok: true }
  }
}

/**
 * 原子落盘：临时名带本次导出的请求 id，避免与并发导出撞名；
 * 提交前独占创建并复查目标，绝不用 rename 静默覆盖导出的同一路径。
 */
async function writeAtomic(file: string, bytes: Uint8Array, requestId: string): Promise<void> {
  const staging = `${file}.${requestId}.tmp`
  try {
    await writeFile(staging, bytes, { flag: 'wx' })
    if (await exists(file)) {
      throw new Error('目标文件在导出期间被其他操作创建了，没有覆盖它，请换一个文件名重试')
    }
    await rename(staging, file)
  } catch (error) {
    await rm(staging, { force: true })
    throw error
  }
}

async function renderBatches(
  window: BrowserWindow,
  pages: number,
  requestId: string,
  signal: AbortSignal,
  onProgress: (progress: ExportProgress) => void
): Promise<PDFDocument> {
  const merged = await PDFDocument.create()
  const batch = EXPORT_PIPELINE.batchPages
  const total = Math.ceil(pages / batch)

  for (let index = 0; index < total; index += 1) {
    signal.throwIfAborted()
    const start = index * batch
    const end = Math.min(start + batch, pages)
    const visible = await window.webContents.executeJavaScript(`(() => {
      const pages = [...document.querySelectorAll('.pz-page')]
      if (pages.length !== ${pages}) return -1
      pages.forEach((page, order) => {
        page.style.display = order >= ${start} && order < ${end} ? '' : 'none'
      })
      return pages.length
    })()`)
    if (visible !== pages) {
      throw new Error(`打印窗口只有 ${visible === -1 ? '未知' : visible} 页，与文档的 ${pages} 页不一致`)
    }

    const buffer = await window.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 }
    })
    const partial = await PDFDocument.load(buffer)
    if (partial.getPageCount() !== end - start) {
      throw new Error(`第 ${start + 1}–${end} 页渲染出 ${partial.getPageCount()} 页，与预览不一致`)
    }
    const copied = await merged.copyPages(partial, partial.getPageIndices())
    for (const page of copied) merged.addPage(page)

    onProgress({ requestId, stage: 'print', done: index + 1, total, label: `第 ${start + 1}–${end} 页` })
  }

  return merged
}

async function execute(
  root: string,
  input: ExportInput,
  signal: AbortSignal,
  onProgress: (progress: ExportProgress) => void
): Promise<ExportResult> {
  const document = input.document
  if (document.pages.length === 0) {
    return { kind: 'failed', stage: 'preflight', reason: '还没有页面，请先新增页面并放入照片' }
  }

  const outputPath = await uniqueOutputPath(withPdfExtension(path.resolve(input.outputPath)))
  await mkdir(path.dirname(outputPath), { recursive: true })
  const estimate = estimateExportBytes(document, document.export.quality)
  const disk = await checkDiskSpace(path.dirname(outputPath), estimate.high)
  if (!disk.ok) return { kind: 'failed', stage: 'preflight', reason: disk.reason ?? '磁盘空间不足' }

  const photos = photosIn(document)

  // 第一步：派生档。屏幕档直接用预览档，其余两档按版面放置尺寸选打印档位。
  if (document.export.quality === 'screen') {
    await ensureDerivedImages(
      root,
      'preview',
      photos.map((photo) => ({ id: photo.id, fileName: photo.fileName })),
      signal,
      (progress) =>
        onProgress({
          requestId: input.requestId,
          stage: 'derive',
          done: progress.done,
          total: progress.total,
          label: progress.currentFile
        })
    )
    // 缺图不是中断条件：版面留空框，摘要已经提示（AGENTS.md §5.5 缓存可丢弃）
  } else {
    const needs = printNeedPxByPhoto(document)
    const targets: PrintPhoto[] = photos.map((photo) => ({
      id: photo.id,
      fileName: photo.fileName,
      sourceLong: Math.max(photo.displayWidth, photo.displayHeight),
      tier:
        document.export.quality === 'original' ? 'original' : choosePrintTier(needs.get(photo.id) ?? 0)
    }))
    await ensurePrintImages(root, targets, signal, (progress) =>
      onProgress({
        requestId: input.requestId,
        stage: 'derive',
        done: progress.done,
        total: progress.total,
        label: progress.currentFile
      })
    )
  }
  signal.throwIfAborted()

  // 第二步：离屏打印窗口渲染同一份版面，分批 printToPDF
  const exportWindow = createExportPrintWindow()
  const windowId = exportWindow.webContents.id
  try {
    preparePrintWindow(windowId, {
      document,
      tier: document.export.quality === 'screen' ? 'preview' : 'print'
    })
    loadPrintWindowEntry(exportWindow)
    let renderedPages: number
    try {
      renderedPages = await waitForPrintReady(windowId, {
        signal,
        timeoutMs: EXPORT_PIPELINE.printReadyTimeoutMs
      })
    } catch (error) {
      if (signal.aborted) throw error
      return { kind: 'failed', stage: 'print', reason: userReason(error) }
    }
    if (renderedPages !== document.pages.length) {
      return {
        kind: 'failed',
        stage: 'print',
        reason: `打印窗口渲染了 ${renderedPages} 页，与文档的 ${document.pages.length} 页不一致`
      }
    }

    let merged: PDFDocument
    try {
      merged = await renderBatches(exportWindow, document.pages.length, input.requestId, signal, onProgress)
    } catch (error) {
      if (signal.aborted) throw error
      return { kind: 'failed', stage: 'print', reason: userReason(error) }
    }
    if (merged.getPageCount() !== document.pages.length) {
      return {
        kind: 'failed',
        stage: 'merge',
        reason: `合并后 ${merged.getPageCount()} 页，与预览的 ${document.pages.length} 页不一致`
      }
    }
    for (let index = 0; index < merged.getPageCount(); index += 1) {
      if (pageContentBytes(merged, index) === 0) {
        return { kind: 'failed', stage: 'print', reason: `第 ${index + 1} 页是空白页，已中止导出` }
      }
    }

    const metadata = pdfMetadata(document)
    merged.setTitle(metadata.title)
    merged.setAuthor(metadata.author)
    merged.setSubject(metadata.subject)
    merged.setCreator(metadata.creator)
    merged.setProducer(metadata.producer)
    const bytes = await merged.save()
    const fonts = await inspectPdfFonts(bytes)
    if (fonts.unembedded.length > 0 || fonts.foreign.length > 0) {
      const problems = [...fonts.unembedded.map((name) => `${name}（未嵌入）`), ...fonts.foreign.map((name) => `${name}（不在白名单）`)]
      return { kind: 'failed', stage: 'fonts', reason: `PDF 字体检查未通过：${problems.join('、')}` }
    }

    await writeAtomic(outputPath, bytes, input.requestId)
    lastExportPath = outputPath
    return { kind: 'done', path: outputPath, pages: merged.getPageCount(), bytes: bytes.byteLength, fonts: fonts.names }
  } finally {
    disposePrintWindow(windowId)
    if (!exportWindow.isDestroyed()) exportWindow.destroy()
  }
}

export async function runExport(
  input: ExportInput,
  onProgress: (progress: ExportProgress) => void
): Promise<ExportResult> {
  const accessResult = beginWriteAccess(input.root)
  if (accessResult.kind === 'denied') {
    return { kind: 'failed', stage: 'preflight', reason: accessResult.reason }
  }

  const controller = new AbortController()
  running.set(input.requestId, controller)
  try {
    return await execute(accessResult.root, input, controller.signal, onProgress)
  } catch (error) {
    if (controller.signal.aborted) return { kind: 'cancelled' }
    return { kind: 'failed', stage: 'write', reason: userReason(error) }
  } finally {
    running.delete(input.requestId)
    accessResult.release()
  }
}

export function cancelExport(requestId: string): boolean {
  const controller = running.get(requestId)
  if (controller === undefined) return false
  controller.abort()
  return true
}

/** 只揭示最近一次成功导出的文件，不接受界面传入任意路径 */
export function revealLastExport(): boolean {
  if (lastExportPath === null) return false
  shell.showItemInFolder(lastExportPath)
  return true
}

/** 用系统默认程序打开最近一次成功导出的 PDF（FR-EXPORT-04）；错误文本交给调用方转成中文提示 */
export async function openLastExport(): Promise<{ opened: boolean; reason?: string }> {
  if (lastExportPath === null) return { opened: false }
  const error = await shell.openPath(lastExportPath)
  return error === '' ? { opened: true } : { opened: false, reason: error }
}
