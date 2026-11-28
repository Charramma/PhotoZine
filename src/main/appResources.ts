import path from 'node:path'
import { APP_ASSET_DIRS, APP_RESOURCES_DIR } from '@shared/domain/constants'

/**
 * 应用自带资源的绝对路径根。`__dirname` 是 `out/main`，向上两级即应用根：
 * `npm run dev` 与 `npm run smoke`（跑构建产物）都落在仓库根，
 * 打包后由 electron-builder 的 `extraResources` 把 `resources/` 放到同一相对位置 ——
 * T13 必须在打包产物里实测这条路径（AGENTS.md §8.3）。
 *
 * `pzfile://app/…` 授权的根是应用根（`app.getAppPath()`），渲染进程取用同一批文件时
 * 走 `src/shared/fs/pzfileUrl.ts`，两侧的路径段都从 `constants.ts` 派生，不分叉。
 */
export const APP_RESOURCES_ROOT = path.join(__dirname, '..', '..', APP_RESOURCES_DIR)

/** 模板 JSON 的目录：随包只读发布，应用不写它（D-08） */
export const TEMPLATES_DIR = path.join(APP_RESOURCES_ROOT, APP_ASSET_DIRS.templates)
