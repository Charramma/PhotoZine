import { PHOTO_NAME_MAX_LENGTH } from '../constants'
import { normalizeNameSegment } from '@shared/fs/relativePath'
import type { ProjectDocument } from './schema'

/**
 * 照片重命名（需求文档 FR-PHOTO-04 的文件名一栏）：只改主名，扩展名跟着照片走。
 *
 * 这里产出的是**纯文档改动** —— `photos/` 里的文件由 `projectStore.saveProject` 按
 * 前后文档的差集去改名（总体设计稿 §7"磁盘是文档的投影"）。这样做而不是"先改文件再改文档"，
 * 是因为撤销栈只存文档快照：改名进不了撤销栈，Ctrl+Z 之后磁盘与文档就会各说一套。
 *
 * 合法性复用契约里 `storedFileNameSchema` 的同一套词法规则（`normalizeNameSegment`），
 * 不在这里另写一份字符集，避免"界面放行、落盘被拒"的分叉（AGENTS.md §5.1）。
 */

export type RenamePhotoOutcome =
  | { kind: 'applied'; document: ProjectDocument }
  | { kind: 'unchanged' }
  | { kind: 'invalid'; reason: string }

/** 扩展名（含点号）：`photos/` 里的名字恒带扩展名，没有就按空串处理 */
function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(dot) : ''
}

/** 只换扩展名的改名在 Windows 上仍是同一个文件：比较与冲突判定都要忽略大小写 */
const sameName = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase()

export function renamePhoto(document: ProjectDocument, photoId: string, input: string): RenamePhotoOutcome {
  const photo = document.photos.find((candidate) => candidate.id === photoId)
  if (photo === undefined) return { kind: 'invalid', reason: '这张照片不在当前项目里' }

  const extension = extensionOf(photo.fileName)
  const typed = input.trim()
  // 允许把整名（含扩展名）粘进来：再拼一次就变成「日落.jpg.jpg」
  const stem =
    extension !== '' && sameName(typed.slice(-extension.length), extension)
      ? typed.slice(0, -extension.length).trim()
      : typed

  if (stem === '') return { kind: 'invalid', reason: '文件名不能为空' }
  // 主名以点号结尾会拼出「日落..jpg」：看着像 bug，直接说清而不是默默生成
  if (stem.endsWith('.')) return { kind: 'invalid', reason: '文件名不能以点号结尾' }

  if (stem.length > PHOTO_NAME_MAX_LENGTH) {
    return { kind: 'invalid', reason: `文件名不得超过 ${PHOTO_NAME_MAX_LENGTH} 个字符（不含扩展名）` }
  }
  const fileName = `${stem}${extension}`
  if (normalizeNameSegment(fileName) === null) {
    return { kind: 'invalid', reason: '文件名不能包含 \\ / : * ? " < > | 这些字符，也不能以点号或空格结尾' }
  }

  const clash = document.photos.find(
    (candidate) => candidate.id !== photoId && sameName(candidate.fileName, fileName)
  )
  if (clash !== undefined) return { kind: 'invalid', reason: `已有同名照片「${clash.fileName}」，请换一个名字` }

  if (fileName === photo.fileName) return { kind: 'unchanged' }

  return {
    kind: 'applied',
    document: {
      ...document,
      photos: document.photos.map((candidate) =>
        candidate.id === photoId ? { ...candidate, fileName } : candidate
      )
    }
  }
}
