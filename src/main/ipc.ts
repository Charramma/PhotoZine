import { stat } from 'node:fs/promises'
import { app, dialog, ipcMain, shell } from 'electron'
import { PROJECT_DIRS, PZFILE_ROOT_PROJECT } from '@shared/domain/constants'
import { PICKABLE_EXTENSIONS } from '@shared/domain/photo/imageFormat'
import {
  eventContract,
  invokeContract,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeInput,
  type InvokeOutput
} from '@shared/ipc/contract'
import { cancelPhotoImport, runPhotoImport } from './image/importJobs'
import { cancelDerivedEnsure, runDerivedEnsure } from './image/derivedJobs'
import { cancelExport, defaultExportTarget, openLastExport, revealLastExport, runExport } from './export/exportPdf'
import {
  closeProject,
  createProject,
  isProjectOpen,
  lookupProjectRoot,
  openProject,
  requireWriteAccess,
  saveProject,
  setReadOnlyListener
} from './fs/projectStore'
import { clearProjectCache, measureProject } from './fs/projectCache'
import { resolveInRoot } from './fs/projectPath'
import { deleteProject } from './fs/projectDelete'
import { grantPzfileRoot, revokePzfileRoot } from './fs/pzfile'
import {
  closePrintWindow,
  confirmEditorClose,
  createPrintWindow,
  getEditorWindow,
  getPrintWindow,
  loadPrintWindowEntry
} from './windows'
import { disposePrintWindow, markPrintReady, preparePrintWindow, takePrintSnapshot } from './printWindowState'
import { exportDiagnosticReport, recordDiagnostic, recordFailure } from './diagnostics'
import { userReason } from '@shared/domain/userError'

interface HandleContext {
  senderId: number
  /** 把事件送回发起这次调用的窗口：导入进度属于发起方，不该广播给别的窗口 */
  emit<C extends EventChannel>(channel: C, payload: EventPayload<C>): void
}

/**
 * 注册请求—响应通道。入站按契约解析，出站同样解析后再返回，
 * 使"渲染进程拿到的形状"与契约不可能分叉（AGENTS.md §3.4）。
 */
function handle<C extends InvokeChannel>(
  channel: C,
  resolver: (input: InvokeInput<C>, context: HandleContext) => InvokeOutput<C> | Promise<InvokeOutput<C>>
): void {
  ipcMain.handle(channel, async (event, raw: unknown) => {
    const contract = invokeContract[channel]
    // 按 channel 索引得到的契约对象是联合类型，此处收窄回该通道对应的输入输出类型
    const input = contract.input.parse(raw) as InvokeInput<C>
    const context: HandleContext = {
      senderId: event.sender.id,
      emit: <C2 extends EventChannel>(next: C2, payload: EventPayload<C2>): void => {
        if (event.sender.isDestroyed()) return
        event.sender.send(next, eventContract[next].parse(payload))
      }
    }
    try {
      const output = await resolver(input, context)
      return contract.output.parse(output) as InvokeOutput<C>
    } catch (error) {
      // 未收口的异常不能把英文堆栈抛给渲染层：记日志，界面只看到一句可行动的中文原因
      recordFailure(`IPC ${channel} 失败`, error)
      throw new Error(userReason(error), { cause: error })
    }
  })
}

function notifyEditor<C extends EventChannel>(channel: C, payload: EventPayload<C>): void {
  const editor = getEditorWindow()
  if (!editor || editor.isDestroyed()) return
  editor.webContents.send(channel, eventContract[channel].parse(payload))
}

/** 原生对话框：编辑器窗口在就以它为父窗口，界面不被阻塞（AGENTS.md §3.5） */
async function askOpenDialog(options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  const owner = getEditorWindow()
  return owner && !owner.isDestroyed() ? dialog.showOpenDialog(owner, options) : dialog.showOpenDialog(options)
}

/** 所有图片扩展名摊平成一个列表，供文件选择器过滤；由导入准入表派生，白名单只此一份（AGENTS.md §2.2） */

/**
 * 每个打印窗口的待渲染快照与就绪状态在 `printWindowState.ts` 里按窗口 id 管理：
 * 编辑器的手动打印窗口与导出离屏窗口可能同时存在，全局只留一份会串版面。
 */
