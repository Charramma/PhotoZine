import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import net from 'node:net'
import path from 'node:path'

/**
 * 构建产物 + CDP 的最小驱动（开发期工具共用）。
 *
 * 冒烟（`smoke.mjs`）与版面视觉稿（`layoutProof.mjs`）都必须跑真实产物、走真实 IPC，
 * 这套"起应用、找窗口、在窗口里求值"的管道只留一份（AGENTS.md §2.2）。
 * 加 `--packaged` 时直接启动 electron-builder 的 win-unpacked 产物，
 * 用来验证打包后的资源路径与原生依赖（AGENTS.md §8.3、§10.1 T13-PACKAGE）。
 */

const require = createRequire(import.meta.url)
export const ELECTRON_BIN = require('electron')
export const SHARP = require('sharp')
const PACKAGED_EXE =
  process.env.PZ_PACKAGED_EXE ?? path.join(process.cwd(), 'release', 'win-unpacked', 'PhotoZine.exe')

/** 每次启动现取空闲端口：开发机同时跑冒烟与视觉稿时不会互相抢 9333 */
let debugBase = null

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('无法分配调试端口'))))
    })
  })
}

export async function launchApp(cwd = process.cwd()) {
  const port = await findFreePort()
  debugBase = `http://127.0.0.1:${port}`
  const debugArgs = [`--remote-debugging-port=${port}`, '--remote-allow-origins=*']
  if (process.argv.includes('--packaged')) {
    return spawn(PACKAGED_EXE, debugArgs, { stdio: 'inherit' })
  }
  return spawn(ELECTRON_BIN, [cwd, ...debugArgs], { stdio: 'inherit' })
}

/** Windows 下 electron 会派生子进程，只杀父进程会留下窗口（冒烟与视觉稿共用同一套收口） */
export function stopApp(app) {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    app.kill()
  }
}

export async function pageTargets() {
  try {
    const response = await fetch(`${debugBase}/json/list`)
    const list = await response.json()
    return list.filter((item) => item.type === 'page')
  } catch {
    return []
  }
}

export async function waitFor(description, task, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await task()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`等待超时：${description}`)
    await sleep(200)
  }
}

export function connect(webSocketDebuggerUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(webSocketDebuggerUrl)
    const pending = new Map()
    let nextId = 1

    const send = (method, params = {}) =>
      new Promise((resolveCall, rejectCall) => {
        const id = nextId
        nextId += 1
        pending.set(id, (message) => {
          if (message.error) rejectCall(new Error(`${method}: ${message.error.message}`))
          else resolveCall(message.result)
        })
        socket.send(JSON.stringify({ id, method, params }))
      })

    const session = {
      send,
      async evaluate(expression) {
        const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
        if (result.exceptionDetails) {
          throw new Error(
            `页面脚本异常：${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`
          )
        }
        return result.result.value
      },
      close() {
        if (socket.readyState === WebSocket.OPEN) socket.close()
      }
    }

    socket.addEventListener('open', () => resolve(session))
    socket.addEventListener('error', () => reject(new Error(`CDP 连接失败：${webSocketDebuggerUrl}`)))
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      const handler = pending.get(message.id)
      if (handler) {
        pending.delete(message.id)
        handler(message)
      }
    })
  })
}

export const editorTarget = async () =>
  (await pageTargets()).find((target) => target.url.endsWith('index.html') && !target.url.includes('print/'))

export const printTarget = async () => (await pageTargets()).find((target) => target.url.includes('print/index.html'))

/**
 * 页面正在导航时执行上下文会被销毁，`evaluate` 直接抛错。
 * 轮询式的就绪探测要把它当成"还没好"而不是"失败了"，什么时候算超时由 `waitFor` 决定。
 */
export async function safeEvaluate(session, expression) {
  try {
    return await session.evaluate(expression)
  } catch {
    return null
  }
}

/** 在编辑器窗口里调一次跨进程通道：调用失败也返回结果对象，让单项断言不中断整个流程 */
export async function callInEditor(session, channel, input) {
  try {
    return await session.evaluate(
      `window.pz.invoke(${JSON.stringify(channel)}, ${input === undefined ? 'undefined' : JSON.stringify(input)})`
    )
  } catch (error) {
    return { failure: error.message }
  }
}
