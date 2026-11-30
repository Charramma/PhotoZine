import { projectNameSchema, type ProjectDocument } from './schema'

/**
 * 项目信息与照片标记（需求文档 FR-PROJ-06、FR-PHOTO-05）：
 * 项目名、副标题与“重点”标记的纯写入实现，界面统一经 `documentCommands` 调用。
 *
 * 项目名的合法性直接复用契约里的 `projectNameSchema`（trim、长度、Windows 非法字符），
 * 不在这里另写一份判定 —— 否则会出现“界面放行、落盘校验失败”的分叉（AGENTS.md §5.1）。
 */

export interface ProjectInfoPatch {
  name?: string
  subtitle?: string
}

export type ProjectInfoOutcome =
  | { kind: 'applied'; document: ProjectDocument }
  | { kind: 'unchanged' }
  | { kind: 'invalid'; reason: string }

export function setProjectInfo(document: ProjectDocument, patch: ProjectInfoPatch): ProjectInfoOutcome {
  const parsedName = projectNameSchema.safeParse(patch.name ?? document.meta.name)
  if (!parsedName.success) {
    return { kind: 'invalid', reason: parsedName.error.issues[0]?.message ?? '项目名不合法' }
  }
  const name = parsedName.data
  const subtitle = (patch.subtitle ?? document.meta.subtitle).trim()

  if (name === document.meta.name && subtitle === document.meta.subtitle) {
    return { kind: 'unchanged' }
  }
  return {
    kind: 'applied',
    document: { ...document, meta: { ...document.meta, name, subtitle } }
  }
}

/**
 * 重点标记是素材区的整理标记，不再影响版面（自动排版已取消）。
 * 取消标记时把字段置为 `undefined`，落盘时 JSON 自然省略，保持文件精简。
 */
export function toggleStarred(document: ProjectDocument, photoId: string): ProjectDocument | null {
  if (!document.photos.some((photo) => photo.id === photoId)) return null
  return {
    ...document,
    photos: document.photos.map((photo) =>
      photo.id === photoId ? { ...photo, starred: photo.starred === true ? undefined : true } : photo
    )
  }
}
