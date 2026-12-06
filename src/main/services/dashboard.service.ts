/**
 * 仪表盘服务（T6-01 / 02 §3.3）。
 *
 * 所有指标与明细页口径一致：逾期一律使用 julianday(date('now','localtime'))，
 * 不使用 UTC；金额单位统一为分。
 */
import { existsSync } from 'node:fs'
import { all, count, scalar } from '@main/db'
import { getProjectRoot } from '@main/services/settings.service'
import { MaintenanceDerivedStatus } from '@shared/enums'
import type { DashboardData } from '@shared/types/dashboard'
import type { MaintenanceItem } from '@shared/types/maintenance'
import type { PaymentItem } from '@shared/types/payment'
import type { TodoItem } from '@shared/types/todo'
import type { ProjectListItem } from '@shared/types/project'
import { addDays, diffDays, nowIso, today } from '@shared/utils/date'

interface CountsRow {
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

interface ProjectStatRow {
  id: number
  name: string
  status: string
  stageTotal: number
  stageDone: number
  stageSkipped: number
  currentStageName: string | null
  requiredTotal: number
  requiredReady: number
}

interface TodoRow {
  id: number
  projectId: number
  projectName: string
  parentId: number | null
  title: string
  detail: string | null
  dueDate: string | null
  repeatRule: string | null
  repeatUntil: string | null
  priority: string
  remindEnabled: number
  pinned: number
  status: string
  doneAt: string | null
  overdueDays: number
  createdAt: string
  updatedAt: string
}

interface PaymentRow {
  id: number
  projectId: number
  projectName: string
  seq: number
  name: string
  kind: string
  amount: number
  receivedAmount: number
  ratioBp: number | null
  conditionDesc: string | null
  plannedDate: string | null
  actualDate: string | null
  note: string | null
  invoiceStatus: string
  status: string
  overdueDays: number
}

interface MaintenanceRow {
  id: number
  projectId: number
  projectName: string
  startDate: string
  endDate: string
  scope: string | null
  autoRenew: number
  note: string | null
  manualStatus: string
}

function num(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function percent(done: number, total: number): number | null {
  if (total <= 0) return null
  return Math.round((done / total) * 100)
}

function loadCounts(): CountsRow {
  const todayStr = today()
  const projectsActive = count(
    `SELECT COUNT(*) AS n FROM projects WHERE deleted_at IS NULL AND archived = 0 AND status = 'in_progress'`
  )
  const projectsArchived = count(`SELECT COUNT(*) AS n FROM projects WHERE deleted_at IS NULL AND archived = 1`)
  const filesTotal = count(
    `SELECT COUNT(*) AS n FROM files f JOIN projects p ON p.id = f.project_id
     WHERE f.deleted_at IS NULL AND p.deleted_at IS NULL`
  )
  const filesMissing = count(
    `SELECT COUNT(*) AS n FROM files f JOIN projects p ON p.id = f.project_id
     WHERE f.deleted_at IS NULL AND p.deleted_at IS NULL AND f.status = 'missing'`
  )
  const todosOpen = count(
    `SELECT COUNT(*) AS n FROM todos t JOIN projects p ON p.id = t.project_id
     WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL AND t.status IN ('pending', 'in_progress')`
  )
  const todosOverdue = count(
    `SELECT COUNT(*) AS n FROM todos t JOIN projects p ON p.id = t.project_id
     WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL
       AND t.status IN ('pending', 'in_progress')
       AND t.due_date IS NOT NULL AND t.due_date < @today`,
    { today: todayStr }
  )
  const paymentsOutstandingAmount = num(
    scalar<number>(
      `SELECT COALESCE(SUM(pay.amount - pay.received_amount), 0) AS amount
       FROM payments pay JOIN projects p ON p.id = pay.project_id
       WHERE pay.deleted_at IS NULL AND p.deleted_at IS NULL
         AND pay.status IN ('pending', 'partial')`
    )
  )
  const paymentsOverdueCount = count(
    `SELECT COUNT(*) AS n FROM payments pay JOIN projects p ON p.id = pay.project_id
     WHERE pay.deleted_at IS NULL AND p.deleted_at IS NULL
       AND pay.status IN ('pending', 'partial')
       AND pay.planned_date IS NOT NULL AND pay.planned_date < @today`,
    { today: todayStr }
  )
  const unreadReminders = count(`SELECT COUNT(*) AS n FROM reminders WHERE status = 'unread'`)
  return {
    projectsActive,
    projectsArchived,
    filesTotal,
    filesMissing,
    todosOpen,
    todosOverdue,
    paymentsOutstandingAmount,
    paymentsOverdueCount,
    unreadReminders
  }
}

function loadProjects(): Array<Pick<ProjectListItem, 'id' | 'name' | 'status' | 'progressPct' | 'readyPct' | 'currentStageName'>> {
  const rows = all<ProjectStatRow>(
    `SELECT p.id AS id,
            p.name AS name,
            p.status AS status,
            (SELECT COUNT(*) FROM project_stages s
              WHERE s.project_id = p.id AND s.deleted_at IS NULL) AS stageTotal,
            (SELECT COUNT(*) FROM project_stages s
              WHERE s.project_id = p.id AND s.deleted_at IS NULL AND s.status = 'done') AS stageDone,
            (SELECT COUNT(*) FROM project_stages s
              WHERE s.project_id = p.id AND s.deleted_at IS NULL AND s.status = 'skipped') AS stageSkipped,
            (SELECT s.name FROM project_stages s
              WHERE s.project_id = p.id AND s.deleted_at IS NULL AND s.status NOT IN ('done', 'skipped')
              ORDER BY s.seq ASC, s.id ASC LIMIT 1) AS currentStageName,
            (SELECT COUNT(*) FROM project_doc_nodes n
              WHERE n.project_id = p.id AND n.required = 1) AS requiredTotal,
            (SELECT COUNT(*) FROM project_doc_nodes n
              WHERE n.project_id = p.id AND n.required = 1
                AND EXISTS (
                  SELECT 1 FROM files f
                  WHERE f.project_id = p.id AND f.deleted_at IS NULL AND f.status = 'ok'
                    AND (f.rel_path = n.rel_path OR f.rel_path LIKE n.rel_path || '/%')
                )) AS requiredReady
     FROM projects p
     WHERE p.deleted_at IS NULL AND p.archived = 0 AND p.status = 'in_progress'
     ORDER BY p.updated_at DESC`
  )
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status as ProjectListItem['status'],
    progressPct: percent(row.stageDone, row.stageTotal - row.stageSkipped),
    readyPct: percent(row.requiredReady, row.requiredTotal),
    currentStageName: row.currentStageName
  }))
}

