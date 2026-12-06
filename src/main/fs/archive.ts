/**
 * 归档核心（02 §5.3 / 04 §5 / 06 T2-04）。
 *
 * 流程：解析项目与目标节点 → 逐个源文件分析（存在性/大小/超 500MB 确认）
 * → 目标名净化 + 冲突策略 → 同盘 rename / 跨盘 copy+校验 → 写 files + 日志。
 * 每条结论都返回给 IPC 层，批量里出现单个失败不会中断整批。
 */
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { BIG_FILE_WARN_BYTES, SHA1_MAX_BYTES } from '@shared/constants'
import { ArchiveMode, ConflictPolicy } from '@shared/enums'
import { EVENT_CHANNELS } from '@shared/ipc-channels'
import { AppError } from '@shared/types/result'
import type { FileStatus } from '@shared/enums'
import { nowIso } from '@shared/utils/date'
import { baseNameOf, extOf } from '@shared/utils/text'
import { all, get, insert, run } from '@main/db'
import { joinRel, relativeToRoot, resolveInRoot } from '@main/fs/pathGuard'
import { emit } from '@main/ipc/events'
import { writeLog } from '@main/services/oplog.service'
import { requireProjectRoot } from '@main/services/settings.service'
import { MAX_NAME_LENGTH, nextVersionName, sanitizeName, truncateName } from './sanitize'
import { copyFileSafe, moveFileSafe, readDirEntries, sha1Of, statInfo } from './move'

export interface ArchiveOutcome {
  sourcePath: string
  ok: boolean
  skipped: boolean
  targetRelPath?: string
  targetName?: string
  reason?: string
}

export interface ArchiveFilesInput {
  projectId: number
  /** 目标分类节点；null/undefined 表示项目根目录 */
  dirNodeId: number | null
  /** 源文件绝对路径（已通过 token 授权的路径） */
  sources: string[]
  mode: ArchiveMode
  conflict: ConflictPolicy
  /** 是否已确认 >500MB 的大文件 */
  confirmLarge?: boolean
  jobId?: string
}

export interface ArchiveFilesResult {
  items: ArchiveOutcome[]
  /** 本次命中同名冲突的文件名（供 UI 提示） */
  conflicts: string[]
  targetDirRel: string
  targetDirName: string
}

interface ProjectRow {
  id: number
  name: string
  rel_dir: string
}

interface NodeRow {
  id: number
  name: string
  rel_path: string
}

interface PreparedSource {
  /** 用户原始路径（用于回传与日志） */
  sourcePath: string
  /** 实际读取路径（符号链接已解析） */
  realPath: string
  name: string
  size: number
  error?: string
}

const ARCHIVE_LOG_ACTION = 'file.archive'

function loadProject(projectId: number): ProjectRow {
  const row = get<ProjectRow>('SELECT id, name, rel_dir FROM projects WHERE id = @id AND deleted_at IS NULL', {
    id: projectId
  })
  if (!row) throw new AppError('E_NOT_FOUND', '项目不存在或已删除')
  return row
}

function loadTargetNode(projectId: number, dirNodeId: number | null): NodeRow | null {
  if (dirNodeId === null) return null
  const row = get<NodeRow>(
    'SELECT id, name, rel_path FROM project_doc_nodes WHERE id = @id AND project_id = @projectId',
    { id: dirNodeId, projectId }
  )
  if (!row) throw new AppError('E_NOT_FOUND', '目标分类不存在或已被删除')
  return row
}

async function prepareSource(absPath: string): Promise<PreparedSource> {
  const name = absPath.split(/[\\/]/).pop() ?? absPath
  try {
    let info = await statInfo(absPath)
    let realPath = absPath
    if (info.isSymbolicLink) {
      realPath = await realpath(absPath)
      info = await statInfo(realPath)
    }
    if (info.isDirectory) {
      return { sourcePath: absPath, realPath, name, size: 0, error: '暂不支持归档文件夹，请选择文件' }
    }
    return { sourcePath: absPath, realPath, name, size: info.size }
  } catch {
    return { sourcePath: absPath, realPath: absPath, name, size: 0, error: '文件不存在或无法访问' }
  }
}

