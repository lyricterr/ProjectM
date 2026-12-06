/**
 * 打包后处理（T7-04）
 *
 * 本机没有 Visual Studio / 代码签名环境，electron-builder 在 Windows 上
 * 默认会下载 winCodeSign（内含 rcedit）来改写 exe 的图标与版本信息，
 * 而该压缩包内的 darwin 动态库是符号链接，普通用户解压会失败
 * （ERROR: Cannot create symbolic link）。
 *
 * 解决办法：electron-builder.yml 里关闭 signAndEditExecutable，
 * 打包完成后由本脚本用仓库内置的 build/tools/rcedit-x64.exe 改写图标与版本信息。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const exePath = join(root, 'release', 'win-unpacked', 'ProjectM.exe')
const rcedit = join(root, 'build', 'tools', 'rcedit-x64.exe')
const icon = join(root, 'build', 'icon.ico')

if (!existsSync(exePath)) {
  console.error(`[post-dist] 未找到可执行文件：${exePath}，请先运行 electron-builder`)
  process.exit(1)
}
if (!existsSync(rcedit)) {
  console.error(`[post-dist] 缺少 rcedit：${rcedit}`)
  process.exit(1)
}

const version = String(pkg.version ?? '1.0.0')
const version4 = `${version}.0`
const args = [
  exePath,
  '--set-icon',
  icon,
  '--set-file-version',
  version4,
  '--set-product-version',
  version4,
  '--set-version-string',
  'FileDescription',
  '项目管家',
  '--set-version-string',
  'ProductName',
  '项目管家',
  '--set-version-string',
  'CompanyName',
  'ProjectM',
  '--set-version-string',
  'LegalCopyright',
  'Copyright © 2026 ProjectM',
  '--set-version-string',
  'OriginalFilename',
  'ProjectM.exe'
]

try {
  execFileSync(rcedit, args, { stdio: 'inherit' })
  const size = statSync(exePath).size
  console.log(`[post-dist] 已写入图标与版本信息：${exePath}（${(size / 1024 / 1024).toFixed(1)} MB）`)
} catch (e) {
  console.error('[post-dist] rcedit 执行失败：', e instanceof Error ? e.message : e)
  process.exit(1)
}
