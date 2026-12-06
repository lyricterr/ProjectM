/**
 * 每周复盘服务（T5-07）。
 *
 * 口径：以自然周（周一 ~ 周日）为单位，默认复盘「上周」；
 * 统计与清单全部落在 todos / project_stages / payments 现有表上，不新增表。
 *
 * 待办状态（02 §2.5）：done 时写 done_at；done_at 仅用于统计与周复盘。
 * 逾期不落库，用 due_date 与基准日比较得出（02 §6 禁止 UTC）。
 */
import ExcelJS from 'exceljs'
import dayjs from 'dayjs'
import { all, count, get, run } from '@main/db'
import { TodoPriority, TodoStatus } from '@shared/enums'
import type { ExportReportResult } from '@shared/types/dashboard'
import type { ReminderItem } from '@shared/types/reminder'
import { AppError } from '@shared/types/result'
import type {
  ExportWeeklyReviewInput,
  WeeklyReviewData,
  WeeklyReviewProjectRow,
  WeeklyReviewQuery,
  WeeklyReviewStats,
  WeeklyReviewTodo
} from '@shared/types/weekly'
import { addDays, formatDateTime, isValidDateStr, nowIso, overdueDays, today } from '@shared/utils/date'
import { fenToYuanNumber } from '@shared/utils/money'
import { writeLog } from './oplog.service'

const WEEKLY_REVIEW_KEY_PREFIX = 'weekly_review:'

/** 待办行（LEFT JOIN 项目，项目软删后名称为空） */
interface TodoRow {
  id: number
  title: string
  projectId: number
  projectName: string | null
  priority: TodoPriority
  status: TodoStatus
  dueDate: string | null
  doneAt: string | null
}

interface ReminderRow {
  id: number
  dedupe_key: string
  ref_type: ReminderItem['refType']
  ref_id: number | null
  project_id: number | null
  project_name: string | null
  title: string
  body: string | null
  level: ReminderItem['level']
  status: ReminderItem['status']
  scheduled_for: string
  read_at: string | null
  toast_shown_at: string | null
  created_at: string
}

interface PaymentStatRow {
  n: number
  amount: number
}

const TODO_SELECT = `
SELECT t.id AS id,
       t.title AS title,
       t.project_id AS projectId,
       p.name AS projectName,
       t.priority AS priority,
       t.status AS status,
       t.due_date AS dueDate,
       t.done_at AS doneAt
FROM todos t
LEFT JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL`

/** 优先级 P0 → P3 升序，再按截止日期升序（空值排最后），保证三个清单口径一致（02 §3.4 同款排序） */
const TODO_ORDER = `
ORDER BY t.priority ASC,
         CASE WHEN t.due_date IS NULL OR t.due_date = '' THEN 1 ELSE 0 END,
         t.due_date ASC,
         t.id ASC`

/**
 * 归一化到所在周的周一。
 * - 输入任意 YYYY-MM-DD（默认今天），返回该周周一；
 * - 周日 dayjs().day() === 0，需回退 6 天（ISO 周：周一为一周第一天）。
 */
export function normalizeWeekStart(input?: string): string {
  const raw = input === undefined || input.trim() === '' ? today() : input.trim()
  if (!isValidDateStr(raw)) {
    throw new AppError('E_VALIDATION', '日期格式应为 YYYY-MM-DD')
  }
  const date = dayjs(raw)
  const weekday = date.day() // 0 = 周日
  const offset = weekday === 0 ? -6 : 1 - weekday
  return date.add(offset, 'day').format('YYYY-MM-DD')
}

function mapTodo(row: TodoRow, base: string): WeeklyReviewTodo {
  return {
    id: row.id,
    title: row.title,
    projectId: row.projectId,
    projectName: row.projectName,
    priority: row.priority,
    status: row.status,
    dueDate: row.dueDate,
    doneAt: row.doneAt,
    // 已完成项不再计算逾期；未完成项按调用方给的基准日计算（见各清单注释）
    overdueDays: row.status === 'done' ? 0 : overdueDays(row.dueDate, base)
  }
}

