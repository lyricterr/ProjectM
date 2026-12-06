import type { MaintenanceDerivedStatus, MaintenanceManualStatus } from '../enums'

export interface MaintenanceItem {
  id: number
  projectId: number
  projectName?: string
  startDate: string
  endDate: string
  scope: string | null
  autoRenew: boolean
  note: string | null
  manualStatus: MaintenanceManualStatus
  /** 派生状态（02 §2.4） */
  derivedStatus: MaintenanceDerivedStatus
  derivedStatusLabel: string
  remainDays: number
  ticketCount: number
  /** 是否为该项目当前周期（start_date 最大） */
  isCurrent: boolean
  deletedAt: string | null
}

export interface MaintenanceListQuery {
  projectId?: number
  dueWithin?: 30 | 60 | 90
  includeEnded?: boolean
}

export interface MaintenanceTicket {
  id: number
  maintenanceId: number
  projectId: number
  projectName?: string
  date: string
  summary: string
  handler: string | null
  hours: number | null
  note: string | null
  deletedAt: string | null
}

export interface CreateMaintenanceInput {
  projectId: number
  startDate: string
  endDate: string
  scope?: string | null
  autoRenew?: boolean
  note?: string | null
}

export interface UpdateMaintenanceInput {
  id: number
  patch: Partial<{
    startDate: string
    endDate: string
    scope: string | null
    autoRenew: boolean
    note: string | null
    manualStatus: MaintenanceManualStatus
  }>
}

export interface RenewMaintenanceInput {
  id: number
  startDate: string
  endDate: string
  scope?: string | null
}

export interface AddTicketInput {
  maintenanceId: number
  date: string
  summary: string
  handler?: string | null
  hours?: number | null
  note?: string | null
}

export interface UpdateTicketInput {
  id: number
  patch: Partial<{
    date: string
    summary: string
    handler: string | null
    hours: number | null
    note: string | null
  }>
}

/** 维保总览（U-08 顶部统计卡，按每个项目的当前周期统计） */
export interface MaintenanceOverview {
  total: number
  /** 派生状态「有效」 */
  validCount: number
  /** 派生状态「即将到期」（剩余 1–30 天） */
  expiringCount: number
  /** 派生状态「已到期」（剩余 ≤ 0 天） */
  expiredCount: number
  /** 已续保 / 手动结束 */
  endedCount: number
  /** 本月内到期（含本月已到期） */
  monthExpiringCount: number
  /** 剩余天数升序、未结束的前 5 条 */
  nearest: MaintenanceItem[]
}
