import { describe, expect, it } from 'vitest'
import { fenToYuan, fenToYuanNumber, formatBp, formatMoney, ratioBp, yuanToFen } from '@shared/utils/money'

describe('fenToYuan / fenToYuanNumber', () => {
  it('分转元字符串', () => {
    expect(fenToYuan(0)).toBe('0.00')
    expect(fenToYuan(5)).toBe('0.05')
    expect(fenToYuan(1234567)).toBe('12345.67')
    expect(fenToYuan(-1234567)).toBe('-12345.67')
    expect(fenToYuan(1234567, 0)).toBe('12345')
  })

  it('分转元数字（表单回填）', () => {
    expect(fenToYuanNumber(1234567)).toBe(12345.67)
    expect(fenToYuanNumber(0)).toBe(0)
  })
})

describe('formatMoney', () => {
  it('空值显示破折号', () => {
    expect(formatMoney(null)).toBe('—')
    expect(formatMoney(undefined)).toBe('—')
    expect(formatMoney(Number.NaN)).toBe('—')
  })

  it('千分位与货币符号', () => {
    expect(formatMoney(0)).toBe('¥0.00')
    expect(formatMoney(123456789)).toBe('¥1,234,567.89')
    expect(formatMoney(123456789, false)).toBe('1,234,567.89')
  })

  it('负数符号在货币符号之前', () => {
    expect(formatMoney(-123456)).toBe('-¥1,234.56')
  })
})

describe('yuanToFen', () => {
  it('常见输入', () => {
    expect(yuanToFen(1234.56)).toBe(123456)
    expect(yuanToFen('1234.56')).toBe(123456)
    expect(yuanToFen('1,234.56')).toBe(123456)
    expect(yuanToFen('¥1,234.5')).toBe(123450)
    expect(yuanToFen(' 88 ')).toBe(8800)
  })

  it('空值与非法输入为 0', () => {
    expect(yuanToFen(null)).toBe(0)
    expect(yuanToFen(undefined)).toBe(0)
    expect(yuanToFen('')).toBe(0)
    expect(yuanToFen('abc')).toBe(0)
    expect(yuanToFen('-')).toBe(0)
    expect(yuanToFen(Number.POSITIVE_INFINITY)).toBe(0)
  })

  it('浮点误差被四舍五入消化', () => {
    expect(yuanToFen(0.1 + 0.2)).toBe(30)
    expect(yuanToFen('0.07')).toBe(7)
  })
})

describe('formatBp / ratioBp', () => {
  it('万分比转百分比', () => {
    expect(formatBp(2500)).toBe('25%')
    expect(formatBp(10000)).toBe('100%')
    expect(formatBp(1234)).toBe('12.34%')
    expect(formatBp(null)).toBe('—')
  })

  it('占比计算并夹紧到 0–10000', () => {
    expect(ratioBp(300000, 1000000)).toBe(3000)
    expect(ratioBp(1000000, 1000000)).toBe(10000)
    expect(ratioBp(1200000, 1000000)).toBe(10000)
    expect(ratioBp(-100, 1000000)).toBe(0)
    expect(ratioBp(100, 0)).toBe(0)
  })
})
