import { useEffect, useState } from 'react'
import type { Template } from '@shared/domain/template/schema'
import { userReason } from '@shared/domain/userError'
import { getTemplate } from '../api/template'

export interface TemplateState {
  template: Template | null
  error: string | null
}

/**
 * 按文档的 `layout.templateId` 取模板（D-08）：预览、照片移除的版面自愈都要同一份配置。
 * 这里只做"取与报错"，不缓存第二份模板形状 —— 配置有几 KB，取一次就够一次操作。
 */
export function useTemplate(templateId: string | undefined): TemplateState {
  const [state, setState] = useState<TemplateState>({ template: null, error: null })

  useEffect(() => {
    if (templateId === undefined) {
      setState({ template: null, error: null })
      return
    }
    let active = true
    setState({ template: null, error: null })
    void getTemplate(templateId)
      .then((loaded) => {
        if (!active) return
        if (loaded === null) {
          setState({ template: null, error: `模板「${templateId}」没有随包提供，版面无法渲染` })
          return
        }
        setState({ template: loaded, error: null })
      })
      .catch((error: unknown) => {
        if (active) setState({ template: null, error: userReason(error) })
      })
    return () => {
      active = false
    }
  }, [templateId])

  return state
}