/** 汇总统计（全部基于现有表，时间列取 substr(...,1,10) 的本地日期部分） */
function buildStats(weekStart: string, weekEnd: string, todayText: string): WeeklyReviewStats {
  // 上周新增：created_at 的日期部分落在区间内（软删的待办不计入）
  const createdCount = count(
    `SELECT COUNT(*) FROM todos
     WHERE deleted_at IS NULL AND substr(created_at, 1, 10) BETWEEN @weekStart AND @weekEnd`,
    { weekStart, weekEnd }
  )

  // 上周完成：done_at 的日期部分落在区间内
  const completedCount = count(
    `SELECT COUNT(*) FROM todos
     WHERE deleted_at IS NULL AND done_at IS NOT NULL
       AND substr(done_at, 1, 10) BETWEEN @weekStart AND @weekEnd`,
    { weekStart, weekEnd }
  )

  // 上周到期未完成（近似口径）：截止日期在该周内，且到周末仍未完成
  //   —— status 仍非 done，或 done_at 日期晚于周末；已取消不计。
  const overdueCount = count(
    `SELECT COUNT(*) FROM todos
     WHERE deleted_at IS NULL AND status <> 'cancelled'
       AND due_date IS NOT NULL AND due_date <> ''
       AND due_date BETWEEN @weekStart AND @weekEnd
       AND (status <> 'done' OR (done_at IS NOT NULL AND substr(done_at, 1, 10) > @weekEnd))`,
    { weekStart, weekEnd }
  )

  // 截至今天仍逾期：due_date 早于今天且仍未完成
  const stillOverdueCount = count(
    `SELECT COUNT(*) FROM todos
     WHERE deleted_at IS NULL AND status IN ('pending', 'in_progress')
       AND due_date IS NOT NULL AND due_date <> ''
       AND due_date < @today`,
    { today: todayText }
  )

  // 未完成总数：全部未完成待办（不限日期）
  const openCount = count(
    `SELECT COUNT(*) FROM todos
     WHERE deleted_at IS NULL AND status IN ('pending', 'in_progress')`
  )

  // 上周完成的里程碑：actual_date 落在区间内
  const doneStageCount = count(
    `SELECT COUNT(*) FROM project_stages
     WHERE deleted_at IS NULL AND status = 'done'
       AND actual_date IS NOT NULL AND actual_date BETWEEN @weekStart AND @weekEnd`,
    { weekStart, weekEnd }
  )

  // 上周回款：payments 没有「每笔收款流水」，只保留实际回款日期 actual_date 与累计 received_amount。
  // 因此以「actual_date 落在上周」+ 当前累计已收金额近似，无法还原同节点内部分次回款的先后。
  const paymentStat = get<PaymentStatRow>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(received_amount), 0) AS amount
     FROM payments
     WHERE deleted_at IS NULL AND received_amount > 0
       AND actual_date IS NOT NULL AND actual_date <> ''
       AND actual_date BETWEEN @weekStart AND @weekEnd`,
    { weekStart, weekEnd }
  )

  return {
    createdCount,
    completedCount,
    overdueCount,
    stillOverdueCount,
    openCount,
    doneStageCount,
    receivedAmount: paymentStat?.amount ?? 0,
    receivedPaymentCount: paymentStat?.n ?? 0
  }
}

/** 按项目汇总：完成数取上周完成的待办，未完成数取当前全部未完成待办 */
function buildByProject(weekStart: string, weekEnd: string): WeeklyReviewProjectRow[] {
  const rows = all<{ projectId: number; projectName: string | null; completed: number; open: number }>(
    `SELECT t.project_id AS projectId,
            p.name AS projectName,
            SUM(CASE WHEN t.done_at IS NOT NULL AND substr(t.done_at, 1, 10) BETWEEN @weekStart AND @weekEnd
                     THEN 1 ELSE 0 END) AS completed,
            SUM(CASE WHEN t.status IN ('pending', 'in_progress') THEN 1 ELSE 0 END) AS open
     FROM todos t
     LEFT JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
     WHERE t.deleted_at IS NULL
     GROUP BY t.project_id
     ORDER BY completed DESC, open DESC, projectId ASC`,
    { weekStart, weekEnd }
  )
  // 在 JS 侧过滤掉既无完成也无未完成的空项目行（避免依赖 SQLite 对别名的 HAVING 支持）
  return rows
    .filter((row) => row.completed > 0 || row.open > 0)
    .map((row) => ({
      projectId: row.projectId,
      projectName: row.projectName ?? `已删除项目 #${row.projectId}`,
      completed: row.completed,
      open: row.open
    }))
}

