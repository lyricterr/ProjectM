/**
 * 设置服务（T0-05 / T6-06）：settings 表按 key + value_json 存单值。
 * 所有读写都经过这里，保证默认值、类型与校验一致。
 */
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { isAbsolute, join, parse, resolve } from 'node:path'
import { all, run } from '@main/db'
import { getPaths, isDirWritable } from '@main/bootstrap/paths'
import { AppError } from '@shared/types/result'
import type { AppSettings, CheckRootResult, CompleteWizardInput, SettingsPatch } from '@shared/types/settings'
import type { ArchiveMode, ConflictPolicy, DeleteMode, ListDensity, ThemeMode } from '@shared/enums'
import { nowIso } from '@shared/utils/date'

const DEFAULT_BACKUP_KEEP = 14
const DEFAULT_LOG_KEEP_DAYS = 90

export function defaultSettings(): AppSettings {
  return {
    projectRoot: '',
    backupDir: '',
    backupKeep: DEFAULT_BACKUP_KEEP,
    remindEnabled: true,
    dndStart: '22:00',
    dndEnd: '08:00',
    toastEnabled: true,
    archiveMode: 'move',
    conflictPolicy: 'keep_both',
    deleteMode: 'app_trash',
    scanOnOpen: true,
    operationLogKeepDays: DEFAULT_LOG_KEEP_DAYS,
    theme: 'light',
    listDensity: 'default',
    wizardCompleted: false
  }
}

interface SettingsRow {
  key: string
  value_json: string
}

function readRaw(): Record<string, unknown> {
  const rows = all<SettingsRow>('SELECT key, value_json FROM settings')
  const out: Record<string, unknown> = {}
  for (const row of rows) {
    try {
      out[row.key] = JSON.parse(row.value_json) as unknown
    } catch {
      // 脏数据忽略，回落到默认值
    }
  }
  return out
}

function writeRaw(key: string, value: unknown): void {
  run(
    `INSERT INTO settings (key, value_json, created_at, updated_at)
     VALUES (@key, @json, @ts, @ts)
     ON CONFLICT(key) DO UPDATE SET value_json = @json, updated_at = @ts`,
    { key, json: JSON.stringify(value), ts: nowIso() }
  )
}

function pick<T>(raw: Record<string, unknown>, key: string, fallback: T): T {
  const value = raw[key]
  return value === undefined || value === null ? fallback : (value as T)
}

export function getSettings(): AppSettings {
  const raw = readRaw()
  const base = defaultSettings()
  const settings: AppSettings = {
    projectRoot: pick(raw, 'projectRoot', base.projectRoot),
    backupDir: pick(raw, 'backupDir', base.backupDir),
    backupKeep: Number(pick(raw, 'backupKeep', base.backupKeep)),
    remindEnabled: Boolean(pick(raw, 'remindEnabled', base.remindEnabled)),
    dndStart: pick(raw, 'dndStart', base.dndStart),
    dndEnd: pick(raw, 'dndEnd', base.dndEnd),
    toastEnabled: Boolean(pick(raw, 'toastEnabled', base.toastEnabled)),
    archiveMode: pick<ArchiveMode>(raw, 'archiveMode', base.archiveMode),
    conflictPolicy: pick<ConflictPolicy>(raw, 'conflictPolicy', base.conflictPolicy),
    deleteMode: pick<DeleteMode>(raw, 'deleteMode', base.deleteMode),
    scanOnOpen: Boolean(pick(raw, 'scanOnOpen', base.scanOnOpen)),
    operationLogKeepDays: Number(pick(raw, 'operationLogKeepDays', base.operationLogKeepDays)),
    theme: pick<ThemeMode>(raw, 'theme', base.theme),
    listDensity: pick<ListDensity>(raw, 'listDensity', base.listDensity),
    wizardCompleted: Boolean(pick(raw, 'wizardCompleted', base.wizardCompleted))
  }
  if (!settings.backupDir) settings.backupDir = getPaths().backupDir
  if (!Number.isFinite(settings.backupKeep) || settings.backupKeep < 1) settings.backupKeep = DEFAULT_BACKUP_KEEP
  if (!Number.isFinite(settings.operationLogKeepDays) || settings.operationLogKeepDays < 1) {
    settings.operationLogKeepDays = DEFAULT_LOG_KEEP_DAYS
  }
  return settings
}

/** 当前项目根目录（未设置返回空串，调用方自行判定） */
export function getProjectRoot(): string {
  return getSettings().projectRoot
}

/** 取根目录，未设置则抛业务错误（文件域直接用这个） */
export function requireProjectRoot(): string {
  const root = getProjectRoot()
  if (!root) throw new AppError('E_STATE_INVALID', '尚未设置项目根目录，请先在设置向导中完成初始化')
  if (!existsSync(root)) {
    throw new AppError('E_PATH_MISSING', `项目根目录不存在或已被移动：${root}`)
  }
  return root
}

