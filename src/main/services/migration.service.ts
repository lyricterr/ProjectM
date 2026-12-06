/**
 * 迁移包导出 / 导入服务（T6-04 / 02 §6.2）。
 *
 * 迁移包结构（zip）：
 *   manifest.json  —— 版本、导出时间、项目根目录与项目清单
 *   ProjectM.db    —— 数据库快照（SQLite 在线备份）
 *   settings.json  —— 设置快照（仅参考，导入以数据库为准）
 */
import { existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { copyFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import Database from 'better-sqlite3'
import { app } from 'electron'
import log from 'electron-log/main'
import { all, count } from '@main/db'
import { closeDatabase, getDb, openDatabase, quickCheck } from '@main/db/connection'
import { runMigrations } from '@main/db/migrate'
import { getPaths } from '@main/bootstrap/paths'
import { fsRetry } from '@main/fs/retry'
import { emitDataChanged } from '@main/ipc/events'
import { checkIntegrity, createBackup } from '@main/services/backup.service'
import { writeLog } from '@main/services/oplog.service'
import { getProjectRoot, getSettings, updateSettings } from '@main/services/settings.service'
import { SCHEMA_VERSION } from '@shared/constants'
import { AppError } from '@shared/types/result'
import type { ImportReport, MigrationExportResult, MigrationImportInput } from '@shared/types/settings'
import { nowIso } from '@shared/utils/date'

interface ManifestProject {
  id: number
  name: string
  relDir: string
  exists: boolean
  fileCount: number
}

interface MigrationManifest {
  appVersion: string
  schemaVersion: number
  exportedAt: string
  projectRoot: string
  projects: ManifestProject[]
}

export interface ExportMigrationOptions {
  targetPath: string
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function fileStamp(date = new Date()): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function readUserVersion(filePath: string): { version: number; hasProjects: boolean } {
  let db: Database.Database | null = null
  try {
    db = new Database(filePath, { readonly: true, fileMustExist: true })
    const raw = db.pragma('user_version', { simple: true })
    const version = Number(raw)
    const table = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'projects' LIMIT 1`)
      .get() as { name?: string } | undefined
    return { version: Number.isFinite(version) ? version : 0, hasProjects: Boolean(table?.name) }
  } finally {
    try {
      db?.close()
    } catch {
      /* 只读连接关闭失败可忽略 */
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function parseManifest(text: string): MigrationManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new AppError('E_ARCHIVE_INVALID', '迁移包清单不是合法的 JSON')
  }
  const record = asRecord(parsed)
  if (!record) throw new AppError('E_ARCHIVE_INVALID', '迁移包清单格式不正确')
  const schemaVersion = Number(record.schemaVersion)
  if (!Number.isFinite(schemaVersion)) throw new AppError('E_ARCHIVE_INVALID', '迁移包缺少数据版本号')
  const projectsRaw = Array.isArray(record.projects) ? record.projects : []
  const projects: ManifestProject[] = []
  for (const item of projectsRaw) {
    const row = asRecord(item)
    if (!row) continue
    projects.push({
      id: Number(row.id) || 0,
      name: typeof row.name === 'string' ? row.name : '',
      relDir: typeof row.relDir === 'string' ? row.relDir : '',
      exists: row.exists === true,
      fileCount: Number(row.fileCount) || 0
    })
  }
  return {
    appVersion: typeof record.appVersion === 'string' ? record.appVersion : '未知',
    schemaVersion,
    exportedAt: typeof record.exportedAt === 'string' ? record.exportedAt : nowIso(),
    projectRoot: typeof record.projectRoot === 'string' ? record.projectRoot : '',
    projects
  }
}

export async function exportMigrationPackage(targetPath: string): Promise<MigrationExportResult> {
  const paths = getPaths()
  mkdirSync(paths.tempDir, { recursive: true })
  const tempDb = join(paths.tempDir, `migration-${fileStamp()}.db`)
  const root = getProjectRoot()

  try {
    await getDb().backup(tempDb)
    const integrity = checkIntegrity(tempDb)
    if (!integrity.ok) {
      throw new AppError('E_BACKUP_FAILED', `导出前数据库快照校验失败：${integrity.detail}`)
    }

    const projectRows = all<{ id: number; name: string; relDir: string; fileCount: number }>(
      `SELECT p.id AS id,
              p.name AS name,
              p.rel_dir AS relDir,
              (SELECT COUNT(*) FROM files f WHERE f.project_id = p.id AND f.deleted_at IS NULL) AS fileCount
       FROM projects p
       WHERE p.deleted_at IS NULL
       ORDER BY p.id ASC`
    )
    const projects: ManifestProject[] = projectRows.map((row) => ({
      id: row.id,
      name: row.name,
      relDir: row.relDir,
      exists: root !== '' && existsSync(join(root, row.relDir)),
      fileCount: row.fileCount
    }))
    const manifest: MigrationManifest = {
      appVersion: app.getVersion(),
      schemaVersion: SCHEMA_VERSION,
      exportedAt: nowIso(),
      projectRoot: root,
      projects
    }

    const zip = new AdmZip()
    zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'))
    zip.addLocalFile(tempDb, '', 'ProjectM.db')
    zip.addFile('settings.json', Buffer.from(JSON.stringify(getSettings(), null, 2), 'utf8'))
    zip.writeZip(targetPath)

    const size = statSync(targetPath).size
    const files = projects.reduce((sum, item) => sum + item.fileCount, 0)

    writeLog({
      action: 'migration.export',
      entityType: 'system',
      summary: `导出迁移包（${projects.length} 个项目 / ${files} 个文件）`,
      detail: { path: targetPath, size, schemaVersion: SCHEMA_VERSION }
    })
    emitDataChanged('migration')

    return { path: targetPath, size, projects: projects.length, files }
  } finally {
    for (const file of [tempDb, `${tempDb}-wal`, `${tempDb}-shm`]) {
      try {
        if (existsSync(file)) unlinkSync(file)
      } catch {
        /* 临时文件清理失败不影响导出结果 */
      }
    }
  }
}

async function rollbackTo(backupPath: string, dbPath: string): Promise<void> {
  try {
    closeDatabase()
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${dbPath}${suffix}`
      if (existsSync(sidecar)) await unlink(sidecar)
    }
    if (existsSync(backupPath)) await copyFile(backupPath, dbPath)
    openDatabase(dbPath)
  } catch (e) {
    log.error('[migration] 导入失败后回滚失败，请重启程序并从备份还原', e)
  }
}

export async function importMigrationPackage(input: MigrationImportInput): Promise<ImportReport> {
  const zipPath = (input.zipPath ?? '').trim()
  if (!zipPath || !existsSync(zipPath)) {
    throw new AppError('E_PATH_MISSING', '迁移包不存在，请重新选择文件')
  }
  if (!zipPath.toLowerCase().endsWith('.zip')) {
    throw new AppError('E_ARCHIVE_INVALID', '迁移包必须是 .zip 文件')
  }

  let zip: AdmZip
  try {
    zip = new AdmZip(zipPath)
  } catch (e) {
    throw new AppError('E_ARCHIVE_INVALID', `无法读取迁移包：${e instanceof Error ? e.message : String(e)}`)
  }
  const entries = zip.getEntries()
  const findEntry = (name: string): AdmZip.IZipEntry | undefined =>
    entries.find((entry) => entry.entryName.replace(/\\/g, '/').toLowerCase() === name.toLowerCase())
  const manifestEntry = findEntry('manifest.json')
  if (!manifestEntry) throw new AppError('E_ARCHIVE_INVALID', '迁移包缺少 manifest.json')
  const dbEntry = findEntry('ProjectM.db')
  if (!dbEntry) throw new AppError('E_ARCHIVE_INVALID', '迁移包缺少数据库文件 ProjectM.db')

  const manifest = parseManifest(manifestEntry.getData().toString('utf8'))
  if (manifest.schemaVersion > SCHEMA_VERSION) {
    throw new AppError(
      'E_SCHEMA_TOO_NEW',
      `迁移包数据版本 v${manifest.schemaVersion} 高于当前程序支持的 v${SCHEMA_VERSION}，请先升级程序`
    )
  }

  const paths = getPaths()
  mkdirSync(paths.tempDir, { recursive: true })
  const tempDb = join(paths.tempDir, `import-${Date.now()}.db`)
  const warnings: string[] = []
  let sourceVersion = manifest.schemaVersion
  let preRestorePath = ''

  try {
    writeFileSync(tempDb, dbEntry.getData())
    const integrity = checkIntegrity(tempDb)
    if (!integrity.ok) {
      throw new AppError('E_ARCHIVE_INVALID', `迁移包内数据库已损坏：${integrity.detail}`)
    }
    const meta = readUserVersion(tempDb)
    if (!meta.hasProjects) throw new AppError('E_ARCHIVE_INVALID', '迁移包内数据库结构不完整（缺少 projects 表）')
    if (meta.version > SCHEMA_VERSION) {
      throw new AppError(
        'E_SCHEMA_TOO_NEW',
        `迁移包数据库版本 v${meta.version} 高于当前程序支持的 v${SCHEMA_VERSION}，请先升级程序`
      )
    }
    sourceVersion = meta.version

    // 导入前自动备份当前库
    const preRestore = await createBackup('preRestore')
    preRestorePath = preRestore.path

    const dbPath = paths.dbPath
    closeDatabase()
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${dbPath}${suffix}`
      try {
        if (existsSync(sidecar)) await unlink(sidecar)
      } catch (e) {
        log.warn(`[migration] 清理 ${sidecar} 失败`, e)
      }
    }
    try {
      await fsRetry(async () => {
        await copyFile(tempDb, dbPath)
      })
      const db = openDatabase(dbPath)
      runMigrations(db)
      if (!quickCheck(db)) throw new AppError('E_DB_CORRUPT', '导入后的数据库完整性校验未通过')
    } catch (e) {
      log.error('[migration] 导入替换失败，回滚到导入前备份', e)
      await rollbackTo(preRestorePath, dbPath)
      throw e instanceof AppError ? e : new AppError('E_DB_CORRUPT', `导入失败：${e instanceof Error ? e.message : String(e)}`)
    }

    // 选择项目根目录
    const currentRoot = getProjectRoot()
    const targetRoot = (input.newRoot && input.newRoot.trim()) || (input.mode === 'new' ? currentRoot : manifest.projectRoot) || currentRoot
    if (targetRoot && targetRoot !== currentRoot) {
      try {
        updateSettings({ projectRoot: targetRoot })
        warnings.push(`项目根目录已切换为 ${targetRoot}`)
      } catch (e) {
        warnings.push(`项目根目录未能自动切换：${e instanceof Error ? e.message : String(e)}`)
      }
    }

    const root = getProjectRoot() || targetRoot
    const projectRows = all<{ id: number; name: string; relDir: string }>(
      `SELECT id, name, rel_dir AS relDir FROM projects WHERE deleted_at IS NULL ORDER BY id`
    )
    let missing = 0
    for (const row of projectRows) {
      if (!root || !existsSync(join(root, row.relDir))) missing += 1
    }
    if (missing > 0) warnings.push(`有 ${missing} 个项目的文件夹在项目根目录下不存在，请重新定位`)
    if (sourceVersion > 0 && sourceVersion < SCHEMA_VERSION) {
      warnings.push(`数据库版本已从 v${sourceVersion} 升级到 v${SCHEMA_VERSION}`)
    }

    const report: ImportReport = {
      projects: projectRows.length,
      files: count(`SELECT COUNT(*) AS n FROM files WHERE deleted_at IS NULL`),
      missing,
      skipped: Math.max(0, manifest.projects.length - projectRows.length),
      warnings
    }

    writeLog({
      action: 'migration.import',
      entityType: 'system',
      summary: `导入迁移包：${report.projects} 个项目 / ${report.files} 个文件${missing > 0 ? `（${missing} 个项目目录缺失）` : ''}`,
      detail: { zipPath, mode: input.mode, root, report, preRestorePath }
    })
    emitDataChanged('project')
    emitDataChanged('file')
    emitDataChanged('settings')
    emitDataChanged('migration')
    return report
  } finally {
    for (const file of [tempDb, `${tempDb}-wal`, `${tempDb}-shm`]) {
      try {
        if (existsSync(file)) unlinkSync(file)
      } catch {
        /* 忽略 */
      }
    }
  }
}
