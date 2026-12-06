import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

/**
 * 单元测试配置（T7-05 相关）
 *
 * 注意：本机的 better-sqlite3 是给 Electron ABI 130 编译的，普通 node 加载会失败，
 * 因此 vitest 只跑纯函数/纯逻辑测试（sanitizeName、pathGuard、金额/日期格式化等），
 * 涉及数据库与文件系统的集成验证走 `pnpm smoke`（在 Electron 内运行）。
 */
export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(process.cwd(), 'src/shared'),
      '@main': resolve(process.cwd(), 'src/main')
    }
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    reporters: ['default']
  }
})
