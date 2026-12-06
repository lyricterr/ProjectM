/**
 * 回收站服务（T2-06 / T6-07）。
 *
 * 两种对象：
 * - kind='file'：文件被移到项目根下的 `.projectm-trash\<uuid>\<文件名>`，同时软删 files 行；
 * - kind='record'：只有数据库记录被软删（收款/待办/维保/项目等），物理文件不动。
 *
 * 还原规则：物理文件按原相对路径放回，同名冲突自动加 `(1)` 并同步更新 files.rel_path。
 */
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { all, get, run } from '@main/db'
import { getProjectRoot } from './settings.service'
import { assertInsideRoot, normalizeRel, relBasename, relDirname, relativeToRoot, resolveInRoot, joinRel } from '@main/fs/pathGuard'
import { nextCopyName, sanitizeName } from '@main/fs/sanitize'
import { toLongPath } from '@main/fs/longPath'
import { fsRetry } from '@main/fs/retry'
import { AppError } from '@shared/types/result'
import { TRASH_DIR_NAME } from '@shared/constants'
import { nowIso, toDateStr } from '@shared/utils/date'
import type { PurgeTrashResult, RestoreTrashResult, TrashEntry, TrashListQuery } from '@shared/types/settings'

interface TrashRow {
  id: number
  uuid: string
  kind: 'file' | 'record'
  project_id: number | null
  original_rel_path: string | null
  trash_rel_path: string | null
  name: string
  size: number
  deleted_at: string
  restored_at: string | null
  payload_json: string | null
}

interface TrashPayload {
  /** 软删的记录表名（还原时把 deleted_at 置空） */
  table?: string
  /** 记录 id */
  id?: number
}

const RESTORABLE_TABLES = new Set(['files', 'payments', 'todos', 'maintenances', 'projects'])

function trashBaseDir(root: string): string {
  return join(root, TRASH_DIR_NAME)
}

function toEntry(row: TrashRow): TrashEntry {
  return {
    id: row.id,
    uuid: row.uuid,
    kind: row.kind,
    projectId: row.project_id,
    projectName: null,
    originalRelPath: row.original_rel_path,
    name: row.name,
    size: row.size,
    deletedAt: row.deleted_at,
    restoredAt: row.restored_at,
    payloadJson: row.payload_json
  }
}

/** 物理文件移入 `.projectm-trash\<uuid>\`，返回 trash_rel_path（相对项目根） */
export async function moveFileIntoTrash(projectRoot: string, absPath: string): Promise<{ uuid: string; trashRelPath: string }> {
  const source = assertInsideRoot(projectRoot, absPath)
  const baseName = sanitizeName(relBasename(normalizeRel(source)))
  const uuid = randomUUID()
  const dir = join(trashBaseDir(projectRoot), uuid)
  mkdirSync(toLongPath(dir), { recursive: true })
  const target = join(dir, baseName)
  await fsRetry(async () => {
    try {
      const { rename } = await import('node:fs/promises')
      await rename(toLongPath(source), toLongPath(target))
    } catch (e) {
      const code = (e as { code?: string }).code
      if (code !== 'EXDEV') throw e
      const { copyFile } = await import('node:fs/promises')
      await copyFile(toLongPath(source), toLongPath(target))
      const srcSize = statSync(toLongPath(source)).size
      const dstSize = statSync(toLongPath(target)).size
      if (srcSize !== dstSize) throw new AppError('E_ARCHIVE_INVALID', '移动到回收站时文件大小校验失败')
      unlinkSync(toLongPath(source))
    }
  })
  return { uuid, trashRelPath: relativeToRoot(projectRoot, target) }
}

/**
 * 记录一条回收站条目（调用方负责先完成物理移动 / DB 软删）。
 * 同一次删除应放在同一个事务里（物理移动在事务外先做）。
 */
export function recordTrash(input: {
  kind: 'file' | 'record'
  projectId: number | null
  originalRelPath: string | null
  trashRelPath?: string | null
  name: string
  size?: number
  payload?: TrashPayload
}): number {
  const ts = nowIso()
  const info = run(
    `INSERT INTO trash (uuid, kind, project_id, original_rel_path, trash_rel_path, name, size, deleted_at, payload_json, created_at, updated_at)
     VALUES (@uuid, @kind, @projectId, @originalRelPath, @trashRelPath, @name, @size, @deletedAt, @payload, @ts, @ts)`,
    {
      uuid: randomUUID(),
      kind: input.kind,
      projectId: input.projectId,
      originalRelPath: input.originalRelPath,
      trashRelPath: input.trashRelPath ?? null,
      name: input.name,
      size: input.size ?? 0,
      deletedAt: ts,
      payload: input.payload ? JSON.stringify(input.payload) : null,
      ts
    }
  )
  return Number(info.lastInsertRowid)
}

