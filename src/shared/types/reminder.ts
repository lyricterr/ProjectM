import type { ReminderLevel, ReminderRefType, ReminderStatus } from '../enums'

export interface ReminderItem {
  id: number
  dedupeKey: string
  refType: ReminderRefType
  refId: number | null
  projectId: number | null
  projectName: string | null
  title: string
  body: string | null
  level: ReminderLevel
  status: ReminderStatus
  scheduledFor: string
  readAt: string | null
  toastShownAt: string | null
  createdAt: string
}

export interface ReminderInboxQuery {
  status?: ReminderStatus | 'all'
  refType?: ReminderRefType
  page?: number
  pageSize?: number
}

export interface ReminderInboxResult {
  rows: ReminderItem[]
  total: number
  unread: number
}

export interface ReminderTickResult {
  created: number
  toasted: number
  merged: boolean
}
