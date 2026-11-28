import type { CacheClearOutcome, ProjectUsage } from '@shared/ipc/contract'

/** 缓存占用与清理（FR-SET-02、FR-PHOTO-06）：组件里不写通道名（AGENTS.md §4.4） */

export function getProjectUsage(root: string): Promise<ProjectUsage> {
  return window.pz.invoke('cache:stats', { root })
}

export function clearProjectCache(root: string): Promise<CacheClearOutcome> {
  return window.pz.invoke('cache:clear', { root })
}
