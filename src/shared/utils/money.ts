/**
 * 金额工具：库内一律「分」，界面一律「元」。
 * 任何写入路径不得出现浮点金额（03 §8.3）。
 */

/** 分 → 元数字（保留 2 位，用于表单回填） */
export function fenToYuanNumber(fen: number): number {
  return Math.round(fen) / 100
}

/** 分 → 元字符串，如 1234567 → "12345.67" */
export function fenToYuan(fen: number, digits = 2): string {
  const sign = fen < 0 ? '-' : ''
  const abs = Math.abs(Math.round(fen))
  const yuan = Math.floor(abs / 100)
  const cent = abs % 100
  const centStr = cent.toString().padStart(2, '0')
  return `${sign}${yuan}${digits > 0 ? '.' + centStr : ''}`
}

/** 分 → 展示字符串，带千分位与货币符号，如 "¥12,345.67" */
export function formatMoney(fen: number | null | undefined, withSymbol = true): string {
  if (fen === null || fen === undefined || Number.isNaN(fen)) return '—'
  const sign = fen < 0 ? '-' : ''
  const abs = Math.abs(Math.round(fen))
  const yuan = Math.floor(abs / 100).toString()
  const cent = (abs % 100).toString().padStart(2, '0')
  const grouped = yuan.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${withSymbol ? '¥' : ''}${grouped}.${cent}`
}

/** 元（字符串或数字）→ 分。支持 "1,234.56"、"¥1234"、"1234.5" */
export function yuanToFen(input: string | number | null | undefined): number {
  if (input === null || input === undefined || input === '') return 0
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return 0
    return Math.round(input * 100)
  }
  const cleaned = input.replace(/[¥,\s]/g, '')
  if (!/^-?\d*(\.\d*)?$/.test(cleaned) || cleaned === '' || cleaned === '-' || cleaned === '.') return 0
  return Math.round(Number(cleaned) * 100)
}

/** 万分比 → 百分比展示，如 2500 → "25%"；保留最多 2 位小数 */
export function formatBp(bp: number | null | undefined): string {
  if (bp === null || bp === undefined || Number.isNaN(bp)) return '—'
  const pct = bp / 100
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2)}%`
}

/** 金额占比算万分比：amount * 10000 / total，total=0 → 0 */
export function ratioBp(amount: number, total: number): number {
  if (!total || total <= 0) return 0
  return Math.min(10000, Math.max(0, Math.round((amount * 10000) / total)))
}
