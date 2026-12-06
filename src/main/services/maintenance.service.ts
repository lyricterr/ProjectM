/**
 * 维保服务（商务域 D / M4 T4-03、T4-04）。
 *
 * 口径（docs/02 §2.4、docs/05 U-08）：
 * - 维保周期存 start_date / end_date / scope / manual_status，派生状态不落库：
 *   remain = end_date - 今天；> 30 有效、1–30 即将到期、<= 0 已到期；手动结束/已续保 → 已结束；
 * - 同一项目多周期时，start_date 最大者为「当前周期」；
 * - 维保记录存 maintenance_logs（日期/内容/经办人/工时/备注），工时以小时为单位；
 * - 当前表结构没有 times_total / times_used / next_date 字段，次数以记录条数 ticketCount 派生。
 */
import { all, count, get, insert, run } from '@main/db'
import { withTx } from '@main/db/connection'
import { AppError } from '@shared/types/result'
import type { MaintenanceDerivedStatus, MaintenanceManualStatus } from '@shared/enums'
import type {
  AddTicketInput,
  CreateMaintenanceInput,
  MaintenanceItem,
  MaintenanceListQuery,
  MaintenanceOverview,
  MaintenanceTicket,
  RenewMaintenanceInput,
  UpdateMaintenanceInput,
  UpdateTicketInput
} from '@shared/types/maintenance'
import { addDays, addMonths, diffDays, isValidDateStr, nowIso, today } from '@shared/utils/date'

const MAX_TEXT = 200
const MAX_NOTE = 500

interface MaintenanceRow {
  id: number
  projectId: number
  projectName: string
  startDate: string
  endDate: string
  scope: string | null
  autoRenew: number
  note: string | null
  manualStatus: MaintenanceManualStatus
  deletedAt: string | null
  ticketCount: number
}

interface TicketRow {
  id: number
  maintenanceId: number
  projectId: number
  projectName: string
  date: string
  summary: string
  handler: string | null
  hours: number | null
  note: string | null
  deletedAt: string | null
}

const SELECT_MAINTENANCE = `
SELECT m.id, m.project_id AS projectId, pr.name AS projectName, m.start_date AS startDate,
       m.end_date AS endDate, m.scope, m.auto_renew AS autoRenew, m.note,
       m.manual_status AS manualStatus, m.deleted_at AS deletedAt,
       (SELECT COUNT(*) FROM maintenance_logs ml
         WHERE ml.maintenance_id = m.id AND ml.deleted_at IS NULL) AS ticketCount
FROM maintenances m
JOIN projects pr ON pr.id = m.project_id
`

const SELECT_TICKET = `
SELECT ml.id, ml.maintenance_id AS maintenanceId, ml.project_id AS projectId, pr.name AS projectName,
       ml.date, ml.summary, ml.handler, ml.hours, ml.note, ml.deleted_at AS deletedAt
FROM maintenance_logs ml
JOIN maintenances m ON m.id = ml.maintenance_id
JOIN projects pr ON pr.id = ml.project_id
`

function assertDate(value: string | null | undefined, label: string): void {
  if (!value) throw new AppError('E_VALIDATION', `${label}不能为空`)
  if (!isValidDateStr(value)) throw new AppError('E_VALIDATION', `${label}格式不正确（应为 YYYY-MM-DD）`)
}

function assertRange(startDate: string, endDate: string): void {
  if (endDate < startDate) throw new AppError('E_VALIDATION', '结束日期不能早于开始日期')
}

function assertText(value: string, label: string, max: number): string {
  const trimmed = value.trim()
  if (!trimmed) throw new AppError('E_VALIDATION', `${label}不能为空`)
  if (trimmed.length > max) throw new AppError('E_VALIDATION', `${label}不能超过 ${max} 个字符`)
  return trimmed
}

function assertOptionalText(value: string | null | undefined, label: string, max: number): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > max) throw new AppError('E_VALIDATION', `${label}不能超过 ${max} 个字符`)
  return trimmed
}

function assertHours(hours: number | null | undefined): number | null {
  if (hours === null || hours === undefined) return null
  if (!Number.isFinite(hours) || hours < 0 || hours > 10000) {
    throw new AppError('E_VALIDATION', '工时需为 0～10000 之间的数字')
  }
  return Math.round(hours * 100) / 100
}

