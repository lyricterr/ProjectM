/**
 * 文档分类（目录节点）服务（02 §1.4 / §3.2 / 05 U-05）。
 *
 * - 节点树按 parent_id + seq 组织，`rel_path` 是项目内物理相对目录；
 * - 「改名」只改显示名 `name`，不动磁盘目录（02 §1.4）；
 * - `fileCount` / `ready` 是派生值（不落库），`ready` 仅对必备节点有意义。
 */
import { shell } from 'electron'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { TRASH_DIR_NAME } from '@shared/constants'
import type { CompletenessItem, CreateDirInput, DirNode, RenameDirInput } from '@shared/types/file'
import { AppError } from '@shared/types/result'
import type { FileStatus } from '@shared/enums'
import { nowIso } from '@shared/utils/date'
import { all, get, insert, run, tx } from '@main/db'
import { joinRel, resolveInRoot } from '@main/fs/pathGuard'
import { forShell } from '@main/fs/longPath'
import { ensureDir, readDirEntries, statInfo } from '@main/fs/move'
import { sanitizeName } from '@main/fs/sanitize'
import { writeLog } from '@main/services/oplog.service'
import { requireProjectRoot } from '@main/services/settings.service'
import { trashFile } from '@main/services/trash.service'

export interface ProjectContext {
  id: number
  name: string
  relDir: string
  absDir: string
}

export interface NodeRow {
  id: number
  project_id: number
  parent_id: number | null
  name: string
  dir_name: string
  rel_path: string
  required: number
  seq: number
  note: string | null
  is_system: number
}

/** 项目根信息（文件域内共用，避免依赖尚未实现的 project.service） */
export function getProjectContext(projectId: number): ProjectContext {
  const row = get<{ id: number; name: string; rel_dir: string }>(
    'SELECT id, name, rel_dir FROM projects WHERE id = @id AND deleted_at IS NULL',
    { id: projectId }
  )
  if (!row) throw new AppError('E_NOT_FOUND', '项目不存在或已删除')
  const root = requireProjectRoot()
  return { id: row.id, name: row.name, relDir: row.rel_dir, absDir: resolveInRoot(root, row.rel_dir) }
}

/** 读取节点行（不存在返回 null） */
export function getNodeRow(projectId: number, dirId: number): NodeRow | null {
  const row = get<NodeRow>(
    'SELECT * FROM project_doc_nodes WHERE id = @id AND project_id = @projectId',
    { id: dirId, projectId }
  )
  return row ?? null
}

/** 读取节点行，不存在抛 E_NOT_FOUND */
export function requireNodeRow(projectId: number, dirId: number): NodeRow {
  const row = getNodeRow(projectId, dirId)
  if (!row) throw new AppError('E_NOT_FOUND', '分类目录不存在或已被删除')
  return row
}

/** 目标目录的项目内相对路径（null 为根） */
export function nodeRelDir(projectId: number, dirId: number | null): string {
  if (dirId === null) return ''
  return requireNodeRow(projectId, dirId).rel_path
}

/** 目标目录的绝对路径（已做越界校验） */
export function nodeAbsDir(projectId: number, dirId: number | null): string {
  const project = getProjectContext(projectId)
  const rel = nodeRelDir(projectId, dirId)
  return resolveInRoot(requireProjectRoot(), joinRel(project.relDir, rel))
}

/** 判断目录下（含子目录、有限深度）是否存在物理文件 */
async function hasPhysicalFile(absDir: string, depth = 0): Promise<boolean> {
  let entries
  try {
    entries = await readDirEntries(absDir)
  } catch {
    return false
  }
  for (const entry of entries) {
    if (entry.name === TRASH_DIR_NAME) continue
    if (entry.isSymbolicLink()) continue
    if (entry.isFile()) return true
    if (entry.isDirectory() && depth < 3) {
      if (await hasPhysicalFile(join(absDir, entry.name), depth + 1)) return true
    }
  }
  return false
}

interface FileRowLite {
  rel_path: string
  status: FileStatus
}

function isUnder(relPath: string, dirRel: string): boolean {
  const p = relPath.toLowerCase()
  const d = dirRel.toLowerCase()
  if (d === '') return true
  return p.startsWith(`${d}/`)
}

export interface NodeStat {
  fileCount: number
  okCount: number
  dirExists: boolean
  ready: boolean
  physical: boolean
}