const TODAY_TODO_WHERE = `t.deleted_at IS NULL
  AND p.deleted_at IS NULL
  AND p.archived = 0
  AND t.status IN ('pending', 'in_progress')
  AND (
    (t.due_date IS NOT NULL AND t.due_date < @today)
    OR t.due_date = @today
    OR (t.due_date IS NOT NULL AND t.due_date > @today AND t.due_date <= @soon3
        AND t.priority IN ('P0', 'P1'))
    OR t.pinned = 1
  )`

function loadTodayTodos(): TodoItem[] {
  const todayStr = today()
  const rows = all<TodoRow>(
    `SELECT t.id AS id,
            t.project_id AS projectId,
            p.name AS projectName,
            t.parent_id AS parentId,
            t.title AS title,
            t.detail AS detail,
            t.due_date AS dueDate,
            t.repeat_rule AS repeatRule,
            t.repeat_until AS repeatUntil,
            t.priority AS priority,
            t.remind_enabled AS remindEnabled,
            t.pinned AS pinned,
            t.status AS status,
            t.done_at AS doneAt,
            t.created_at AS createdAt,
            t.updated_at AS updatedAt,
            CASE
              WHEN t.due_date IS NOT NULL AND t.due_date < @today
                THEN CAST(julianday(@today) - julianday(t.due_date) AS INTEGER)
              ELSE 0
            END AS overdueDays
     FROM todos t
     JOIN projects p ON p.id = t.project_id
     WHERE ${TODAY_TODO_WHERE}
     ORDER BY
       CASE WHEN t.due_date IS NOT NULL AND t.due_date < @today THEN 0 ELSE 1 END ASC,
       CASE WHEN t.due_date IS NOT NULL AND t.due_date < @today
            THEN julianday(@today) - julianday(t.due_date) ELSE 0 END DESC,
       CASE t.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END ASC,
       COALESCE(t.due_date, '9999-12-31') ASC,
       t.created_at ASC
     LIMIT 5`,
    { today: todayStr, soon3: addDays(todayStr, 3) }
  )
  return rows.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    projectName: row.projectName,
    parentId: row.parentId,
    title: row.title,
    detail: row.detail,
    dueDate: row.dueDate,
    repeatRule: row.repeatRule as TodoItem['repeatRule'],
    repeatUntil: row.repeatUntil,
    priority: row.priority as TodoItem['priority'],
    remindEnabled: row.remindEnabled === 1,
    pinned: row.pinned === 1,
    status: row.status as TodoItem['status'],
    doneAt: row.doneAt,
    sortOrder: null,
    overdue: row.overdueDays > 0,
    overdueDays: row.overdueDays,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }))
}

