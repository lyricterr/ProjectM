/**
 * 文件索引服务（02 §5 / 04 §5 / 05 U-05）。
 *
 * 数据库只存项目内相对路径；物理文件操作前一律 `assertInsideRoot`。
 * 列表默认只返回 `deleted_at IS NULL` 的记录。
 */
import { shell } from 'electron'
import { SHA1_MAX_BYTES } from '@shared/constants'
import type { ArchiveMode, ConflictPolicy, FileStatus } from '@shared/enums'
import type { PageResult } from '@shared/types/common'
import type {
  ArchiveInput,
  CompletenessResult,
  DeleteFilesInput,
  DeleteFilesResult,
  FileListItem,
  FileListQuery,
  FileVersionGroup,
  UpdateFileMetaInput
} from '@shared/types/file'
import { AppError } from '@shared/types/result'
import { nowIso } from '@shared/utils/date'
import { baseNameOf, extOf } from '@shared/utils/text'
import { all, get, run } from '@main/db'
import { archiveFiles, type ArchiveFilesResult } from '@main/fs/archive'
import { joinRel, resolveInRoot } from '@main/fs/pathGuard'
import { forShell } from '@main/fs/longPath'
import { moveFileSafe, sha1Of, statInfo } from '@main/fs/move'
import { nextVersionName, sanitizeName, truncateName } from '@main/fs/sanitize'
import { emitDataChanged } from '@main/ipc/events'
import { writeLog } from '@main/services/oplog.service'
import { requireProjectRoot } from '@main/services/settings.service'
import { tagsOfFile, tagsOfFiles, setFileTags } from '@main/services/tag.service'
import { getProjectContext, listCompleteness, nodeRelDir, requireNodeRow } from '@main/services/dir.service'
import { trashFile, recordTrash, restoreTrash } from '@main/services/trash.service'

export interface FileRow {
  id: number
  project_id: number
  node_id: number | null
  rel_path: string
  rel_dir: string
  base_name: string
  name: string
  ext: string
  size: number
  mtime: string | null
  sha1: string | null
  note: string | null
  is_current: number
  status: FileStatus
  missing_since: string | null
  deleted_at?: string | null
  updated_at: string
}

const DEFAULT_PAGE_SIZE = 50
const MAX_PAGE_SIZE = 500

export function getFileRow(projectId: number, fileId: number): FileRow | undefined {
  return get<FileRow>('SELECT * FROM files WHERE id = @fileId AND project_id = @projectId', { fileId, projectId })
}

export function requireFileRow(projectId: number, fileId: number): FileRow {
  const row = getFileRow(projectId, fileId)
  if (!row || row.deleted_at) {
    throw new AppError('E_NOT_FOUND', '文件记录不存在或已删除')
  }
  return row
}

/** 项目内相对路径 → 绝对路径（做越界校验） */
export function absPathOf(projectId: number, relPath: string): string {
  const project = getProjectContext(projectId)
  return resolveInRoot(requireProjectRoot(), joinRel(project.relDir, relPath))
}

function toFileItem(row: FileRow, tags: FileListItem['tags'], versionCount: number): FileListItem {
  return {
    id: row.id,
    projectId: row.project_id,
    nodeId: row.node_id,
    relPath: row.rel_path,
    relDir: row.rel_dir,
    baseName: row.base_name,
    name: row.name,
    ext: row.ext,
    size: row.size,
    mtime: row.mtime,
    sha1: row.sha1,
    note: row.note,
    isCurrent: row.is_current === 1,
    status: row.status,
    missingSince: row.missing_since,
    tags,
    versionCount,
    updatedAt: row.updated_at
  }
}

/** 版本组键（rel_dir + base_name，大小写不敏感） */
function groupKey(relDir: string, baseName: string): string {
  return `${relDir.toLowerCase()}\u0000${baseName.toLowerCase()}`
}

function loadVersionCounts(projectId: number): Map<string, number> {
  const rows = all<{ rel_dir: string; base_name: string; c: number }>(
    `SELECT rel_dir, base_name, COUNT(*) AS c FROM files
     WHERE project_id = @projectId AND deleted_at IS NULL
     GROUP BY rel_dir, base_name`,
    { projectId }
  )
  const map = new Map<string, number>()
  for (const row of rows) map.set(groupKey(row.rel_dir, row.base_name), row.c)
  return map
}