function getProjectRef(projectId: number): { id: number; name: string } {
  const row = get<{ id: number; name: string }>(
    'SELECT id, name FROM projects WHERE id = @id AND deleted_at IS NULL',
    { id: projectId }
  )
  if (!row) throw new AppError('E_NOT_FOUND', '项目不存在或已被删除')
  return row
}

function deriveStatus(row: Pick<MaintenanceRow, 'manualStatus' | 'endDate'>, remainDays: number): {
  status: MaintenanceDerivedStatus
  label: string
} {
  if (row.manualStatus === 'renewed') return { status: 'ended', label: '已续保' }
  if (row.manualStatus === 'ended') return { status: 'ended', label: '已结束' }
  if (remainDays > 30) return { status: 'valid', label: '有效' }
  if (remainDays >= 1) return { status: 'expiring', label: '即将到期' }
  return { status: 'expired', label: '已到期' }
}

interface DecorateOptions {
  base: string
  currentIds: Set<number>
}

/** 计算当前周期 id（每个项目 start_date 最大者） */
function resolveCurrentIds(rows: MaintenanceRow[]): Set<number> {
  const latest = new Map<number, MaintenanceRow>()
  for (const row of rows) {
    const cur = latest.get(row.projectId)
    if (!cur || row.startDate > cur.startDate || (row.startDate === cur.startDate && row.id > cur.id)) {
      latest.set(row.projectId, row)
    }
  }
  return new Set(Array.from(latest.values()).map((row) => row.id))
}

function decorate(row: MaintenanceRow, options: DecorateOptions): MaintenanceItem {
  const remainDays = diffDays(row.endDate, options.base)
  const { status, label } = deriveStatus(row, remainDays)
  return {
    id: row.id,
    projectId: row.projectId,
    projectName: row.projectName,
    startDate: row.startDate,
    endDate: row.endDate,
    scope: row.scope,
    autoRenew: row.autoRenew === 1,
    note: row.note,
    manualStatus: row.manualStatus,
    derivedStatus: status,
    derivedStatusLabel: label,
    remainDays,
    ticketCount: row.ticketCount,
    isCurrent: options.currentIds.has(row.id),
    deletedAt: row.deletedAt
  }
}

function sortItems(items: MaintenanceItem[]): MaintenanceItem[] {
  return items.sort((a, b) => {
    const aEnded = a.derivedStatus === 'ended' ? 1 : 0
    const bEnded = b.derivedStatus === 'ended' ? 1 : 0
    if (aEnded !== bEnded) return aEnded - bEnded
    if (a.remainDays !== b.remainDays) return a.remainDays - b.remainDays
    return a.id - b.id
  })
}

function getMaintenanceRow(id: number): MaintenanceRow {
  const row = get<MaintenanceRow>(`${SELECT_MAINTENANCE} WHERE m.id = @id AND m.deleted_at IS NULL`, { id })
  if (!row) throw new AppError('E_NOT_FOUND', '维保周期不存在或已被删除')
  return row
}

function getMaintenanceItem(id: number, base: string = today()): MaintenanceItem {
  const row = getMaintenanceRow(id)
  // 单条查询：同项目其它周期一起取出才能正确判定 isCurrent
  const siblings = all<MaintenanceRow>(
    `${SELECT_MAINTENANCE} WHERE m.project_id = @projectId AND m.deleted_at IS NULL`,
    { projectId: row.projectId }
  )
  const currentIds = resolveCurrentIds(siblings)
  return decorate(row, { base, currentIds })
}

/** 单条维保周期（供删除日志等场景使用） */
export function getMaintenance(id: number): MaintenanceItem {
  return getMaintenanceItem(id)
}

/**
 * 维保周期列表。
 * - 传 projectId：返回该项目全部周期（倒序 start_date）；
 * - 不传 projectId：每个项目只返回当前周期（start_date 最大）；
 * - dueWithin：按剩余天数上限过滤（含已逾期）；includeEnded=false 时排除已续保/手动结束。
 */
