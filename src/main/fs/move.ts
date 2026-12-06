/**
 * 底层可靠文件操作（04 §7 / 06「高频陷阱」）。
 *
 * 约定：
 * - 所有 fs 调用都经过 `fsRetry`（Windows 上杀毒/索引/预览会短暂占用）；
 * - 一律使用 `toLongPath` 处理 ≥240 字符路径；
 * - 覆盖写先写 `<dst>.projectm-tmp` 再 rename，避免半截文件；
 * - 跨盘移动走 copy → 校验 size → unlink，unlink 失败时明确告知「已复制但未删除」。
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import type { Dirent } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, rename, rm, stat, unlink } from 'node:fs/promises'
import { TMP_SUFFIX } from '@shared/constants'
import { AppError } from '@shared/types/result'
import { nowIso } from '@shared/utils/date'
import { toLongPath } from './longPath'
import { fsRetry } from './retry'

interface ErrnoLike {
  code?: string
}

/** 取 Node fs 错误的 errno 码（`unknown` 收窄用） */
export function errnoCode(e: unknown): string | undefined {
  if (typeof e === 'object' && e !== null) {
    const code = (e as ErrnoLike).code
    if (typeof code === 'string') return code
  }
  return undefined
}

export interface FileStatInfo {
  size: number
  /** ISO 时间戳（本地时区 +08:00） */
  mtime: string | null
  isDirectory: boolean
  isSymbolicLink: boolean
}

/** 递归建目录（已存在不报错） */
export async function ensureDir(absDir: string): Promise<void> {
  await fsRetry(async () => {
    await mkdir(toLongPath(absDir), { recursive: true })
  })
}

/** 路径是否存在（不跟随符号链接判断本身是否存在） */
export async function fileExists(absPath: string): Promise<boolean> {
  try {
    await lstat(toLongPath(absPath))
    return true
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') return false
    throw e
  }
}

/** lstat 信息（不跟随符号链接） */
export async function statInfo(absPath: string): Promise<FileStatInfo> {
  const st = await fsRetry(() => lstat(toLongPath(absPath)))
  return {
    size: st.size,
    mtime: st.mtimeMs > 0 ? nowIso(new Date(st.mtimeMs)) : null,
    isDirectory: st.isDirectory(),
    isSymbolicLink: st.isSymbolicLink()
  }
}

/** 文件大小（跟随符号链接；不存在抛 ENOENT） */
export async function fileSize(absPath: string): Promise<number> {
  const st = await fsRetry(() => stat(toLongPath(absPath)))
  return st.size
}

/** 读取目录条目；目录不存在返回空数组 */
export async function readDirEntries(absDir: string): Promise<Dirent[]> {
  try {
    return await fsRetry(() => readdir(toLongPath(absDir), { withFileTypes: true }))
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') return []
    throw e
  }
}

export interface CopyOutcome {
  size: number
  dstPath: string
}

/**
 * 复制文件：先写临时文件 → 校验 size → rename 覆盖目标。
 * 任何失败都会清理临时文件，且不会留下半个目标文件。
 */
export async function copyFileSafe(src: string, dst: string): Promise<CopyOutcome> {
  const srcLong = toLongPath(src)
  const dstLong = toLongPath(dst)
  const tmpLong = `${dstLong}${TMP_SUFFIX}`
  try {
    await fsRetry(async () => {
      await copyFile(srcLong, tmpLong)
    })
    const srcStat = await stat(srcLong)
    const tmpStat = await stat(tmpLong)
    if (srcStat.size !== tmpStat.size) {
      throw new AppError('E_UNKNOWN', `文件复制校验失败：大小不一致（${dst}）`)
    }
    await rm(dstLong, { force: true })
    await fsRetry(async () => {
      await rename(tmpLong, dstLong)
    })
    return { size: tmpStat.size, dstPath: dst }
  } catch (e) {
    await rm(tmpLong, { force: true }).catch(() => undefined)
    throw e
  }
}

export interface MoveOutcome {
  size: number
  /** 是否走了跨盘复制路径 */
  crossDevice: boolean
}

/**
 * 移动文件：同盘 rename；EXDEV（跨盘）→ copy → 校验 size → 删源。
 * 目标已存在且 overwrite=false 时抛 E_CONFLICT，绝不静默覆盖。
 */
export async function moveFileSafe(src: string, dst: string, overwrite = false): Promise<MoveOutcome> {
  const srcLong = toLongPath(src)
  const dstLong = toLongPath(dst)
  const st = await fsRetry(() => stat(srcLong))
  if (!overwrite && (await fileExists(dst))) {
    throw new AppError('E_CONFLICT', `目标位置已存在同名文件：${dst}`)
  }
  try {
    if (overwrite) await rm(dstLong, { force: true })
    await fsRetry(async () => {
      await rename(srcLong, dstLong)
    })
    return { size: st.size, crossDevice: false }
  } catch (e) {
    if (errnoCode(e) !== 'EXDEV') throw e
  }
  const copied = await copyFileSafe(src, dst)
  try {
    await fsRetry(async () => {
      await unlink(srcLong)
    })
  } catch {
    // 已复制成功但源文件删不掉：保持目标完整，提示用户手动清理
    throw new AppError(
      'E_FILE_LOCKED',
      '文件已复制到项目目录，但原文件被占用未能删除，请手动删除原文件',
      'copied=true'
    )
  }
  return { size: copied.size, crossDevice: true }
}

/** 删除文件（不存在不报错） */
export async function removeFileSafe(absPath: string): Promise<void> {
  await fsRetry(async () => {
    await rm(toLongPath(absPath), { force: true })
  })
}

/** 递归删除目录（不存在不报错） */
export async function removeDirSafe(absDir: string): Promise<void> {
  await fsRetry(async () => {
    await rm(toLongPath(absDir), { recursive: true, force: true })
  })
}

/** 目录改名/搬移（仅同盘；跨盘抛 E_UNSUPPORTED） */
export async function renameDirSafe(src: string, dst: string): Promise<void> {
  if (await fileExists(dst)) {
    throw new AppError('E_CONFLICT', `目标目录已存在：${dst}`)
  }
  try {
    await fsRetry(async () => {
      await rename(toLongPath(src), toLongPath(dst))
    })
  } catch (e) {
    if (errnoCode(e) === 'EXDEV') {
      throw new AppError('E_UNSUPPORTED', '暂不支持跨盘移动目录')
    }
    throw e
  }
}

/** 流式计算 sha1（大文件不占内存） */
export async function sha1Of(absPath: string): Promise<string> {
  return new Promise<string>((resolvePromise, reject) => {
    const hash = createHash('sha1')
    const stream = createReadStream(toLongPath(absPath))
    stream.on('error', (e) => reject(e))
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolvePromise(hash.digest('hex')))
  })
}
