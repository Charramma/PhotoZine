import { DIAGNOSTICS } from './constants'

/**
 * 诊断日志（需求文档 FR-EDIT-04、AGENTS.md §5.9）：
 * 只记"什么时候、哪一步、什么结果"，不记照片内容、GPS 与用户源路径。
 *
 * 这里保持纯函数：主进程的环形缓冲区与渲染进程的上报共用同一套条目与格式化，
 * 而"写到哪个文件"留给主进程（`main/diagnostics.ts`），这样规则可单测。
 */

export type DiagnosticLevel = 'info' | 'warn' | 'error'

export type DiagnosticValue = string | number | boolean

export interface DiagnosticEntry {
  at: string
  level: DiagnosticLevel
  message: string
  context?: Record<string, DiagnosticValue>
}

/** 路径类的值一律换成占位符：诊断包可以给开发者看，但不该泄漏用户的目录结构 */
const ABSOLUTE_PATH = /(?:[A-Za-z]:[\\/]|\\\\)[^\s"',;]*/g

export const redactPaths = (text: string): string => text.replace(ABSOLUTE_PATH, '<path>')

export function appendDiagnostic(
  entries: readonly DiagnosticEntry[],
  entry: DiagnosticEntry
): DiagnosticEntry[] {
  return [...entries, entry].slice(-DIAGNOSTICS.limit)
}

const contextText = (context: Record<string, DiagnosticValue> | undefined): string => {
  if (context === undefined) return ''
  const parts = Object.entries(context)
    .filter(([, value]) => value !== '')
    .map(([key, value]) => `${key}=${String(value)}`)
  return parts.length === 0 ? '' : ` (${parts.join(', ')})`
}

/** 诊断包：头部放版本/平台/导出时间，正文一行一条；所有绝对路径先脱敏 */
export function formatDiagnostics(entries: readonly DiagnosticEntry[], header: readonly string[]): string {
  const lines = [
    ...header,
    '',
    ...entries.map((entry) => `${entry.at} [${entry.level}] ${entry.message}${contextText(entry.context)}`)
  ]
  return `${redactPaths(lines.join('\n'))}\n`
}
