/**
 * SQLite 连接（03 §3.1）：WAL、外键、busy_timeout、cache_size 逐连接设置。
 */
import Database from 'better-sqlite3'
import { AppError } from '@shared/types/result'
import { getPaths } from '../bootstrap/paths'

export type DB = Database.Database

let db: DB | null = null

const CONNECT_PRAGMAS = [
  'PRAGMA journal_mode = WAL',
  'PRAGMA foreign_keys = ON',
  'PRAGMA synchronous = NORMAL',
  'PRAGMA busy_timeout = 5000',
  'PRAGMA cache_size = -16000'
]

export function openDatabase(dbPath: string = getPaths().dbPath): DB {
  if (db) return db
  try {
    const conn = new Database(dbPath)
    for (const pragma of CONNECT_PRAGMAS) conn.pragma(pragma.replace(/^PRAGMA\s+/i, ''))
    db = conn
    return conn
  } catch (e) {
    throw new AppError('E_DB', '数据库打开失败', e instanceof Error ? e.message : String(e))
  }
}

export function getDb(): DB {
  if (!db) throw new AppError('E_DB', '数据库尚未初始化')
  return db
}

export function closeDatabase(): void {
  if (!db) return
  try {
    db.pragma('optimize')
  } catch {
    /* 忽略关闭前优化失败 */
  }
  try {
    db.close()
  } finally {
    db = null
  }
}

/** 事务包装：回滚由 better-sqlite3 负责 */
export function withTx<T>(fn: (database: DB) => T): T {
  const database = getDb()
  const wrapped = database.transaction(fn)
  return wrapped(database)
}

/** 健康检查（启动时用，损坏则提示还原） */
export function quickCheck(database: DB = getDb()): boolean {
  try {
    const rows = database.prepare('PRAGMA quick_check').all() as Array<{ quick_check: string }>
    return rows.every((r) => r.quick_check === 'ok')
  } catch {
    return false
  }
}