export function listMaintenances(query: MaintenanceListQuery = {}): MaintenanceItem[] {
  const base = today()
  const conds: string[] = ['m.deleted_at IS NULL', 'pr.deleted_at IS NULL']
  const params: Record<string, unknown> = {}

  if (query.projectId !== undefined) {
    conds.push('m.project_id = @projectId')
    params.projectId = query.projectId
  } else {
    conds.push(
      `m.id = (SELECT m2.id FROM maintenances m2
                WHERE m2.project_id = m.project_id AND m2.deleted_at IS NULL
                ORDER BY m2.start_date DESC, m2.id DESC LIMIT 1)`
    )
  }
  if (query.includeEnded === false) conds.push("m.manual_status = 'active'")

  const rows = all<MaintenanceRow>(
    `${SELECT_MAINTENANCE} WHERE ${conds.join(' AND ')} ORDER BY m.start_date DESC, m.id DESC`,
    params
  )
  const currentIds = resolveCurrentIds(rows)
  let items = rows.map((row) => decorate(row, { base, currentIds }))
  const dueWithin = query.dueWithin
  if (dueWithin) items = items.filter((item) => item.remainDays <= dueWithin)
  return sortItems(items)
}

/** 当前周期（start_date 倒序第一条），无则返回 null */
export function currentMaintenance(projectId: number): MaintenanceItem | null {
  const base = today()
  const row = get<MaintenanceRow>(
    `${SELECT_MAINTENANCE}
     WHERE m.project_id = @projectId AND m.deleted_at IS NULL
     ORDER BY m.start_date DESC, m.id DESC LIMIT 1`,
    { projectId }
  )
  if (!row) return null
  const siblings = all<MaintenanceRow>(
    `${SELECT_MAINTENANCE} WHERE m.project_id = @projectId AND m.deleted_at IS NULL`,
    { projectId }
  )
  return decorate(row, { base, currentIds: resolveCurrentIds(siblings) })
}

export function createMaintenance(input: CreateMaintenanceInput): MaintenanceItem {
  getProjectRef(input.projectId)
  assertDate(input.startDate, '开始日期')
  assertDate(input.endDate, '结束日期')
  assertRange(input.startDate, input.endDate)
  const scope = assertOptionalText(input.scope, '维保范围', MAX_TEXT)

  const ts = nowIso()
  const id = insert(
    `INSERT INTO maintenances
       (project_id, start_date, end_date, scope, auto_renew, note, manual_status, created_at, updated_at)
     VALUES
       (@projectId, @startDate, @endDate, @scope, @autoRenew, @note, 'active', @ts, @ts)`,
    {
      projectId: input.projectId,
      startDate: input.startDate,
      endDate: input.endDate,
      scope,
      autoRenew: input.autoRenew ? 1 : 0,
      note: assertOptionalText(input.note, '备注', MAX_NOTE),
      ts
    }
  )
  return getMaintenanceItem(id)
}

export function updateMaintenance(input: UpdateMaintenanceInput): MaintenanceItem {
  const current = getMaintenanceRow(input.id)
  const patch = input.patch
  const startDate = patch.startDate ?? current.startDate
  const endDate = patch.endDate ?? current.endDate
  assertDate(startDate, '开始日期')
  assertDate(endDate, '结束日期')
  assertRange(startDate, endDate)

  const manualStatus: MaintenanceManualStatus = patch.manualStatus ?? current.manualStatus
  const allowed: MaintenanceManualStatus[] = ['active', 'renewed', 'ended']
  if (!allowed.includes(manualStatus)) throw new AppError('E_VALIDATION', '维保状态不合法')

  run(
    `UPDATE maintenances SET start_date = @startDate, end_date = @endDate, scope = @scope,
       auto_renew = @autoRenew, note = @note, manual_status = @manualStatus, updated_at = @ts
     WHERE id = @id AND deleted_at IS NULL`,
    {
      id: input.id,
      startDate,
      endDate,
      scope: patch.scope !== undefined ? assertOptionalText(patch.scope, '维保范围', MAX_TEXT) : current.scope,
      autoRenew: patch.autoRenew !== undefined ? (patch.autoRenew ? 1 : 0) : current.autoRenew,
      note: patch.note !== undefined ? assertOptionalText(patch.note, '备注', MAX_NOTE) : current.note,
      manualStatus,
      ts: nowIso()
    }
  )
  return getMaintenanceItem(input.id)
}

