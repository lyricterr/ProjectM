import type { ConflictPolicy, FileStatus } from '../enums'
import type { TagItem } from './common'

export interface DirNode {
  id: number
  projectId: number
  parentId: number | null
  name: string
  dirName: string
  relPath: string
  required: boolean
  seq: number
  note: string | null
  isSystem: boolean
  /** 该目录（含子目录）内有效文件数 */
  fileCount: number
  /** 必备目录是否已具备资料（F2-13） */
  ready: boolean | null
  children: DirNode[]
}

export interface CreateDirInput {
  projectId: number
  parentId?: number | null
  name: string
  required?: boolean
  note?: string | null
}

export interface RenameDirInput {
  projectId: number
  dirId: number
  name: string
}

export interface FileListItem {
  id: number
  projectId: number
  projectName?: string
  nodeId: number | null
  relPath: string
  relDir: string
  baseName: string
  name: string
  ext: string
  size: number
  mtime: string | null
  sha1: string | null
  note: string | null
  isCurrent: boolean
  status: FileStatus
  missingSince: string | null
  tags: TagItem[]
  /** 同版本组内文件数（>1 时列表折叠） */
  versionCount: number
  updatedAt: string
}

export interface FileListQuery {
  projectId: number
  /** 目录节点 id；-1 表示「全部」，null 表示未归类 */
  dirId?: number | null
  /** 是否包含子目录 */
  includeChildren?: boolean
  keyword?: string
  status?: FileStatus | 'all'
  sort?: 'name' | 'mtime' | 'size'
  order?: 'asc' | 'desc'
  page?: number
  pageSize?: number
}

export interface FileVersionGroup {
  baseName: string
  relDir: string
  current: FileListItem | null
  versions: FileListItem[]
}

export interface RegisterSourcesResult {
  tokens: string[]
  names: string[]
  sizes: number[]
}

export interface ArchiveInput {
  projectId: number
  dirId: number | null
  tokens: string[]
  mode: 'move' | 'copy'
  onConflict: ConflictPolicy
  /** 已确认归档 >500MB 的大文件（未确认为 false，主进程整批拒绝） */
  confirmLarge?: boolean
}

export interface ArchiveItemResult {
  token: string
  ok: boolean
  fileName: string
  relPath?: string
  reason?: string
}

export interface ArchiveResult {
  archived: ArchiveItemResult[]
  skipped: ArchiveItemResult[]
  failed: ArchiveItemResult[]
  conflicts: string[]
}

export interface ScanInput {
  projectId: number
  scope: 'light' | 'full'
}

export interface ScanProgress {
  jobId: string
  projectId: number
  phase: 'walk' | 'hash' | 'diff'
  scanned: number
  total: number
}

export interface UnindexedEntry {
  relPath: string
  name: string
  relDir: string
  size: number
  mtime: string | null
  nodeId: number | null
}

export interface ScanResult {
  jobId: string
  indexed: number
  missing: number
  restored: number
}

export interface UpdateFileMetaInput {
  projectId: number
  fileId: number
  tags?: string[]
  note?: string | null
  /** 新文件名（含扩展名）；不传则不改名 */
  name?: string
}

export interface DeleteFilesInput {
  projectId: number
  fileIds: number[]
  toSystemTrash?: boolean
}

export interface DeleteFilesResult {
  trashed: number
  failed: Array<{ id: number; reason: string }>
}

/** 标签库条目（带使用次数） */
export interface TagUsageItem {
  id: number
  name: string
  color: string | null
  /** 被多少个有效文件使用 */
  usage: number
}

/** 齐全度矩阵行（按必备分类节点统计） */
export interface CompletenessItem {
  nodeId: number
  name: string
  relPath: string
  required: boolean
  /** 目录（含子目录）内有效文件数 */
  fileCount: number
  /** 目录是否存在 */
  dirExists: boolean
  /** 是否已具备资料 */
  ready: boolean
}

/** 齐全度汇总（02 §3.2：必备节点中已具备的比例） */
export interface CompletenessResult {
  requiredTotal: number
  requiredReady: number
  readyPct: number | null
  items: CompletenessItem[]
}
