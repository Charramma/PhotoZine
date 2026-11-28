import { readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { shell } from 'electron'
import { PROJECT_DIRS, PROJECT_FILES } from '@shared/domain/constants'
import { projectDocumentSchema, projectNameSchema } from '@shared/domain/project/schema'
import { userReason } from '@shared/domain/userError'
import { acquireProjectLock, releaseProjectLock } from './projectLock'
import { projectPath } from './projectPath'

/**
 * 删除项目与"已移除照片"的文件回收（需求文档 FR-PROJ-05、FR-PHOTO-03、总体设计稿 D-13）。
 *
 * 移除照片只改文档且可撤销，所以项目内的拷贝不能立刻删 —— 撤销回来会指向一个不存在的文件。
 * 真正的回收发生在关闭项目时（改动已落盘）：`photos/` 里没有文档引用的名字、
 * 以及缓存目录里没有对应 photoId 的派生图，一律移入系统回收站。
 * 缓存本身是可丢弃的，但既然回收站是默认语义，就一并用它，用户还有一次反悔的机会。
 */

export type DeleteProjectOutcome =
  | { kind: 'deleted'; permanent: boolean }
  | { kind: 'refused'; reason: string }
  | { kind: 'failed'; reason: string }

export interface OrphanSweep {
  trashed: number
  failed: number
}

const CACHE_ID_DIRS = [
  PROJECT_DIRS.thumbnails,
  PROJECT_DIRS.derivedPreview,
  PROJECT_DIRS.derivedPrint,
  PROJECT_DIRS.derivedHeic
] as const

/** 删除项目：输入名必须与磁盘上的项目名一致，且不能被任何实例持有项目锁 */
export async function deleteProject(root: string, name: string, permanent: boolean): Promise<DeleteProjectOutcome> {
  const text = await readFile(projectPath(root, PROJECT_FILES.data), 'utf8').catch(() => null)
  if (text === null) return { kind: 'refused', reason: '这个文件夹里没有 project.json，已经不是可删除的项目' }

  let actualName: string
  try {
    const parsed = projectNameSchema.safeParse((JSON.parse(text) as { meta?: { name?: unknown } }).meta?.name)
    if (!parsed.success) return { kind: 'refused', reason: '读不出项目名，已拒绝删除；请确认项目文件没有损坏' }
    actualName = parsed.data
  } catch {
    return { kind: 'refused', reason: '项目文件不是合法 JSON，已拒绝删除' }
  }
  if (actualName !== name) return { kind: 'refused', reason: `项目名不匹配：当前项目是「${actualName}」` }

  const lock = await acquireProjectLock(root)
  if (lock.kind === 'busy') {
    return { kind: 'refused', reason: `项目正在别处打开（${lock.owner.machine} / PID ${lock.owner.pid}），已拒绝删除` }
  }
  try {
    if (permanent) await rm(root, { recursive: true, force: true })
    else await shell.trashItem(root)
    return { kind: 'deleted', permanent }
  } catch (error) {
    return { kind: 'failed', reason: userReason(error) }
  } finally {
    // 回收后锁文件随文件夹一起离开；这里只清理仍在原位的那份
    await releaseProjectLock(lock.lock)
  }
}

/** 按磁盘上的文档回收无引用的原图拷贝与派生图；文档读不出来时什么都不动 */
export async function trashOrphanPhotos(root: string): Promise<OrphanSweep> {
  const text = await readFile(projectPath(root, PROJECT_FILES.data), 'utf8').catch(() => null)
  if (text === null) return { trashed: 0, failed: 0 }

  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { trashed: 0, failed: 0 }
  }
  const parsed = projectDocumentSchema.safeParse(json)
  if (!parsed.success) return { trashed: 0, failed: 0 }

  const names = new Set(parsed.data.photos.map((photo) => photo.fileName))
  const ids = new Set(parsed.data.photos.map((photo) => photo.id))
  const targets: string[] = []

  const photoDir = projectPath(root, PROJECT_DIRS.photos)
  for (const entry of await readdir(photoDir, { withFileTypes: true }).catch(() => [])) {
    if (entry.isFile() && !names.has(entry.name)) targets.push(path.join(photoDir, entry.name))
  }
  for (const dir of CACHE_ID_DIRS) {
    const full = projectPath(root, dir)
    for (const entry of await readdir(full, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile()) continue
      const photoId = path.basename(entry.name, path.extname(entry.name))
      if (!ids.has(photoId)) targets.push(path.join(full, entry.name))
    }
  }

  let trashed = 0
  let failed = 0
  for (const target of targets) {
    try {
      await shell.trashItem(target)
      trashed += 1
    } catch {
      failed += 1
    }
  }
  return { trashed, failed }
}