export function toFileItems(projectId: number, rows: FileRow[]): FileListItem[] {
  if (rows.length === 0) return []
  const tags = tagsOfFiles(rows.map((row) => row.id))
  const counts = loadVersionCounts(projectId)
  return rows.map((row) =>
    toFileItem(row, tags.get(row.id) ?? [], counts.get(groupKey(row.rel_dir, row.base_name)) ?? 1)
  )
}

export function getFileItem(projectId: number, fileId: number): FileListItem {
  const row = requireFileRow(projectId, fileId)
  return toFileItems(projectId, [row])[0]
}

/** 文件列表（分页 + 目录/关键字/状态筛选 + 排序） */
export function list(query: FileListQuery): PageResult<FileListItem> {
  const projectId = Number(query.projectId)
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new AppError('E_VALIDATION', '缺少项目参数')
  }
  const where: string[] = ['project_id = @projectId', 'deleted_at IS NULL']
  const params: Record<string, unknown> = { projectId }
  const dirId = query.dirId

  if (dirId === null) {
    where.push('node_id IS NULL')
  } else if (typeof dirId === 'number' && dirId >= 0) {
    const node = requireNodeRow(projectId, dirId)
    if (node.rel_path !== '') {
      const direct = '(node_id = @dirId OR rel_dir = @dirRel)'
      if (query.includeChildren) {
        where.push(`(${direct} OR rel_dir LIKE @dirPrefix)`)
        params.dirPrefix = `${node.rel_path}/%`
      } else {
        where.push(direct)
      }
      params.dirId = dirId
      params.dirRel = node.rel_path
    }
  }

  const keyword = typeof query.keyword === 'string' ? query.keyword.trim() : ''
  if (keyword !== '') {
    where.push("(lower(name) LIKE @keyword OR lower(IFNULL(note, '')) LIKE @keyword)")
    params.keyword = `%${keyword.toLowerCase()}%`
  }
  if (query.status && query.status !== 'all') {
    where.push('status = @status')
    params.status = query.status
  }

  const whereSql = where.join(' AND ')
  const sort = query.sort ?? 'name'
  const order = query.order ?? (sort === 'mtime' ? 'desc' : 'asc')
  const sortSql =
    sort === 'size' ? 'size' : sort === 'mtime' ? "IFNULL(mtime, '')" : 'name COLLATE NOCASE'
  const page = Math.max(1, Math.floor(Number(query.page) || 1))
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(Number(query.pageSize) || DEFAULT_PAGE_SIZE)))

  const total = get<{ c: number }>(`SELECT COUNT(*) AS c FROM files WHERE ${whereSql}`, params)?.c ?? 0
  const rows = all<FileRow>(
    `SELECT * FROM files WHERE ${whereSql} ORDER BY ${sortSql} ${order === 'desc' ? 'DESC' : 'ASC'} LIMIT @limit OFFSET @offset`,
    { ...params, limit: pageSize, offset: (page - 1) * pageSize }
  )
  return { rows: toFileItems(projectId, rows), total, page, pageSize }
}

/** 版本组（同 rel_dir + base_name 折叠） */
export function listVersions(projectId: number, relDir: string, baseName: string): FileVersionGroup {
  const rows = all<FileRow>(
    `SELECT * FROM files
     WHERE project_id = @projectId AND deleted_at IS NULL
       AND lower(rel_dir) = lower(@relDir) AND lower(base_name) = lower(@baseName)
     ORDER BY IFNULL(mtime, '') DESC, name COLLATE NOCASE ASC`,
    { projectId, relDir: relDir ?? '', baseName }
  )
  const items = toFileItems(projectId, rows)
  const current = items.find((item) => item.isCurrent) ?? items[0] ?? null
  return { baseName, relDir: relDir ?? '', current, versions: items }
}

