import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { app, dialog, type BrowserWindow } from 'electron'
import {
  appendDiagnostic,
  formatDiagnostics,
  type DiagnosticEntry,
  type DiagnosticLevel,
  type DiagnosticValue
} from '@shared/domain/diagnostics'
import { userReason } from '@shared/domain/userError'

/**
 * 主进程侧诊断日志（FR-EDIT-04）：最近 200 条关键操作与错误留在内存里，用户可显式导出。
 * 不落常驻日志文件：本地优先应用不需要后台写盘，导出动作就是用户对"把日志交出去"的明示。
 */

let entries: DiagnosticEntry[] = []

export function recordDiagnostic(
  level: DiagnosticLevel,
  message: string,
  context?: Record<string, DiagnosticValue>
): void {
  entries = appendDiagnostic(entries, {
    at: new Date().toISOString(),
    level,
    message,
    ...(context === undefined ? {} : { context })
  })
  if (level === 'error') console.error(`[diagnostic] ${message}`, context ?? '')
  else console.info(`[diagnostic] ${message}`, context ?? '')
}

/** 失败统一走这里：消息是给用户看的中文原因，详细堆栈只进开发者控制台 */
export function recordFailure(scope: string, error: unknown, context?: Record<string, DiagnosticValue>): void {
  recordDiagnostic('error', `${scope}：${userReason(error)}`, context)
}

export function diagnosticReport(): string {
  return formatDiagnostics(entries, [
    `PhotoZine ${app.getVersion()}`,
    `平台 ${process.platform} ${process.arch}`,
    `导出时间 ${new Date().toISOString()}`
  ])
}

const stamp = (): string => {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

export type DiagnosticExportOutcome =
  | { kind: 'exported'; path: string }
  | { kind: 'cancelled' }
  | { kind: 'failed'; reason: string }

export async function exportDiagnosticReport(parent: BrowserWindow | null): Promise<DiagnosticExportOutcome> {
  const options: Electron.SaveDialogOptions = {
    title: '导出诊断包',
    defaultPath: path.join(app.getPath('documents'), `photozine-diagnostics-${stamp()}.txt`),
    filters: [{ name: '文本', extensions: ['txt'] }]
  }
  const picked = parent === null ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(parent, options)
  if (picked.canceled || picked.filePath === undefined) return { kind: 'cancelled' }

  try {
    const report = diagnosticReport()
    await writeFile(picked.filePath, report, 'utf8')
    recordDiagnostic('info', '导出诊断包', { bytes: Buffer.byteLength(report, 'utf8') })
    return { kind: 'exported', path: picked.filePath }
  } catch (error) {
    recordFailure('写诊断包失败', error)
    return { kind: 'failed', reason: userReason(error) }
  }
}
