/**
 * 备份与还原服务（T6-03 / 02 §6.1）。
 *
 * - 在线备份：使用 better-sqlite3 的 backup()，不阻塞业务读写；
 * - 备份后执行 PRAGMA integrity_check，损坏则删除该文件并报错，保留上一份；
 * - 按 backupKeep 裁剪最旧的成功备份；
 * - 还原：先自动备份当前库 → 关闭连接 → 替换文件 → 重新打开并做迁移/完整性校验。
 */
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { copyFile, readdir, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import Database from 'better-sqlite3'
import { shell } from 'electron'
import log from 'electron-log/main'
import { all, get, insert, run } from '@main/db'
import { closeDatabase, getDb, openDatabase, quickCheck } from '@main/db/connection'
import { runMigrations } from '@main/db/migrate'
import { fsRetry } from '@main/fs/retry'
import { getPaths } from '@main/bootstrap/paths'
import { emitDataChanged } from '@main/ipc/events'
import { writeLog } from '@main/services/oplog.service'
import { getSettings } from '@main/services/settings.service'
import { AppError } from '@shared/types/result'
import type { BackupCreateInput, BackupEntry, BackupRestoreResult } from '@shared/types/settings'
import { today } from '@shared/utils/date'

const REASON_LABEL: Record<BackupCreateInput['reason'], string> = {
  manual: '手动备份',
  daily: '每日自动备份',
  preRestore: '还原/导入前自动备份'
}

interface BackupRow {
  id: number
  path: string
  size: number
  status: string
  note: string | null
  createdAt: string
}

function backupDir(): string {
  const settings = getSettings()
  const dir = settings.backupDir && settings.backupDir.trim() !== '' ? settings.backupDir : getPaths().backupDir
  mkdirSync(dir, { recursive: true })
  return dir
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function stamp(date = new Date()): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function toEntry(row: BackupRow): BackupEntry {
  return {
    id: row.id,
    path: row.path,
    fileName: basename(row.path),
    size: row.size,
    status: row.status === 'failed' ? 'failed' : 'success',
    note: row.note,
    createdAt: row.createdAt
  }
}

/**
 * 校验 SQLite 文件完整性；只读打开，不影响主库。
 * 返回 ok=false 时 detail 为 PRAGMA 输出，便于错误提示。
 */
export function checkIntegrity(filePath: string): { ok: boolean; detail: string } {
  if (!existsSync(filePath)) return { ok: false, detail: '文件不存在' }
  let db: Database.Database | null = null
  try {
    db = new Database(filePath, { readonly: true, fileMustExist: true })
    const rows = db.pragma('integrity_check') as Array<Record<string, unknown>>
    const values = rows.map((row) => String(Object.values(row)[0] ?? ''))
    const detail = values.join('；')
    return { ok: values.length === 1 && values[0] === 'ok', detail: detail || '无返回结果' }
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) }
  } finally {
    try {
      db?.close()
    } catch {
      /* 只读连接关闭失败可忽略 */
    }
  }
}

export function listBackups(): BackupEntry[] {
  const rows = all<BackupRow>(
    `SELECT id, path, size, status, note, created_at AS createdAt
     FROM backups ORDER BY created_at DESC, id DESC`
  )
  return rows.map(toEntry)
}

function pruneBackups(keep: number): number {
  if (!Number.isFinite(keep) || keep <= 0) return 0
  const rows = all<{ id: number; path: string }>(
    `SELECT id, path FROM backups WHERE status = 'success' ORDER BY created_at DESC, id DESC`
  )
  const stale = rows.slice(keep)
  let removed = 0
  for (const row of stale) {
    try {
      if (existsSync(row.path)) unlinkSync(row.path)
      run(`DELETE FROM backups WHERE id = @id`, { id: row.id })
      removed += 1
    } catch (e) {
      log.warn(`[backup] 清理旧备份失败：${row.path}`, e)
    }
  }
  return removed
}

function uniqueTarget(dir: string, fileName: string): string {
  let target = join(dir, fileName)
  let index = 2
  while (existsSync(target)) {
    target = join(dir, fileName.replace(/\.db$/i, `-${index}.db`))
    index += 1
  }
  return target
}