/** 目录内已被占用的名字：磁盘实际条目 ∪ 索引记录（04 §5） */
async function collectTakenNames(projectId: number, relDir: string, absDir: string): Promise<Set<string>> {
  const taken = new Set<string>()
  for (const entry of await readDirEntries(absDir)) {
    taken.add(entry.name.toLowerCase())
  }
  const rows = all<{ name: string }>(
    'SELECT name FROM files WHERE project_id = @projectId AND rel_dir = @relDir AND deleted_at IS NULL',
    { projectId, relDir }
  )
  for (const row of rows) taken.add(row.name.toLowerCase())
  return taken
}

function emitProgress(jobId: string, index: number, total: number, fileName: string): void {
  emit(EVENT_CHANNELS.archiveProgress, {
    jobId,
    index,
    total,
    fileName,
    percent: total > 0 ? Math.round((index / total) * 100) : 0
  })
}

/**
 * 归档一批文件到指定分类目录。
 * 抛出 E_CONFLICT（message 含 500MB）表示存在需确认的大文件，整批未做任何变更。
 */
export async function archiveFiles(input: ArchiveFilesInput): Promise<ArchiveFilesResult> {
  const sources = input.sources.filter((p) => typeof p === 'string' && p.trim() !== '')
  if (sources.length === 0) throw new AppError('E_VALIDATION', '请选择要归档的文件')

  const root = requireProjectRoot()
  const project = loadProject(input.projectId)
  const node = loadTargetNode(input.projectId, input.dirNodeId)
  const targetDirRel = node ? node.rel_path : ''
  const targetDirName = node ? node.name : '项目根目录'

  const prepared: PreparedSource[] = []
  for (const src of sources) prepared.push(await prepareSource(src))

  const large = prepared.filter((p) => !p.error && p.size > BIG_FILE_WARN_BYTES)
  if (large.length > 0 && !input.confirmLarge) {
    const detail = large.map((p) => p.name).join('、')
    throw new AppError(
      'E_CONFLICT',
      `有 ${large.length} 个文件超过 500MB，请确认后再归档`,
      detail
    )
  }

  const targetAbsDir = resolveInRoot(root, joinRel(project.rel_dir, targetDirRel))
  if (!(await directoryExists(targetAbsDir))) {
    throw new AppError('E_PATH_MISSING', `目标目录不存在：${targetDirName}，请先重新扫描项目`)
  }
  const taken = await collectTakenNames(input.projectId, targetDirRel, targetAbsDir)
  const jobId = input.jobId ?? `archive-${Date.now()}`
  const total = prepared.length
  const items: ArchiveOutcome[] = []
  const conflicts: string[] = []

  for (let i = 0; i < total; i += 1) {
    const item = prepared[i]
    if (item.error) {
      items.push({ sourcePath: item.sourcePath, ok: false, skipped: false, reason: item.error })
      emitProgress(jobId, i + 1, total, item.name)
      continue
    }
    try {
      let targetName = truncateName(sanitizeName(item.name), MAX_NAME_LENGTH)
      const hasConflict = taken.has(targetName.toLowerCase())
      if (hasConflict) {
        conflicts.push(targetName)
        if (input.conflict === 'skip') {
          items.push({
            sourcePath: item.sourcePath,
            ok: false,
            skipped: true,
            targetName,
            reason: `同名文件已存在，已跳过：${targetName}`
          })
          emitProgress(jobId, i + 1, total, targetName)
          continue
        }
        if (input.conflict === 'keep_both') {
          targetName = nextVersionName(targetName, (candidate) => taken.has(candidate.toLowerCase()))
        }
      }
      const targetRelPath = joinRel(targetDirRel, targetName)
      const targetAbs = resolveInRoot(root, joinRel(project.rel_dir, targetRelPath))
      if (resolve(targetAbs).toLowerCase() === resolve(item.realPath).toLowerCase()) {
        items.push({
          sourcePath: item.sourcePath,
          ok: true,
          skipped: true,
          targetRelPath,
          targetName,
          reason: '文件已在目标目录中，无需重复归档'
        })
        emitProgress(jobId, i + 1, total, targetName)
        continue
      }

      if (input.mode === 'move') {
        await moveFileSafe(item.realPath, targetAbs, hasConflict && input.conflict === 'overwrite')
      } else {
        await copyFileSafe(item.realPath, targetAbs)
      }
      taken.add(targetName.toLowerCase())

      const stored = await statInfo(targetAbs)
      const sha1 = stored.size < SHA1_MAX_BYTES ? await sha1Of(targetAbs) : null
      const baseName = baseNameOf(targetName)
      const ext = extOf(targetName)
      const now = nowIso()
      const fileId = upsertFileRow({
        projectId: input.projectId,
        nodeId: node ? node.id : null,
        relPath: targetRelPath,
        relDir: targetDirRel,
        baseName,
        name: targetName,
        ext,
        size: stored.size,
        mtime: stored.mtime,
        sha1,
        now
      })
      writeLog({
        action: ARCHIVE_LOG_ACTION,
        entityType: 'file',
        entityId: fileId,
        projectId: input.projectId,
        summary: `归档「${targetName}」到「${targetDirName}」`,
        detail: { mode: input.mode, relPath: targetRelPath, source: item.sourcePath }
      })
      items.push({ sourcePath: item.sourcePath, ok: true, skipped: false, targetRelPath, targetName })
    } catch (e) {
      const message = e instanceof AppError ? e.message : '归档失败，请查看日志'
      items.push({ sourcePath: item.sourcePath, ok: false, skipped: false, reason: message })
    }
    emitProgress(jobId, i + 1, total, item.name)
  }

  return { items, conflicts, targetDirRel, targetDirName }
}

