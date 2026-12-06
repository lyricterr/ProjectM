/**
 * 项目文件扫描（02 §5.5 / 06 T2-03）。
 *
 * - 遍历物理目录（跳过 `.projectm-trash`、符号链接、隐藏目录与临时文件目录）；
 * - 分批 200 条 + setImmediate 让出事件循环，避免阻塞主进程；
 * - 磁盘有索引无 → 未归档（按需实时比对，不自动入库）；
 * - 索引有磁盘无 → status='missing' + missing_since。
 */
import { join } from 'node:path'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { SCAN_BATCH_SIZE, SHA1_MAX_BYTES, TRASH_DIR_NAME } from '@shared/constants'
import type { FileStatus } from '@shared/enums'
import { EVENT_CHANNELS } from '@shared/ipc-channels'
import type { ScanResult, UnindexedEntry } from '@shared/types/file'
import { AppError } from '@shared/types/result'
import { nowIso } from '@shared/utils/date'
import { baseNameOf, extOf } from '@shared/utils/text'
import { all, get, insert, run } from '@main/db'
import { joinRel, resolveInRoot } from '@main/fs/pathGuard'
import { readDirEntries, sha1Of, statInfo } from '@main/fs/move'
import { emit, emitDataChanged } from '@main/ipc/events'
import { writeLog } from '@main/services/oplog.service'
import { requireProjectRoot } from '@main/services/settings.service'
import { getProjectContext, requireNodeRow } from '@main/services/dir.service'

interface WalkEntry {
  relPath: string
  name: string
  relDir: string
  size: number
  mtime: string | null
}

interface IndexedRow {
  id: number
  rel_path: string
  size: number
  mtime: string | null
  sha1: string | null
  status: FileStatus
}

const MAX_WALK_DEPTH = 20
const LIGHT_SCAN_DEPTH = 1

/** 同一项目同时只允许一个扫描任务 */
const running = new Map<number, string>()

function emitScanProgress(jobId: string, projectId: number, phase: 'walk' | 'hash' | 'diff', scanned: number, total: number): void {
  emit(EVENT_CHANNELS.scanProgress, { jobId, projectId, phase, scanned, total })
}

async function walkProject(projectId: number, maxDepth: number, jobId: string): Promise<WalkEntry[]> {
  const project = getProjectContext(projectId)
  const root = requireProjectRoot()
  const start = resolveInRoot(root, project.relDir)
  const entries: WalkEntry[] = []
  const queue: Array<{ abs: string; rel: string; depth: number }> = [{ abs: start, rel: '', depth: 0 }]
  while (queue.length > 0) {
    const current = queue.shift()
    if (!current) break
    let dirents
    try {
      dirents = await readDirEntries(current.abs)
    } catch {
      continue
    }
    for (const entry of dirents) {
      if (entry.isSymbolicLink()) continue
      if (entry.name.startsWith('.')) continue
      const rel = joinRel(current.rel, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === TRASH_DIR_NAME) continue
        // 临时文件目录默认不索引（02 §5.7）
        if (entry.name.includes('临时文件')) continue
        if (current.depth + 1 <= maxDepth) {
          queue.push({ abs: join(current.abs, entry.name), rel, depth: current.depth + 1 })
        }
        continue
      }
      if (!entry.isFile()) continue
      const info = await statInfo(join(current.abs, entry.name)).catch(() => null)
      if (!info) continue
      entries.push({ relPath: rel, name: entry.name, relDir: current.rel, size: info.size, mtime: info.mtime })
      if (entries.length % SCAN_BATCH_SIZE === 0) {
        emitScanProgress(jobId, projectId, 'walk', entries.length, entries.length)
        await yieldToEventLoop()
      }
    }
  }
  emitScanProgress(jobId, projectId, 'walk', entries.length, entries.length)
  return entries
}