function loadTodayTodoCount(): number {
  return count(
    `SELECT COUNT(*) AS n FROM todos t JOIN projects p ON p.id = t.project_id WHERE ${TODAY_TODO_WHERE}`,
    { today: today(), soon3: addDays(today(), 3) }
  )
}

function loadUpcomingPayments(): PaymentItem[] {
  const todayStr = today()
  const rows = all<PaymentRow>(
    `SELECT pay.id AS id,
            pay.project_id AS projectId,
            p.name AS projectName,
            pay.seq AS seq,
            pay.name AS name,
            pay.kind AS kind,
            pay.amount AS amount,
            pay.received_amount AS receivedAmount,
            pay.ratio_bp AS ratioBp,
            pay.condition_desc AS conditionDesc,
            pay.planned_date AS plannedDate,
            pay.actual_date AS actualDate,
            pay.note AS note,
            pay.invoice_status AS invoiceStatus,
            pay.status AS status,
            CASE
              WHEN pay.planned_date IS NOT NULL AND pay.planned_date < @today
                THEN CAST(julianday(@today) - julianday(pay.planned_date) AS INTEGER)
              ELSE 0
            END AS overdueDays
     FROM payments pay
     JOIN projects p ON p.id = pay.project_id
     WHERE pay.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived = 0
       AND pay.status IN ('pending', 'partial')
       AND pay.planned_date IS NOT NULL
       AND pay.planned_date BETWEEN @today AND @soon
     ORDER BY pay.planned_date ASC, pay.id ASC
     LIMIT 5`,
    { today: todayStr, soon: addDays(todayStr, 30) }
  )
  return rows.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    projectName: row.projectName,
    seq: row.seq,
    name: row.name,
    kind: row.kind as PaymentItem['kind'],
    amount: row.amount,
    receivedAmount: row.receivedAmount,
    outstanding: Math.max(0, row.amount - row.receivedAmount),
    ratioBp: row.ratioBp ?? 0,
    conditionDesc: row.conditionDesc,
    plannedDate: row.plannedDate,
    actualDate: row.actualDate,
    note: row.note,
    invoiceStatus: row.invoiceStatus as PaymentItem['invoiceStatus'],
    status: row.status as PaymentItem['status'],
    overdueDays: row.overdueDays,
    overdue: row.overdueDays > 0,
    deletedAt: null
  }))
}

function loadExpiringMaintenances(): { items: MaintenanceItem[]; total: number } {
  const todayStr = today()
  const rows = all<MaintenanceRow>(
    `SELECT m.id AS id,
            m.project_id AS projectId,
            p.name AS projectName,
            m.start_date AS startDate,
            m.end_date AS endDate,
            m.scope AS scope,
            m.auto_renew AS autoRenew,
            m.note AS note,
            m.manual_status AS manualStatus
     FROM maintenances m
     JOIN projects p ON p.id = m.project_id
     WHERE m.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived = 0
       AND m.manual_status <> 'ended'
     ORDER BY m.project_id ASC, m.start_date DESC, m.id DESC`
  )
  const ticketRows = all<{ id: number; cnt: number }>(
    `SELECT maintenance_id AS id, COUNT(*) AS cnt FROM maintenance_logs
     WHERE deleted_at IS NULL GROUP BY maintenance_id`
  )
  const tickets = new Map<number, number>(ticketRows.map((row) => [row.id, row.cnt]))

  const currentByProject = new Map<number, MaintenanceRow>()
  for (const row of rows) {
    if (!currentByProject.has(row.projectId)) currentByProject.set(row.projectId, row)
  }
  const expiring: MaintenanceItem[] = []
  for (const row of currentByProject.values()) {
    const remainDays = diffDays(row.endDate, todayStr)
    if (remainDays > 30) continue
    const derivedStatus: keyof typeof MaintenanceDerivedStatus = remainDays < 0 ? 'expired' : 'expiring'
    expiring.push({
      id: row.id,
      projectId: row.projectId,
      projectName: row.projectName,
      startDate: row.startDate,
      endDate: row.endDate,
      scope: row.scope,
      autoRenew: row.autoRenew === 1,
      note: row.note,
      manualStatus: row.manualStatus as MaintenanceItem['manualStatus'],
      derivedStatus,
      derivedStatusLabel: MaintenanceDerivedStatus[derivedStatus],
      remainDays,
      ticketCount: tickets.get(row.id) ?? 0,
      isCurrent: true,
      deletedAt: null
    })
  }
  expiring.sort((a, b) => a.remainDays - b.remainDays)
  return { items: expiring.slice(0, 5), total: expiring.length }
}