/** 本周复盘数据；显式 weekStart 时复盘该周，否则默认复盘上周 */
export function getWeeklyReview(query: WeeklyReviewQuery = {}): WeeklyReviewData {
  const thisMonday = normalizeWeekStart(today())
  const weekStart =
    query.weekStart === undefined || query.weekStart.trim() === ''
      ? addDays(thisMonday, -7)
      : normalizeWeekStart(query.weekStart)
  const weekEnd = addDays(weekStart, 6)
  const todayText = today()

  const completedRows = all<TodoRow>(
    `${TODO_SELECT}
     WHERE t.deleted_at IS NULL AND t.done_at IS NOT NULL
       AND substr(t.done_at, 1, 10) BETWEEN @weekStart AND @weekEnd
     ${TODO_ORDER}`,
    { weekStart, weekEnd }
  )

  // 上周未完成清单：截止日期在该周内且现在仍未完成（已取消不算）。
  // 逾期天数以「周末」为基准，反映这一周内拖了多久（与「仍逾期」清单的今天基准不同）。
  const unfinishedRows = all<TodoRow>(
    `${TODO_SELECT}
     WHERE t.deleted_at IS NULL AND t.status IN ('pending', 'in_progress')
       AND t.due_date IS NOT NULL AND t.due_date <> ''
       AND t.due_date BETWEEN @weekStart AND @weekEnd
     ${TODO_ORDER}`,
    { weekStart, weekEnd }
  )

  // 截至今天仍逾期：逾期天数以今天为基准
  const overdueRows = all<TodoRow>(
    `${TODO_SELECT}
     WHERE t.deleted_at IS NULL AND t.status IN ('pending', 'in_progress')
       AND t.due_date IS NOT NULL AND t.due_date <> ''
       AND t.due_date < @today
     ${TODO_ORDER}`,
    { today: todayText }
  )

  const reminderGenerated =
    count('SELECT COUNT(*) FROM reminders WHERE dedupe_key = @key', {
      key: `${WEEKLY_REVIEW_KEY_PREFIX}${weekStart}`
    }) > 0

  return {
    weekStart,
    weekEnd,
    reminderGenerated,
    stats: buildStats(weekStart, weekEnd, todayText),
    completed: completedRows.map((row) => mapTodo(row, weekEnd)),
    unfinished: unfinishedRows.map((row) => mapTodo(row, weekEnd)),
    overdue: overdueRows.map((row) => mapTodo(row, todayText)),
    byProject: buildByProject(weekStart, weekEnd)
  }
}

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

/**
 * 周一 09:00 之后生成「上周复盘」提醒（tick 每 5 分钟调用一次，靠 dedupe_key 幂等）。
 *
 * @param day 调度器传入的本地日期 YYYY-MM-DD
 * @returns 本次新写入的提醒；未到生成条件或已生成过则返回 null
 */
