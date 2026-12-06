/**
 * 枚举字典（code → 中文），与 03-数据模型 §5 逐条一致。
 * 用法：`ProjectStatus.in_progress` 得 code；`ProjectStatusLabel[code]` 得中文。
 */

export const ProjectStatus = {
  not_started: '未开始',
  in_progress: '进行中',
  paused: '暂停',
  completed: '已完成',
  terminated: '已终止'
} as const
export type ProjectStatus = keyof typeof ProjectStatus

export const ProjectTypeCode = {
  integration: '集成实施项目',
  development: '软件开发项目',
  maintenance: '维保服务项目',
  supply: '纯供货项目',
  generic: '通用项目'
} as const
export type ProjectTypeCode = keyof typeof ProjectTypeCode

export const StageStatus = {
  pending: '未开始',
  in_progress: '进行中',
  done: '已完成',
  skipped: '已跳过'
} as const
export type StageStatus = keyof typeof StageStatus

export const PaymentKind = {
  prepay: '预付款',
  progress: '进度款',
  online: '上线款',
  acceptance: '验收款',
  retention: '质保金',
  other: '其他'
} as const
export type PaymentKind = keyof typeof PaymentKind

export const PaymentStatus = {
  pending: '待回款',
  partial: '部分回款',
  received: '已回款',
  cancelled: '已取消'
} as const
export type PaymentStatus = keyof typeof PaymentStatus

export const InvoiceStatus = {
  none: '未开票',
  partial: '部分开票',
  invoiced: '已开票'
} as const
export type InvoiceStatus = keyof typeof InvoiceStatus

export const MaintenanceManualStatus = {
  active: '按日期派生',
  renewed: '已续保',
  ended: '手动结束'
} as const
export type MaintenanceManualStatus = keyof typeof MaintenanceManualStatus

/** 维保派生状态（不落库，02 §2.4） */
export const MaintenanceDerivedStatus = {
  valid: '有效',
  expiring: '即将到期',
  expired: '已到期',
  ended: '已结束'
} as const
export type MaintenanceDerivedStatus = keyof typeof MaintenanceDerivedStatus

export const TodoPriority = {
  P0: '紧急且重要',
  P1: '重要不紧急',
  P2: '紧急不重要',
  P3: '一般'
} as const
export type TodoPriority = keyof typeof TodoPriority

export const TodoStatus = {
  pending: '待办',
  in_progress: '进行中',
  done: '已完成',
  cancelled: '已取消'
} as const
export type TodoStatus = keyof typeof TodoStatus

export const RepeatRule = {
  none: '不重复',
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
  weekday: '每个工作日'
} as const
export type RepeatRule = keyof typeof RepeatRule

export const FileStatus = {
  ok: '正常',
  missing: '缺失',
  ignored: '已忽略'
} as const
export type FileStatus = keyof typeof FileStatus

export const ReminderRefType = {
  payment: '收款',
  maintenance: '维保',
  todo: '待办',
  stage: '里程碑',
  system: '系统汇总'
} as const
export type ReminderRefType = keyof typeof ReminderRefType

export const ReminderLevel = {
  info: '普通',
  warn: '重要',
  urgent: '紧急'
} as const
export type ReminderLevel = keyof typeof ReminderLevel

export const ReminderStatus = {
  unread: '未读',
  read: '已读',
  dismissed: '已忽略'
} as const
export type ReminderStatus = keyof typeof ReminderStatus

export const ArchiveMode = {
  move: '移动进项目目录',
  copy: '复制进项目目录'
} as const
export type ArchiveMode = keyof typeof ArchiveMode

export const ConflictPolicy = {
  overwrite: '覆盖同名',
  keep_both: '保留两者',
  skip: '跳过同名'
} as const
export type ConflictPolicy = keyof typeof ConflictPolicy

export const DeleteMode = {
  app_trash: '软件回收站（可还原）',
  win_recycle: 'Windows 回收站'
} as const
export type DeleteMode = keyof typeof DeleteMode

export const TrashKind = {
  file: '文件',
  record: '记录'
} as const
export type TrashKind = keyof typeof TrashKind

export const LogEntityType = {
  project: '项目',
  file: '文件',
  payment: '收款',
  todo: '待办',
  stage: '里程碑',
  maintenance: '维保',
  template: '模板',
  settings: '设置',
  system: '系统'
} as const
export type LogEntityType = keyof typeof LogEntityType

export const ThemeMode = {
  light: '浅色',
  dark: '深色',
  system: '跟随系统'
} as const
export type ThemeMode = keyof typeof ThemeMode

export const ListDensity = {
  default: '标准',
  middle: '紧凑',
  small: '更紧凑'
} as const
export type ListDensity = keyof typeof ListDensity

/** 把 code→中文 映射转成 AntD Select 的 options */
export function toOptions<T extends Record<string, string>>(map: T): Array<{ value: keyof T; label: string }> {
  return (Object.keys(map) as Array<keyof T>).map((value) => ({ value, label: map[value] }))
}
