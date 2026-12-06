import type { SkeletonNode, StageInput } from './project'

export interface ProjectTypeItem {
  id: number
  code: string
  name: string
  seq: number
  description: string | null
  isBuiltin: boolean
  /** 以下统计字段由 template:listTypes 返回（可选，兼容旧调用方） */
  docNodeCount?: number
  stageCount?: number
  projectCount?: number
}

export type TemplateKind = 'dir' | 'stage'

export interface TemplateNode {
  id: number
  typeId: number
  typeCode: string
  kind: TemplateKind
  name: string
  /** 仅目录模板：物理目录名 */
  dirName: string | null
  required: boolean
  seq: number
  note: string | null
  isSystem: boolean
  /** 仅里程碑模板：相对项目开始日期的天数（可空 = 不排期） */
  plannedOffsetDays: number | null
}

export interface TemplateListQuery {
  kind: TemplateKind
  typeCode?: string
}

export interface TemplateSkeleton {
  dirs: SkeletonNode[]
  stages: StageInput[]
}

export interface CreateTypeInput {
  name: string
  description?: string | null
  /** 复制自内置类型（F1-05） */
  cloneFromCode?: string
}

export interface CreateTemplateNodeInput {
  typeCode: string
  kind: TemplateKind
  node: {
    name: string
    dirName?: string
    required?: boolean
    note?: string | null
    seq?: number
    /** 仅里程碑模板：计划偏移天数 */
    plannedOffsetDays?: number | null
  }
}

export interface UpdateTemplateNodeInput {
  id: number
  patch: Partial<{
    name: string
    dirName: string
    required: boolean
    note: string | null
    seq: number
    plannedOffsetDays: number | null
  }>
}

export interface ReorderInput {
  /** 'dir' | 'stage' */
  kind: TemplateKind
  orderedIds: number[]
}

export interface FillMissingResult {
  addedDirs: number
  addedStages: number
}
