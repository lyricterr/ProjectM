import type { RepeatRule, TodoPriority, TodoStatus } from '../enums'

export interface TodoItem {
  id: number
  projectId: number
  projectName?: string
  /** 所属项目是否已归档（UI 显示灰色「已归档」标记） */
  projectArchived?: boolean
  parentId: number | null
  title: string
  detail: string | null
  dueDate: string | null
  repeatRule: RepeatRule
  repeatUntil: string | null
  priority: TodoPriority
  remindEnabled: boolean
  pinned: boolean
  status: TodoStatus
  doneAt: string | null
  /** 手工拖拽排序序号（NULL = 未手工排序，按业务规则排序） */
  sortOrder: number | null
  overdue: boolean
  overdueDays: number
  createdAt: string
  updatedAt: string
}

export interface TodoListQuery {
  projectId?: number
  status?: TodoStatus | 'open' | 'all'
  priority?: TodoPriority
  overdueOnly?: boolean
  keyword?: string
  sort?: 'due' | 'priority' | 'created'
  order?: 'asc' | 'desc'
  /** 计划日期范围（含端点，YYYY-MM-DD） */
  dueFrom?: string
  dueTo?: string
  page?: number
  pageSize?: number
}

/** 今日待办四并集（02 §3.4） */
export interface TodoTodayGroups {
  overdue: TodoItem[]
  today: TodoItem[]
  upcoming: TodoItem[]
  pinned: TodoItem[]
  /** 四组合并去重后的条数 */
  total: number
}

export interface CreateTodoInput {
  projectId: number
  title: string
  detail?: string | null
  priority: TodoPriority
  dueDate?: string | null
  repeatRule?: RepeatRule
  repeatUntil?: string | null
  remindEnabled?: boolean
  pinned?: boolean
}

export interface UpdateTodoInput {
  id: number
  patch: Partial<{
    title: string
    detail: string | null
    priority: TodoPriority
    dueDate: string | null
    repeatRule: RepeatRule
    repeatUntil: string | null
    remindEnabled: boolean
    pinned: boolean
    status: TodoStatus
    projectId: number
  }>
}

export interface SetTodoStatusResult {
  todo: TodoItem
  /** 重复待办完成后生成的下一次实例 */
  nextTodo?: TodoItem | null
}
