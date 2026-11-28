import { describe, expect, it } from 'vitest'
import { DIAGNOSTICS } from './constants'
import { appendDiagnostic, formatDiagnostics, redactPaths, type DiagnosticEntry } from './diagnostics'

/** 诊断日志契约（FR-EDIT-04、AGENTS.md §5.9）：环形上限、可复盘、绝对路径脱敏 */

const entry = (index: number): DiagnosticEntry => ({
  at: `2026-11-29T02:00:${String(index % 60).padStart(2, '0')}.000Z`,
  level: 'info',
  message: `第 ${index} 步`
})

describe('appendDiagnostic', () => {
  it(`只保留最近 ${DIAGNOSTICS.limit} 条`, () => {
    let entries: DiagnosticEntry[] = []
    for (let index = 0; index < DIAGNOSTICS.limit + 7; index += 1) {
      entries = appendDiagnostic(entries, entry(index))
    }

    expect(entries).toHaveLength(DIAGNOSTICS.limit)
    expect(entries[0]?.message).toBe('第 7 步')
    expect(entries.at(-1)?.message).toBe(`第 ${DIAGNOSTICS.limit + 6} 步`)
  })

  it('不修改原数组', () => {
    const original: DiagnosticEntry[] = []
    const next = appendDiagnostic(original, entry(0))

    expect(original).toHaveLength(0)
    expect(next).toHaveLength(1)
  })
})

describe('redactPaths 与格式化', () => {
  it('盘符路径与 UNC 路径都替换为 <path>，其余内容保留', () => {
    expect(redactPaths('打开 D:\\照片\\2026 失败')).toBe('打开 <path> 失败')
    expect(redactPaths('网络 \\\\nas\\share\\a.jpg 不可读')).toBe('网络 <path> 不可读')
    expect(redactPaths('相对路径 photos/a.jpg 保留')).toBe('相对路径 photos/a.jpg 保留')
  })

  it('头部与条目按行输出，上下文落在括号里', () => {
    const report = formatDiagnostics(
      [
        {
          at: '2026-11-29T02:00:00.000Z',
          level: 'error',
          message: '导出失败',
          context: { stage: 'fonts', code: 3 }
        }
      ],
      ['PhotoZine 0.0.0', '平台 win32']
    )

    expect(report).toContain('PhotoZine 0.0.0')
    expect(report).toContain('平台 win32')
    expect(report).toContain('[error] 导出失败 (stage=fonts, code=3)')
    expect(report.endsWith('\n')).toBe(true)
  })
})
