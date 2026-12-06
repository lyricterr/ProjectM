#!/usr/bin/env node
/**
 * 开发启动包装器（Windows / 本机环境专用）。
 *
 * 背景：本机 shell 环境里存在 `ELECTRON_RUN_AS_NODE=1`（由宿主运行时注入）。
 * 若不清除，`electron.exe` 会以纯 Node 模式启动，导致 `require('electron')`
 * 返回可执行文件路径字符串，主进程立刻抛
 * `TypeError: Cannot read properties of undefined (reading 'requestSingleInstanceLock')`。
 *
 * 因此所有需要真正启动 Electron 窗口的命令都应经过本脚本。
 * 用法：node scripts/dev.mjs [dev|preview] [额外参数...]
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const cli = resolve(root, 'node_modules/electron-vite/bin/electron-vite.js')

const args = process.argv.slice(2)
const command = args[0] ?? 'dev'
const rest = args.slice(1)

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(process.execPath, [cli, command, ...rest], {
  cwd: root,
  stdio: 'inherit',
  env,
  windowsHide: false
})

child.on('exit', (code) => process.exit(code ?? 0))
child.on('error', (err) => {
  console.error('[dev.mjs] 启动 electron-vite 失败：', err)
  process.exit(1)
})
