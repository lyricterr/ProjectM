/**
 * 主进程启动引导：路径 → 日志 → 数据库 → 迁移 → IPC → 调度器
 */
import { app } from 'electron'
import log from 'electron-log/main'
import { isFirstRun, resolvePaths, type AppPaths } from './paths'
import { setupLogging } from './log'
import { closeDatabase, openDatabase, quickCheck } from '../db/connection'
import { runMigrations } from '../db/migrate'
import { registerAllIpc } from '../ipc'
import { startScheduler } from '../scheduler'
import { APP_ID } from '@shared/constants'

export interface BootInfo {
  paths: AppPaths
  firstRun: boolean
  schemaVersion: number
}

let booted = false
let bootInfo: BootInfo | null = null

export function bootstrapApp(): BootInfo {
  if (booted && bootInfo) return bootInfo
  const paths = resolvePaths()
  setupLogging(paths.logDir)
  app.setAppUserModelId(APP_ID)
  app.setName('项目管家')

  const firstRun = isFirstRun()
  const db = openDatabase(paths.dbPath)
  if (!quickCheck(db)) {
    log.error('[boot] 数据库完整性检查未通过，建议从备份还原')
  }
  const migration = runMigrations(db)
  registerAllIpc()
  startScheduler()

  booted = true
  bootInfo = { paths, firstRun, schemaVersion: migration.to }
  log.info(
    `[boot] ready firstRun=${firstRun} schema=v${migration.to} green=${paths.isGreen} dataDir=${paths.dataDir}`
  )
  return bootInfo
}

export function getBootInfo(): BootInfo | null {
  return bootInfo
}

export function shutdown(): void {
  try {
    closeDatabase()
  } finally {
    booted = false
  }
}