/** 修改元数据：重命名（同步物理文件）/ 标签 / 备注 */
export async function updateMeta(input: UpdateFileMetaInput): Promise<FileListItem> {
  const row = requireFileRow(input.projectId, input.fileId)
  const now = nowIso()
  let nextRelPath = row.rel_path
  let nextName = row.name
  let nextBaseName = row.base_name
  let nextExt = row.ext

  const requestedName = typeof input.name === 'string' ? input.name.trim() : ''
  if (requestedName !== '' && requestedName.toLowerCase() !== row.name.toLowerCase()) {
    const cleanName = truncateName(sanitizeName(requestedName))
    if (cleanName === '') throw new AppError('E_VALIDATION', '请输入文件名称')
    const nextRel = joinRel(row.rel_dir, cleanName)
    if (nextRel.toLowerCase() !== row.rel_path.toLowerCase()) {
      const dup = get<{ id: number }>(
        `SELECT id FROM files WHERE project_id = @projectId AND rel_path = @nextRel COLLATE NOCASE AND deleted_at IS NULL`,
        { projectId: input.projectId, nextRel }
      )
      if (dup && dup.id !== row.id) throw new AppError('E_CONFLICT', `目标位置已存在同名文件：${cleanName}`)
      const srcAbs = absPathOf(input.projectId, row.rel_path)
      const dstAbs = absPathOf(input.projectId, nextRel)
      const srcInfo = await statInfo(srcAbs).catch(() => null)
      if (srcInfo && !srcInfo.isDirectory) {
        await moveFileSafe(srcAbs, dstAbs, false)
      }
      nextRelPath = nextRel
    }
    nextName = cleanName
    nextBaseName = baseNameOf(cleanName)
    nextExt = extOf(cleanName)
  }

  run(
    `UPDATE files SET rel_path = @relPath, name = @name, base_name = @baseName, ext = @ext, updated_at = @now
     WHERE id = @id`,
    {
      id: row.id,
      relPath: nextRelPath,
      name: nextName,
      baseName: nextBaseName,
      ext: nextExt,
      now
    }
  )
  if (typeof input.note !== 'undefined') {
    const note = typeof input.note === 'string' && input.note.trim() !== '' ? input.note.trim() : null
    run('UPDATE files SET note = @note, updated_at = @now WHERE id = @id', { id: row.id, note, now })
  }
  if (Array.isArray(input.tags)) {
    setFileTags(row.id, input.tags)
  }
  if (nextName !== row.name) {
    writeLog({
      action: 'file.rename',
      entityType: 'file',
      entityId: row.id,
      projectId: input.projectId,
      summary: `文件「${row.name}」重命名为「${nextName}」`,
      detail: { from: row.rel_path, to: nextRelPath }
    })
  } else {
    writeLog({
      action: 'file.updateMeta',
      entityType: 'file',
      entityId: row.id,
      projectId: input.projectId,
      summary: `修改文件「${row.name}」的标签或备注`
    })
  }
  emitDataChanged('file', [row.id])
  return getFileItem(input.projectId, row.id)
}

/** 设为版本组当前版本（只改标记） */
export function setCurrent(projectId: number, fileId: number): void {
  const row = requireFileRow(projectId, fileId)
  run(
    `UPDATE files SET is_current = 0
     WHERE project_id = @projectId AND rel_dir = @relDir AND base_name = @baseName AND deleted_at IS NULL`,
    { projectId, relDir: row.rel_dir, baseName: row.base_name }
  )
  run('UPDATE files SET is_current = 1, updated_at = @now WHERE id = @id', { id: row.id, now: nowIso() })
  writeLog({
    action: 'file.setCurrent',
    entityType: 'file',
    entityId: row.id,
    projectId,
    summary: `将「${row.name}」设为当前版本`
  })
  emitDataChanged('file', [row.id])
}

/** 删除文件：默认进软件回收站 */
export async function deleteFiles(input: DeleteFilesInput): Promise<DeleteFilesResult> {
  const root = requireProjectRoot()
  const failed: Array<{ id: number; reason: string }> = []
  let trashed = 0
  for (const fileId of input.fileIds) {
    try {
      if (input.toSystemTrash) await moveToSystemTrash(input.projectId, fileId)
      else await trashFile(input.projectId, fileId, root)
      trashed += 1
    } catch (e) {
      failed.push({ id: fileId, reason: e instanceof AppError ? e.message : '删除失败，请查看日志' })
    }
  }
  emitDataChanged('file')
  return { trashed, failed }
}

