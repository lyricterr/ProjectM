/**
 * 全局常量（主进程 / 渲染层共享）
 * 依据：04-技术方案 §4.4、03-数据模型 §1.3
 */

export const APP_NAME = '项目管家'
export const APP_ID = 'com.projectm.desktop'
export const DB_FILE_NAME = 'ProjectM.db'
export const SCHEMA_VERSION = 2

/** 数据目录内固定子目录 */
export const DATA_SUBDIR = {
  logs: 'logs',
  backups: 'backups',
  migrations: 'migrations',
  temp: 'temp'
} as const

/** 项目根目录内的回收站目录名（相对项目根目录） */
export const TRASH_DIR_NAME = '.projectm-trash'
/** 归档/移动时的临时后缀，避免覆盖与半写状态 */
export const TMP_SUFFIX = '.projectm-tmp'

/** 日期格式 */
export const DATE_FMT = 'YYYY-MM-DD'
export const DATETIME_FMT = 'YYYY-MM-DDTHH:mm:ssZ'

/** 提醒节奏（02 §4.1）：收款 30/7/1 天，维保 30/7/1 天，里程碑 7/1 天 */
export const PAYMENT_REMIND_OFFSETS = [30, 7, 1] as const
export const MAINTENANCE_REMIND_OFFSETS = [30, 7, 1] as const
export const STAGE_REMIND_OFFSETS = [7, 1] as const

/** 提醒调度 */
export const REMINDER_TICK_MS = 5 * 60 * 1000
export const REMINDER_DAILY_HOUR = 9
export const REMINDER_MAX_PER_TICK = 3

/** 收款全局视图窗口（天） */
export const PAYMENT_WINDOWS = [30, 60, 90] as const
export const MAINTENANCE_WINDOWS = [30, 60, 90] as const

/** 文件处理阈值 */
export const SHA1_MAX_BYTES = 200 * 1024 * 1024
export const BIG_FILE_WARN_BYTES = 500 * 1024 * 1024
export const LONG_PATH_THRESHOLD = 240
/** 外部文件令牌 TTL（毫秒） */
export const SOURCE_TOKEN_TTL_MS = 30 * 60 * 1000
/** 扫描分批大小 */
export const SCAN_BATCH_SIZE = 200
/** 搜索 */
export const SEARCH_MAX_KEYWORDS = 5
export const SEARCH_LIMIT_PER_GROUP = 5
export const SEARCH_TIMEOUT_MS = 250
export const SEARCH_CANDIDATE_LIMIT = 200
/** 列表分页 */
export const DEFAULT_PAGE_SIZE = 50
/** 备份保留默认值 */
export const DEFAULT_BACKUP_KEEP = 14
/** 操作日志保留天数 */
export const DEFAULT_LOG_KEEP_DAYS = 90
/** 回收站提示天数 */
export const TRASH_HINT_DAYS = 90