interface UpsertFileInput {
  projectId: number
  nodeId: number | null
  relPath: string
  relDir: string
  baseName: string
  name: string
  ext: string
  size: number
  mtime: string | null
  sha1: string | null
  now: string
}

/** 写 files：同路径已存在则更新（覆盖同名），否则插入；最后校正版本组当前版本 */
export function upsertFileRow(input: UpsertFileInput): number {
  const existing = get<{ id: number }>(
    'SELECT id FROM files WHERE project_id = @projectId AND rel_path = @relPath COLLATE NOCASE',
    { projectId: input.projectId, relPath: input.relPath }
  )
  let fileId: number
  if (existing) {
    run(
      `UPDATE files SET node_id = @nodeId, rel_dir = @relDir, base_name = @baseName, name = @name, ext = @ext,
         size = @size, mtime = @mtime, sha1 = @sha1, is_current = 1, status = 'ok', missing_since = NULL,
         deleted_at = NULL, updated_at = @now
       WHERE id = @id`,
      { ...input, id: existing.id }
    )
    fileId = existing.id
  } else {
    fileId = insert(
      `INSERT INTO files (project_id, node_id, rel_path, rel_dir, base_name, name, ext, size, mtime, sha1,
         note, is_current, status, created_at, updated_at)
       VALUES (@projectId, @nodeId, @relPath, @relDir, @baseName, @name, @ext, @size, @mtime, @sha1,
         NULL, 1, 'ok', @now, @now)`,
      {
        projectId: input.projectId,
        nodeId: input.nodeId,
        relPath: input.relPath,
        relDir: input.relDir,
        baseName: input.baseName,
        name: input.name,
        ext: input.ext,
        size: input.size,
        mtime: input.mtime,
        sha1: input.sha1,
        now: input.now
      }
    )
  }
  run(
    `UPDATE files SET is_current = 0
     WHERE project_id = @projectId AND rel_dir = @relDir AND base_name = @baseName
       AND id <> @fileId AND deleted_at IS NULL`,
    { projectId: input.projectId, relDir: input.relDir, baseName: input.baseName, fileId }
  )
  return fileId
}

/** 供扫描等场景复用的状态写入 */
export function touchFileStatus(fileId: number, status: FileStatus, missingSince: string | null): void {
  run(`UPDATE files SET status = @status, missing_since = @missingSince, updated_at = @now WHERE id = @id`, {
    id: fileId,
    status,
    missingSince,
    now: nowIso()
  })
}

async function directoryExists(absDir: string): Promise<boolean> {
  try {
    const info = await statInfo(absDir)
    return info.isDirectory
  } catch {
    return false
  }
}

/** 相对路径（项目内）→ 归档展示用 */
export function toProjectRel(root: string, absPath: string): string {
  return relativeToRoot(root, absPath)
}