export function registerIpcHandlers(): void {
  // 锁被接管时存储层只改内存不够：界面必须同步切到只读提示，否则用户会继续编辑再被拒写
  setReadOnlyListener((root, reason) => {
    recordDiagnostic('warn', '项目转为只读', { reason })
    notifyEditor('project:read-only', { root, reason })
  })

  handle('app:get-info', () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    userDataPath: app.getPath('userData'),
    packaged: app.isPackaged
  }))

  handle('print-window:open', (snapshot) => {
    const window = createPrintWindow()
    // 用 webContents.id 而不是 BrowserWindow.id：打印页回传时的 senderId 是前者（两者不是同一个数）
    const windowId = window.webContents.id
    preparePrintWindow(windowId, snapshot)
    loadPrintWindowEntry(window)
    return { windowId }
  })

  handle('print-window:take', (_input, context) => ({ snapshot: takePrintSnapshot(context.senderId) }))

  handle('print-window:report-ready', ({ pages }, context) => {
    markPrintReady(context.senderId, pages)
    // 只有编辑器的打印窗口需要把"渲染完成"回显到界面；导出窗口的完成由任务自己等
    if (getPrintWindow()?.webContents.id === context.senderId) {
      notifyEditor('print-window:ready', { windowId: context.senderId, pages, at: new Date().toISOString() })
    }
  })

  handle('print-window:close', () => {
    const window = getPrintWindow()
    if (window !== null) disposePrintWindow(window.webContents.id)
    closePrintWindow()
  })

  handle('dialog:pick-project-folder', async () => {
    const picked = await askOpenDialog({
      title: '选择项目文件夹',
      buttonLabel: '选择',
      properties: ['openDirectory']
    })
    return { root: picked.canceled ? null : (picked.filePaths[0] ?? null) }
  })

  handle('dialog:pick-project-parent', async () => {
    const picked = await askOpenDialog({
      title: '选择新项目放在哪个文件夹',
      buttonLabel: '选择',
      properties: ['openDirectory', 'createDirectory']
    })
    return { root: picked.canceled ? null : (picked.filePaths[0] ?? null) }
  })

  handle('dialog:pick-photos', async () => {
    const picked = await askOpenDialog({
      title: '选择照片',
      buttonLabel: '添加',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '照片', extensions: [...PICKABLE_EXTENSIONS] }]
    })
    return { files: picked.canceled ? [] : picked.filePaths }
  })

  // 版式声明按文档所用的模板取（D-08）：模板不存在时全部按"未知版式"处理，校验器只告警、不猜槽位数
  handle('project:open', async ({ root }) => {
    const outcome = await openProject(root)
    if (outcome.kind === 'opened') {
      // 单会话：旧项目在打开新项目成功时已被收掉，这里只保留新根的 pzfile 授权
      revokePzfileRoot(PZFILE_ROOT_PROJECT)
      grantPzfileRoot(PZFILE_ROOT_PROJECT, outcome.project.root)
    }
    recordDiagnostic(outcome.kind === 'opened' ? 'info' : 'warn', '打开项目', {
      kind: outcome.kind,
      photos: outcome.kind === 'opened' ? outcome.project.document.photos.length : 0
    })
    // 会话由主进程定调，编辑器窗口镜像它：谁发起打开都一样，界面不自己记一份
    notifyEditor('project:session', outcome)
    return outcome
  })

  handle('project:close', async ({ root }) => {
    const wasOpen = isProjectOpen(root)
    await closeProject(root)
    // 只撤销本次关掉的那一份授权：关一个没打开的项目不该影响当前会话
    if (wasOpen) revokePzfileRoot(PZFILE_ROOT_PROJECT)
    recordDiagnostic('info', '关闭项目')
    notifyEditor('project:closed', { root })
  })

  handle('project:save', async ({ root, document }) => saveProject(root, document))

  // 编辑器把待写改动收口完毕，主进程才真正销毁被拦下的窗口
  handle('editor:close-ready', () => confirmEditorClose())

  handle('project:create', async ({ parent, name }) => {
    const outcome = await createProject(parent, name)
    recordDiagnostic(outcome.kind === 'created' ? 'info' : 'warn', '新建项目', {
      kind: outcome.kind,
      name
    })
    return outcome
  })

  handle('project:delete', async ({ root, name, permanent }) => {
    if (isProjectOpen(root)) {
      return { kind: 'refused', reason: '项目正在当前窗口打开，请先关闭再删除' }
    }
    const outcome = await deleteProject(root, name, permanent)
    recordDiagnostic(outcome.kind === 'deleted' ? 'info' : 'warn', permanent ? '永久删除项目' : '删除项目', {
      kind: outcome.kind,
      permanent
    })
    return outcome
  })

  handle('cache:stats', async ({ root }) => {
    const resolved = lookupProjectRoot(root)
    if (resolved === null) return { cacheBytes: 0, cacheFiles: 0, totalBytes: 0, totalFiles: 0 }
    return measureProject(resolved)
  })

  handle('cache:clear', async ({ root }) => {
    const access = requireWriteAccess(root)
    if (access.kind === 'denied') return { kind: 'refused', reason: access.reason }
    const cleared = await clearProjectCache(access.root)
    recordDiagnostic('info', '清理派生图缓存', { bytes: cleared.clearedBytes, files: cleared.clearedFiles })
    return { kind: 'cleared', ...cleared }
  })

  handle('photo:import', async (input, context) => {
    const outcome = await runPhotoImport(input, (progress) =>
      context.emit('photo:import-progress', { requestId: input.requestId, ...progress })
    )
    recordDiagnostic(outcome.kind === 'imported' ? 'info' : 'warn', '导入照片', {
      kind: outcome.kind,
      imported: outcome.kind === 'imported' ? outcome.photos.length : 0,
      failed: outcome.kind === 'imported' ? outcome.failures.length : 0
    })
    return outcome
  })

  handle('photo:import-cancel', ({ requestId }) => ({ cancelled: cancelPhotoImport(requestId) }))

  // 只认已打开项目的照片目录：根从会话登记取，文件名再过一次根内解析（不接受任意路径）
  handle('photo:reveal', async ({ root, fileName }) => {
    const resolvedRoot = lookupProjectRoot(root)
    if (resolvedRoot === null) return { revealed: false, reason: '项目尚未打开，请先打开项目' }
    const target = resolveInRoot(resolvedRoot, `${PROJECT_DIRS.photos}/${fileName}`)
    if (target === null) return { revealed: false, reason: '这个文件名不合法，无法定位' }
    if ((await stat(target).catch(() => null)) === null) {
      return { revealed: false, reason: '项目里找不到这张照片的拷贝，可能已被移动或删除' }
    }
    shell.showItemInFolder(target)
    return { revealed: true }
  })

  handle('preview:ensure', (input, context) =>
    runDerivedEnsure('preview', input, (progress) =>
      context.emit('derived:progress', { requestId: input.requestId, tier: 'preview', ...progress })
    )
  )

  handle('preview:cancel', ({ requestId }) => ({ cancelled: cancelDerivedEnsure(requestId) }))

  handle('thumb:ensure', (input, context) =>
    runDerivedEnsure('thumb', input, (progress) =>
      context.emit('derived:progress', { requestId: input.requestId, tier: 'thumb', ...progress })
    )
  )

  handle('thumb:cancel', ({ requestId }) => ({ cancelled: cancelDerivedEnsure(requestId) }))

  handle('export:default-target', ({ root, projectName }) => ({
    path: defaultExportTarget(root, projectName, new Date())
  }))

  handle('export:pick-path', async ({ defaultPath }) => {
    const options = {
      title: '导出 PDF',
      defaultPath,
      buttonLabel: '导出',
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }]
    }
    const owner = getEditorWindow()
    const picked =
      owner === null || owner.isDestroyed()
        ? await dialog.showSaveDialog(options)
        : await dialog.showSaveDialog(owner, options)
    return { path: picked.canceled || picked.filePath === '' ? null : picked.filePath }
  })

  handle('export:start', async (input, context) => {
    const outcome = await runExport(input, (progress) => context.emit('export:progress', progress))
    recordDiagnostic(outcome.kind === 'done' ? 'info' : outcome.kind === 'cancelled' ? 'warn' : 'error', '导出结束', {
      kind: outcome.kind,
      quality: input.document.export.quality,
      pages: outcome.kind === 'done' ? outcome.pages : input.document.pages.length,
      ...(outcome.kind === 'failed' ? { stage: outcome.stage } : {})
    })
    return outcome
  })

  handle('export:cancel', ({ requestId }) => ({ cancelled: cancelExport(requestId) }))

  handle('export:reveal-last', () => ({ revealed: revealLastExport() }))

  handle('export:open-last', () => openLastExport())

  // 渲染进程的异常与关键操作上报（FR-EDIT-04）；诊断包由用户显式导出，绝不自动发送
  handle('diag:report', ({ level, message, context }) => recordDiagnostic(level, message, context))

  handle('diag:export', () => exportDiagnosticReport(getEditorWindow()))
}
