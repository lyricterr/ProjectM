/**
 * 提醒服务（T5-03）：按 02 §4 规则扫描收款 / 维保 / 里程碑 / 待办，
 * 用 dedupe_key UNIQUE + INSERT OR IGNORE 去重；同一 key 每个自然日最多一条。
 *
 * 说明：为避免与其他域并行开发互相阻塞，到期数据用只读 SQL 直接查询，
 * 不 import 其他域的 service。
 */
import { all, count, get, run, scalar } from '@main/db'
import { AppError } from '@shared/types/result'
import type { ReminderLevel, ReminderRefType, ReminderStatus } from '@shared/enums'
import { addDays, diffDays, nowIso, today } from '@shared/utils/date'
import { formatMoney } from '@shared/utils/money'
import type {
  ReminderInboxQuery,
  ReminderInboxResult,
  ReminderItem,
  ReminderTickResult
} from '@shared/types/reminder'
import { writeLog } from './oplog.service'

interface ReminderRow {
  id: number
  dedupe_key: string
  ref_type: ReminderRefType
  ref_id: number | null
  project_id: number | null
  project_name: string | null
  title: string
  body: string | null
  level: ReminderLevel
  status: ReminderStatus
  scheduled_for: string
  read_at: string | null
  toast_shown_at: string | null
  created_at: string
}

interface PaymentRow {
  id: number
  project_id: number
  project_name: string
  name: string
  amount: number
  planned_date: string
}

interface MaintenanceRow {
  id: number
  project_id: number
  project_name: string
  end_date: string
}

interface StageRow {
  id: number
  project_id: number
  project_name: string
  name: string
  planned_date: string
}

interface TodoRow {
  id: number
  project_id: number
  project_name: string
  title: string
  due_date: string
}

interface NewReminder {
  dedupeKey: string
  refType: ReminderRefType
  refId: number | null
  projectId: number | null
  title: string
  body: string
  level: ReminderLevel
  scheduledFor: string
}

const REMINDER_SELECT = `
SELECT r.id, r.dedupe_key, r.ref_type, r.ref_id, r.project_id, p.name AS project_name,
       r.title, r.body, r.level, r.status, r.scheduled_for, r.read_at, r.toast_shown_at, r.created_at
FROM reminders r
LEFT JOIN projects p ON p.id = r.project_id`

function mapReminder(row: ReminderRow): ReminderItem {
  return {
    id: row.id,
    dedupeKey: row.dedupe_key,
    refType: row.ref_type,
    refId: row.ref_id,
    projectId: row.project_id,
    projectName: row.project_name,
    title: row.title,
    body: row.body,
    level: row.level,
    status: row.status,
    scheduledFor: row.scheduled_for,
    readAt: row.read_at,
    toastShownAt: row.toast_shown_at,
    createdAt: row.created_at
  }
}

function insertIfNew(item: NewReminder): ReminderItem | null {
  const ts = nowIso()
  const result = run(
    `INSERT OR IGNORE INTO reminders
       (dedupe_key, ref_type, ref_id, project_id, title, body, level, status, scheduled_for, created_at, updated_at)
     VALUES
       (@dedupeKey, @refType, @refId, @projectId, @title, @body, @level, 'unread', @scheduledFor, @ts, @ts)`,
    {
      dedupeKey: item.dedupeKey,
      refType: item.refType,
      refId: item.refId,
      projectId: item.projectId,
      title: item.title,
      body: item.body,
      level: item.level,
      scheduledFor: item.scheduledFor,
      ts
    }
  )
  if (result.changes !== 1) return null
  const row = get<ReminderRow>(`${REMINDER_SELECT} WHERE r.dedupe_key = @key`, { key: item.dedupeKey })
  return row ? mapReminder(row) : null
}

