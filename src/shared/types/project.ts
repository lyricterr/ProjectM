import type { ProjectStatus } from '../enums'
import type { PercentOrNull, ReadinessInfo, SortOrder } from './common'

/** 建项目时预览/勾选后的目录骨架 */
export interface SkeletonNode {
  name: string
  required: boolean
  isSystem?: boolean
  note?: string | null
  children?: SkeletonNode[]
}

/** 建项目时勾选的里程碑 */
export interface StageInput {
  name: string
  plannedDate?: string | null
  /** 来自里程碑模板的计划偏移天数（预览骨架时用于前端推算计划日期） */
  plannedOffsetDays?: number | null
}

export interface CreateProjectInput {
  name: string
  typeCode?: string
  code?: string | null
  clientName?: string | null
  clientContact?: string | null
  owner?: string | null
  contractAmount: number
  startDate?: string | null
  endDate?: string | null
  riskNote?: string | null
  skeleton: SkeletonNode[]
  stages: StageInput[]
  relDir?: string
}

export interface CreateProjectResult {
  id: number
  dirsCreated: number
  stagesCreated: number
}

export interface ProjectListQuery {
  typeCode?: string
  status?: ProjectStatus | 'all'
  keyword?: string
  sort?: 'updated' | 'created' | 'name' | 'progress' | 'amount' | 'lastOpened'
  order?: SortOrder
  includeArchived?: boolean
  page?: number
  pageSize?: number
}

export interface ProjectListItem {
  id: number
  code: string | null
  name: string
  relDir: string
  typeCode: string | null
  typeName: string | null
  clientName: string | null
  owner: string | null
  contractAmount: number
  status: ProjectStatus
  archived: boolean
  startDate: string | null
  endDate: string | null
  progressPct: PercentOrNull
  readyPct: PercentOrNull
  stageTotal: number
  stageDone: number
  currentStageName: string | null
  fileCount: number
  overduePaymentCount: number
  updatedAt: string
  lastOpenedAt: string | null
}

export interface ProjectDetail extends ProjectListItem {
  clientContact: string | null
  riskNote: string | null
  createdAt: string
  readiness: ReadinessInfo
  milestoneCount: number
  paymentReceivedAmount: number
  paymentOutstandingAmount: number
  todoOpenCount: number
  maintenanceStatusLabel: string | null
  maintenanceEndDate: string | null
  recentFiles: Array<{ id: number; name: string; relPath: string; mtime: string | null; size: number }>
}

export interface UpdateProjectInput {
  id: number
  patch: Partial<{
    name: string
    code: string | null
    typeCode: string | null
    clientName: string | null
    clientContact: string | null
    owner: string | null
    contractAmount: number
    startDate: string | null
    endDate: string | null
    riskNote: string | null
  }>
}

export interface SetProjectStatusInput {
  id: number
  status: ProjectStatus
  skipUnfinished?: boolean
}

export interface ProjectRelocateResult {
  remounted: number
  files: number
}
