/**
 * 待办服务（T5-01 / T5-02）：CRUD、四象限、今日集合四并集（02 §3.4）、重复待办。
 *
 * 约定：
 * - 查询一律带 `t.deleted_at IS NULL`；
 * - 完成待办必须同时写 done_at（001_init.sql 的 CHECK）；
 * - 重复待办完成时在同一事务内生成下一次，parent_id 始终指向根任务；
 * - 删除走软删 + 回收站登记，不物理删除。
 */
import { all, count, get, insert, run, tx } from '@main/db'
import { AppError } from '@shared/types/result'
import type { RepeatRule, TodoPriority, TodoStatus } from '@shared/enums'
import {
  addDays,
  addMonths,
  isValidDateStr,
  nowIso,
  overdueDays,
  today
} from '@shared/utils/date'
import type {
  CreateTodoInput,
  SetTodoStatusResult,
  TodoItem,
  TodoListQuery,
  TodoTodayGroups,
  UpdateTodoInput
} from '@shared/types/todo'
import type { PageResult } from '@shared/types/common'
import { writeLog } from './oplog.service'
import { trashRecord } from './trash.service'

interface TodoRow {
  id: number
  project_id: number
  project_name: string | null
  project_archived: number | null
  parent_id: number | null
  title: string
  detail: string | null
  due_date: string | null
  repeat_rule: RepeatRule
  repeat_until: string | null
  priority: TodoPriority
  remind_enabled: number
  pinned: number
  status: TodoStatus
  done_at: string | null
  sort_order: number | null
  created_at: string
  updated_at: string
}

const TODO_SELECT = `
SELECT t.id, t.project_id, p.name AS project_name, p.archived AS project_archived,
       t.parent_id, t.title, t.detail, t.due_date, t.repeat_rule, t.repeat_until,
       t.priority, t.remind_enabled, t.pinned, t.status, t.done_at, t.sort_order, t.created_at, t.updated_at
FROM todos t
LEFT JOIN projects p ON p.id = t.project_id`

/** 02 §3.4 五级排序：逾期 → 逾期天数倒序 → 优先级 → 计划日期 → 创建时间；手工拖拽的项优先 */
const FIVE_LEVEL_ORDER = `
ORDER BY
  CASE WHEN t.sort_order IS NULL THEN 1 ELSE 0 END ASC,
  t.sort_order ASC,
  CASE WHEN t.status IN ('pending','in_progress') AND t.due_date IS NOT NULL AND t.due_date < @today
       THEN 0 ELSE 1 END ASC,
  CASE WHEN t.due_date IS NOT NULL AND t.due_date < @today
       THEN julianday(@today) - julianday(t.due_date) ELSE 0 END DESC,
  CASE t.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END ASC,
  CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END ASC,
  t.due_date ASC,
  t.created_at ASC,
  t.id ASC`

const OPEN_STATUS_SQL = "t.status IN ('pending','in_progress')"

const PRIORITY_ORDER_SQL = `CASE t.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END`

function mapTodo(row: TodoRow, base: string): TodoItem {
  const open = row.status === 'pending' || row.status === 'in_progress'
  const od = open && row.due_date ? overdueDays(row.due_date, base) : 0
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name ?? undefined,
    projectArchived: row.project_archived === 1,
    parentId: row.parent_id,
    title: row.title,
    detail: row.detail,
    dueDate: row.due_date,
    repeatRule: row.repeat_rule,
    repeatUntil: row.repeat_until,
    priority: row.priority,
    remindEnabled: row.remind_enabled === 1,
    pinned: row.pinned === 1,
    status: row.status,
    doneAt: row.done_at,
    sortOrder: row.sort_order,
    overdue: od > 0,
    overdueDays: od,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function findRow(id: number): TodoRow {
  const row = get<TodoRow>(`${TODO_SELECT} WHERE t.id = @id AND t.deleted_at IS NULL`, { id })
  if (!row) throw new AppError('E_NOT_FOUND', '待办不存在或已删除')
  return row
}

function getById(id: number): TodoItem {
  return mapTodo(findRow(id), today())
}

function normalizeTitle(raw: string): string {
  const title = String(raw ?? '').trim()
  if (!title) throw new AppError('E_VALIDATION', '待办标题不能为空')
  if (title.length > 200) throw new AppError('E_VALIDATION', '待办标题不能超过 200 个字符')
  return title
}

function normalizeDate(value: string | null | undefined, label: string): string | null {
  if (value === null || value === undefined || value === '') return null
  const text = String(value).slice(0, 10)
  if (!isValidDateStr(text)) throw new AppError('E_VALIDATION', `${label}格式应为 YYYY-MM-DD`)
  return text
}

function assertProject(projectId: number): void {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new AppError('E_VALIDATION', '请选择所属项目')
  }
  const row = get<{ id: number }>('SELECT id FROM projects WHERE id = @id AND deleted_at IS NULL', { id: projectId })
  if (!row) throw new AppError('E_NOT_FOUND', '所选项目不存在或已删除')
}