/** 一次性删除文件：物理移入回收站 + 软删 files 行 + 记回收站条目 */
export async function trashFile(projectId: number, fileId: number, projectRoot: string): Promise<void> {
  const row = get<{ id: number; rel_path: string; name: string; size: number; project_rel_dir: string }>(
    `SELECT f.id, f.rel_path, f.name, f.size, p.rel_dir AS project_rel_dir
       FROM files f JOIN projects p ON p.id = f.project_id
      WHERE f.id = @id AND f.deleted_at IS NULL`,
    { id: fileId }
  )
  if (!row) throw new AppError('E_NOT_FOUND', '文件记录不存在或已删除')

  // files.rel_path 相对「项目文件夹」，需先拼上 projects.rel_dir
  const absPath = resolveInRoot(projectRoot, joinRel(row.project_rel_dir, row.rel_path))
  let moved: { trashRelPath: string } | null = null
  if (existsSync(toLongPath(absPath))) {
    moved = await moveFileIntoTrash(projectRoot, absPath)
  }

  const ts = nowIso()
  run('UPDATE files SET deleted_at = @ts, updated_at = @ts WHERE id = @id', { ts, id: row.id })
  recordTrash({
    kind: 'file',
    projectId,
    originalRelPath: row.rel_path,
    trashRelPath: moved?.trashRelPath ?? null,
    name: row.name,
    size: row.size,
    payload: { table: 'files', id: row.id }
  })
}

export function listTrash(query: TrashListQuery = {}): TrashEntry[] {
  const where: string[] = []
  const params: Record<string, unknown> = {}
  if (query.kind) {
    where.push('t.kind = @kind')
    params.kind = query.kind
  }
  if (!query.includeRestored) where.push('t.restored_at IS NULL')
  const sql = `SELECT t.*, p.name AS project_name
               FROM trash t LEFT JOIN projects p ON p.id = t.project_id
               ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY t.deleted_at DESC`
  const rows = all<TrashRow & { project_name: string | null }>(sql, params)
  return rows.map((row) => ({ ...toEntry(row), projectName: row.project_name }))
}

function parsePayload(raw: string | null): TrashPayload {
  if (!raw) return {}
  try {
    return JSON.parse(raw) as TrashPayload
  } catch {
    return {}
  }
}

/** 还原若干回收站条目 */
export async function restoreTrash(ids: number[]): Promise<RestoreTrashResult> {
  const result: RestoreTrashResult = { restored: 0, failed: [] }
  const root = getProjectRoot()
  for (const id of ids) {
    const row = get<TrashRow>('SELECT * FROM trash WHERE id = @id', { id })
    if (!row) {
      result.failed.push({ id, name: `#${id}`, reason: '回收站条目不存在' })
      continue
    }
    if (row.restored_at) {
      result.failed.push({ id, name: row.name, reason: '该条目已还原' })
      continue
    }
    try {
      if (row.kind === 'file') {
        const payload = parsePayload(row.payload_json)
        // 默认按原路径恢复索引；真正把物理文件搬回来时再按冲突情况改名
        let finalRelDir = relDirname(row.original_rel_path ?? row.name)
        let finalName = relBasename(row.original_rel_path ?? row.name)
        if (row.trash_rel_path) {
          const from = resolveInRoot(root, row.trash_rel_path)
          const projectRelDir = row.project_id
            ? (get<{ rel_dir: string }>('SELECT rel_dir FROM projects WHERE id = @id', { id: row.project_id })
                ?.rel_dir ?? '')
            : ''
          const targetDir = resolveInRoot(root, joinRel(projectRelDir, finalRelDir))
          mkdirSync(toLongPath(targetDir), { recursive: true })
          const taken = new Set(
            all<{ name: string }>('SELECT name FROM files WHERE deleted_at IS NULL AND rel_dir = @dir', {
              dir: finalRelDir
            }).map((r) => r.name.toLowerCase())
          )
          finalName = nextCopyName(finalName, (candidate) => taken.has(candidate.toLowerCase()))
          const targetAbs = join(targetDir, finalName)
          assertInsideRoot(root, targetAbs)
          if (existsSync(toLongPath(targetAbs))) {
            throw new AppError('E_CONFLICT', `目标位置已存在同名文件：${finalName}`)
          }
          await fsRetry(async () => {
            const { copyFile, rename } = await import('node:fs/promises')
            try {
              await rename(toLongPath(from), toLongPath(targetAbs))
            } catch (e) {
              if ((e as { code?: string }).code !== 'EXDEV') throw e
              await copyFile(toLongPath(from), toLongPath(targetAbs))
              if (statSync(toLongPath(from)).size !== statSync(toLongPath(targetAbs)).size) {
                throw new AppError('E_ARCHIVE_INVALID', '还原时文件大小校验失败')
              }
              unlinkSync(toLongPath(from))
            }
          })
        }
        // 物理文件当时已在回收目录外（例如删除前就已缺失），也必须恢复索引行，
        // 否则文件会「还原成功」却仍然不可见。
        if (payload.table === 'files' && typeof payload.id === 'number') {
          run(
            'UPDATE files SET deleted_at = NULL, rel_path = @relPath, rel_dir = @relDir, name = @name, updated_at = @ts WHERE id = @id',
            {
              relPath: joinRel(finalRelDir, finalName),
              relDir: finalRelDir,
              name: finalName,
              ts: nowIso(),
              id: payload.id
            }
          )
        }
      } else if (row.kind === 'record') {
        const payload = parsePayload(row.payload_json)
        if (payload.table && RESTORABLE_TABLES.has(payload.table) && typeof payload.id === 'number') {
          run(`UPDATE ${payload.table} SET deleted_at = NULL WHERE id = @id`, { id: payload.id })
        }
      }
      run('UPDATE trash SET restored_at = @ts, updated_at = @ts WHERE id = @id', { ts: nowIso(), id })
      result.restored += 1
    } catch (e) {
      result.failed.push({ id, name: row.name, reason: e instanceof AppError ? e.message : '还原失败' })
    }
  }
  return result
}

