/**
 * 主进程日志（electron-log v5）：data/logs/main-YYYY-MM-DD.log，5MB 轮转，保留 30 天。
 */
import log from 'electron-log/main'
import { readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { toDateStr } from '@shared/utils/date'

const MAX_SIZE = 5 * 1024 * 1024
const KEEP_DAYS = 30

export function setupLogging(logDir: string): void {
  log.transports.file.resolvePathFn = () => join(logDir, `main-${toDateStr(new Date())}.log`)
  log.transports.file.maxSize = MAX_SIZE
  log.transports.file.level = 'info'
  log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}'
  log.transports.console.level = process.env.NODE_ENV === 'production' ? 'warn' : 'debug'
  log.errorHandler.startCatching({ showDialog: false })
  log.initialize()
  log.info('[log] logging ready →', logDir)
  cleanupOldLogs(logDir)
}

export function cleanupOldLogs(logDir: string, keepDays = KEEP_DAYS): void {
  try {
    const now = Date.now()
    for (const name of readdirSync(logDir)) {
      if (!name.endsWith('.log')) continue
      const file = join(logDir, name)
      try {
        if (now - statSync(file).mtimeMs > keepDays * 86400000) unlinkSync(file)
      } catch {
        /* 单个文件清理失败不影响启动 */
      }
    }
  } catch {
    /* 日志目录不可读时忽略 */
  }
}

export { log }