function assertRepeat(repeatRule: RepeatRule, dueDate: string | null, repeatUntil: string | null): void {
  if (repeatRule === 'none') return
  if (!dueDate) throw new AppError('E_VALIDATION', '重复待办需要设置计划日期')
  if (repeatUntil && repeatUntil < dueDate) {
    throw new AppError('E_VALIDATION', '重复截止日期不能早于计划日期')
  }
}

function nextWeekday(date: string): string {
  let next = addDays(date, 1)
  for (let i = 0; i < 7; i += 1) {
    const dow = new Date(`${next}T00:00:00`).getDay()
    if (dow !== 0 && dow !== 6) break
    next = addDays(next, 1)
  }
  return next
}

function nextDueDate(rule: RepeatRule, baseDate: string): string | null {
  switch (rule) {
    case 'daily':
      return addDays(baseDate, 1)
    case 'weekly':
      return addDays(baseDate, 7)
    case 'monthly':
      return addMonths(baseDate, 1)
    case 'weekday':
      return nextWeekday(baseDate)
    default:
      return null
  }
}

/** 在事务内生成下一次重复实例；不满足条件返回 null */
function insertNextInstance(src: TodoRow): number | null {
  if (src.repeat_rule === 'none') return null
  const baseDate = src.due_date ?? today()
  const nextDate = nextDueDate(src.repeat_rule, baseDate)
  if (!nextDate) return null
  if (src.repeat_until && nextDate > src.repeat_until) return null

  const ts = nowIso()
  return insert(
    `INSERT INTO todos
       (project_id, parent_id, title, detail, due_date, repeat_rule, repeat_until,
        priority, remind_enabled, pinned, status, done_at, created_at, updated_at)
     VALUES
       (@projectId, @parentId, @title, @detail, @dueDate, @repeatRule, @repeatUntil,
        @priority, @remindEnabled, 0, 'pending', NULL, @ts, @ts)`,
    {
      projectId: src.project_id,
      parentId: src.parent_id ?? src.id,
      title: src.title,
      detail: src.detail,
      dueDate: nextDate,
      repeatRule: src.repeat_rule,
      repeatUntil: src.repeat_until,
      priority: src.priority,
      remindEnabled: src.remind_enabled,
      ts
    }
  )
}

function orderClause(query: TodoListQuery): string {
  const dir = query.order === 'desc' ? 'DESC' : 'ASC'
  if (query.sort === 'priority') {
    return `ORDER BY ${PRIORITY_ORDER_SQL} ${dir}, CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END ASC, t.due_date ASC, t.id ASC`
  }
  if (query.sort === 'created') {
    return `ORDER BY t.created_at ${dir}, t.id ${dir}`
  }
  if (query.sort === 'due') {
    return `ORDER BY CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END ASC, t.due_date ${dir}, ${PRIORITY_ORDER_SQL} ASC, t.id ASC`
  }
  return FIVE_LEVEL_ORDER
}