/** 彻底删除（不可恢复） */
export function purgeTrash(ids: number[]): PurgeTrashResult {
  const root = getProjectRoot()
  const result: PurgeTrashResult = { purged: 0, freedBytes: 0, failed: 0 }
  for (const id of ids) {
    const row = get<TrashRow>('SELECT * FROM trash WHERE id = @id', { id })
    if (!row) {
      result.failed += 1
      continue
    }
    try {
      if (row.kind === 'file' && row.trash_rel_path) {
        const abs = resolveInRoot(root, row.trash_rel_path)
        if (existsSync(toLongPath(abs))) unlinkSync(toLongPath(abs))
        result.freedBytes += row.size
      }
      run('DELETE FROM trash WHERE id = @id', { id })
      result.purged += 1
    } catch {
      result.failed += 1
    }
  }
  return result
}

/** 清空回收站；olderThanDays 指定时只清更早的条目 */
export function emptyTrash(olderThanDays?: number): PurgeTrashResult {
  const rows = all<TrashRow>(
    olderThanDays && olderThanDays > 0
      ? `SELECT * FROM trash WHERE restored_at IS NULL
           AND julianday('now','localtime') - julianday(substr(deleted_at,1,10)) > @days`
      : `SELECT * FROM trash WHERE restored_at IS NULL`,
    olderThanDays && olderThanDays > 0 ? { days: olderThanDays } : {}
  )
  const result = purgeTrash(rows.map((r) => r.id))
  cleanupOrphanDirs()
  return result
}

/** 清理已空掉的回收站子目录与残留（还原后遗留的空目录） */
export function cleanupOrphanDirs(): void {
  try {
    const base = trashBaseDir(getProjectRoot())
    if (!existsSync(base)) return
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dir = join(base, entry.name)
      const files = readdirSync(dir)
      if (files.length === 0) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  } catch {
    // 回收站清理失败不影响主流程
  }
}

/** 回收站占用统计（设置页展示用） */
export function trashUsage(): { count: number; size: number } {
  const row = get<{ c: number; s: number }>(
    'SELECT COUNT(*) AS c, COALESCE(SUM(size),0) AS s FROM trash WHERE restored_at IS NULL'
  )
  return { count: row?.c ?? 0, size: row?.s ?? 0 }
}

/** 记录型删除（收款/待办/维保等软删）的回收站登记 */
export function trashRecord(input: {
  kind: 'record'
  projectId: number | null
  name: string
  table: string
  id: number
  size?: number
}): number {
  return recordTrash({
    kind: 'record',
    projectId: input.projectId,
    originalRelPath: null,
    name: input.name,
    size: input.size ?? 0,
    payload: { table: input.table, id: input.id }
  })
}

/** 回收站条目按天分组（页面右侧统计） */
export function trashDailyCounts(): Array<{ date: string; count: number }> {
  const rows = all<{ d: string; c: number }>(
    `SELECT substr(deleted_at,1,10) AS d, COUNT(*) AS c FROM trash WHERE restored_at IS NULL GROUP BY d ORDER BY d DESC`
  )
  return rows.map((r) => ({ date: r.d, count: r.c }))
}

export function trashTodayCount(): number {
  return (
    get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM trash WHERE restored_at IS NULL AND substr(deleted_at,1,10) = @today`,
      { today: toDateStr(new Date()) }
    )?.c ?? 0
  )
}