/** 生成指定日期的全部提醒，返回本日新增的提醒列表 */
export function generate(dateStr?: string): ReminderItem[] {
  const date = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : today()
  const created: ReminderItem[] = []

  // 1) 收款：提前 30/7/1 天 + 逾期每日提醒
  const payments = all<PaymentRow>(
    `SELECT pay.id, pay.project_id, p.name AS project_name, pay.name, pay.amount, pay.planned_date
     FROM payments pay
     JOIN projects p ON p.id = pay.project_id AND p.deleted_at IS NULL
     WHERE pay.deleted_at IS NULL
       AND pay.status NOT IN ('received','cancelled')
       AND pay.planned_date IS NOT NULL AND pay.planned_date <> ''`
  )
  for (const pay of payments) {
    const left = diffDays(pay.planned_date, date)
    const money = formatMoney(pay.amount)
    if (left === 30 || left === 7 || left === 1) {
      const item = insertIfNew({
        dedupeKey: `payment:${pay.id}:${left}:${date}`,
        refType: 'payment',
        refId: pay.id,
        projectId: pay.project_id,
        title: '收款节点到期提醒',
        body: `${pay.project_name} · ${pay.name} ${money} 还有 ${left} 天到期`,
        level: 'info',
        scheduledFor: date
      })
      if (item) created.push(item)
    } else if (left < 0) {
      const item = insertIfNew({
        dedupeKey: `payment:${pay.id}:overdue:${date}`,
        refType: 'payment',
        refId: pay.id,
        projectId: pay.project_id,
        title: '收款节点已逾期',
        body: `${pay.project_name} · ${pay.name} ${money} 已逾期 ${-left} 天`,
        level: 'warn',
        scheduledFor: date
      })
      if (item) created.push(item)
    }
  }

  // 2) 维保：到期前 30/7/1 天 + 到期后每日提醒
  const maintenances = all<MaintenanceRow>(
    `SELECT m.id, m.project_id, p.name AS project_name, m.end_date
     FROM maintenances m
     JOIN projects p ON p.id = m.project_id AND p.deleted_at IS NULL
     WHERE m.deleted_at IS NULL
       AND m.manual_status = 'active'
       AND m.end_date IS NOT NULL AND m.end_date <> ''`
  )
  for (const mt of maintenances) {
    const left = diffDays(mt.end_date, date)
    if (left === 30 || left === 7 || left === 1) {
      const item = insertIfNew({
        dedupeKey: `maintenance:${mt.id}:${left}:${date}`,
        refType: 'maintenance',
        refId: mt.id,
        projectId: mt.project_id,
        title: '维保即将到期',
        body: `${mt.project_name} 维保将于 ${mt.end_date} 到期，剩 ${left} 天`,
        level: 'info',
        scheduledFor: date
      })
      if (item) created.push(item)
    } else if (left < 0) {
      const item = insertIfNew({
        dedupeKey: `maintenance:${mt.id}:expired:${date}`,
        refType: 'maintenance',
        refId: mt.id,
        projectId: mt.project_id,
        title: '维保已到期',
        body: `${mt.project_name} 维保已于 ${mt.end_date} 到期，已过期 ${-left} 天`,
        level: 'warn',
        scheduledFor: date
      })
      if (item) created.push(item)
    }
  }

  // 3) 里程碑：提前 7/1 天
  const stages = all<StageRow>(
    `SELECT s.id, s.project_id, p.name AS project_name, s.name, s.planned_date
     FROM project_stages s
     JOIN projects p ON p.id = s.project_id AND p.deleted_at IS NULL
     WHERE s.deleted_at IS NULL
       AND s.status IN ('pending','in_progress')
       AND s.planned_date IS NOT NULL AND s.planned_date <> ''`
  )
  for (const stage of stages) {
    const left = diffDays(stage.planned_date, date)
    if (left !== 7 && left !== 1) continue
    const item = insertIfNew({
      dedupeKey: `stage:${stage.id}:${left}:${date}`,
      refType: 'stage',
      refId: stage.id,
      projectId: stage.project_id,
      title: '里程碑到期提醒',
      body: `${stage.project_name} · ${stage.name} 还有 ${left} 天到期`,
      level: 'info',
      scheduledFor: date
    })
    if (item) created.push(item)
  }

  // 4) 待办：当天到期
  const dueTodos = all<TodoRow>(
    `SELECT t.id, t.project_id, p.name AS project_name, t.title, t.due_date
     FROM todos t
     JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
     WHERE t.deleted_at IS NULL
       AND t.status IN ('pending','in_progress')
       AND t.remind_enabled = 1
       AND t.due_date = @date`,
    { date }
  )
  for (const todo of dueTodos) {
    const item = insertIfNew({
      dedupeKey: `todo:${todo.id}:due:${date}`,
      refType: 'todo',
      refId: todo.id,
      projectId: todo.project_id,
      title: '待办今天到期',
      body: `待办今天到期：${todo.title}（${todo.project_name}）`,
      level: 'info',
      scheduledFor: date
    })
    if (item) created.push(item)
  }

  // 5) 待办逾期的每日汇总
  const overdueCount = count(
    `SELECT COUNT(*) AS c FROM todos
     WHERE deleted_at IS NULL AND status IN ('pending','in_progress')
       AND due_date IS NOT NULL AND due_date < @date`,
    { date }
  )
  if (overdueCount > 0) {
    const item = insertIfNew({
      dedupeKey: `todo:daily_overdue:${date}`,
      refType: 'todo',
      refId: null,
      projectId: null,
      title: '待办逾期汇总',
      body: `你有 ${overdueCount} 项逾期待办`,
      level: 'warn',
      scheduledFor: date
    })
    if (item) created.push(item)
  }

  // 6) 每日简报：今日待办数 + 逾期数。
  //    没有任何待办/逾期时不生成，避免每天推送一条「今日 0 项待办，0 项逾期」的空通知。
  const dueTodayCount = count(
    `SELECT COUNT(*) AS c FROM todos
     WHERE deleted_at IS NULL AND status IN ('pending','in_progress') AND due_date = @date`,
    { date }
  )
  if (dueTodayCount > 0 || overdueCount > 0) {
    const brief = insertIfNew({
      dedupeKey: `daily_brief:${date}`,
      refType: 'system',
      refId: null,
      projectId: null,
      title: '今日待办简报',
      body: `今日 ${dueTodayCount} 项待办，${overdueCount} 项逾期`,
      level: 'info',
      scheduledFor: date
    })
    if (brief) created.push(brief)
  }

  if (created.length > 0) {
    writeLog({
      action: 'reminder.generate',
      entityType: 'reminder',
      summary: `生成提醒 ${created.length} 条（${date}）`
    })
  }
  return created
}

