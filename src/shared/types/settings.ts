import type { ArchiveMode, ConflictPolicy, DeleteMode, ListDensity, ThemeMode } from '../enums'

export interface AppSettings {
  projectRoot: string
  backupDir: string
  backupKeep: number
  remindEnabled: boolean
  dndStart: string
  dndEnd: string
  toastEnabled: boolean
  archiveMode: ArchiveMode
  conflictPolicy: ConflictPolicy
  deleteMode: DeleteMode
  scanOnOpen: boolean
  operationLogKeepDays: number
  theme: ThemeMode
  listDensity: ListDensity
  wizardCompleted: boolean
}

export interface SettingsPatch {
  projectRoot?: string
  backupDir?: string
  backupKeep?: number
  remindEnabled?: boolean
  dndStart?: string
  dndEnd?: string
  toastEnabled?: boolean
  archiveMode?: ArchiveMode
  conflictPolicy?: ConflictPolicy
  deleteMode?: DeleteMode
  scanOnOpen?: boolean
  operationLogKeepDays?: number
  theme?: ThemeMode
  listDensity?: ListDensity
}

export interface CheckRootResult {
  ok: boolean
  warnings: string[]
  suggestion?: string
}

export interface CompleteWizardInput {
  projectRoot: string
  backupDir: string
}

export interface BackupEntry {
  id: number
  path: string
  fileName: string
  size: number
  status: 'success' | 'failed'
  note: string | null
  createdAt: string
}

export interface BackupCreateInput {
  reason: 'manual' | 'daily' | 'preRestore'
}

export interface BackupRestoreResult {
  restartRequired: boolean
  restoredFrom: string
  preRestoreBackup: string | null
}

export interface MigrationExportResult {
  path: string
  size: number
  projects: number
  files: number
}

/** 导出迁移包入参（targetPath 用于自动化/自检，传入则跳过保存对话框） */
export interface MigrationExportInput {
  targetPath?: string
}

export interface MigrationImportInput {  zipPath: string
  mode: 'overwrite' | 'new'
  newRoot?: string
}

export interface ImportReport {
  projects: number
  files: number
  missing: number
  skipped: number
  warnings: string[]
}

export interface OperationLogItem {
  id: number
  ts: string
  action: string
  entityType: string
  entityId: number | null
  projectId: number | null
  projectName: string | null
  summary: string
  detailJson: string | null
}

export interface LogQuery {
  from?: string
  to?: string
  actions?: string[]
  keyword?: string
  projectId?: number
  page?: number
  pageSize?: number
}

export interface TrashEntry {
  id: number
  uuid: string
  kind: 'file' | 'record'
  projectId: number | null
  projectName: string | null
  originalRelPath: string | null
  name: string
  size: number
  deletedAt: string
  restoredAt: string | null
  payloadJson: string | null
}

export interface TrashListQuery {
  kind?: 'file' | 'record'
  includeRestored?: boolean
}

export interface RestoreTrashResult {
  restored: number
  failed: Array<{ id: number; name: string; reason: string }>
}

export interface PurgeTrashResult {
  purged: number
  freedBytes: number
  failed: number
}

export interface AppInfo {
  version: string
  electronVersion: string
  schemaVersion: number
  dataDir: string
  dbPath: string
  projectRoot: string
  logDir: string
  isGreen: boolean
  firstRun: boolean
  platform: string
}
