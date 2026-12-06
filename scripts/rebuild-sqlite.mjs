#!/usr/bin/env node
/**
 * better-sqlite3 原生模块装配（本机无 MSVC，不能走 node-gyp 编译）
 * 用法：pnpm rebuild
 * 逻辑：优先用 .cache 内已下载的二进制，否则从 npmmirror 拉取 Electron ABI 预编译包并解压。
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = join(root, 'node_modules', 'better-sqlite3')
const releaseDir = join(pkgDir, 'build', 'Release')
const target = join(releaseDir, 'better_sqlite3.node')

const VERSION = '11.7.0'
const ABI = 'electron-v130' // Electron 33.x
const MIRRORS = [
  `https://registry.npmmirror.com/-/binary/better-sqlite3/v${VERSION}/better-sqlite3-v${VERSION}-${ABI}-win32-x64.tar.gz`,
  `https://cdn.npmmirror.com/binaries/better-sqlite3/v${VERSION}/better-sqlite3-v${VERSION}-${ABI}-win32-x64.tar.gz`,
  `https://github.com/WiseLibs/better-sqlite3/releases/download/v${VERSION}/better-sqlite3-v${VERSION}-${ABI}-win32-x64.tar.gz`
]

const cacheDir = join(root, '.cache')
const cacheFile = join(cacheDir, 'better_sqlite3.node')
const tarFile = join(tmpdir(), `better-sqlite3-v${VERSION}-${ABI}-win32-x64.tar.gz`)

async function download(url, file) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  writeFileSync(file, buf)
  return buf.length
}

async function main() {
  if (!existsSync(pkgDir)) {
    console.error('未找到 node_modules/better-sqlite3，请先执行 pnpm install --ignore-scripts')
    process.exit(1)
  }
  mkdirSync(releaseDir, { recursive: true })

  if (existsSync(cacheFile)) {
    copyFileSync(cacheFile, target)
    console.log(`[rebuild-sqlite] 使用缓存 → ${target}`)
    return
  }

  let lastErr
  for (const url of MIRRORS) {
    try {
      const size = await download(url, tarFile)
      console.log(`[rebuild-sqlite] 已下载 ${Math.round(size / 1024)} KB ← ${url}`)
      const extractDir = join(tmpdir(), `bs3-extract-${Date.now()}`)
      mkdirSync(extractDir, { recursive: true })
      execFileSync('tar', ['-xzf', tarFile, '-C', extractDir], { stdio: 'inherit' })
      const found = join(extractDir, 'build', 'Release', 'better_sqlite3.node')
      if (!existsSync(found)) throw new Error('压缩包内未找到 better_sqlite3.node')
      copyFileSync(found, target)
      mkdirSync(cacheDir, { recursive: true })
      copyFileSync(found, cacheFile)
      rmSync(extractDir, { recursive: true, force: true })
      rmSync(tarFile, { force: true })
      console.log(`[rebuild-sqlite] 完成 → ${target}`)
      return
    } catch (e) {
      lastErr = e
      console.warn(`[rebuild-sqlite] 失败：${e instanceof Error ? e.message : e}`)
    }
  }
  throw lastErr ?? new Error('全部镜像下载失败')
}

main().catch((e) => {
  console.error('[rebuild-sqlite] 装配失败：', e)
  process.exit(1)
})

void renameSync