export function list(query: TodoListQuery = {}): PageResult<TodoItem> {
  const base = today()
  const page = Math.max(1, query.page ?? 1)
  const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 100))
  const where: string[] = ['t.deleted_at IS NULL']
  const params: Record<string, unknown> = { today: base }

  if (query.projectId !== undefined) {
    where.push('t.project_id = @projectId')
    params.projectId = query.projectId
  }
  if (query.status === 'open') {
    where.push(OPEN_STATUS_SQL)
  } else if (query.status && query.status !== 'all') {
    where.push('t.status = @status')
    params.status = query.status
  }
  if (query.priority) {
    where.push('t.priority = @priority')
    params.priority = query.priority
  }
  if (query.overdueOnly) {
    where.push(`${OPEN_STATUS_SQL} AND t.due_date IS NOT NULL AND t.due_date < @today`)
  }
  const keyword = query.keyword?.trim()
  if (keyword) {
    where.push("(t.title LIKE @keyword OR IFNULL(t.detail, '') LIKE @keyword)")
    params.keyword = `%${keyword}%`
  }
  if (query.dueFrom) {
    where.push('t.due_date IS NOT NULL AND t.due_date >= @dueFrom')
    params.dueFrom = query.dueFrom
  }
  if (query.dueTo) {
    where.push('t.due_date IS NOT NULL AND t.due_date <= @dueTo')
    params.dueTo = query.dueTo
  }

  const whereSql = `WHERE ${where.join(' AND ')}`
  const total = count(`SELECT COUNT(*) AS c FROM todos t ${whereSql}`, params)
  const rows = all<TodoRow>(
    `${TODO_SELECT} ${whereSql} ${orderClause(query)} LIMIT @limit OFFSET @offset`,
    { ...params, limit: pageSize, offset: (page - 1) * pageSize }
  )
  return { rows: rows.map((row) => mapTodo(row, base)), total, page, pageSize }
}

/** 今日待办四并集（02 §3.4）：逾期、今天、即将（3 天内且 P0/P1）、置顶 */
export function todayGroups(): TodoTodayGroups {
  const base = today()
  const upcomingEnd = addDays(base, 3)
  const params = { today: base, upcomingEnd }

  const overdueRows = all<TodoRow>(
    `${TODO_SELECT} WHERE t.deleted_at IS NULL AND ${OPEN_STATUS_SQL}
       AND t.due_date IS NOT NULL AND t.due_date < @today ${FIVE_LEVEL_ORDER}`,
    params
  )
  const todayRows = all<TodoRow>(
    `${TODO_SELECT} WHERE t.deleted_at IS NULL AND ${OPEN_STATUS_SQL}
       AND t.due_date = @today ${FIVE_LEVEL_ORDER}`,
    params
  )
  const upcomingRows = all<TodoRow>(
    `${TODO_SELECT} WHERE t.deleted_at IS NULL AND ${OPEN_STATUS_SQL}
       AND t.due_date IS NOT NULL AND t.due_date > @today AND t.due_date <= @upcomingEnd
       AND t.priority IN ('P0','P1') ${FIVE_LEVEL_ORDER}`,
    params
  )
  const pinnedRows = all<TodoRow>(
    `${TODO_SELECT} WHERE t.deleted_at IS NULL AND ${OPEN_STATUS_SQL}
       AND t.pinned = 1 ${FIVE_LEVEL_ORDER}`,
    { today: base }
  )

  const groups: TodoTodayGroups = {
    overdue: overdueRows.map((row) => mapTodo(row, base)),
    today: todayRows.map((row) => mapTodo(row, base)),
    upcoming: upcomingRows.map((row) => mapTodo(row, base)),
    pinned: pinnedRows.map((row) => mapTodo(row, base)),
    total: 0
  }
  const seen = new Set<number>()
  for (const item of [...groups.overdue, ...groups.today, ...groups.upcoming, ...groups.pinned]) {
    seen.add(item.id)
  }
  groups.total = seen.size
  return groups
}

export function create(input: CreateTodoInput): TodoItem {
  const title = normalizeTitle(input.title)
  assertProject(input.projectId)
  const dueDate = normalizeDate(input.dueDate, '计划日期')
  const repeatRule = input.repeatRule ?? 'none'
  const repeatUntil = normalizeDate(input.repeatUntil, '重复截止日期')
  assertRepeat(repeatRule, dueDate, repeatUntil)

  const ts = nowIso()
  const id = insert(
    `INSERT INTO todos
       (project_id, parent_id, title, detail, due_date, repeat_rule, repeat_until,
        priority, remind_enabled, pinned, status, done_at, created_at, updated_at)
     VALUES
       (@projectId, NULL, @title, @detail, @dueDate, @repeatRule, @repeatUntil,
        @priority, @remindEnabled, @pinned, 'pending', NULL, @ts, @ts)`,
    {
      projectId: input.projectId,
      title,
      detail: input.detail?.trim() ? input.detail.trim() : null,
      dueDate,
      repeatRule,
      repeatUntil,
      priority: input.priority ?? 'P3',
      remindEnabled: input.remindEnabled === false ? 0 : 1,
      pinned: input.pinned ? 1 : 0,
      ts
    }
  )
  writeLog({
    action: 'todo.create',
    entityType: 'todo',
    entityId: id,
    projectId: input.projectId,
    summary: `新建待办：${title}`
  })
  return getById(id)
}