export function maybeGenerateWeeklyReview(day: string): ReminderItem | null {
  if (!isValidDateStr(day)) return null
  const date = dayjs(day)
  // 只在周一生成
  if (date.day() !== 1) return null

  const nine = date.hour(9).minute(0).second(0).millisecond(0)
  if (Date.now() < nine.valueOf()) return null

  // 复盘对象 = 上周（本周一 - 7 天）
  const reviewWeekStart = addDays(normalizeWeekStart(day), -7)
  const dedupeKey = `${WEEKLY_REVIEW_KEY_PREFIX}${reviewWeekStart}`

  // 先查一次去重键，已生成则直接返回，避免每次 tick 都做整套统计
  const exists = count('SELECT COUNT(*) FROM reminders WHERE dedupe_key = @key', { key: dedupeKey }) > 0
  if (exists) return null

  const data = getWeeklyReview({ weekStart: reviewWeekStart })

  // 上周没有任何可复盘内容时不生成提醒：没有新增/完成/逾期待办，也没有待办、里程碑或回款事件，
  // 避免每周一推送一条「完成 0 项 · 逾期 0 项 · 未完成 0 项」的空通知。
  const stats = data.stats
  const hasReviewContent =
    stats.createdCount > 0 ||
    stats.completedCount > 0 ||
    stats.overdueCount > 0 ||
    stats.stillOverdueCount > 0 ||
    stats.openCount > 0 ||
    stats.doneStageCount > 0 ||
    stats.receivedPaymentCount > 0
  if (!hasReviewContent) return null

  const weekStartText = data.weekStart.slice(5)
  const weekEndText = data.weekEnd.slice(5)
  const title = `上周复盘（${weekStartText} ~ ${weekEndText}）`
  const rawBody = `完成 ${data.stats.completedCount} 项 · 逾期 ${data.stats.overdueCount} 项 · 未完成 ${data.unfinished.length} 项，点击查看复盘`
  const body = rawBody.length > 60 ? `${rawBody.slice(0, 59)}…` : rawBody
  const ts = nowIso()

  const result = run(
    `INSERT OR IGNORE INTO reminders
       (dedupe_key, ref_type, ref_id, project_id, title, body, level, status, scheduled_for, created_at, updated_at)
     VALUES
       (@dedupeKey, 'system', NULL, NULL, @title, @body, 'info', 'unread', @scheduledFor, @ts, @ts)`,
    { dedupeKey, title, body, scheduledFor: day, ts }
  )
  if (result.changes !== 1) return null

  // reminders 行映射：reminder.service 未导出内部映射，这里按需最小查询（字段与 REMINDER_SELECT 一致）
  const row = get<ReminderRow>(
    `SELECT r.id, r.dedupe_key, r.ref_type, r.ref_id, r.project_id, p.name AS project_name,
            r.title, r.body, r.level, r.status, r.scheduled_for, r.read_at, r.toast_shown_at, r.created_at
     FROM reminders r
     LEFT JOIN projects p ON p.id = r.project_id
     WHERE r.dedupe_key = @key`,
    { key: dedupeKey }
  )
  if (!row) return null

  writeLog({
    action: 'weeklyReview.generate',
    entityType: 'system',
    summary: `生成每周复盘提醒：${title}`,
    detail: { weekStart: data.weekStart, weekEnd: data.weekEnd, dedupeKey }
  })
  return mapReminder(row)
}

interface ExportColumn {
  key: string
  header: string
  width: number
  type?: 'text' | 'money' | 'int'
}

function displayWidth(value: string): number {
  let width = 0
  for (const ch of value) width += ch.charCodeAt(0) > 255 ? 2 : 1
  return width
}

function autoWidth(column: ExportColumn, rows: Array<Record<string, string | number | null>>): number {
  let width = displayWidth(column.header) + 4
  for (const row of rows.slice(0, 300)) {
    const value = row[column.key]
    if (value === null || value === undefined) continue
    const measured = displayWidth(String(value))
    if (measured > width) width = measured
  }
  return Math.min(Math.max(width, column.width), 46)
}

function fillSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  columns: ExportColumn[],
  rows: Array<Record<string, string | number | null>>
): ExcelJS.Worksheet {
  const sheet = workbook.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: 1 }],
    properties: { defaultRowHeight: 20 }
  })
  sheet.columns = columns.map((column) => ({
    header: column.header,
    key: column.key,
    width: autoWidth(column, rows)
  }))

  const headerRow = sheet.getRow(1)
  headerRow.height = 26
  headerRow.font = { bold: true, size: 11, color: { argb: 'FF1F2329' } }
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F5FA' } }
  headerRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
  headerRow.eachCell((cell) => {
    cell.border = { bottom: { style: 'thin', color: { argb: 'FFD9DEE7' } } }
  })
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } }

  for (const row of rows) {
    const added = sheet.addRow(row)
    added.alignment = { vertical: 'middle' }
    columns.forEach((column, index) => {
      const cell = added.getCell(index + 1)
      if (column.type === 'money') cell.numFmt = '#,##0.00'
      if (column.type === 'int') cell.numFmt = '0'
    })
  }
  return sheet
}

type ExportRow = Record<string, string | number | null>