/** 兼容 docs/04 §8 的命名 */
export function runDaily(dateStr?: string): ReminderItem[] {
  return generate(dateStr)
}

export function list(query: ReminderInboxQuery = {}): ReminderInboxResult {
  const page = Math.max(1, query.page ?? 1)
  const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 100))
  const where: string[] = []
  const params: Record<string, unknown> = {}

  if (query.status && query.status !== 'all') {
    where.push('r.status = @status')
    params.status = query.status
  } else {
    // 未读 / 已读 / 全部：均不展示已清空（dismissed）的提醒
    where.push("r.status <> 'dismissed'")
  }
  if (query.refType) {
    where.push('r.ref_type = @refType')
    params.refType = query.refType
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''

  const total = count(`SELECT COUNT(*) AS c FROM reminders r ${whereSql}`, params)
  const rows = all<ReminderRow>(
    `${REMINDER_SELECT} ${whereSql}
     ORDER BY CASE r.status WHEN 'unread' THEN 0 WHEN 'read' THEN 1 ELSE 2 END ASC,
              r.scheduled_for DESC, r.id DESC
     LIMIT @limit OFFSET @offset`,
    { ...params, limit: pageSize, offset: (page - 1) * pageSize }
  )
  return {
    rows: rows.map(mapReminder),
    total,
    unread: unreadCount()
  }
}

export function unreadCount(): number {
  return scalar<number>("SELECT COUNT(*) AS c FROM reminders WHERE status = 'unread'") ?? 0
}

export function markRead(ids: number[]): number {
  if (ids.length === 0) return 0
  const ts = nowIso()
  let updated = 0
  for (const id of ids) {
    updated += run(
      "UPDATE reminders SET status = 'read', read_at = @ts, updated_at = @ts WHERE id = @id AND status = 'unread'",
      { ts, id }
    ).changes
  }
  return updated
}

export function markAllRead(): number {
  const ts = nowIso()
  return run("UPDATE reminders SET status = 'read', read_at = @ts, updated_at = @ts WHERE status = 'unread'", {
    ts
  }).changes
}

/** 清空（仅前端列表移除，保留记录用于追溯）：把已读提醒置为 dismissed */
export function remove(ids: number[]): number {
  if (ids.length === 0) return 0
  const ts = nowIso()
  let updated = 0
  for (const id of ids) {
    updated += run(
      "UPDATE reminders SET status = 'dismissed', updated_at = @ts WHERE id = @id AND status = 'read'",
      { ts, id }
    ).changes
  }
  return updated
}

/** 清空全部已读 */
export function clearRead(): number {
  const ts = nowIso()
  return run("UPDATE reminders SET status = 'dismissed', updated_at = @ts WHERE status = 'read'", { ts }).changes
}

/** 已读提醒保留 30 天后清理 */
export function cleanupRead(keepDays = 30): number {
  const cutoff = addDays(today(), -keepDays)
  return run("DELETE FROM reminders WHERE status <> 'unread' AND scheduled_for < @cutoff", { cutoff }).changes
}

/**
 * 清理历史遗留的「空内容」提醒（v1.2）。
 *
 * 早期版本会在没有待办、没有逾期时也生成「今日 0 项待办，0 项逾期」的每日简报，
 * 或在没有可复盘内容时生成「完成 0 项 · 逾期 0 项 · 未完成 0 项」的周复盘提醒。
 * 这类提醒对用户没有信息量，启动后统一置为 dismissed，避免继续占着铃铛未读数。
 */
export function dismissEmptyReminders(): number {
  const ts = nowIso()
  const result = run(
    `UPDATE reminders SET status = 'dismissed', updated_at = @ts
     WHERE status = 'unread'
       AND (
         body IS NULL OR TRIM(body) = ''
         OR body LIKE '%0 项待办，0 项逾期%'
         OR (ref_type = 'system' AND body LIKE '完成 0 项%')
       )`,
    { ts }
  )
  return result.changes
}

export function markToastShown(id: number): void {
  const ts = nowIso()
  run('UPDATE reminders SET toast_shown_at = @ts, updated_at = @ts WHERE id = @id AND toast_shown_at IS NULL', {
    ts,
    id
  })
}

/** 提醒中心的 Tick 通道实现：force=true 时忽略 09:00 限制立即生成 */
export function tick(force = false): ReminderTickResult {
  const date = today()
  if (!force && new Date().getHours() < 9) {
    return { created: 0, toasted: 0, merged: false }
  }
  const created = generate(date)
  return { created: created.length, toasted: 0, merged: created.length >= 3 }
}

export function getItem(id: number): ReminderItem {
  const row = get<ReminderRow>(`${REMINDER_SELECT} WHERE r.id = @id`, { id })
  if (!row) throw new AppError('E_NOT_FOUND', '提醒不存在')
  return mapReminder(row)
}
