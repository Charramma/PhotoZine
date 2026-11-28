import type { ProjectDir } from '../constants'

/**
 * 派生文件的落盘位置（总体设计稿 §5、AGENTS.md §6.2）：文件名只由 `photoId` 决定，
 * 与用户给的文件名解耦，档位由目录区分。界面侧构造 `pzfile` URL 与主进程写盘共用这一份拼法，
 * 避免"取图的路径"与"写图的路径"长得不一样。
 */
export const derivedPath = (dir: ProjectDir, photoId: string): string => `${dir}/${photoId}.jpg`