export async function createBackup(reason: BackupCreateInput['reason']): Promise<BackupEntry> {
  const dir = backupDir()
  const fileName = `projectm-${stamp()}-${reason}.db`
  const target = uniqueTarget(dir, fileName)
  const db = getDb()

  try {
    await db.backup(target)
  } catch (e) {
    log.error('[backup] SQLite 在线备份失败', e)
    throw new AppError('E_BACKUP_FAILED', `备份失败：${e instanceof Error ? e.message : String(e)}`)
  }

  const size = existsSync(target) ? statSync(target).size : 0
  const integrity = checkIntegrity(target)
  if (!integrity.ok) {
    try {
      if (existsSync(target)) unlinkSync(target)
    } catch {
      /* 删除损坏备份失败不掩盖原始错误 */
    }
    const detail = integrity.detail
    insert(
      `INSERT INTO backups (path, size, status, note, created_at, updated_at)
       VALUES (@path, @size, 'failed', @note, @ts, @ts)`,
      { path: target, size, note: `${REASON_LABEL[reason]}（完整性校验失败）`, ts: new Date().toISOString() }
    )
    throw new AppError('E_BACKUP_FAILED', `备份完整性校验失败：${detail}`)
  }

  const ts = new Date().toISOString()
  const id = insert(
    `INSERT INTO backups (path, size, status, note, created_at, updated_at)
     VALUES (@path, @size, 'success', @note, @ts, @ts)`,
    { path: target, size, note: REASON_LABEL[reason], ts }
  )
  const row = get<BackupRow>(
    `SELECT id, path, size, status, note, created_at AS createdAt FROM backups WHERE id = @id`,
    { id }
  )
  const entry: BackupEntry = row
    ? toEntry(row)
    : { id, path: target, fileName: basename(target), size, status: 'success', note: REASON_LABEL[reason], createdAt: ts }

  pruneBackups(getSettings().backupKeep)

  writeLog({
    action: 'backup.create',
    entityType: 'system',
    entityId: id,
    summary: `${REASON_LABEL[reason]}成功（${entry.fileName}，${(size / 1024 / 1024).toFixed(1)} MB）`,
    detail: { path: target, size, reason }
  })
  emitDataChanged('backup')
  return entry
}

/** 启动时检查今天是否已备份（T6-03：启动即生成一份，且同一天只有一份） */
export async function ensureDailyBackup(): Promise<BackupEntry | null> {
  const todayStamp = today().replace(/-/g, '')
  const existing = get<{ id: number }>(
    `SELECT id FROM backups WHERE status = 'success' AND path LIKE @pattern LIMIT 1`,
    { pattern: `%projectm-${todayStamp}-%` }
  )
  if (existing) return null
  try {
    const dir = backupDir()
    const names = readdirSync(dir)
    if (names.some((name) => name.startsWith(`projectm-${todayStamp}-`) && name.endsWith('.db'))) return null
  } catch {
    /* 目录读取失败时继续尝试备份 */
  }
  return createBackup('daily')
}

function resolveBackupPath(fileName: string): string {
  const safe = basename(fileName ?? '')
  if (!safe || safe !== fileName) throw new AppError('E_PATH_INVALID', '备份文件名非法')
  const target = join(backupDir(), safe)
  if (!existsSync(target)) throw new AppError('E_PATH_MISSING', `备份文件不存在：${safe}`)
  return target
}

