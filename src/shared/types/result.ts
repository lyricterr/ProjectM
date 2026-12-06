/**
 * 统一 IPC 返回契约与错误码（04-技术方案 §4.3）
 * 主进程 handler 永不 reject，永远 resolve 一个 Result。
 */

export type ResultCode =
  | 'E_UNKNOWN'
  | 'E_VALIDATION'
  | 'E_NOT_FOUND'
  | 'E_DUPLICATE'
  | 'E_STATE_INVALID'
  | 'E_PATH_OUTSIDE_ROOT'
  | 'E_PATH_INVALID'
  | 'E_PATH_MISSING'
  | 'E_CONFLICT'
  | 'E_PERMISSION'
  | 'E_FILE_LOCKED'
  | 'E_DISK_FULL'
  | 'E_LONG_PATH'
  | 'E_DB'
  | 'E_DB_CORRUPT'
  | 'E_SCHEMA_TOO_NEW'
  | 'E_ARCHIVE_INVALID'
  | 'E_BACKUP_FAILED'
  | 'E_BUSY'
  | 'E_UNSUPPORTED'
  | 'E_CANCELLED'

export const ERROR_MESSAGES: Record<ResultCode, string> = {
  E_UNKNOWN: '发生未知错误，请查看日志',
  E_VALIDATION: '输入不合法，请检查后重试',
  E_NOT_FOUND: '记录不存在或已被删除',
  E_DUPLICATE: '名称或路径重复',
  E_STATE_INVALID: '当前状态不允许该操作',
  E_PATH_OUTSIDE_ROOT: '路径超出项目根目录范围',
  E_PATH_INVALID: '路径不合法',
  E_PATH_MISSING: '文件或目录不存在',
  E_CONFLICT: '存在冲突，需选择处理方式',
  E_PERMISSION: '没有权限访问该文件或目录',
  E_FILE_LOCKED: '文件被其他程序占用，请关闭后重试',
  E_DISK_FULL: '磁盘空间不足',
  E_LONG_PATH: '路径过长，无法处理',
  E_DB: '数据库操作失败',
  E_DB_CORRUPT: '数据库文件已损坏，请用备份还原',
  E_SCHEMA_TOO_NEW: '数据版本高于当前程序，请升级软件',
  E_ARCHIVE_INVALID: '迁移包格式不正确',
  E_BACKUP_FAILED: '备份失败',
  E_BUSY: '后台任务进行中，请稍候',
  E_UNSUPPORTED: '暂不支持该操作',
  E_CANCELLED: '操作已取消'
}

export interface Ok<T> {
  ok: true
  data: T
}
export interface Err {
  ok: false
  code: ResultCode
  message: string
  detail?: string
}
export type Result<T> = Ok<T> | Err

export function ok<T>(data: T): Ok<T> {
  return { ok: true, data }
}

export function fail(code: ResultCode, message?: string, detail?: string): Err {
  return { ok: false, code, message: message ?? ERROR_MESSAGES[code], detail }
}

/** 业务异常：service 内部抛出，由 registerHandler 统一转成 Err */
export class AppError extends Error {
  code: ResultCode
  detail?: string
  constructor(code: ResultCode, message?: string, detail?: string) {
    super(message ?? ERROR_MESSAGES[code])
    this.name = 'AppError'
    this.code = code
    this.detail = detail
  }
}

export function isResult(v: unknown): v is Result<unknown> {
  return typeof v === 'object' && v !== null && typeof (v as { ok?: unknown }).ok === 'boolean'
}
