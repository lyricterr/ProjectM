/**
 * 日期工具：纯日期列统一 `YYYY-MM-DD` 字符串比较；时间戳 ISO 8601 带时区。
 * 应用时区固定 Asia/Shanghai（02 §9）。
 */
import dayjs from 'dayjs'

export const DATE_FMT = 'YYYY-MM-DD'

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/** 本地时间 → "YYYY-MM-DDTHH:mm:ss+08:00" */
export function nowIso(d: Date = new Date()): string {
  const offMin = -d.getTimezoneOffset()
  const sign = offMin >= 0 ? '+' : '-'
  const abs = Math.abs(offMin)
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  )
}

/** 本地今天 "YYYY-MM-DD" */
export function today(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function todayIso(d: Date = new Date()): string {
  return `${today(d)}T00:00:00+08:00`
}

/** 任意日期输入 → "YYYY-MM-DD"；空值返回 null */
export function toDateStr(v: string | Date | null | undefined): string | null {
  if (v === null || v === undefined || v === '') return null
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  const s = String(v).slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
}

export function addDays(date: string, days: number): string {
  return dayjs(date).add(days, 'day').format(DATE_FMT)
}

export function addMonths(date: string, months: number): string {
  return dayjs(date).add(months, 'month').format(DATE_FMT)
}

/** a - b 的天数差（a、b 为 YYYY-MM-DD） */
export function diffDays(a: string, b: string): number {
  return dayjs(a).diff(dayjs(b), 'day')
}

/** 是否逾期：date 早于今天 */
export function isOverdue(date: string | null | undefined, base: string = today()): boolean {
  if (!date) return false
  return date.slice(0, 10) < base
}

export function overdueDays(date: string | null | undefined, base: string = today()): number {
  if (!date) return 0
  const d = diffDays(base, date.slice(0, 10))
  return d > 0 ? d : 0
}

export function isSameDay(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  return a.slice(0, 10) === b.slice(0, 10)
}

export function isValidDateStr(v: unknown): boolean {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  return dayjs(v).format(DATE_FMT) === v
}

/** 展示用：'YYYY-MM-DD HH:mm' */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return iso.slice(0, 16).replace('T', ' ')
}

export function formatDate(date: string | null | undefined): string {
  if (!date) return '—'
  return date.slice(0, 10)
}

/** 本月第一天 / 年度第一天，用于仪表盘统计 */
export function monthStart(base: string = today()): string {
  return dayjs(base).startOf('month').format(DATE_FMT)
}

export function yearStart(base: string = today()): string {
  return dayjs(base).startOf('year').format(DATE_FMT)
}
