import type { AppInfo } from '@shared/ipc/contract'

/** 应用信息的跨进程调用（AGENTS.md §4.4：组件里不出现通道名） */
export function getAppInfo(): Promise<AppInfo> {
  return window.pz.invoke('app:get-info')
}
