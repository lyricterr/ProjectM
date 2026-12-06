/**
 * 数据目录解析（04 §4.4 / T0-05）
 * 顺序：PROJECTM_DATA_DIR 环境变量 → 打包后 <exe 所在目录>/data（可写则绿色包） → 开发态项目根/.dev-data → userData
 */
import { app } from 'electron'
import { existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DATA_SUBDIR, DB_FILE_NAME } from '@shared/constants'

export interface AppPaths {
  /** 数据根目录（db、logs、backups、temp） */
  dataDir: string
  dbPath: string
  logDir: string
  backupDir: string
  tempDir: string
  migrationsDir: string
  /** 是否绿色包（数据在程序目录下） */
  isGreen: boolean
  /** 窗口状态文件 */
  windowStateFile: string
}

let cached: AppPaths | null = null

function canWrite(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
    const probe = join(dir, `.write-probe-${process.pid}`)
    writeFileSync(probe, 'ok')
    unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

function buildPaths(dataDir: string, isGreen: boolean): AppPaths {
  return {
    dataDir,
    dbPath: join(dataDir, DB_FILE_NAME),
    logDir: join(dataDir, DATA_SUBDIR.logs),
    backupDir: join(dataDir, DATA_SUBDIR.backups),
    tempDir: join(dataDir, DATA_SUBDIR.temp),
    migrationsDir: join(dataDir, DATA_SUBDIR.migrations),
    isGreen,
    windowStateFile: join(dataDir, 'window-state.json')
  }
}

export function resolvePaths(): AppPaths {
  if (cached) return cached

  const envDir = process.env.PROJECTM_DATA_DIR
  if (envDir && envDir.trim()) {
    const dir = resolve(envDir.trim())
    cached = buildPaths(dir, false)
    ensureDirs(cached)
    return cached
  }

  if (app.isPackaged) {
    const exeDir = dirname(app.getPath('exe'))
    const greenDir = join(exeDir, 'data')
    if (canWrite(greenDir)) {
      cached = buildPaths(greenDir, true)
      ensureDirs(cached)
      return cached
    }
    const userDir = join(app.getPath('userData'), 'data')
    cached = buildPaths(userDir, false)
    ensureDirs(cached)
    return cached
  }

  // 开发态：仓库根目录 .dev-data（与源码分离，便于清理）
  const devDir = resolve(process.cwd(), '.dev-data')
  if (canWrite(devDir)) {
    cached = buildPaths(devDir, false)
    ensureDirs(cached)
    return cached
  }

  const fallback = join(app.getPath('userData'), 'data')
  cached = buildPaths(fallback, false)
  ensureDirs(cached)
  return cached
}

export function ensureDirs(paths: AppPaths = resolvePaths()): void {
  for (const dir of [paths.dataDir, paths.logDir, paths.backupDir, paths.tempDir, paths.migrationsDir]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }
}

export function getPaths(): AppPaths {
  return resolvePaths()
}

export function isFirstRun(): boolean {
  return !existsSync(getPaths().dbPath)
}

/** 目录是否可写（供设置页校验） */
export function isDirWritable(dir: string): boolean {
  return canWrite(dir)
}

export function fileSizeOf(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}
