import type { DiagnosticExportOutcome, DiagnosticReportInput } from '@shared/ipc/contract'

/** 诊断上报与导出（FR-EDIT-04）：界面只发短消息，不读日志文件、不拼路径 */
export function reportDiagnostic(input: DiagnosticReportInput): Promise<void> {
  return window.pz.invoke('diag:report', input)
}

export function exportDiagnostics(): Promise<DiagnosticExportOutcome> {
  return window.pz.invoke('diag:export')
}