/** 一次载入项目所有节点与文件索引，计算每个节点的文件数与必备就绪状态 */
async function computeStats(projectId: number): Promise<{
  nodes: NodeRow[]
  stats: Map<number, NodeStat>
  project: ProjectContext
}> {
  const project = getProjectContext(projectId)
  const root = requireProjectRoot()
  const nodes = all<NodeRow>(
    'SELECT * FROM project_doc_nodes WHERE project_id = @projectId ORDER BY seq ASC, id ASC',
    { projectId }
  )
  const files = all<FileRowLite>(
    'SELECT rel_path, status FROM files WHERE project_id = @projectId AND deleted_at IS NULL',
    { projectId }
  )
  const stats = new Map<number, NodeStat>()
  for (const node of nodes) {
    const absDir = resolveInRoot(root, joinRel(project.relDir, node.rel_path))
    const dirExists = await directoryExists(absDir)
    let fileCount = 0
    let okCount = 0
    for (const file of files) {
      if (file.status === 'ignored') continue
      if (!isUnder(file.rel_path, node.rel_path)) continue
      fileCount += 1
      if (file.status === 'ok') okCount += 1
    }
    const physical = dirExists && okCount === 0 ? await hasPhysicalFile(absDir) : false
    const ready = node.required === 1 ? dirExists && (okCount > 0 || physical) : false
    stats.set(node.id, { fileCount, okCount, dirExists, ready, physical })
  }
  return { nodes, stats, project }
}

async function directoryExists(absDir: string): Promise<boolean> {
  try {
    const info = await statInfo(absDir)
    return info.isDirectory
  } catch {
    return false
  }
}

function toDirNode(row: NodeRow, stat: NodeStat | undefined, children: DirNode[]): DirNode {
  return {
    id: row.id,
    projectId: row.project_id,
    parentId: row.parent_id,
    name: row.name,
    dirName: row.dir_name,
    relPath: row.rel_path,
    required: row.required === 1,
    seq: row.seq,
    note: row.note,
    isSystem: row.is_system === 1,
    fileCount: stat ? stat.fileCount : 0,
    ready: row.required === 1 ? (stat ? stat.ready : false) : null,
    children
  }
}

/** 分类树（含每个节点的文件数与必备就绪状态） */
export async function listTree(projectId: number): Promise<DirNode[]> {
  const { nodes, stats } = await computeStats(projectId)
  const childrenOf = new Map<number | null, NodeRow[]>()
  for (const node of nodes) {
    const list = childrenOf.get(node.parent_id) ?? []
    list.push(node)
    childrenOf.set(node.parent_id, list)
  }
  const build = (parentId: number | null): DirNode[] => {
    const rows = childrenOf.get(parentId) ?? []
    return rows
      .sort((a, b) => a.seq - b.seq || a.id - b.id)
      .map((row) => toDirNode(row, stats.get(row.id), build(row.id)))
  }
  return build(null)
}

/** 齐全度矩阵行（必备节点 + 文件数 + 目录是否存在） */
export async function listCompleteness(projectId: number): Promise<CompletenessItem[]> {
  const { nodes, stats } = await computeStats(projectId)
  return nodes
    .filter((node) => node.required === 1)
    .map((node) => {
      const stat = stats.get(node.id)
      return {
        nodeId: node.id,
        name: node.name,
        relPath: node.rel_path,
        required: node.required === 1,
        fileCount: stat ? stat.fileCount : 0,
        dirExists: stat ? stat.dirExists : false,
        ready: stat ? stat.ready : false
      }
    })
}

function siblingMaxSeq(projectId: number, parentId: number | null): number {
  const row = get<{ seq: number | null }>(
    `SELECT MAX(seq) AS seq FROM project_doc_nodes
     WHERE project_id = @projectId AND parent_id IS @parentId`,
    { projectId, parentId }
  )
  return row?.seq ?? 0
}

/** 新建子分类（同时落盘物理目录） */
export async function createNode(input: CreateDirInput): Promise<DirNode> {
  const project = getProjectContext(input.projectId)
  const rawName = typeof input.name === 'string' ? input.name.trim() : ''
  if (rawName === '') throw new AppError('E_VALIDATION', '请输入分类名称')
  const name = sanitizeName(rawName)
  const parentId = input.parentId ?? null
  const parent = parentId === null ? null : requireNodeRow(input.projectId, parentId)
  const dirName = name
  const relPath = joinRel(parent ? parent.rel_path : '', dirName)
  const exists = get<{ id: number }>(
    'SELECT id FROM project_doc_nodes WHERE project_id = @projectId AND rel_path = @relPath COLLATE NOCASE',
    { projectId: input.projectId, relPath }
  )
  if (exists) throw new AppError('E_DUPLICATE', `同级已存在同名分类：${name}`)

  const root = requireProjectRoot()
  const absDir = resolveInRoot(root, joinRel(project.relDir, relPath))
  try {
    const info = await statInfo(absDir)
    if (!info.isDirectory) throw new AppError('E_CONFLICT', `目标位置已存在同名文件：${name}`)
  } catch (e) {
    if (e instanceof AppError) throw e
  }
  await ensureDir(absDir)

  const now = nowIso()
  const seq = siblingMaxSeq(input.projectId, parentId) + 1
  const id = insert(
    `INSERT INTO project_doc_nodes
       (project_id, parent_id, template_id, name, dir_name, rel_path, required, seq, note, is_system, created_at, updated_at)
     VALUES (@projectId, @parentId, NULL, @name, @dirName, @relPath, @required, @seq, @note, 0, @now, @now)`,
    {
      projectId: input.projectId,
      parentId,
      name,
      dirName,
      relPath,
      required: input.required ? 1 : 0,
      seq,
      note: input.note ?? null,
      now
    }
  )
  writeLog({
    action: 'dir.create',
    entityType: 'project',
    entityId: input.projectId,
    projectId: input.projectId,
    summary: `新建分类「${name}」`,
    detail: { relPath }
  })
  return toDirNode(requireNodeRow(input.projectId, id), { fileCount: 0, okCount: 0, dirExists: true, ready: false, physical: false }, [])
}