/** 扫描项目：更新缺失/恢复状态，返回汇总 */
export async function scanProject(projectId: number, scope: 'light' | 'full' = 'light'): Promise<ScanResult> {
  const existingJob = running.get(projectId)
  if (existingJob) throw new AppError('E_BUSY', '该项目正在扫描中，请稍候')
  const jobId = `scan-${projectId}-${Date.now()}`
  running.set(projectId, jobId)
  try {
    const maxDepth = scope === 'full' ? MAX_WALK_DEPTH : LIGHT_SCAN_DEPTH
    const walked = await walkProject(projectId, maxDepth, jobId)
    const diskMap = new Map<string, WalkEntry>()
    for (const entry of walked) diskMap.set(entry.relPath.toLowerCase(), entry)

    const rows = all<IndexedRow>(
      `SELECT id, rel_path, size, mtime, sha1, status FROM files
       WHERE project_id = @projectId AND deleted_at IS NULL`,
      { projectId }
    )
    let indexed = 0
    let missing = 0
    let restored = 0
    const now = nowIso()

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]
      const disk = diskMap.get(row.rel_path.toLowerCase())
      if (disk) {
        if (row.status === 'missing') {
          run(`UPDATE files SET status = 'ok', missing_since = NULL, updated_at = @now WHERE id = @id`, {
            id: row.id,
            now
          })
          restored += 1
        } else if (row.status === 'ok') {
          if (row.size !== disk.size || row.mtime !== disk.mtime) {
            run('UPDATE files SET size = @size, mtime = @mtime, updated_at = @now WHERE id = @id', {
              id: row.id,
              size: disk.size,
              mtime: disk.mtime,
              now
            })
          }
        }
        indexed += 1
      } else if (row.status === 'ok') {
        run(`UPDATE files SET status = 'missing', missing_since = @now, updated_at = @now WHERE id = @id`, {
          id: row.id,
          now
        })
        missing += 1
      }
      if ((i + 1) % SCAN_BATCH_SIZE === 0) {
        emitScanProgress(jobId, projectId, 'diff', i + 1, rows.length)
        await yieldToEventLoop()
      }
    }
    emitScanProgress(jobId, projectId, 'diff', rows.length, rows.length)

    if (scope === 'full') {
      await hashMissing(projectId, jobId)
    }

    writeLog({
      action: 'file.scan',
      entityType: 'project',
      entityId: projectId,
      projectId,
      summary: `扫描项目文件：索引 ${indexed} 个，缺失 ${missing} 个，恢复 ${restored} 个`,
      detail: { scope, jobId, scanned: walked.length }
    })
    emitDataChanged('file')
    return { jobId, indexed, missing, restored }
  } finally {
    running.delete(projectId)
  }
}

/** 补齐 sha1（仅 <200MB 的文件，phase='hash'） */
export async function fullHash(projectId: number): Promise<{ hashed: number; skipped: number }> {
  const jobId = `hash-${projectId}-${Date.now()}`
  const result = await hashMissing(projectId, jobId)
  emitDataChanged('file')
  return result
}

async function hashMissing(projectId: number, jobId: string): Promise<{ hashed: number; skipped: number }> {
  const project = getProjectContext(projectId)
  const root = requireProjectRoot()
  const rows = all<{ id: number; rel_path: string }>(
    `SELECT id, rel_path FROM files
     WHERE project_id = @projectId AND deleted_at IS NULL AND status = 'ok'
       AND (sha1 IS NULL OR sha1 = '')`,
    { projectId }
  )
  let hashed = 0
  let skipped = 0
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    const absPath = resolveInRoot(root, joinRel(project.relDir, row.rel_path))
    const info = await statInfo(absPath).catch(() => null)
    if (!info || info.isDirectory || info.size >= SHA1_MAX_BYTES) {
      skipped += 1
    } else {
      try {
        const sha1 = await sha1Of(absPath)
        run('UPDATE files SET sha1 = @sha1, updated_at = @now WHERE id = @id', { id: row.id, sha1, now: nowIso() })
        hashed += 1
      } catch {
        skipped += 1
      }
    }
    if ((i + 1) % SCAN_BATCH_SIZE === 0) {
      emitScanProgress(jobId, projectId, 'hash', i + 1, rows.length)
      await yieldToEventLoop()
    }
  }
  emitScanProgress(jobId, projectId, 'hash', rows.length, rows.length)
  return { hashed, skipped }
}