/**
 * 续保：旧周期标记「已续保」，并复制生成新周期。
 * 默认新周期 start = 旧 end + 1 天，end = 新 start + 1 年 - 1 天，范围沿用旧周期。
 */
export function renewMaintenance(input: RenewMaintenanceInput): MaintenanceItem {
  const current = getMaintenanceRow(input.id)
  const startDate = input.startDate || addDays(current.endDate, 1)
  const endDate = input.endDate || addDays(addMonths(startDate, 12), -1)
  assertDate(startDate, '新周期开始日期')
  assertDate(endDate, '新周期结束日期')
  assertRange(startDate, endDate)

  const scope = input.scope !== undefined ? assertOptionalText(input.scope, '维保范围', MAX_TEXT) : current.scope
  const ts = nowIso()
  let newId = 0
  withTx(() => {
    run(
      "UPDATE maintenances SET manual_status = 'renewed', updated_at = @ts WHERE id = @id AND deleted_at IS NULL",
      { id: input.id, ts }
    )
    newId = insert(
      `INSERT INTO maintenances
         (project_id, start_date, end_date, scope, auto_renew, note, manual_status, created_at, updated_at)
       VALUES
         (@projectId, @startDate, @endDate, @scope, @autoRenew, @note, 'active', @ts, @ts)`,
      {
        projectId: current.projectId,
        startDate,
        endDate,
        scope,
        autoRenew: current.autoRenew,
        note: `由上一周期（${current.startDate} 至 ${current.endDate}）续保生成`,
        ts
      }
    )
  })
  return getMaintenanceItem(newId)
}

/** 软删维保周期（同事务软删其维保记录） */
export function deleteMaintenance(id: number): void {
  getMaintenanceRow(id)
  const ts = nowIso()
  withTx(() => {
    run('UPDATE maintenance_logs SET deleted_at = @ts, updated_at = @ts WHERE maintenance_id = @id AND deleted_at IS NULL', {
      id,
      ts
    })
    run('UPDATE maintenances SET deleted_at = @ts, updated_at = @ts WHERE id = @id AND deleted_at IS NULL', { id, ts })
  })
}

/** 维保总览（U-08 统计卡）：按每个项目的当前周期统计 */
export function maintenanceOverview(): MaintenanceOverview {
  const items = listMaintenances()
  const base = today().slice(0, 7)
  let validCount = 0
  let expiringCount = 0
  let expiredCount = 0
  let endedCount = 0
  let monthExpiringCount = 0
  for (const item of items) {
    if (item.derivedStatus === 'valid') validCount += 1
    else if (item.derivedStatus === 'expiring') expiringCount += 1
    else if (item.derivedStatus === 'expired') expiredCount += 1
    else endedCount += 1
    if (item.derivedStatus !== 'ended' && item.endDate.slice(0, 7) === base) monthExpiringCount += 1
  }
  const nearest = sortItems(items.filter((item) => item.derivedStatus !== 'ended')).slice(0, 5)
  return {
    total: items.length,
    validCount,
    expiringCount,
    expiredCount,
    endedCount,
    monthExpiringCount,
    nearest
  }
}

/**
 * 未来 N 天内到期（含已到期未续保）的当前周期，按剩余天数升序。
 * 供 E 组 scheduler 生成 30/7/1 天与逾期提醒；需要「仅未到期」时由调用方按 remainDays > 0 过滤。
 */
export function upcomingMaintenances(days: number): MaintenanceItem[] {
  const span = Math.trunc(days)
  if (!Number.isInteger(span) || span < 1 || span > 3650) {
    throw new AppError('E_VALIDATION', '查询天数需为 1～3650 的整数')
  }
  return listMaintenances().filter((item) => item.derivedStatus !== 'ended' && item.remainDays <= span)
}

function getTicketRow(id: number): TicketRow {
  const row = get<TicketRow>(`${SELECT_TICKET} WHERE ml.id = @id AND ml.deleted_at IS NULL AND m.deleted_at IS NULL`, {
    id
  })
  if (!row) throw new AppError('E_NOT_FOUND', '维保记录不存在或已被删除')
  return row
}