export function update(input: UpdateTodoInput): TodoItem {
  const row = findRow(input.id)
  const patch = input.patch ?? {}
  const sets: string[] = []
  const params: Record<string, unknown> = { id: input.id, ts: nowIso() }

  if (patch.title !== undefined) {
    sets.push('title = @title')
    params.title = normalizeTitle(patch.title)
  }
  if (patch.detail !== undefined) {
    sets.push('detail = @detail')
    params.detail = patch.detail === null || patch.detail.trim() === '' ? null : patch.detail
  }
  if (patch.priority !== undefined) {
    sets.push('priority = @priority')
    params.priority = patch.priority
  }
  if (patch.dueDate !== undefined) {
    sets.push('due_date = @dueDate')
    params.dueDate = normalizeDate(patch.dueDate, '计划日期')
  }
  if (patch.repeatRule !== undefined) {
    sets.push('repeat_rule = @repeatRule')
    params.repeatRule = patch.repeatRule
  }
  if (patch.repeatUntil !== undefined) {
    sets.push('repeat_until = @repeatUntil')
    params.repeatUntil = normalizeDate(patch.repeatUntil, '重复截止日期')
  }
  if (patch.remindEnabled !== undefined) {
    sets.push('remind_enabled = @remindEnabled')
    params.remindEnabled = patch.remindEnabled ? 1 : 0
  }
  if (patch.pinned !== undefined) {
    sets.push('pinned = @pinned')
    params.pinned = patch.pinned ? 1 : 0
  }
  if (patch.projectId !== undefined) {
    assertProject(patch.projectId)
    sets.push('project_id = @projectId')
    params.projectId = patch.projectId
  }
  if (patch.status !== undefined) {
    sets.push('status = @status')
    params.status = patch.status
    if (patch.status === 'done') {
      sets.push('done_at = @ts')
    } else {
      sets.push('done_at = NULL')
    }
  }

  const repeatRule = patch.repeatRule ?? row.repeat_rule
  const dueDate = patch.dueDate !== undefined ? normalizeDate(patch.dueDate, '计划日期') : row.due_date
  const repeatUntil =
    patch.repeatUntil !== undefined ? normalizeDate(patch.repeatUntil, '重复截止日期') : row.repeat_until
  if (patch.repeatRule !== undefined || patch.dueDate !== undefined || patch.repeatUntil !== undefined) {
    assertRepeat(repeatRule, dueDate, repeatUntil)
  }

  if (sets.length === 0) return mapTodo(row, today())

  let nextId: number | null = null
  tx(() => {
    run(`UPDATE todos SET ${sets.join(', ')}, updated_at = @ts WHERE id = @id`, params)
    const updated = get<TodoRow>(`${TODO_SELECT} WHERE t.id = @id AND t.deleted_at IS NULL`, { id: input.id })
    if (
      updated &&
      updated.status === 'done' &&
      row.status !== 'done' &&
      updated.repeat_rule !== 'none'
    ) {
      nextId = insertNextInstance(updated)
    }
  })

  writeLog({
    action: 'todo.update',
    entityType: 'todo',
    entityId: input.id,
    projectId: row.project_id,
    summary: `修改待办：${params.title !== undefined ? String(params.title) : row.title}`
  })
  return getById(input.id)
}

export function setStatus(id: number, status: TodoStatus): SetTodoStatusResult {
  const row = findRow(id)
  if (row.status === status) return { todo: mapTodo(row, today()), nextTodo: null }

  let nextId: number | null = null
  tx(() => {
    const ts = nowIso()
    if (status === 'done') {
      run("UPDATE todos SET status = 'done', done_at = @ts, updated_at = @ts WHERE id = @id", { ts, id })
      if (row.repeat_rule !== 'none') {
        const updated = get<TodoRow>(`${TODO_SELECT} WHERE t.id = @id AND t.deleted_at IS NULL`, { id })
        if (updated) nextId = insertNextInstance(updated)
      }
    } else {
      run('UPDATE todos SET status = @status, done_at = NULL, updated_at = @ts WHERE id = @id', {
        status,
        ts,
        id
      })
    }
  })

  const statusLabels: Record<TodoStatus, string> = {
    pending: '待办',
    in_progress: '进行中',
    done: '已完成',
    cancelled: '已取消'
  }
  writeLog({
    action: 'todo.setStatus',
    entityType: 'todo',
    entityId: id,
    projectId: row.project_id,
    summary: `待办「${row.title}」状态改为${statusLabels[status]}`
  })

  return {
    todo: getById(id),
    nextTodo: nextId === null ? null : getById(nextId)
  }
}

