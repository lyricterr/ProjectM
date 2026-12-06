import { describe, expect, it } from 'vitest'
import {
  addDays,
  addMonths,
  diffDays,
  formatDate,
  formatDateTime,
  isOverdue,
  isSameDay,
  isValidDateStr,
  monthStart,
  nowIso,
  overdueDays,
  toDateStr,
  today,
  todayIso,
  yearStart
} from '@shared/utils/date'

describe('nowIso / today', () => {
  it('时间戳带时区偏移', () => {
    const d = new Date(2026, 10, 28, 9, 5, 3)
    expect(nowIso(d)).toMatch(/^2026-11-28T09:05:03[+-]\d{2}:\d{2}$/)
  })

  it('纯日期补零', () => {
    expect(today(new Date(2026, 0, 5))).toBe('2026-01-05')
    expect(todayIso(new Date(2026, 0, 5))).toBe('2026-01-05T00:00:00+08:00')
  })
})

describe('toDateStr / isValidDateStr', () => {
  it('空值与非法值返回 null', () => {
    expect(toDateStr(null)).toBeNull()
    expect(toDateStr(undefined)).toBeNull()
    expect(toDateStr('')).toBeNull()
    expect(toDateStr('2026/01/05')).toBeNull()
  })

  it('截取前 10 位', () => {
    expect(toDateStr('2026-01-05T10:00:00+08:00')).toBe('2026-01-05')
    expect(toDateStr(new Date('2026-01-05T08:00:00Z'))).toBe('2026-01-05')
  })

  it('校验日期字符串', () => {
    expect(isValidDateStr('2026-01-05')).toBe(true)
    expect(isValidDateStr('2024-02-29')).toBe(true)
    expect(isValidDateStr('2026-02-30')).toBe(false)
    expect(isValidDateStr('2026-13-01')).toBe(false)
    expect(isValidDateStr('2026-1-5')).toBe(false)
    expect(isValidDateStr(20260105)).toBe(false)
  })
})

describe('addDays / addMonths / diffDays', () => {
  it('跨月跨年', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('加月', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2026-11-28', 3)).toBe('2027-02-28')
  })

  it('天数差', () => {
    expect(diffDays('2026-01-02', '2026-01-01')).toBe(1)
    expect(diffDays('2026-01-01', '2026-01-02')).toBe(-1)
    expect(diffDays('2026-01-01', '2026-01-01')).toBe(0)
  })
})

describe('isOverdue / overdueDays', () => {
  const base = '2026-11-28'

  it('早于今天算逾期', () => {
    expect(isOverdue('2026-11-27', base)).toBe(true)
    expect(isOverdue('2026-11-28', base)).toBe(false)
    expect(isOverdue('2026-11-29', base)).toBe(false)
    expect(isOverdue(null, base)).toBe(false)
    expect(isOverdue(undefined, base)).toBe(false)
  })

  it('逾期天数（当天为 0）', () => {
    expect(overdueDays('2026-11-27', base)).toBe(1)
    expect(overdueDays('2026-11-01', base)).toBe(27)
    expect(overdueDays('2026-11-28', base)).toBe(0)
    expect(overdueDays('2026-12-05', base)).toBe(0)
    expect(overdueDays(null, base)).toBe(0)
  })
})

describe('isSameDay / formatDateTime / formatDate / monthStart / yearStart', () => {
  it('同一天判断（忽略时间部分）', () => {
    expect(isSameDay('2026-11-28T09:00:00+08:00', '2026-11-28')).toBe(true)
    expect(isSameDay('2026-11-28', '2026-11-29')).toBe(false)
    expect(isSameDay(null, '2026-11-28')).toBe(false)
  })

  it('展示格式', () => {
    expect(formatDateTime('2026-11-28T09:05:03+08:00')).toBe('2026-11-28 09:05')
    expect(formatDateTime(null)).toBe('—')
    expect(formatDate('2026-11-28T09:05:03+08:00')).toBe('2026-11-28')
    expect(formatDate(undefined)).toBe('—')
  })

  it('月初与年初', () => {
    expect(monthStart('2026-11-28')).toBe('2026-11-01')
    expect(yearStart('2026-11-28')).toBe('2026-01-01')
  })
})
