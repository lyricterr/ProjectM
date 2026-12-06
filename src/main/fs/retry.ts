/**
 * 文件系统重试（04 §5.6）：仅对瞬时占用类错误（EBUSY/EPERM/EACCES）重试。
 * Windows 上杀毒、索引服务、资源管理器预览会短暂占用文件，重试可显著降低失败率。
 */
import { setTimeout as delay } from 'node:timers/promises'

const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE'])
const MAX_ATTEMPTS = 3
const BASE_DELAY_MS = 80

interface ErrnoLike {
  code?: string
}

export async function fsRetry<T>(fn: () => Promise<T>, attempts = MAX_ATTEMPTS): Promise<T> {
  let lastError: unknown
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn()
    } catch (e) {
      lastError = e
      const code = (e as ErrnoLike)?.code
      if (!code || !RETRYABLE.has(code) || i === attempts - 1) throw e
      await delay(BASE_DELAY_MS * (i + 1))
    }
  }
  throw lastError
}

export function fsRetrySync<T>(fn: () => T, attempts = MAX_ATTEMPTS): T {
  let lastError: unknown
  for (let i = 0; i < attempts; i += 1) {
    try {
      return fn()
    } catch (e) {
      lastError = e
      const code = (e as ErrnoLike)?.code
      if (!code || !RETRYABLE.has(code) || i === attempts - 1) throw e
      const until = Date.now() + BASE_DELAY_MS * (i + 1)
      while (Date.now() < until) {
        /* 同步等待（仅几十毫秒，用于主进程阻塞式 fs 调用） */
      }
    }
  }
  throw lastError
}
