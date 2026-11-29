import { projectNameSchema, type ProjectDocument } from './schema'

/**
 * 项目信息与照片标记（需求文档 FR-PROJ-06 的 P0 子集、FR-PHOTO-05）：
 * 项目名、副标题、封面照片与"重点"标记的纯写入实现，界面统一经 `documentCommands` 调用。
 *
 * 项目名的合法性直接复用契约里的 `projectNameSchema`（trim、长度、Windows 非法字符），
 * 不在这里另写一份判定 —— 否则会出现"界面放行、落盘校验失败"的分叉（AGENTS.md §5.1）。
 */

export interface ProjectInfoPatch {
  name?: string
  subtitle?: string
  coverPhotoId?: string | null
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
  const coverPhotoId = patch.coverPhotoId === undefined ? document.meta.coverPhotoId : patch.coverPhotoId

  if (coverPhotoId !== null && !document.photos.some((photo) => photo.id === coverPhotoId)) {
    return { kind: 'invalid', reason: '封面照片不在这个项目里，请重新选择' }
  }
  if (
    name === document.meta.name &&
    subtitle === document.meta.subtitle &&
    coverPhotoId === document.meta.coverPhotoId
  ) {
    return { kind: 'unchanged' }
  }
  return {
    kind: 'applied',
    document: { ...document, meta: { ...document.meta, name, subtitle, coverPhotoId } }
  }
}

/**
 * 重点标记只影响排版权重（`computeLayout` 的 `starredEmphasis`），不改照片本身。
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
