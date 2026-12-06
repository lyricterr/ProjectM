/**
 * Windows 长路径处理（04 §5.7）。
 * - 内部 fs 调用使用 `\\?\` 前缀（绝对路径且 ≥ 240 字符）；
 * - 交给 shell / 资源管理器 / 对话框前必须剥掉前缀，否则会打不开。
 */

const LONG_PREFIX = '\\\\?\\'
const UNC_PREFIX = '\\\\?\\UNC\\'

/** 绝对路径且长度超阈值时加长路径前缀 */
export function toLongPath(absPath: string, threshold = 240): string {
  if (!absPath) return absPath
  if (absPath.startsWith(LONG_PREFIX)) return absPath
  if (absPath.length < threshold) return absPath
  if (absPath.startsWith('\\\\')) return LONG_PREFIX + 'UNC\\' + absPath.slice(2)
  return LONG_PREFIX + absPath
}

/** 去掉长路径前缀（交给 shell / 展示 / 存库前） */
export function stripLongPath(p: string): string {
  if (p.startsWith(UNC_PREFIX)) return '\\\\' + p.slice(UNC_PREFIX.length)
  if (p.startsWith(LONG_PREFIX)) return p.slice(LONG_PREFIX.length)
  return p
}

/** 供 shell.openPath / showItemInFolder 使用：去前缀 + 统一反斜杠 */
export function forShell(p: string): string {
  return stripLongPath(p).replace(/\//g, '\\')
}

/** 是否为长路径写法 */
export function isLongPath(p: string): boolean {
  return p.startsWith(LONG_PREFIX)
}
