import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { reportDiagnostic } from './api/diag'
import { startSessionMirror } from './api/project'
import { APP_KEY_BINDINGS } from './keybindings'
import { registerKeyBindings } from './keymap'
import { flushSave } from './store/saveCoordinator'
import { EditorView } from './views/EditorView'
import './styles/tokens.css'
import './styles/global.css'

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('缺少 #root 挂载点')
}

// 渲染进程的异常只上报"哪一行、什么消息"，不把文件名（绝对路径）与上下文带出去
window.addEventListener('error', (event) => {
  void reportDiagnostic({
    level: 'error',
    message: event.message === '' ? '渲染进程脚本异常' : event.message,
    context: { line: event.lineno, column: event.colno }
  })
})
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason instanceof Error ? event.reason.message : String(event.reason)
  void reportDiagnostic({ level: 'error', message: `未处理的异步异常：${reason}` })
})

// 会话状态镜像主进程；全应用唯一的按键监听（AGENTS.md §4.14），键位表见 `keybindings.ts`
startSessionMirror()
registerKeyBindings(APP_KEY_BINDINGS)

// 主进程拦截了关窗：先把防抖窗口里的改动落盘，再回执让它销毁（AGENTS.md §3.5）
window.pz.onEvent('editor:before-close', () => {
  void flushSave().finally(() => {
    void window.pz.invoke('editor:close-ready')
  })
})

createRoot(rootElement).render(
  <StrictMode>
    <EditorView />
  </StrictMode>
)
