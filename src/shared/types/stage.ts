import type { StageStatus } from '../enums'
import type { ProgressInfo } from './common'

export interface StageItem {
  id: number
  projectId: number
  templateId: number | null
  name: string
  seq: number
  plannedDate: string | null
  actualDate: string | null
  note: string | null
  status: StageStatus
  /** 当前里程碑：seq 最小的非 done/skipped */
  isCurrent: boolean
  /** 计划日期已过且未完成 */
  delayed: boolean
  delayDays: number
}

export interface StageListResult {
  stages: StageItem[]
  progress: ProgressInfo
}

export interface CreateStageInput {
  projectId: number
  name: string
  plannedDate?: string | null
  seq?: number
}

export interface UpdateStageInput {
  projectId: number
  stageId: number
  patch: Partial<{
    name: string
    plannedDate: string | null
    actualDate: string | null
    note: string | null
  }>
}

export interface SetStageStatusInput {
  projectId: number
  stageId: number
  status: StageStatus
  actualDate?: string | null
}

export interface SetStageStatusResult {
  stage: StageItem
  progress: ProgressInfo
}