function nodeIdOf(projectId: number, relDir: string): number | null {
  const row = get<{ id: number }>(
    `SELECT id FROM project_doc_nodes
     WHERE project_id = @projectId AND lower(rel_path) = lower(@relDir)
     ORDER BY id ASC LIMIT 1`,
    { projectId, relDir }
  )
  return row ? row.id : null
}

/** 未归档列表：磁盘有、索引无（实时比对） */
export async function listUnindexed(projectId: number): Promise<UnindexedEntry[]> {
  const jobId = `unindexed-${projectId}-${Date.now()}`
  const walked = await walkProject(projectId, MAX_WALK_DEPTH, jobId)
  const indexed = new Set(
    all<{ rel_path: string }>(
      'SELECT rel_path FROM files WHERE project_id = @projectId AND deleted_at IS NULL',
      { projectId }
    ).map((row) => row.rel_path.toLowerCase())
  )
  const result: UnindexedEntry[] = []
  for (const entry of walked) {
    if (indexed.has(entry.relPath.toLowerCase())) continue
    result.push({
      relPath: entry.relPath,
      name: entry.name,
      relDir: entry.relDir,
      size: entry.size,
      mtime: entry.mtime,
      nodeId: nodeIdOf(projectId, entry.relDir)
    })
  }
  result.sort((a, b) => a.relPath.localeCompare(b.relPath, 'zh-CN'))
  return result
}

/** 把未归档文件登记入库 */
export async function acceptUnindexed(
  projectId: number,
  relPaths: string[],
  dirId: number | null
): Promise<{ indexed: number }> {
  const project = getProjectContext(projectId)
  const root = requireProjectRoot()
  if (dirId !== null) requireNodeRow(projectId, dirId)
  let indexed = 0
  for (const raw of relPaths) {
    const rel = joinRel(raw)
    if (rel === '') continue
    const existing = get<{ id: number }>(
      'SELECT id FROM files WHERE project_id = @projectId AND rel_path = @relPath COLLATE NOCASE AND deleted_at IS NULL',
      { projectId, relPath: rel }
    )
    if (existing) continue
    const absPath = resolveInRoot(root, joinRel(project.relDir, rel))
    const info = await statInfo(absPath).catch(() => null)
    if (!info || info.isDirectory) continue
    const name = rel.split('/').pop() ?? rel
    const sha1 = info.size < SHA1_MAX_BYTES ? await sha1Of(absPath).catch(() => null) : null
    const now = nowIso()
    insert(
      `INSERT INTO files (project_id, node_id, rel_path, rel_dir, base_name, name, ext, size, mtime, sha1,
         note, is_current, status, created_at, updated_at)
       VALUES (@projectId, @nodeId, @relPath, @relDir, @baseName, @name, @ext, @size, @mtime, @sha1,
         NULL, 1, 'ok', @now, @now)`,
      {
        projectId,
        nodeId: dirId,
        relPath: rel,
        relDir: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '',
        baseName: baseNameOf(name),
        name,
        ext: extOf(name),
        size: info.size,
        mtime: info.mtime,
        sha1,
        now
      }
    )
    indexed += 1
  }
  if (indexed > 0) {
    writeLog({
      action: 'file.acceptUnindexed',
      entityType: 'project',
      entityId: projectId,
      projectId,
      summary: `登记未归档文件 ${indexed} 个`
    })
    emitDataChanged('file')
  }
  return { indexed }
}

export { ignoreMissing } from './file.service'
