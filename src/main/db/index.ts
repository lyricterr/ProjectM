/**
 * 轻量仓储助手：所有 service 通过这里执行 SQL，统一类型与事务边界。
 */
import type { RunResult } from 'better-sqlite3'
import { getDb, type DB } from './connection'

export type SqlParams = Record<string, unknown> | unknown[]

export function all<T>(sql: string, params: SqlParams = {}): T[] {
  return getDb().prepare(sql).all(params as never) as T[]
}

export function get<T>(sql: string, params: SqlParams = {}): T | undefined {
  return getDb().prepare(sql).get(params as never) as T | undefined
}

export function run(sql: string, params: SqlParams = {}): RunResult {
  return getDb().prepare(sql).run(params as never)
}

export function scalar<T>(sql: string, params: SqlParams = {}): T | null {
  const row = get<Record<string, unknown>>(sql, params)
  if (!row) return null
  const values = Object.values(row)
  return (values.length > 0 ? (values[0] as T) : null)
}

export function count(sql: string, params: SqlParams = {}): number {
  return scalar<number>(sql, params) ?? 0
}

export function insert(sql: string, params: SqlParams = {}): number {
  const result = run(sql, params)
  return Number(result.lastInsertRowid)
}

/** 事务：同步函数体内所有 SQL 原子提交 */
export function tx<T>(fn: (db: DB) => T): T {
  const db = getDb()
  return db.transaction(fn)(db)
}

/** 按 id 分批 IN 查询占位符 */
export function placeholders(n: number): string {
  return new Array(n).fill('?').join(',')
}
