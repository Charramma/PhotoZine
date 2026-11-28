/**
 * 导出文件名（需求文档 FR-EXPORT-04）：项目名 + 本地时间戳，落在项目 `export/` 下。
 * 纯函数，界面摘要与主进程默认路径共用这一份口径；重名时由主进程追加序号，不在这里猜。
 */
const pad2 = (value: number): string => String(value).padStart(2, '0')

export function defaultExportFileName(projectName: string, at: Date): string {
  const stamp = [
    at.getFullYear(),
    pad2(at.getMonth() + 1),
    pad2(at.getDate()),
    '-',
    pad2(at.getHours()),
    pad2(at.getMinutes()),
    pad2(at.getSeconds())
  ].join('')
  return `${projectName}-${stamp}.pdf`
}
