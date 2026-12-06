/**
 * 外部文件 token 服务（04 §4.2 安全约定）：
 * 渲染层永不提交绝对路径。拖拽/选择文件后先换 token（绑定 webContents.id，30 分钟有效），
 * 归档时只提交 token，用后即删（一次性）。
 */
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { AppError } from '@shared/types/result'
import { SOURCE_TOKEN_TTL_MS } from '@shared/constants'
import type { RegisterSourcesResult } from '@shared/types/file'

interface SourceEntry {
  absPath: string
  webContentsId: number
  expiresAt: number
}

const store = new Map<string, SourceEntry>()

function sweep(now = Date.now()): void {
  for (const [token, entry] of store) {
    if (entry.expiresAt <= now) store.delete(token)
  }
}

/** 批量登记绝对路径，返回 token/文件名/大小 */
export function registerSources(absPaths: string[], webContentsId: number): RegisterSourcesResult {
  sweep()
  const tokens: string[] = []
  const names: string[] = []
  const sizes: number[] = []
  const now = Date.now()
  for (const absPath of absPaths) {
    if (!absPath) continue
    let size = 0
    try {
      const stat = statSync(absPath)
      if (stat.isDirectory()) {
        throw new AppError('E_UNSUPPORTED', '暂不支持直接拖入文件夹，请选择文件')
      }
      size = stat.size
    } catch (e) {
      if (e instanceof AppError) throw e
      throw new AppError('E_PATH_MISSING', `文件不存在或无法访问：${absPath}`)
    }
    const token = randomUUID()
    store.set(token, { absPath, webContentsId, expiresAt: now + SOURCE_TOKEN_TTL_MS })
    tokens.push(token)
    names.push(absPath.slice(absPath.lastIndexOf('\\') + 1) || absPath)
    sizes.push(size)
  }
  return { tokens, names, sizes }
}

/** 用 token 换绝对路径（一次性消费；越权/过期即报错） */
export function consumeSource(token: string, webContentsId: number): string {
  sweep()
  const entry = store.get(token)
  if (!entry) throw new AppError('E_NOT_FOUND', '文件授权已过期，请重新选择文件')
  if (entry.webContentsId !== webContentsId) {
    throw new AppError('E_PERMISSION', '无权使用该文件授权')
  }
  store.delete(token)
  return entry.absPath
}

/** 只查不删（批量归档前预检文件名用） */
export function peekSource(token: string, webContentsId: number): string {
  sweep()
  const entry = store.get(token)
  if (!entry) throw new AppError('E_NOT_FOUND', '文件授权已过期，请重新选择文件')
  if (entry.webContentsId !== webContentsId) {
    throw new AppError('E_PERMISSION', '无权使用该文件授权')
  }
  return entry.absPath
}

export function releaseToken(token: string): void {
  store.delete(token)
}

export function clearAllSources(): void {
  store.clear()
}

export function pendingSourceCount(): number {
  sweep()
  return store.size
}
