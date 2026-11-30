import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/** 只测跨进程共享的纯逻辑与主进程的磁盘逻辑；界面行为在集成冒烟中验证 */
export default defineConfig({
  resolve: {
    alias: { '@shared': fileURLToPath(new URL('src/shared', import.meta.url)) }
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // 项目锁用例内部有 15s 的等待：默认 5s 会在慢机器上误报超时
    testTimeout: 20000
  }
})