function loadRecentFiles(): DashboardData['recentFiles'] {
  return all<DashboardData['recentFiles'][number]>(
    `SELECT f.id AS id,
            f.project_id AS projectId,
            p.name AS projectName,
            f.name AS name,
            f.rel_path AS relPath,
            f.mtime AS mtime,
            f.size AS size
     FROM files f
     JOIN projects p ON p.id = f.project_id
     WHERE f.deleted_at IS NULL AND p.deleted_at IS NULL
     ORDER BY COALESCE(NULLIF(f.mtime, ''), f.updated_at) DESC
     LIMIT 5`
  )
}

function loadStagesDueSoon(): number {
  const todayStr = today()
  return count(
    `SELECT COUNT(*) AS n FROM project_stages s JOIN projects p ON p.id = s.project_id
     WHERE s.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived = 0
       AND s.status IN ('pending', 'in_progress')
       AND s.planned_date IS NOT NULL
       AND s.planned_date BETWEEN @today AND @soon`,
    { today: todayStr, soon: addDays(todayStr, 30) }
  )
}

function loadReceived(scope: 'month' | 'year'): number {
  const key = scope === 'month' ? today().slice(0, 7) : today().slice(0, 4)
  const pattern = scope === 'month' ? `${key}%` : `${key}%`
  return num(
    scalar<number>(
      `SELECT COALESCE(SUM(pay.received_amount), 0) AS amount
       FROM payments pay JOIN projects p ON p.id = pay.project_id
       WHERE pay.deleted_at IS NULL AND p.deleted_at IS NULL
         AND pay.actual_date IS NOT NULL
         AND pay.actual_date LIKE @pattern`,
      { pattern }
    )
  )
}

export function getDashboardOverview(): DashboardData {
  const projectRoot = getProjectRoot()
  const counts = loadCounts()
  const projects = loadProjects()
  const todayTodos = loadTodayTodos()
  const maintenance = loadExpiringMaintenances()
  const projectsTotal = count(`SELECT COUNT(*) AS n FROM projects WHERE deleted_at IS NULL AND archived = 0`)
  const monthReceivableAmount =
    scalar<number>(
      `SELECT COALESCE(SUM(amount), 0) AS amount FROM payments
       WHERE deleted_at IS NULL AND status IN ('pending', 'partial')
         AND planned_date IS NOT NULL AND substr(planned_date, 1, 7) = @month`,
      { month: today().slice(0, 7) }
    ) ?? 0

  return {
    counts,
    projectsTotal,
    todoTodayCount: loadTodayTodoCount(),
    stagesDueSoon: loadStagesDueSoon(),
    maintenanceDueSoon: maintenance.total,
    rootAvailable: projectRoot !== '' && existsSync(projectRoot),
    projectRoot,
    monthReceivableAmount: num(monthReceivableAmount),
    projects,
    upcomingPayments: loadUpcomingPayments(),
    expiringMaintenances: maintenance.items,
    todayTodos,
    recentFiles: loadRecentFiles(),
    monthReceivedAmount: loadReceived('month'),
    yearReceivedAmount: loadReceived('year')
  }
}

/** 供其它服务/自检使用的当前时间戳（与仪表盘同源） */
export function dashboardStamp(): string {
  return nowIso()
}