async function moveToSystemTrash(projectId: number, fileId: number): Promise<void> {
  const row = requireFileRow(projectId, fileId)
  const absPath = absPathOf(projectId, row.rel_path)
  const info = await statInfo(absPath).catch(() => null)
  if (info && !info.isDirectory) {
    await shell.trashItem(forShell(absPath))
  }
  run('UPDATE files SET deleted_at = @now, updated_at = @now WHERE id = @id', { id: row.id, now: nowIso() })
  recordTrash({
    kind: 'file',
    projectId,
    originalRelPath: row.rel_path,
    name: row.name,
    size: row.size,
    payload: { table: 'files', id: row.id }
  })
}

/** 恢复文件（复用回收站恢复逻辑；回收站页通过 trash:restore 调用） */
export async function restoreFiles(
  projectId: number,
  fileIds: number[]
): Promise<{ restored: number; failed: Array<{ id: number; reason: string }> }> {
  let restored = 0
  const failed: Array<{ id: number; reason: string }> = []
  for (const fileId of fileIds) {
    const row = get<FileRow>('SELECT * FROM files WHERE id = @id AND project_id = @projectId', {
      id: fileId,
      projectId
    })
    if (!row) {
      failed.push({ id: fileId, reason: '文件记录不存在' })
      continue
    }
    const trashRow = get<{ id: number }>(
      `SELECT id FROM trash WHERE project_id = @projectId AND kind = 'file'
         AND original_rel_path = @relPath AND restored_at IS NULL
       ORDER BY id DESC LIMIT 1`,
      { projectId, relPath: row.rel_path }
    )
    if (!trashRow) {
      failed.push({ id: fileId, reason: '回收站中找不到该文件' })
      continue
    }
    const result = await restoreTrash([trashRow.id])
    if (result.restored > 0) restored += 1
    else failed.push({ id: fileId, reason: result.failed[0]?.reason ?? '恢复失败' })
  }
  if (restored > 0) emitDataChanged('file')
  return { restored, failed }
}

/** 用系统默认程序打开文件 */
export async function openFile(projectId: number, fileId: number): Promise<void> {
  const row = requireFileRow(projectId, fileId)
  const absPath = absPathOf(projectId, row.rel_path)
  const info = await statInfo(absPath).catch(() => null)
  if (!info || info.isDirectory) throw new AppError('E_PATH_MISSING', `文件已缺失：${row.name}`)
  const message = await shell.openPath(forShell(absPath))
  if (message) throw new AppError('E_PERMISSION', `无法打开文件：${message}`)
}

/** 在资源管理器中定位文件 */
export async function revealFile(projectId: number, fileId: number): Promise<void> {
  const row = requireFileRow(projectId, fileId)
  const absPath = absPathOf(projectId, row.rel_path)
  const info = await statInfo(absPath).catch(() => null)
  if (!info) throw new AppError('E_PATH_MISSING', `文件已缺失：${row.name}`)
  shell.showItemInFolder(forShell(absPath))
}

/** 打开项目的临时文件目录（无专用节点时退回项目根目录） */
export async function openTempDir(projectId: number, _fileId?: number): Promise<void> {
  const project = getProjectContext(projectId)
  const root = requireProjectRoot()
  const node = get<{ rel_path: string }>(
    `SELECT rel_path FROM project_doc_nodes
     WHERE project_id = @projectId AND (name LIKE '%临时文件%' OR dir_name LIKE '%临时文件%')
     ORDER BY seq ASC, id ASC LIMIT 1`,
    { projectId }
  )
  const absDir = resolveInRoot(root, joinRel(project.relDir, node ? node.rel_path : ''))
  const info = await statInfo(absDir).catch(() => null)
  const target = info && info.isDirectory ? absDir : project.absDir
  const message = await shell.openPath(forShell(target))
  if (message) throw new AppError('E_PERMISSION', `无法打开目录：${message}`)
}

