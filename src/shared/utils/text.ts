import { SEARCH_MAX_KEYWORDS } from '../constants'

/** NFKC 归一化 + 去首尾空格 + 折叠内部空白为单个空格 */
export function normalizeText(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

/** 搜索关键词：归一化、小写、去重、最多 5 个 */
export function splitKeywords(input: string): string[] {
  const norm = normalizeText(input)
  if (!norm) return []
  const parts = norm.split(' ').map((s) => s.toLowerCase()).filter(Boolean)
  return Array.from(new Set(parts)).slice(0, SEARCH_MAX_KEYWORDS)
}

/** 文件基名：去扩展名、剥离 _v2 / _v2_20260101 / (1) 等版本后缀（02 §5.4） */
export function baseNameOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  let stem = dot > 0 ? fileName.slice(0, dot) : fileName
  stem = stem.replace(/[_\- ]?v(\d+)([_\- ]\d{6,8})?$/i, '')
  stem = stem.replace(/\s*\(\d+\)$/, '')
  stem = stem.replace(/[_\- ]?\d{8}$/, '')
  return stem.trim() || stem
}

export function extOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0 || dot === fileName.length - 1) return ''
  return fileName.slice(dot + 1).toLowerCase()
}

/** 截断长文本，用于表格/日志摘要 */
export function truncate(s: string, max = 60): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`
}

/** 中文首字母不重要，这里只做「关键字高亮」用的包含判断 */
export function includesKeyword(text: string | null | undefined, kw: string): boolean {
  if (!text) return false
  return text.toLowerCase().includes(kw.toLowerCase())
}
