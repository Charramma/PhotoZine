import path from 'node:path'
import { BrowserWindow, app } from 'electron'
import { EDITOR_WINDOW, PRINT_WINDOW } from '@shared/domain/constants'
import { APP_RESOURCES_ROOT } from './appResources'

const preloadPath = path.join(__dirname, '../preload/index.js')

/**
 * 窗口与任务栏图标（自绘资产，源文件 `resources/icon/photozine.svg`）。
 * 开发期直接从仓库资源目录读；打包产物里的多帧 `.ico` 由 electron-builder 从这张 256 方图生成（T13）。
 */
const appIcon = path.join(APP_RESOURCES_ROOT, 'icon', 'photozine-256.png')

let editorWindow: BrowserWindow | null = null
let printWindow: BrowserWindow | null = null
/** 关窗收口：先让渲染进程 flush 改动，收到回执或超时后才真正销毁（AGENTS.md §3.5） */
let editorCloseAllowed = false
let editorCloseTimer: ReturnType<typeof setTimeout> | null = null

/** 两个窗口共用同一套构造选项，避免安全配置与图标分叉（AGENTS.md §3.2） */
function buildOptions(extra: Pick<Electron.BrowserWindowConstructorOptions, 'width' | 'height'>) {
  return {
    ...extra,
    show: false,
    icon: appIcon,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  } satisfies Electron.BrowserWindowConstructorOptions
}

function loadRendererEntry(win: BrowserWindow, entry: string, query?: Record<string, string>): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    const url = new URL(`${devUrl}/${entry}`)
    for (const [key, value] of Object.entries(query ?? {})) {
      url.searchParams.set(key, value)
    }
    void win.loadURL(url.toString())
    return
  }
  void win.loadFile(path.join(__dirname, '../renderer', entry), { query })
}

/** 真正销毁窗口：回执、超时与用户二次确认都收敛到这一处 */
function destroyEditorWindow(): void {
  if (editorCloseTimer !== null) {
    clearTimeout(editorCloseTimer)
    editorCloseTimer = null
  }
  editorCloseAllowed = true
  editorWindow?.destroy()
}

/** 渲染进程已把待写内容收口；调用后窗口立即销毁 */
export function confirmEditorClose(): void {
  if (editorWindow !== null) destroyEditorWindow()
}

export function createEditorWindow(): BrowserWindow {
  editorWindow = new BrowserWindow({
    ...buildOptions(EDITOR_WINDOW),
    minWidth: EDITOR_WINDOW.minWidth,
    minHeight: EDITOR_WINDOW.minHeight,
    title: 'PhotoZine'
  })

  editorWindow.once('ready-to-show', () => editorWindow?.show())

  // 关窗不立刻销毁：先问渲染进程要不要落盘，否则防抖窗口里的改动会被静默丢掉
  editorWindow.on('close', (event) => {
    const win = editorWindow
    if (win === null || editorCloseAllowed) return
    event.preventDefault()
    if (editorCloseTimer !== null) return
    if (win.webContents.isDestroyed()) {
      destroyEditorWindow()
      return
    }
    win.webContents.send('editor:before-close', {})
    editorCloseTimer = setTimeout(destroyEditorWindow, EDITOR_WINDOW.closeFlushTimeoutMs)
  })

  editorWindow.on('closed', () => {
    editorWindow = null
    editorCloseAllowed = false
    if (editorCloseTimer !== null) {
      clearTimeout(editorCloseTimer)
      editorCloseTimer = null
    }
  })

  loadRendererEntry(editorWindow, 'index.html')
  return editorWindow
}

export function getEditorWindow(): BrowserWindow | null {
  return editorWindow
}

/**
 * 打印窗口每次重建：上一份版面绝不复用，
 * 这是导出结果与当前文档一致的前提（总体设计稿 §6）。
 * 窗口创建与加载分开：调用方先登记快照（按窗口 id），再加载入口，
 * 避免打印页在快照登记前就来取。
 */
export function createPrintWindow(): BrowserWindow {
  printWindow?.destroy()

  printWindow = new BrowserWindow({
    ...buildOptions(PRINT_WINDOW),
    title: 'PhotoZine · 打印渲染',
    // 未打包时显示出来，便于肉眼确认版面渲染；正式构建中离屏渲染
    show: !app.isPackaged
  })

  printWindow.on('closed', () => {
    printWindow = null
  })

  return printWindow
}

/** 离屏导出窗口：不展示、不占用编辑器的打印窗口，生命周期由导出任务持有 */
export function createExportPrintWindow(): BrowserWindow {
  const base = buildOptions(PRINT_WINDOW)
  return new BrowserWindow({
    ...base,
    title: 'PhotoZine · 导出渲染',
    show: false,
    // 隐藏窗口默认会被节流，rAF 可能不跑；打印就绪协议用 rAF 收尾（§6），必须关掉节流
    webPreferences: { ...base.webPreferences, backgroundThrottling: false }
  })
}

export function loadPrintWindowEntry(win: BrowserWindow): void {
  loadRendererEntry(win, 'print/index.html')
}

export function getPrintWindow(): BrowserWindow | null {
  return printWindow
}

export function closePrintWindow(): void {
  printWindow?.close()
  printWindow = null
}
