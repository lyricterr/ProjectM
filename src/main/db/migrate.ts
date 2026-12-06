/**
 * 迁移执行器（03 §9）：以 PRAGMA user_version 为版本源，逐脚本一个事务。
 * 脚本通过 vite `?raw` 内联，随 asar 打包，不依赖磁盘路径。
 */
import log from 'electron-log/main'
import { AppError } from '@shared/types/result'
import { SCHEMA_VERSION } from '@shared/constants'
import initSql from './migrations/001_init.sql?raw'
import todoSortSql from './migrations/002_todo_sort_order.sql?raw'
import type { DB } from './connection'

interface Migration {
  version: number
  name: string
  sql: string
}

const MIGRATIONS: Migration[] = [
  { version: 1, name: '001_init', sql: initSql },
  { version: 2, name: '002_todo_sort_order', sql: todoSortSql }
]

export interface MigrationResult {
  from: number
  to: number
  migrated: boolean
}

function currentVersion(db: DB): number {
  const row = db.pragma('user_version', { simple: true })
  return typeof row === 'number' ? row : 0
}

/**
 * @param db 已打开的连接
 * @param beforeMigrate 可选：迁移前强制备份回调（返回 false 则中止迁移）
 */
export function runMigrations(db: DB, beforeMigrate?: (from: number, to: number) => boolean): MigrationResult {
  const from = currentVersion(db)
  if (from > SCHEMA_VERSION) {
    throw new AppError('E_SCHEMA_TOO_NEW', `数据版本 ${from} 高于当前程序支持的 ${SCHEMA_VERSION}`)
  }
  const pending = MIGRATIONS.filter((m) => m.version > from).sort((a, b) => a.version - b.version)
  if (pending.length === 0) return { from, to: from, migrated: false }

  const target = pending[pending.length - 1].version
  if (from > 0 && beforeMigrate) {
    const ok = beforeMigrate(from, target)
    if (!ok) throw new AppError('E_BACKUP_FAILED', '迁移前备份失败，已中止升级')
  }

  for (const migration of pending) {
    log.info(`[migrate] applying ${migration.name} (v${from} → v${migration.version})`)
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(migration.sql)
      const violations = db.pragma('foreign_key_check') as unknown[]
      if (violations.length > 0) {
        throw new AppError('E_DB', '迁移后外键校验失败', JSON.stringify(violations.slice(0, 5)))
      }
      db.pragma(`user_version = ${migration.version}`)
      db.exec('COMMIT')
    } catch (e) {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* 回滚失败时保留原始错误 */
      }
      log.error('[migrate] failed', migration.name, e)
      if (e instanceof AppError) throw e
      throw new AppError('E_DB', `数据库迁移失败（${migration.name}），可用备份还原`, e instanceof Error ? e.message : String(e))
    }
  }

  const to = currentVersion(db)
  log.info(`[migrate] done, schema v${to}`)
  return { from, to, migrated: true }
}