export async function restoreBackup(fileName: string): Promise<BackupRestoreResult> {
  const source = resolveBackupPath(fileName)
  const integrity = checkIntegrity(source)
  if (!integrity.ok) {
    throw new AppError('E_BACKUP_FAILED', `备份文件已损坏，无法还原：${integrity.detail}`)
  }

  // 1) 还原前自动备份当前库；失败则中止还原，避免不可逆
  let preRestore: BackupEntry
  try {
    preRestore = await createBackup('preRestore')
  } catch (e) {
    throw new AppError(
      'E_BACKUP_FAILED',
      `还原前自动备份失败，已中止还原：${e instanceof Error ? e.message : String(e)}`
    )
  }

  const dbPath = getPaths().dbPath
  // 2) 关闭连接并清理 WAL/SHM，避免旧日志覆盖新库
  closeDatabase()
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${dbPath}${suffix}`
    try {
      if (existsSync(sidecar)) await unlink(sidecar)
    } catch (e) {
      log.warn(`[backup] 清理 ${sidecar} 失败`, e)
    }
  }

  // 3) 替换数据库文件
  try {
    await fsRetry(async () => {
      await copyFile(source, dbPath)
    })
    const restoredSize = statSync(dbPath).size
    if (restoredSize !== statSync(source).size) {
      throw new AppError('E_BACKUP_FAILED', '还原后数据库大小与备份文件不一致')
    }
  } catch (e) {
    log.error('[backup] 还原复制失败，尝试回滚到还原前备份', e)
    await rollback(preRestore.path, dbPath)
    throw e instanceof AppError ? e : new AppError('E_BACKUP_FAILED', `还原失败：${e instanceof Error ? e.message : String(e)}`)
  }

  // 4) 重新打开 + 迁移校验 + 完整性检查
  try {
    const db = openDatabase(dbPath)
    runMigrations(db)
    if (!quickCheck(db)) {
      throw new AppError('E_DB_CORRUPT', '还原后的数据库完整性校验未通过')
    }
  } catch (e) {
    log.error('[backup] 还原后校验失败，回滚到还原前备份', e)
    await rollback(preRestore.path, dbPath)
    throw e instanceof AppError ? e : new AppError('E_DB_CORRUPT', `还原后校验失败：${e instanceof Error ? e.message : String(e)}`)
  }

  writeLog({
    action: 'backup.restore',
    entityType: 'system',
    summary: `从备份还原数据库：${basename(source)}（还原前已备份 ${preRestore.fileName}）`,
    detail: { restoredFrom: source, preRestoreBackup: preRestore.path }
  })
  emitDataChanged('backup')
  emitDataChanged('settings')

  return { restartRequired: true, restoredFrom: source, preRestoreBackup: preRestore.path }
}

async function rollback(backupPath: string, dbPath: string): Promise<void> {
  try {
    closeDatabase()
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${dbPath}${suffix}`
      if (existsSync(sidecar)) await unlink(sidecar)
    }
    if (existsSync(backupPath)) await copyFile(backupPath, dbPath)
    openDatabase(dbPath)
  } catch (e) {
    log.error('[backup] 回滚失败，数据库可能不可用，请重启并从备份还原', e)
  }
}

export async function deleteBackup(fileName: string): Promise<void> {
  const safe = basename(fileName ?? '')
  if (!safe || safe !== fileName) throw new AppError('E_PATH_INVALID', '备份文件名非法')
  const target = join(backupDir(), safe)
  if (existsSync(target)) {
    try {
      await fsRetry(async () => {
        await unlink(target)
      })
    } catch (e) {
      throw new AppError('E_PERMISSION', `删除备份失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  run(`DELETE FROM backups WHERE path LIKE @pattern`, { pattern: `%${safe}` })
  writeLog({
    action: 'backup.delete',
    entityType: 'system',
    summary: `删除备份文件：${safe}`
  })
  emitDataChanged('backup')
}

export async function openBackupDir(): Promise<void> {
  const dir = backupDir()
  const error = await shell.openPath(dir)
  if (error) throw new AppError('E_PERMISSION', `无法打开备份目录：${error}`)
}

export interface BackupUsage {
  count: number
  size: number
  lastAt: string | null
  lastSize: number
}

export function getBackupUsage(): BackupUsage {
  const row = get<{ count: number; size: number; lastAt: string | null; lastSize: number }>(
    `SELECT COUNT(*) AS count,
            COALESCE(SUM(size), 0) AS size,
            MAX(created_at) AS lastAt,
            COALESCE((SELECT size FROM backups WHERE status = 'success' ORDER BY created_at DESC, id DESC LIMIT 1), 0) AS lastSize
     FROM backups WHERE status = 'success'`
  )
  return row ?? { count: 0, size: 0, lastAt: null, lastSize: 0 }
}

/** 供其它模块读取备份目录中的文件清单（迁移导出等） */
export async function listBackupFiles(): Promise<string[]> {
  try {
    const names = await readdir(backupDir())
    return names.filter((name) => name.toLowerCase().endsWith('.db')).sort()
  } catch {
    return []
  }
}

export { backupDir, stamp as backupStamp }
