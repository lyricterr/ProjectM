/**
 * 每周复盘（T5-07 / P1）。
 * 口径：以自然周（周一 ~ 周日）为单位，复盘「上周」。
 * 统计项见 docs/06 T5-07：上周完成 / 未完成 / 逾期；可导出 Excel。
 */
import type { TodoPriority, TodoStatus } from '../enums'

export interface WeeklyReviewStats {
  /** 上周新增待办数 */
  createdCount: number
  /** 上周完成数（done_at 落在区间内） */
  completedCount: number
  /** 上周内到期但未完成（截止到周末仍未完成） */
  overdueCount: number
  /** 截至今天仍逾期的数量 */
  stillOverdueCount: number
  /** 尚未完成的待办总数（全部项目） */
  openCount: number
  /** 上周完成的里程碑数 */
  doneStageCount: number
  /** 上周登记的回款金额（分） */
  receivedAmount: number
  /** 上周登记的回款笔数 */
  receivedPaymentCount: number
}

export interface WeeklyReviewTodo {
  id: number
  title: string
  projectId: number
  projectName: string | null
  priority: TodoPriority
  status: TodoStatus
  dueDate: string | null
  doneAt: string | null
  /** 相比周末的逾期天数（未完成时） */
  overdueDays: number
}

export interface WeeklyReviewProjectRow {
  projectId: number
  projectName: string
  completed: number
  open: number
}

export interface WeeklyReviewData {
  /** 周一（含），YYYY-MM-DD */
  weekStart: string
  /** 周日（含），YYYY-MM-DD */
  weekEnd: string
  /** 该周是否已生成过复盘提醒 */
  reminderGenerated: boolean
  stats: WeeklyReviewStats
  /** 上周完成的待办 */
  completed: WeeklyReviewTodo[]
  /** 上周内到期未完成（未完成清单） */
  unfinished: WeeklyReviewTodo[]
  /** 截至今天仍逾期 */
  overdue: WeeklyReviewTodo[]
  /** 按项目汇总 */
  byProject: WeeklyReviewProjectRow[]
}

export interface WeeklyReviewQuery {
  /** 目标周的任意一天（默认上周）；服务端会归一化到该周的周一 */
  weekStart?: string
}

export interface ExportWeeklyReviewInput {
  weekStart?: string
  /** 已确定的导出路径（自动化/自检用；传入则跳过保存对话框） */
  targetPath?: string
}