/** 维保记录列表（按项目；可选限定周期） */
export function listTickets(projectId: number, maintenanceId?: number): MaintenanceTicket[] {
  const params: Record<string, unknown> = { projectId }
  let extra = ''
  if (maintenanceId !== undefined) {
    extra = 'AND ml.maintenance_id = @maintenanceId'
    params.maintenanceId = maintenanceId
  }
  const rows = all<TicketRow>(
    `${SELECT_TICKET}
     WHERE ml.deleted_at IS NULL AND m.deleted_at IS NULL AND pr.deleted_at IS NULL
       AND ml.project_id = @projectId ${extra}
     ORDER BY ml.date DESC, ml.id DESC`,
    params
  )
  return rows.map((row) => ({
    id: row.id,
    maintenanceId: row.maintenanceId,
    projectId: row.projectId,
    projectName: row.projectName,
    date: row.date,
    summary: row.summary,
    handler: row.handler,
    hours: row.hours,
    note: row.note,
    deletedAt: row.deletedAt
  }))
}

export function addTicket(input: AddTicketInput): MaintenanceTicket {
  const period = getMaintenanceRow(input.maintenanceId)
  assertDate(input.date, '维保日期')
  const summary = assertText(input.summary, '维保内容', MAX_TEXT)
  const handler = assertOptionalText(input.handler, '经办人', 50)
  const hours = assertHours(input.hours)
  const note = assertOptionalText(input.note, '备注', MAX_NOTE)
  const ts = nowIso()
  const id = insert(
    `INSERT INTO maintenance_logs
       (maintenance_id, project_id, date, summary, handler, hours, note, created_at, updated_at)
     VALUES
       (@maintenanceId, @projectId, @date, @summary, @handler, @hours, @note, @ts, @ts)`,
    {
      maintenanceId: input.maintenanceId,
      projectId: period.projectId,
      date: input.date,
      summary,
      handler,
      hours,
      note,
      ts
    }
  )
  return mapTicket(getTicketRow(id))
}

function mapTicket(row: TicketRow): MaintenanceTicket {
  return {
    id: row.id,
    maintenanceId: row.maintenanceId,
    projectId: row.projectId,
    projectName: row.projectName,
    date: row.date,
    summary: row.summary,
    handler: row.handler,
    hours: row.hours,
    note: row.note,
    deletedAt: row.deletedAt
  }
}

/** 单条维保记录（供删除日志等场景使用） */
export function getTicket(id: number): MaintenanceTicket {
  return mapTicket(getTicketRow(id))
}

export function updateTicket(input: UpdateTicketInput): MaintenanceTicket {
  const current = getTicketRow(input.id)
  const patch = input.patch
  const date = patch.date ?? current.date
  assertDate(date, '维保日期')
  const summary = patch.summary !== undefined ? assertText(patch.summary, '维保内容', MAX_TEXT) : current.summary
  run(
    `UPDATE maintenance_logs SET date = @date, summary = @summary, handler = @handler,
       hours = @hours, note = @note, updated_at = @ts
     WHERE id = @id AND deleted_at IS NULL`,
    {
      id: input.id,
      date,
      summary,
      handler: patch.handler !== undefined ? assertOptionalText(patch.handler, '经办人', 50) : current.handler,
      hours: patch.hours !== undefined ? assertHours(patch.hours) : current.hours,
      note: patch.note !== undefined ? assertOptionalText(patch.note, '备注', MAX_NOTE) : current.note,
      ts: nowIso()
    }
  )
  return mapTicket(getTicketRow(input.id))
}

export function deleteTicket(id: number): void {
  getTicketRow(id)
  const ts = nowIso()
  run('UPDATE maintenance_logs SET deleted_at = @ts, updated_at = @ts WHERE id = @id AND deleted_at IS NULL', { id, ts })
}

/** 供统计/别域使用：当前周期的记录数即为累计维保次数 */
export function ticketCountOf(maintenanceId: number): number {
  return count(
    'SELECT COUNT(*) FROM maintenance_logs WHERE maintenance_id = @maintenanceId AND deleted_at IS NULL',
    { maintenanceId }
  )
}