/** 重命名分类：只改显示名，不动磁盘目录（02 §1.4） */
export async function renameNode(input: RenameDirInput): Promise<DirNode> {
  const node = requireNodeRow(input.projectId, input.dirId)
  const name = sanitizeName(typeof input.name === 'string' ? input.name.trim() : '')
  if (name === '') throw new AppError('E_VALIDATION', '请输入分类名称')
  run('UPDATE project_doc_nodes SET name = @name, updated_at = @now WHERE id = @id', {
    id: node.id,
    name,
    now: nowIso()
  })
  writeLog({
    action: 'dir.rename',
    entityType: 'project',
    entityId: input.projectId,
    projectId: input.projectId,
    summary: `分类「${node.name}」改名为「${name}」`,
    detail: { relPath: node.rel_path }
  })
  const { stats } = await computeStats(input.projectId)
  return toDirNode({ ...node, name }, stats.get(node.id), [])
}

/** 删除分类：文件逐个进回收站，节点行递归删除，空目录一并清理 */
export async function removeNode(projectId: number, dirId: number): Promise<void> {
  const node = requireNodeRow(projectId, dirId)
  if (node.is_system === 1) throw new AppError('E_STATE_INVALID', '系统分类不可删除')
  const project = getProjectContext(projectId)
  const root = requireProjectRoot()

  const nodes = all<NodeRow>(
    'SELECT * FROM project_doc_nodes WHERE project_id = @projectId ORDER BY seq ASC, id ASC',
    { projectId }
  )
  const targetIds = new Set<number>([node.id])
  let grew = true
  while (grew) {
    grew = false
    for (const item of nodes) {
      if (item.parent_id !== null && targetIds.has(item.parent_id) && !targetIds.has(item.id)) {
        targetIds.add(item.id)
        grew = true
      }
    }
  }
  const relDirs = nodes.filter((n) => targetIds.has(n.id)).map((n) => n.rel_path)
  const files = all<{ id: number; rel_path: string }>(
    'SELECT id, rel_path FROM files WHERE project_id = @projectId AND deleted_at IS NULL',
    { projectId }
  )
  for (const file of files) {
    if (relDirs.some((dir) => isUnder(file.rel_path, dir))) {
      await trashFile(projectId, file.id, root)
    }
  }

  tx(() => {
    for (const id of targetIds) {
      run('DELETE FROM project_doc_nodes WHERE id = @id', { id })
    }
  })

  // 自底向上清理空目录；非空目录保留（其中的文件会在「未归档」里出现）
  const sorted = relDirs.sort((a, b) => b.length - a.length)
  for (const rel of sorted) {
    const absDir = resolveInRoot(root, joinRel(project.relDir, rel))
    try {
      const entries = await readDirEntries(absDir)
      if (entries.length === 0) {
        await rm(absDir, { force: true })
      }
    } catch {
      /* 目录已不存在，忽略 */
    }
  }

  writeLog({
    action: 'dir.delete',
    entityType: 'project',
    entityId: projectId,
    projectId,
    summary: `删除分类「${node.name}」`,
    detail: { relPath: node.rel_path, nodeCount: targetIds.size }
  })
}

/** 同级排序：按传入顺序重排 seq */
export function reorderNodes(projectId: number, orderedIds: number[]): void {
  if (orderedIds.length === 0) return
  const nodes = all<{ id: number }>(
    'SELECT id FROM project_doc_nodes WHERE project_id = @projectId',
    { projectId }
  )
  const valid = new Set(nodes.map((n) => n.id))
  for (const id of orderedIds) {
    if (!valid.has(id)) throw new AppError('E_NOT_FOUND', '存在不属于该项目的分类节点')
  }
  tx(() => {
    orderedIds.forEach((id, index) => {
      run('UPDATE project_doc_nodes SET seq = @seq, updated_at = @now WHERE id = @id', {
        id,
        seq: index + 1,
        now: nowIso()
      })
    })
  })
}

/** 在资源管理器中打开分类目录（null 为项目根目录） */
export async function openNodeDir(projectId: number, dirId: number | null): Promise<void> {
  const project = getProjectContext(projectId)
  const rel = nodeRelDir(projectId, dirId)
  const absDir = resolveInRoot(requireProjectRoot(), joinRel(project.relDir, rel))
  const info = await statInfo(absDir).catch(() => null)
  if (!info || !info.isDirectory) throw new AppError('E_PATH_MISSING', '目录不存在，请先重新扫描项目')
  await ensureDir(absDir)
  const message = await shell.openPath(forShell(absDir))
  if (message) throw new AppError('E_PERMISSION', `无法打开目录：${message}`)
}