/**
 * 导出每周复盘 Excel（3 个工作表：概览 / 上周完成 / 未完成与逾期）。
 * 金额列为「元」数值列（分 / 100），日期列写文本，表头加粗浅灰底，首行冻结。
 */
export async function exportWeeklyReviewExcel(
  input: ExportWeeklyReviewInput,
  targetPath: string
): Promise<ExportReportResult> {
  try {
    const data = getWeeklyReview({ weekStart: input.weekStart })
    const workbook = new ExcelJS.Workbook()
    workbook.creator = '项目管家'
    workbook.created = new Date()
    workbook.modified = new Date()

    // 1) 概览
    const overviewRows: ExportRow[] = [
      { item: '复盘周期', value: `${data.weekStart} ~ ${data.weekEnd}` },
      { item: '上周新增待办', value: data.stats.createdCount },
      { item: '上周完成待办', value: data.stats.completedCount },
      { item: '上周到期未完成', value: data.stats.overdueCount },
      { item: '当前仍逾期', value: data.stats.stillOverdueCount },
      { item: '未完成总数', value: data.stats.openCount },
      { item: '上周完成里程碑', value: data.stats.doneStageCount },
      { item: '上周回款金额（元）', value: fenToYuanNumber(data.stats.receivedAmount) },
      { item: '上周回款笔数', value: data.stats.receivedPaymentCount }
    ]
    const overviewColumns: ExportColumn[] = [
      { key: 'item', header: '统计项', width: 22 },
      { key: 'value', header: '数值', width: 26 }
    ]
    const overviewSheet = fillSheet(workbook, '概览', overviewColumns, overviewRows)
    // 回款金额行（第 9 行）单独套用金额格式，便于 Excel 中识别为数值（元）
    overviewSheet.getCell('B9').numFmt = '#,##0.00'

    // 2) 上周完成
    const completedRows: ExportRow[] = data.completed.map((todo) => ({
      title: todo.title,
      project: todo.projectName ?? '—',
      priority: `${todo.priority} ${TodoPriority[todo.priority]}`,
      doneAt: formatDateTime(todo.doneAt)
    }))
    const completedColumns: ExportColumn[] = [
      { key: 'title', header: '待办标题', width: 36 },
      { key: 'project', header: '项目', width: 20 },
      { key: 'priority', header: '优先级', width: 16 },
      { key: 'doneAt', header: '完成时间', width: 20 }
    ]
    fillSheet(workbook, '上周完成', completedColumns, completedRows)

    // 3) 未完成与逾期（合并上周未完成与当前仍逾期，按 id 去重）
    const merged = new Map<number, WeeklyReviewTodo>()
    for (const todo of data.unfinished) merged.set(todo.id, todo)
    for (const todo of data.overdue) merged.set(todo.id, todo)
    const pendingRows: ExportRow[] = [...merged.values()]
      .sort((a, b) => {
        if (a.priority !== b.priority) return a.priority < b.priority ? -1 : 1
        return (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31')
      })
      .map((todo) => ({
        title: todo.title,
        project: todo.projectName ?? '—',
        priority: `${todo.priority} ${TodoPriority[todo.priority]}`,
        dueDate: todo.dueDate ?? '—',
        overdueDays: todo.overdueDays,
        status: TodoStatus[todo.status]
      }))
    const pendingColumns: ExportColumn[] = [
      { key: 'title', header: '待办标题', width: 36 },
      { key: 'project', header: '项目', width: 20 },
      { key: 'priority', header: '优先级', width: 16 },
      { key: 'dueDate', header: '截止日期', width: 14 },
      { key: 'overdueDays', header: '逾期天数', width: 12, type: 'int' },
      { key: 'status', header: '状态', width: 12 }
    ]
    fillSheet(workbook, '未完成与逾期', pendingColumns, pendingRows)

    await workbook.xlsx.writeFile(targetPath)
    return {
      path: targetPath,
      rows: overviewRows.length + completedRows.length + pendingRows.length,
      sheets: workbook.worksheets.map((sheet) => sheet.name)
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    const message = error instanceof Error ? error.message : String(error)
    throw new AppError('E_UNKNOWN', '导出复盘失败', message)
  }
}

export { WEEKLY_REVIEW_KEY_PREFIX }
