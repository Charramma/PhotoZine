import path from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

/** 三入口共用的路径别名：`@shared` 是主进程、预加载、编辑器与打印入口唯一允许互相引用的目录 */
const alias = { '@shared': path.resolve(__dirname, 'src/shared') }
const rendererRoot = path.resolve(__dirname, 'src/renderer')

/**
 * 生产构建的 CSP（T13、AGENTS.md §3.2）：页面只加载随包脚本，图片与字体只允许走授权协议，
 * 不给自己留任何联网出口。开发模式不注入 —— Vite 的 HMR 需要 websocket 与内联脚本，
 * 往开发里塞一套放宽的 CSP 只会制造"生产才出问题"的盲区；冒烟跑的就是生产构建。
 */
const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' pzfile:",
  "font-src 'self' pzfile:",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

const cspPlugin = {
  name: 'photozine-csp',
  apply: 'build' as const,
  transformIndexHtml(html: string) {
    return html.replace(
      '<head>',
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`
    )
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias },
    build: { lib: { entry: path.resolve(__dirname, 'src/main/index.ts') } }
  },
  preload: {
    // 沙箱化的 preload 无法 require node_modules，zod 必须打进预加载脚本内
    plugins: [externalizeDepsPlugin({ exclude: ['zod'] })],
    resolve: { alias },
    build: { lib: { entry: path.resolve(__dirname, 'src/preload/index.ts') } }
  },
  renderer: {
    root: rendererRoot,
    plugins: [react(), cspPlugin],
    resolve: { alias },
    build: {
      rollupOptions: {
        input: {
          editor: path.resolve(rendererRoot, 'index.html'),
          print: path.resolve(rendererRoot, 'print/index.html')
        }
      }
    }
  }
})
