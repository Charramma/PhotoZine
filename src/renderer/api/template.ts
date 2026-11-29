import type { Template } from '@shared/domain/template/schema'
import type { TemplateSummary } from '@shared/ipc/contract'

/** 模板取用（D-08）：界面只按 id 要配置，不解析磁盘上的模板文件 */
export function getTemplate(id: string): Promise<Template | null> {
  return window.pz.invoke('template:get', { id }).then(({ template }) => template)
}

/** 模板清单（FR-LAYOUT-04）：身份与由版式派生的可用尺寸，全量配置仍按 id 单独取 */
export function listTemplates(): Promise<TemplateSummary[]> {
  return window.pz.invoke('template:list').then(({ templates }) => templates)
}
