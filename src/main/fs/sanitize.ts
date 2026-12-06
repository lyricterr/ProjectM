/**
 * 文件名清洗与冲突命名（04 §5.2）。
 * - 非法字符 `\ / : * ? " < > |` 与控制字符 → `_`
 * - 去首尾空格与点；Windows 设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）加 `_`
 * - 按码点截断到 100 个字符（保留扩展名）
 * - 空名 → `未命名`
 */
import { posix } from 'node:path'

export const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|]/g
// eslint-disable-next-line no-control-regex
export const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g

const RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9'
])

export const MAX_NAME_LENGTH = 100
export const FALLBACK_NAME = '未命名'

export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(name.toUpperCase())
}

/** 清洗单段名称（不含路径分隔符） */
export function sanitizeName(input: string, fallback = FALLBACK_NAME): string {
  if (typeof input !== 'string') return fallback
  let name = input.replace(CONTROL_CHARS, '_').replace(ILLEGAL_NAME_CHARS, '_')
  name = name.replace(/\s+/g, ' ').trim()
  // 去掉首尾的点（Windows 不允许结尾为点或空格）
  name = name.replace(/^\.+/, '').replace(/[. ]+$/, '').trim()
  if (name === '') return fallback
  if (isReservedName(name) || isReservedName(stripExt(name))) {
    name = `${name}_`
  }
  return truncateName(name, MAX_NAME_LENGTH)
}

/** 按码点截断，保留扩展名 */
export function truncateName(name: string, max = MAX_NAME_LENGTH): string {
  const chars = Array.from(name)
  if (chars.length <= max) return name
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : ''
  const baseChars = Array.from(ext ? name.slice(0, dot) : name)
  const keep = Math.max(1, max - Array.from(ext).length)
  return baseChars.slice(0, keep).join('') + ext
}

export function stripExt(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

export function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/**
 * 生成“保留两者”的新名称：`报告.pdf` → `报告_v2.pdf`；已存在 `_v2` 则 `_v3`…
 * @param name 原文件名
 * @param exists 判断某名称在当前目录是否已存在（大小写不敏感由调用方保证）
 */
export function nextVersionName(name: string, exists: (candidate: string) => boolean): string {
  const base = stripExt(name)
  const ext = name.slice(base.length)
  const versioned = /_v(\d+)$/.exec(base)
  const stem = versioned ? base.slice(0, versioned.index) : base
  let n = versioned ? Number(versioned[1]) + 1 : 2
  for (;;) {
    const candidate = `${stem}_v${n}${ext}`
    if (!exists(candidate)) return candidate
    n += 1
    if (n > 9999) return `${stem}_v${Date.now()}${ext}`
  }
}

/** 还原/复制时的“同名加 (1)”后缀：`报告.pdf` → `报告(1).pdf` */
export function nextCopyName(name: string, exists: (candidate: string) => boolean): string {
  if (!exists(name)) return name
  const base = stripExt(name)
  const ext = name.slice(base.length)
  for (let n = 1; n < 10000; n += 1) {
    const candidate = `${base}(${n})${ext}`
    if (!exists(candidate)) return candidate
  }
  return `${base}_${Date.now()}${ext}`
}

/** 相对路径逐段清洗（`a/b c/d.txt`） */
export function sanitizeRelPath(rel: string): string {
  return rel
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '')
    .map((s) => (s === '..' || s === '.' ? s : sanitizeName(s)))
    .join('/')
}

export interface NameParts {
  dir: string
  name: string
  ext: string
  base: string
}

/** 拆分相对路径（posix 语义） */
export function splitRelPath(rel: string): NameParts {
  const name = posix.basename(rel)
  const dir = posix.dirname(rel)
  const base = stripExt(name)
  return {
    dir: dir === '.' ? '' : dir,
    name,
    ext: extOf(name),
    base
  }
}