export function setPinned(id: number, pinned: boolean): TodoItem {
  const row = findRow(id)
  run('UPDATE todos SET pinned = @pinned, updated_at = @ts WHERE id = @id', {
    pinned: pinned ? 1 : 0,
    ts: nowIso(),
    id
  })
  return getById(row.id)
}

/** 延期（1 天 / 3 天 / 下周）：未完成的待办按计划日期后移 */
export function snooze(id: number, days: number): TodoItem {
  const row = findRow(id)
  if (row.status === 'done' || row.status === 'cancelled') {
    throw new AppError('E_STATE_INVALID', '已完成或已取消的待办不能延期')
  }
  const base = row.due_date && row.due_date >= today() ? row.due_date : today()
  return update({ id, patch: { dueDate: addDays(base, days) } })
}

export function remove(id: number): void {
  const row = findRow(id)
  tx(() => {
    const ts = nowIso()
    run('UPDATE todos SET deleted_at = @ts, updated_at = @ts WHERE id = @id', { ts, id })
    run(
      "UPDATE reminders SET status = 'dismissed', updated_at = @ts WHERE ref_type = 'todo' AND ref_id = @id AND status = 'unread'",
      { ts, id }
    )
    trashRecord({
      kind: 'record',
      projectId: row.project_id,
      name: row.title,
      table: 'todos',
      id
    })
  })
  writeLog({
    action: 'todo.delete',
    entityType: 'todo',
    entityId: id,
    projectId: row.project_id,
    summary: `删除待办：${row.title}`
  })
}

/**
 * 手工拖拽排序（v2）：按传入顺序写入 sort_order（10/20/30…）。
 * - `ids` 为空且给了 `projectId` 时，清空该项目所有待办的手工排序（恢复业务规则排序）；
 * - 只影响传入的待办，未传入的保持原 sort_order（NULL 仍按 02 §3.4 的业务规则排在后面）；
 * - 已删除 / 不存在的 id 直接忽略，不报错（列表可能刚被其他操作改过）。
 */
export function reorder(input: { projectId?: number | null; ids: number[] }): { updated: number } {
  const ids = Array.from(new Set((input.ids ?? []).filter((id) => Number.isInteger(id) && id > 0)))
  const projectId = input.projectId ?? null

  if (ids.length === 0) {
    if (projectId === null) return { updated: 0 }
    const cleared = run(
      'UPDATE todos SET sort_order = NULL, updated_at = @ts WHERE project_id = @projectId AND sort_order IS NOT NULL AND deleted_at IS NULL',
      { ts: nowIso(), projectId }
    )
    if (cleared.changes > 0) {
      writeLog({
        action: 'todo.reorder.reset',
        entityType: 'todo',
        projectId,
        summary: `清空待办手工排序（${cleared.changes} 项）`
      })
    }
    return { updated: cleared.changes }
  }

  const ts = nowIso()
  let updated = 0
  tx(() => {
    ids.forEach((id, index) => {
      const result = run(
        'UPDATE todos SET sort_order = @sortOrder, updated_at = @ts WHERE id = @id AND deleted_at IS NULL',
        { sortOrder: (index + 1) * 10, ts, id }
      )
      updated += result.changes
    })
  })
  if (updated > 0) {
    writeLog({
      action: 'todo.reorder',
      entityType: 'todo',
      projectId: projectId ?? undefined,
      summary: `调整待办顺序（${updated} 项）`
    })
  }
  return { updated }
}

/** 托盘统计：今日到期 / 逾期未办 */
export function trayCounts(): { todayCount: number; overdueCount: number } {
  const base = today()
  return {
    todayCount: count(
      `SELECT COUNT(*) AS c FROM todos
       WHERE deleted_at IS NULL AND status IN ('pending','in_progress') AND due_date = @today`,
      { today: base }
    ),
    overdueCount: count(
      `SELECT COUNT(*) AS c FROM todos
       WHERE deleted_at IS NULL AND status IN ('pending','in_progress')
         AND due_date IS NOT NULL AND due_date < @today`,
      { today: base }
    )
  }
}
