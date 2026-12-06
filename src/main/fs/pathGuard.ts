/**
 * 路径守卫（04 §5.1）：一切文件读写都必须先过这里，防止越界访问。
 *
 * 规则：
 * 1. 数据库只存「项目内相对路径」，正斜杠分隔，不以 / 开头，不含 `..`；
 * 2. 绝对路径只存在于主进程内存与文件系统调用中；
 * 3. 任何绝对路径在拼接前必须 `assertInsideRoot`（大小写不敏感，Windows 语义）；
 * 4. 目标存在时用 realpath 再校验一次，防止符号链接/Junction 逃逸。
 */
import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { AppError } from '@shared/types/result'

const DRIVE_RE = /^[a-zA-Z]:[\\/]/

/** 规范化相对路径：反斜杠转正斜杠、去首尾斜杠、折叠重复斜杠、去 `./` */
export function normalizeRel(input: string): string {
  if (!input) return ''
  let out = input.replace(/\\/g, '/').trim()
  out = out.replace(/^\.\/+/, '')
  out = out.replace(/\/{2,}/g, '/')
  out = out.replace(/^\/+/, '')
  out = out.replace(/\/+$/, '')
  return out
}

/** 校验并返回规范化相对路径；非法则抛 E_PATH_INVALID */
export function assertRelPath(input: string): string {
  const rel = normalizeRel(input)
  if (rel === '') return ''
  if (isAbsolute(input) || DRIVE_RE.test(input) || input.trim().startsWith('\\\\')) {
    throw new AppError('E_PATH_INVALID', `不允许使用绝对路径：${input}`)
  }
  const segments = rel.split('/')
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new AppError('E_PATH_INVALID', `路径包含非法片段：${input}`)
    }
    if (seg.includes('\0')) {
      throw new AppError('E_PATH_INVALID', `路径包含非法字符：${input}`)
    }
  }
  return rel
}

/** 大小写不敏感的“在根目录之内”判断 */
export function isInsideRoot(root: string, absPath: string): boolean {
  if (!root || !absPath) return false
  const rootAbs = resolve(root)
  const target = resolve(absPath)
  const rel = relative(rootAbs, target)
  if (rel === '') return true
  if (rel.startsWith('..')) return false
  return !isAbsolute(rel)
}

function safeRealpath(p: string): string | null {
  try {
    return realpathSync.native(p)
  } catch {
    return null
  }
}

/**
 * 找到 p 最深的已存在祖先，返回其 realpath + 剩余相对部分。
 * 用于目标尚不存在（如新建目录）时仍能做符号链接逃逸检查。
 */
function realpathOfNearest(p: string): string {
  let current = resolve(p)
  const rest: string[] = []
  for (;;) {
    const real = safeRealpath(current)
    if (real) return rest.length === 0 ? real : join(real, ...rest.reverse())
    const parent = dirname(current)
    if (parent === current) return resolve(p)
    rest.push(current.slice(parent.length).replace(/^[\\/]+/, ''))
    current = parent
  }
}

/**
 * 断言 absPath 位于 root 之内，返回 resolve 后的绝对路径。
 * 同时做「字面」与「真实路径（解符号链接）」两次校验。
 */
export function assertInsideRoot(root: string, absPath: string): string {
  if (!root || root.trim() === '') {
    throw new AppError('E_STATE_INVALID', '尚未设置项目根目录，请先在设置中完成初始化')
  }
  if (typeof absPath !== 'string' || absPath.trim() === '') {
    throw new AppError('E_PATH_INVALID', '路径为空')
  }
  if (absPath.includes('\0')) {
    throw new AppError('E_PATH_INVALID', '路径包含非法字符')
  }
  const target = resolve(absPath)
  if (!isInsideRoot(root, target)) {
    throw new AppError('E_PATH_OUTSIDE_ROOT', `路径不在项目根目录内：${absPath}`)
  }
  const realRoot = safeRealpath(root)
  if (realRoot) {
    const realTarget = realpathOfNearest(target)
    if (!isInsideRoot(realRoot, realTarget)) {
      throw new AppError('E_PATH_OUTSIDE_ROOT', '目标路径通过符号链接指向了项目根目录之外')
    }
  }
  return target
}

/** 项目相对路径 → 绝对路径（自动校验） */
export function resolveInRoot(root: string, rel: string): string {
  const safeRel = assertRelPath(rel)
  return assertInsideRoot(root, safeRel === '' ? root : join(root, ...safeRel.split('/')))
}

/** 绝对路径 → 项目相对路径（正斜杠，不在根内抛错） */
export function relativeToRoot(root: string, absPath: string): string {
  const target = assertInsideRoot(root, absPath)
  const rel = relative(resolve(root), target)
  return normalizeRel(rel.split(sep).join('/'))
}

/** 拼接相对路径片段（忽略空片段），返回规范化结果 */
export function joinRel(...parts: Array<string | null | undefined>): string {
  const merged = parts
    .filter((p): p is string => typeof p === 'string' && p.trim() !== '')
    .map((p) => normalizeRel(p))
    .filter((p) => p !== '')
    .join('/')
  return normalizeRel(merged)
}

/** 相对路径的父目录（根目录返回 ''） */
export function relDirname(rel: string): string {
  const norm = normalizeRel(rel)
  if (norm === '') return ''
  const dir = posix.dirname(norm)
  return dir === '.' ? '' : dir
}

/** 相对路径的最后一段（文件名/目录名） */
export function relBasename(rel: string): string {
  const norm = normalizeRel(rel)
  if (norm === '') return ''
  return posix.basename(norm)
}

/** rel 是否落在 dirRel 之下（含自身，大小写不敏感） */
export function isRelUnder(rel: string, dirRel: string): boolean {
  const r = normalizeRel(rel).toLowerCase()
  const d = normalizeRel(dirRel).toLowerCase()
  if (d === '') return true
  return r === d || r.startsWith(`${d}/`)
}

/** 判断路径是否存在且为目录 */
export function isDirectory(absPath: string): boolean {
  try {
    return statSync(absPath).isDirectory()
  } catch {
    return false
  }
}

/** 判断路径是否存在 */
export function pathExists(absPath: string): boolean {
  return existsSync(absPath)
}
