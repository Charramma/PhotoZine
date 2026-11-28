import type { Template } from '@shared/domain/template/schema'

/** 模板取用（D-08）：界面只按 id 要配置，不解析磁盘上的模板文件 */
export function getTemplate(id: string): Promise<Template | null> {
  return window.pz.invoke('template:get', { id }).then(({ template }) => template)
}