/** 把文件移动到另一个分类目录（沿用「保留两者」命名策略） */
export async function relocateFile(projectId: number, fileId: number, dirId: number | null): Promise<FileListItem> {
  const row = requireFileRow(projectId, fileId)
  const targetRelDir = nodeRelDir(projectId, dirId)
  if (targetRelDir.toLowerCase() === row.rel_dir.toLowerCase()) {
    if (dirId !== null) {
      run('UPDATE files SET node_id = @nodeId, updated_at = @now WHERE id = @id', {
        id: row.id,
        nodeId: dirId,
        now: nowIso()
      })
    }
    return getFileItem(projectId, row.id)
  }
  const taken = all<{ name: string }>(
    `SELECT name FROM files WHERE project_id = @projectId AND lower(rel_dir) = lower(@relDir) AND deleted_at IS NULL`,
    { projectId, relDir: targetRelDir }
  )
  const nameSet = new Set(taken.map((t) => t.name.toLowerCase()))
  let targetName = row.name
  if (nameSet.has(targetName.toLowerCase())) {
    targetName = nextVersionName(targetName, (candidate) => nameSet.has(candidate.toLowerCase()))
  }
  const nextRel = joinRel(targetRelDir, targetName)
  const srcAbs = absPathOf(projectId, row.rel_path)
  const dstAbs = absPathOf(projectId, nextRel)
  const srcInfo = await statInfo(srcAbs).catch(() => null)
  if (srcInfo && !srcInfo.isDirectory) await moveFileSafe(srcAbs, dstAbs, false)
  run(
    `UPDATE files SET rel_path = @relPath, rel_dir = @relDir, name = @name, base_name = @baseName,
       node_id = @nodeId, updated_at = @now WHERE id = @id`,
    {
      id: row.id,
      relPath: nextRel,
      relDir: targetRelDir,
      name: targetName,
      baseName: baseNameOf(targetName),
      nodeId: dirId,
      now: nowIso()
    }
  )
  writeLog({
    action: 'file.relocate',
    entityType: 'file',
    entityId: row.id,
    projectId,
    summary: `文件「${row.name}」移动到「${targetRelDir || '项目根目录'}」`,
    detail: { from: row.rel_path, to: nextRel }
  })
  emitDataChanged('file', [row.id])
  return getFileItem(projectId, row.id)
}

/** 忽略缺失文件 */
export function ignoreMissing(projectId: number, fileIds: number[]): void {
  const now = nowIso()
  for (const fileId of fileIds) {
    const row = getFileRow(projectId, fileId)
    if (!row) continue
    run(`UPDATE files SET status = 'ignored', missing_since = NULL, updated_at = @now WHERE id = @id`, {
      id: fileId,
      now
    })
  }
  emitDataChanged('file')
}

/** 齐全度矩阵（必备分类节点是否已具备资料） */
export async function completeness(projectId: number): Promise<CompletenessResult> {
  const items = await listCompleteness(projectId)
  const requiredTotal = items.length
  const requiredReady = items.filter((item) => item.ready).length
  return {
    requiredTotal,
    requiredReady,
    readyPct: requiredTotal === 0 ? null : Math.round((requiredReady / requiredTotal) * 100),
    items
  }
}

/** 归档入口（IPC 层已完成 token 解析） */
export async function archiveToDir(input: {
  projectId: number
  dirId: number | null
  sources: string[]
  mode: ArchiveMode
  conflict: ConflictPolicy
  confirmLarge?: boolean
}): Promise<ArchiveFilesResult> {
  const result = await archiveFiles({
    projectId: input.projectId,
    dirNodeId: input.dirId,
    sources: input.sources,
    mode: input.mode,
    conflict: input.conflict,
    confirmLarge: input.confirmLarge
  })
  emitDataChanged('file')
  return result
}

/** 计算文件 sha1（扫描/校验用） */
export async function sha1OfFile(projectId: number, fileId: number): Promise<string> {
  const row = requireFileRow(projectId, fileId)
  const absPath = absPathOf(projectId, row.rel_path)
  const info = await statInfo(absPath)
  if (info.size >= SHA1_MAX_BYTES) throw new AppError('E_UNSUPPORTED', '文件超过 200MB，不计算哈希')
  const sha1 = await sha1Of(absPath)
  run('UPDATE files SET sha1 = @sha1, updated_at = @now WHERE id = @id', { id: row.id, sha1, now: nowIso() })
  return sha1
}
