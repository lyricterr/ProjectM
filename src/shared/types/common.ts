/** 通用类型 */

export interface IdPayload {
  id: number
}

export interface PageQuery {
  page?: number
  pageSize?: number
}

export interface PageResult<T> {
  rows: T[]
  total: number
  page: number
  pageSize: number
}

export interface DateRange {
  from?: string | null
  to?: string | null
}

export type SortOrder = 'asc' | 'desc'

export interface TagItem {
  id: number
  name: string
  color?: string | null
}

/** 简单 id / name 选项 */
export interface IdName {
  id: number
  name: string
}

/** 进度：分母为 0 时为 null，界面显示「—」 */
export type PercentOrNull = number | null

export interface ProgressInfo {
  total: number
  done: number
  skipped: number
  progressPct: PercentOrNull
}

export interface ReadinessInfo {
  requiredTotal: number
  requiredReady: number
  readyPct: PercentOrNull
}
