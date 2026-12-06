import type { PaymentKind } from '../enums'
import type { MaintenanceItem } from './maintenance'
import type { PaymentItem } from './payment'
import type { ProjectListItem } from './project'
import type { TodoItem } from './todo'

export type SearchGroupKey = 'projects' | 'files' | 'todos' | 'payments'

export interface SearchHit {
  id: number
  kind: SearchGroupKey
  title: string
  subtitle: string
  projectId: number
  projectName: string
  /** 附加信息：文件大小/日期等，用于右侧展示 */
  extra?: string | null
  priority?: string | null
  paymentKind?: PaymentKind | null
}

export interface SearchResultGroups {
  projects: SearchHit[]
  files: SearchHit[]
  todos: SearchHit[]
  payments: SearchHit[]
  keyword: string
  elapsedMs: number
}

export interface DashboardData {
  counts: {
    projectsActive: number
    projectsArchived: number
    filesTotal: number
    filesMissing: number
    todosOpen: number
    todosOverdue: number
    paymentsOutstandingAmount: number
    paymentsOverdueCount: number
    unreadReminders: number
  }
  /** 未归档项目总数（F 组 T6-01 追加） */
  projectsTotal?: number
  /** 今日待办集合条数（02 §3.4 四并集） */
  todoTodayCount?: number
  /** 近 30 天到期的未完成里程碑数 */
  stagesDueSoon?: number
  /** 30 天内到期（含已到期）的维保项目数 */
  maintenanceDueSoon?: number
  /** 项目根目录是否可用；false 时仪表盘顶部显示黄色提醒 */
  rootAvailable?: boolean
  /** 当前项目根目录（用于提醒文案） */
  projectRoot?: string
  /** 本月应收（分）：本月计划回款节点总额 */
  monthReceivableAmount?: number
  /** 项目进度卡：进行中的项目按进度排序 */
  projects: Array<Pick<ProjectListItem, 'id' | 'name' | 'status' | 'progressPct' | 'readyPct' | 'currentStageName'>>
  upcomingPayments: PaymentItem[]
  expiringMaintenances: MaintenanceItem[]
  todayTodos: TodoItem[]
  recentFiles: Array<{ id: number; projectId: number; projectName: string; name: string; relPath: string; mtime: string | null; size: number }>
  /** 本月已回款（分） */
  monthReceivedAmount: number
  /** 年度已回款（分） */
  yearReceivedAmount: number
}

export type ExportReportKind = 'projects' | 'payments' | 'todos' | 'maintenance' | 'documents' | 'readiness'

export interface ExportReportsInput {
  kind: ExportReportKind
  /** 一次导出多张表时使用（T6-02：5 张表合成一个工作簿的多个 Sheet），不传则只导出 kind */
  kinds?: ExportReportKind[]
  projectId?: number
  from?: string
  to?: string
  saveAs?: boolean
  /** 已确定的导出路径（自动化/自检用；传入则跳过保存对话框） */
  targetPath?: string
}

export interface ExportReportResult {
  path: string
  rows: number
  sheets: string[]
}