/** 归档模式等热配置 */
export function getArchiveOptions(): { mode: ArchiveMode; conflictPolicy: ConflictPolicy; deleteMode: DeleteMode } {
  const s = getSettings()
  return { mode: s.archiveMode, conflictPolicy: s.conflictPolicy, deleteMode: s.deleteMode }
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/** 根目录体检（T0-05 向导 / 设置页） */
export function checkRoot(input: string): CheckRootResult {
  const warnings: string[] = []
  if (!input || input.trim() === '') {
    return { ok: false, warnings: ['请选择一个目录作为项目根目录'] }
  }
  const target = resolve(input.trim())
  if (!isAbsolute(target)) {
    return { ok: false, warnings: ['必须是绝对路径，例如 D:\\项目资料'] }
  }
  const parsed = parse(target)
  if (parsed.root === target) {
    return { ok: false, warnings: ['不能直接使用盘符根目录，请在其下新建专用文件夹'] }
  }
  if (!existsSync(target)) {
    warnings.push('目录不存在，完成向导时将自动创建')
  } else {
    try {
      if (!statSync(target).isDirectory()) {
        return { ok: false, warnings: ['所选路径不是文件夹'] }
      }
    } catch {
      return { ok: false, warnings: ['无法访问所选目录，请检查权限'] }
    }
    if (!isDirWritable(target)) {
      return { ok: false, warnings: ['该目录不可写，请换一个目录（避免使用系统目录或只读盘）'] }
    }
  }

  const lower = target.toLowerCase()
  const risky = ['c:\\windows', 'c:\\program files', 'c:\\program files (x86)', 'c:\\programdata']
  if (risky.some((r) => lower === r || lower.startsWith(`${r}\\`))) {
    warnings.push('不建议使用系统目录，备份与迁移时容易被权限拦截')
  }
  if (lower.includes('onedrive')) {
    warnings.push('该目录在 OneDrive 同步盘中，大量文件同步可能拖慢归档速度')
  }
  if (target.length > 120) {
    warnings.push('路径较长，深层目录可能触发 Windows 路径长度限制（已自动启用长路径支持）')
  }
  const settings = getSettings()
  if (settings.projectRoot && resolve(settings.projectRoot).toLowerCase() !== lower) {
    warnings.push('更改根目录后，已有项目需要手动迁移文件，软件不会自动搬移')
  }
  return { ok: true, warnings }
}

function assertValidPatch(patch: SettingsPatch): void {
  if (patch.backupKeep !== undefined && (!Number.isInteger(patch.backupKeep) || patch.backupKeep < 1 || patch.backupKeep > 365)) {
    throw new AppError('E_VALIDATION', '备份保留份数需为 1–365 的整数')
  }
  if (patch.operationLogKeepDays !== undefined) {
    const days = patch.operationLogKeepDays
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      throw new AppError('E_VALIDATION', '日志保留天数需为 1–3650 的整数')
    }
  }
  if (patch.dndStart !== undefined && !HHMM_RE.test(patch.dndStart)) {
    throw new AppError('E_VALIDATION', '免打扰开始时间格式应为 HH:mm')
  }
  if (patch.dndEnd !== undefined && !HHMM_RE.test(patch.dndEnd)) {
    throw new AppError('E_VALIDATION', '免打扰结束时间格式应为 HH:mm')
  }
  if (patch.projectRoot !== undefined) {
    const checked = checkRoot(patch.projectRoot)
    if (!checked.ok) throw new AppError('E_VALIDATION', checked.warnings[0] ?? '项目根目录不可用')
  }
  if (patch.backupDir !== undefined && patch.backupDir !== '') {
    if (!isAbsolute(patch.backupDir)) throw new AppError('E_VALIDATION', '备份目录必须是绝对路径')
  }
}

export function updateSettings(patch: SettingsPatch): AppSettings {
  assertValidPatch(patch)
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined)
  for (const [key, value] of entries) {
    writeRaw(key, value)
  }
  return getSettings()
}

export function setProjectRoot(path: string): AppSettings {
  const checked = checkRoot(path)
  if (!checked.ok) throw new AppError('E_VALIDATION', checked.warnings[0] ?? '项目根目录不可用')
  const target = resolve(path)
  if (!existsSync(target)) mkdirSync(target, { recursive: true })
  writeRaw('projectRoot', target)
  return getSettings()
}

export function setBackupDir(path: string): AppSettings {
  const target = resolve(path)
  if (!existsSync(target)) mkdirSync(target, { recursive: true })
  writeRaw('backupDir', target)
  return getSettings()
}

/** 首次向导完成（T0-05）：落根目录 + 备份目录 + 标记完成 */
export function completeWizard(input: CompleteWizardInput): AppSettings {
  const rootCheck = checkRoot(input.projectRoot)
  if (!rootCheck.ok) throw new AppError('E_VALIDATION', rootCheck.warnings[0] ?? '项目根目录不可用')
  const root = resolve(input.projectRoot)
  mkdirSync(root, { recursive: true })
  const backupDir = input.backupDir && input.backupDir.trim() !== '' ? resolve(input.backupDir) : join(getPaths().dataDir, 'backups')
  mkdirSync(backupDir, { recursive: true })
  writeRaw('projectRoot', root)
  writeRaw('backupDir', backupDir)
  writeRaw('wizardCompleted', true)
  return getSettings()
}

export function isWizardCompleted(): boolean {
  const s = getSettings()
  return s.wizardCompleted && s.projectRoot !== ''
}

/** 免打扰时段判断（跨零点也成立） */
export function isInDnd(now = new Date()): boolean {
  const s = getSettings()
  if (!s.remindEnabled) return true
  const minutes = now.getHours() * 60 + now.getMinutes()
  const [sh, sm] = s.dndStart.split(':').map(Number)
  const [eh, em] = s.dndEnd.split(':').map(Number)
  const start = sh * 60 + sm
  const end = eh * 60 + em
  if (start === end) return false
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end
}
