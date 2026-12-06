/**
 * 全链路冒烟启动器（`pnpm smoke`）
 *
 * 1. 先 `npm run build`（含 tsc --noEmit + electron-vite build）；
 * 2. 用临时数据目录（`.smoke-data/<时间戳>`）启动 Electron 主进程；
 * 3. 主进程检测到 `PROJECTM_SMOKE=1` 后执行 src/main/smoke.ts，跑完按结果退出；
 * 4. 退出码 0 = 全部通过，非 0 = 有失败项（详细输出见控制台与 smoke-report.txt）。
 *
 * 为什么要绕一层：本机 shell 注入了 ELECTRON_RUN_AS_NODE=1，
 * 直接 spawn electron.exe 会退化成纯 Node 模式（app 为 undefined）。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electronExe = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')

if (!existsSync(electronExe)) {
  console.error(`[smoke] 未找到 Electron：${electronExe}，请先执行 pnpm install --ignore-scripts 与 node node_modules/electron/install.js`)
  process.exit(1)
}

console.log('[smoke] 构建产物中…')
const build = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit', shell: true })
if (build.status !== 0) {
  console.error('[smoke] 构建失败，已中止冒烟')
  process.exit(1)
}

const dataDir = join(root, '.smoke-data', String(Date.now()))
mkdirSync(dataDir, { recursive: true })

const env = { ...process.env, PROJECTM_DATA_DIR: dataDir, PROJECTM_SMOKE: '1' }
delete env.ELECTRON_RUN_AS_NODE

console.log(`[smoke] 启动 Electron（数据目录 ${dataDir}）…`)
const child = spawn(electronExe, ['.', `--user-data-dir=${join(dataDir, 'userdata')}`], {
  cwd: root,
  env,
  stdio: 'inherit'
})

child.on('error', (e) => {
  console.error('[smoke] 启动失败：', e)
  process.exit(1)
})

child.on('exit', (code) => {
  const reportPath = join(dataDir, 'smoke-report.txt')
  if (existsSync(reportPath)) {
    console.log(`\n[smoke] ===== 报告（${reportPath}）=====`)
    console.log(readFileSync(reportPath, 'utf8'))
  }
  if (code === 0) {
    console.log('\n[smoke] ✅ 全链路冒烟通过')
  } else {
    console.error(`\n[smoke] ❌ 冒烟失败（退出码 ${code ?? 'null'}）`)
  }
  process.exit(code ?? 1)
})
