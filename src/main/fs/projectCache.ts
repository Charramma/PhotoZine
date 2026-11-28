import { readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { PROJECT_DIRS } from '@shared/domain/constants'
import { projectPath } from './projectPath'

/**
 * 项目缓存统计与清理（需求文档 FR-PHOTO-06、FR-SET-02）：
 * 缓存 = `thumbnails/` 与 `derived/{preview,print,heic}`，全部可删可重建（AGENTS.md §5.5）。
 * 导出目录不在此列 —— 那是用户要拿走的 PDF，不是缓存。
 */

/** 可清理的缓存目录：目录本身保留，只清内容，后续模块继续假定它们存在 */
const CACHE_DIRS = [
  PROJECT_DIRS.thumbnails,
  PROJECT_DIRS.derivedPreview,
  PROJECT_DIRS.derivedPrint,
  PROJECT_DIRS.derivedHeic
] as const

export interface ProjectUsage {
  cacheBytes: number
  cacheFiles: number
  totalBytes: number
  totalFiles: number
}

interface TreeUsage {
  bytes: number
  files: number
}

async function measureTree(dir: string): Promise<TreeUsage> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  let bytes = 0
  let files = 0
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = await measureTree(full)
      bytes += nested.bytes
      files += nested.files
    } else if (entry.isFile()) {
      files += 1
      bytes += (await stat(full).catch(() => null))?.size ?? 0
    }
  }
  return { bytes, files }
}

/** 只统计展示需要的四个数：缓存占用给设置页，整项目占用给删除确认（FR-PROJ-05） */
export async function measureProject(root: string): Promise<ProjectUsage> {
  const [total, caches] = await Promise.all([
    measureTree(root),
    Promise.all(CACHE_DIRS.map((dir) => measureTree(projectPath(root, dir))))
  ])
  return {
    cacheBytes: caches.reduce((sum, usage) => sum + usage.bytes, 0),
    cacheFiles: caches.reduce((sum, usage) => sum + usage.files, 0),
    totalBytes: total.bytes,
    totalFiles: total.files
  }
}

/** 清空缓存目录的内容；返回清掉了多少，界面据此说明"接下来会自动重建" */
export async function clearProjectCache(root: string): Promise<{ clearedBytes: number; clearedFiles: number }> {
  let clearedBytes = 0
  let clearedFiles = 0
  for (const dir of CACHE_DIRS) {
    const full = projectPath(root, dir)
    const usage = await measureTree(full)
    clearedBytes += usage.bytes
    clearedFiles += usage.files
    const entries = await readdir(full, { withFileTypes: true }).catch(() => [])
    await Promise.all(
      entries.map((entry) => rm(path.join(full, entry.name), { recursive: true, force: true }))
    )
  }
  return { clearedBytes, clearedFiles }
}
