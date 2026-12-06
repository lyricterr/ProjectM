/**
 * 报表与 Excel 导出服务（T6-02 / 05 U-09）。
 *
 * 5 张台账：项目、收款、维保、待办、文件；另附资料齐全度汇总。
 * 约定：金额列转元且为数值单元格（可直接求和），日期列写文本（避免时区/序列号），
 * 首行冻结、自动筛选、列宽自适应、中文表头。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { all, get } from '@main/db'
import { FileStatus, InvoiceStatus, PaymentKind, PaymentStatus, ProjectStatus, TodoPriority, TodoStatus } from '@shared/enums'
import type { ExportReportKind, ExportReportsInput, ExportReportResult } from '@shared/types/dashboard'
import type {
  ReadinessCellState,
  ReadinessMatrix,
  ReadinessMatrixCell,
  ReadinessMatrixColumn,
  ReadinessMatrixGroup,
  ReadinessMatrixQuery,
  ReadinessMatrixRow
} from '@shared/types/readiness'
import { formatBp, fenToYuanNumber } from '@shared/utils/money'
import { nowIso } from '@shared/utils/date'
import { truncate } from '@shared/utils/text'
import { resolveInRoot, isRelUnder } from '@main/fs/pathGuard'
import { toLongPath } from '@main/fs/longPath'
import { writeLog } from '@main/services/oplog.service'
import { requireProjectRoot } from '@main/services/settings.service'

interface ExportFilter {
  projectId?: number
  from?: string
  to?: string
}

interface ReportColumn {
  key: string
  header: string
  type: 'text' | 'money' | 'int' | 'percent'
}

interface ReportDefinition {
  kind: ExportReportKind
  sheet: string
  title: string
  description: string
  columns: ReportColumn[]
  build: (filter: ExportFilter) => Array<Record<string, string | number | null>>
}

function textCell(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  return String(value)
}

function intCell(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null
}

function moneyCell(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? fenToYuanNumber(value) : null
}

function percentCell(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) / 100 : null
}

function makeFilter(filter: ExportFilter, dateColumn: string, dateIsDateTime = false): { where: string[]; params: Record<string, string | number> } {
  const where: string[] = []
  const params: Record<string, string | number> = {}
  if (filter.projectId) {
    where.push('x.project_id = @projectId')
    params.projectId = filter.projectId
  }
  const column = dateIsDateTime ? `substr(${dateColumn}, 1, 10)` : dateColumn
  if (filter.from) {
    where.push(`${column} >= @from`)
    params.from = filter.from
  }
  if (filter.to) {
    where.push(`${column} <= @to`)
    params.to = filter.to
  }
  return { where, params }
}

function joinWhere(parts: string[]): string {
  return parts.length > 0 ? `AND ${parts.join(' AND ')}` : ''
}

interface ProjectReportRow {
  id: number
  code: string
  name: string
  typeName: string | null
  clientName: string | null
  owner: string | null
  contractAmount: number
  status: string
  archived: number
  startDate: string | null
  endDate: string | null
  updatedAt: string
  stageTotal: number
  stageDone: number
  stageSkipped: number
}

function buildProjects(filter: ExportFilter): Array<Record<string, string | number | null>> {
  const projectFilter = filter.projectId ? 'AND p.id = @projectId' : ''
  const params: Record<string, number> = filter.projectId ? { projectId: filter.projectId } : {}
  const rows = all<ProjectReportRow>(
    `SELECT p.id AS id,
            p.code AS code,
            p.name AS name,
            t.name AS typeName,
            p.client_name AS clientName,
            p.owner AS owner,
            p.contract_amount AS contractAmount,
            p.status AS status,
            p.archived AS archived,
            p.start_date AS startDate,
            p.end_date AS endDate,
            p.updated_at AS updatedAt,
            (SELECT COUNT(*) FROM project_stages s WHERE s.project_id = p.id AND s.deleted_at IS NULL) AS stageTotal,
            (SELECT COUNT(*) FROM project_stages s WHERE s.project_id = p.id AND s.deleted_at IS NULL AND s.status = 'done') AS stageDone,
            (SELECT COUNT(*) FROM project_stages s WHERE s.project_id = p.id AND s.deleted_at IS NULL AND s.status = 'skipped') AS stageSkipped
     FROM projects p
     LEFT JOIN project_types t ON t.id = p.type_id
     WHERE p.deleted_at IS NULL ${projectFilter}
     ORDER BY p.archived ASC, p.updated_at DESC`,
    params
  )
  return rows.map((row) => {
    const denominator = row.stageTotal - row.stageSkipped
    return {
      code: row.code,
      name: row.name,
      typeName: textCell(row.typeName),
      clientName: textCell(row.clientName),
      owner: textCell(row.owner),
      contractAmount: moneyCell(row.contractAmount),
      progress: denominator > 0 ? percentCell(row.stageDone / denominator) : null,
      status: ProjectStatus[row.status as keyof typeof ProjectStatus] ?? row.status,
      archived: row.archived === 1 ? '是' : '否',
      startDate: textCell(row.startDate),
      endDate: textCell(row.endDate),
      updatedAt: textCell(row.updatedAt)
    }
  })
}

interface PaymentReportRow {
  projectName: string
  seq: number
  name: string
  kind: string
  amount: number
  receivedAmount: number
  ratioBp: number | null
  plannedDate: string | null
  actualDate: string | null
  status: string
  invoiceStatus: string
  note: string | null
}

function buildPayments(filter: ExportFilter): Array<Record<string, string | number | null>> {
  const { where, params } = makeFilter(filter, 'x.planned_date')
  const rows = all<PaymentReportRow>(
    `SELECT p.name AS projectName,
            pay.seq AS seq,
            pay.name AS name,
            pay.kind AS kind,
            pay.amount AS amount,
            pay.received_amount AS receivedAmount,
            pay.ratio_bp AS ratioBp,
            pay.planned_date AS plannedDate,
            pay.actual_date AS actualDate,
            pay.status AS status,
            pay.invoice_status AS invoiceStatus,
            pay.note AS note
     FROM payments x
     JOIN payments pay ON pay.id = x.id
     JOIN projects p ON p.id = pay.project_id
     WHERE pay.deleted_at IS NULL AND p.deleted_at IS NULL ${joinWhere(where)}
     ORDER BY p.name ASC, pay.seq ASC, pay.id ASC`,
    params
  )
  return rows.map((row) => ({
    projectName: row.projectName,
    seq: row.seq,
    name: row.name,
    kind: PaymentKind[row.kind as keyof typeof PaymentKind] ?? row.kind,
    amount: moneyCell(row.amount),
    receivedAmount: moneyCell(row.receivedAmount),
    outstanding: moneyCell(row.amount - row.receivedAmount),
    ratio: row.ratioBp === null ? null : formatBp(row.ratioBp),
    plannedDate: textCell(row.plannedDate),
    actualDate: textCell(row.actualDate),
    status: PaymentStatus[row.status as keyof typeof PaymentStatus] ?? row.status,
    invoiceStatus: InvoiceStatus[row.invoiceStatus as keyof typeof InvoiceStatus] ?? row.invoiceStatus,
    note: textCell(row.note)
  }))
}

interface MaintenanceReportRow {
  projectName: string
  startDate: string
  endDate: string
  scope: string | null
  autoRenew: number
  manualStatus: string
  note: string | null
}

function buildMaintenances(filter: ExportFilter): Array<Record<string, string | number | null>> {
  const { where, params } = makeFilter(filter, 'x.end_date')
  const rows = all<MaintenanceReportRow>(
    `SELECT p.name AS projectName,
            m.start_date AS startDate,
            m.end_date AS endDate,
            m.scope AS scope,
            m.auto_renew AS autoRenew,
            m.manual_status AS manualStatus,
            m.note AS note
     FROM maintenances x
     JOIN maintenances m ON m.id = x.id
     JOIN projects p ON p.id = m.project_id
     WHERE m.deleted_at IS NULL AND p.deleted_at IS NULL ${joinWhere(where)}
     ORDER BY m.end_date ASC, p.name ASC`,
    params
  )
  const today = new Date()
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  return rows.map((row) => {
    const remainDays = Math.round((new Date(`${row.endDate}T00:00:00`).getTime() - new Date(`${todayStr}T00:00:00`).getTime()) / 86400000)
    const manualEnded = row.manualStatus === 'ended'
    const derived = manualEnded ? '已结束' : remainDays < 0 ? '已到期' : remainDays <= 30 ? '即将到期' : '有效'
    return {
      projectName: row.projectName,
      startDate: textCell(row.startDate),
      endDate: textCell(row.endDate),
      scope: textCell(row.scope),
      autoRenew: row.autoRenew === 1 ? '是' : '否',
      remainDays: Number.isFinite(remainDays) ? remainDays : null,
      derived,
      note: textCell(row.note)
    }
  })
}

interface TodoReportRow {
  projectName: string
  title: string
  priority: string
  status: string
  dueDate: string | null
  overdueDays: number
  pinned: number
  createdAt: string
  doneAt: string | null
  detail: string | null
}

function buildTodos(filter: ExportFilter): Array<Record<string, string | number | null>> {
  const { where, params } = makeFilter(filter, 'x.due_date')
  const rows = all<TodoReportRow>(
    `SELECT p.name AS projectName,
            t.title AS title,
            t.priority AS priority,
            t.status AS status,
            t.due_date AS dueDate,
            CASE
              WHEN t.due_date IS NOT NULL AND t.status IN ('pending', 'in_progress')
                AND t.due_date < date('now', 'localtime')
                THEN CAST(julianday(date('now', 'localtime')) - julianday(t.due_date) AS INTEGER)
              ELSE 0
            END AS overdueDays,
            t.pinned AS pinned,
            t.created_at AS createdAt,
            t.done_at AS doneAt,
            t.detail AS detail
     FROM todos x
     JOIN todos t ON t.id = x.id
     JOIN projects p ON p.id = t.project_id
     WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL ${joinWhere(where)}
     ORDER BY t.status ASC, COALESCE(t.due_date, '9999-12-31') ASC, t.priority ASC`,
    params
  )
  return rows.map((row) => ({
    projectName: row.projectName,
    title: row.title,
    priority: TodoPriority[row.priority as keyof typeof TodoPriority] ?? row.priority,
    status: TodoStatus[row.status as keyof typeof TodoStatus] ?? row.status,
    dueDate: textCell(row.dueDate),
    overdueDays: row.overdueDays,
    pinned: row.pinned === 1 ? '是' : '否',
    createdAt: textCell(row.createdAt),
    doneAt: textCell(row.doneAt),
    detail: textCell(row.detail)
  }))
}

interface FileReportRow {
  projectName: string
  relDir: string
  name: string
  ext: string
  size: number
  mtime: string | null
  status: string
  tags: string | null
  note: string | null
}

function buildDocuments(filter: ExportFilter): Array<Record<string, string | number | null>> {
  const { where, params } = makeFilter(filter, 'x.mtime', true)
  const rows = all<FileReportRow>(
    `SELECT p.name AS projectName,
            f.rel_dir AS relDir,
            f.name AS name,
            f.ext AS ext,
            f.size AS size,
            f.mtime AS mtime,
            f.status AS status,
            (SELECT group_concat(tg.name, '、') FROM file_tags ft
              JOIN tags tg ON tg.id = ft.tag_id WHERE ft.file_id = f.id) AS tags,
            f.note AS note
     FROM files x
     JOIN files f ON f.id = x.id
     JOIN projects p ON p.id = f.project_id
     WHERE f.deleted_at IS NULL AND p.deleted_at IS NULL ${joinWhere(where)}
     ORDER BY p.name ASC, f.rel_dir ASC, f.name ASC`,
    params
  )
  return rows.map((row) => ({
    projectName: row.projectName,
    relDir: textCell(row.relDir) ?? '/',
    name: row.name,
    ext: textCell(row.ext),
    size: row.size,
    mtime: textCell(row.mtime),
    status: FileStatus[row.status as keyof typeof FileStatus] ?? row.status,
    tags: textCell(row.tags),
    note: textCell(row.note)
  }))
}

interface ReadinessProjectRow {
  id: number
  name: string
  typeName: string | null
}

interface ReadinessNodeRow {
  projectId: number
  name: string
  relPath: string
}

interface ReadinessFileRow {
  projectId: number
  relPath: string
}

function buildReadiness(filter: ExportFilter): Array<Record<string, string | number | null>> {
  const projectFilter = filter.projectId ? 'AND p.id = @projectId' : ''
  const params = filter.projectId ? { projectId: filter.projectId } : {}
  const projects = all<ReadinessProjectRow>(
    `SELECT p.id AS id, p.name AS name, t.name AS typeName
     FROM projects p LEFT JOIN project_types t ON t.id = p.type_id
     WHERE p.deleted_at IS NULL AND p.archived = 0 ${projectFilter}
     ORDER BY p.name ASC`,
    params
  )
  if (projects.length === 0) return []
  const nodes = all<ReadinessNodeRow>(
    `SELECT project_id AS projectId, name AS name, rel_path AS relPath
     FROM project_doc_nodes WHERE required = 1 ORDER BY seq ASC, id ASC`
  )
  const files = all<ReadinessFileRow>(
    `SELECT project_id AS projectId, rel_path AS relPath
     FROM files WHERE deleted_at IS NULL AND status = 'ok'`
  )
  const nodesByProject = new Map<number, ReadinessNodeRow[]>()
  for (const node of nodes) {
    const list = nodesByProject.get(node.projectId) ?? []
    list.push(node)
    nodesByProject.set(node.projectId, list)
  }
  const filesByProject = new Map<number, string[]>()
  for (const file of files) {
    const list = filesByProject.get(file.projectId) ?? []
    list.push(file.relPath)
    filesByProject.set(file.projectId, list)
  }
  return projects.map((project) => {
    const required = nodesByProject.get(project.id) ?? []
    const paths = filesByProject.get(project.id) ?? []
    const missing: string[] = []
    let ready = 0
    for (const node of required) {
      const hit = paths.some((relPath) => relPath === node.relPath || relPath.startsWith(`${node.relPath}/`))
      if (hit) ready += 1
      else missing.push(node.name)
    }
    return {
      projectName: project.name,
      typeName: textCell(project.typeName),
      requiredTotal: required.length,
      readyCount: ready,
      readyPct: required.length > 0 ? percentCell(ready / required.length) : null,
      missing: missing.length > 0 ? truncate(missing.join('、'), 120) : ''
    }
  })
}

const PROJECT_COLUMNS: ReportColumn[] = [
  { key: 'code', header: '项目编号', type: 'text' },
  { key: 'name', header: '项目名称', type: 'text' },
  { key: 'typeName', header: '项目类型', type: 'text' },
  { key: 'clientName', header: '甲方名称', type: 'text' },
  { key: 'owner', header: '负责人', type: 'text' },
  { key: 'contractAmount', header: '合同金额（元）', type: 'money' },
  { key: 'progress', header: '进度（%）', type: 'percent' },
  { key: 'status', header: '项目状态', type: 'text' },
  { key: 'archived', header: '是否归档', type: 'text' },
  { key: 'startDate', header: '开始日期', type: 'text' },
  { key: 'endDate', header: '结束日期', type: 'text' },
  { key: 'updatedAt', header: '最后更新', type: 'text' }
]

const PAYMENT_COLUMNS: ReportColumn[] = [
  { key: 'projectName', header: '项目名称', type: 'text' },
  { key: 'seq', header: '序号', type: 'int' },
  { key: 'name', header: '节点名称', type: 'text' },
  { key: 'kind', header: '收款类型', type: 'text' },
  { key: 'amount', header: '节点金额（元）', type: 'money' },
  { key: 'receivedAmount', header: '已收金额（元）', type: 'money' },
  { key: 'outstanding', header: '未收金额（元）', type: 'money' },
  { key: 'ratio', header: '比例', type: 'text' },
  { key: 'plannedDate', header: '计划回款日期', type: 'text' },
  { key: 'actualDate', header: '实际回款日期', type: 'text' },
  { key: 'status', header: '收款状态', type: 'text' },
  { key: 'invoiceStatus', header: '开票状态', type: 'text' },
  { key: 'note', header: '备注', type: 'text' }
]

const MAINTENANCE_COLUMNS: ReportColumn[] = [
  { key: 'projectName', header: '项目名称', type: 'text' },
  { key: 'startDate', header: '维保开始', type: 'text' },
  { key: 'endDate', header: '维保结束', type: 'text' },
  { key: 'scope', header: '服务范围', type: 'text' },
  { key: 'autoRenew', header: '自动续保', type: 'text' },
  { key: 'remainDays', header: '剩余天数', type: 'int' },
  { key: 'derived', header: '维保状态', type: 'text' },
  { key: 'note', header: '备注', type: 'text' }
]

const TODO_COLUMNS: ReportColumn[] = [
  { key: 'projectName', header: '项目名称', type: 'text' },
  { key: 'title', header: '待办标题', type: 'text' },
  { key: 'priority', header: '优先级', type: 'text' },
  { key: 'status', header: '状态', type: 'text' },
  { key: 'dueDate', header: '截止日期', type: 'text' },
  { key: 'overdueDays', header: '逾期天数', type: 'int' },
  { key: 'pinned', header: '置顶', type: 'text' },
  { key: 'createdAt', header: '创建时间', type: 'text' },
  { key: 'doneAt', header: '完成时间', type: 'text' },
  { key: 'detail', header: '详情', type: 'text' }
]

const DOCUMENT_COLUMNS: ReportColumn[] = [
  { key: 'projectName', header: '项目名称', type: 'text' },
  { key: 'relDir', header: '所在目录', type: 'text' },
  { key: 'name', header: '文件名', type: 'text' },
  { key: 'ext', header: '扩展名', type: 'text' },
  { key: 'size', header: '大小（字节）', type: 'int' },
  { key: 'mtime', header: '修改时间', type: 'text' },
  { key: 'status', header: '状态', type: 'text' },
  { key: 'tags', header: '标签', type: 'text' },
  { key: 'note', header: '备注', type: 'text' }
]

const READINESS_COLUMNS: ReportColumn[] = [
  { key: 'projectName', header: '项目名称', type: 'text' },
  { key: 'typeName', header: '项目类型', type: 'text' },
  { key: 'requiredTotal', header: '必备分类数', type: 'int' },
  { key: 'readyCount', header: '已具备数', type: 'int' },
  { key: 'readyPct', header: '齐全度（%）', type: 'percent' },
  { key: 'missing', header: '缺失分类', type: 'text' }
]

export const REPORT_DEFINITIONS: ReportDefinition[] = [
  {
    kind: 'projects',
    sheet: '项目台账',
    title: '项目台账',
    description: '全部未删除项目，含进度、金额、状态与起止日期。',
    columns: PROJECT_COLUMNS,
    build: buildProjects
  },
  {
    kind: 'payments',
    sheet: '收款台账',
    title: '收款台账',
    description: '收款节点金额、已收/未收、计划与实际回款日期。',
    columns: PAYMENT_COLUMNS,
    build: buildPayments
  },
  {
    kind: 'maintenance',
    sheet: '维保台账',
    title: '维保台账',
    description: '维保周期、剩余天数与派生状态（已到期/即将到期/有效）。',
    columns: MAINTENANCE_COLUMNS,
    build: buildMaintenances
  },
  {
    kind: 'todos',
    sheet: '待办台账',
    title: '待办台账',
    description: '全部待办，含优先级、截止日期与逾期天数。',
    columns: TODO_COLUMNS,
    build: buildTodos
  },
  {
    kind: 'documents',
    sheet: '文件清单',
    title: '文件清单',
    description: '已归档文件清单，含目录、大小、状态与标签。',
    columns: DOCUMENT_COLUMNS,
    build: buildDocuments
  },
  {
    kind: 'readiness',
    sheet: '资料齐全度',
    title: '资料齐全度',
    description: '按项目必备分类统计的齐全度汇总与缺失分类。',
    columns: READINESS_COLUMNS,
    build: buildReadiness
  }
]

const REPORT_MAP = new Map<ExportReportKind, ReportDefinition>(REPORT_DEFINITIONS.map((item) => [item.kind, item]))

const VALID_KINDS: ExportReportKind[] = ['projects', 'payments', 'todos', 'maintenance', 'documents', 'readiness']

export function normalizeKinds(input: ExportReportsInput): ExportReportKind[] {
  const requested = Array.isArray(input.kinds) && input.kinds.length > 0 ? input.kinds : [input.kind]
  const unique: ExportReportKind[] = []
  for (const kind of requested) {
    if (VALID_KINDS.includes(kind) && !unique.includes(kind)) unique.push(kind)
  }
  if (unique.length === 0) unique.push('projects')
  return unique
}

/** 按显示宽度估算列宽（中文按 2 个字符计） */
function displayWidth(value: string): number {
  let width = 0
  for (const ch of value) width += ch.charCodeAt(0) > 255 ? 2 : 1
  return width
}

function columnWidth(column: ReportColumn, rows: Array<Record<string, string | number | null>>): number {
  let width = displayWidth(column.header) + 2
  const sample = rows.slice(0, 300)
  for (const row of sample) {
    const value = row[column.key]
    if (value === null || value === undefined) continue
    const widthOfValue = displayWidth(String(value))
    if (widthOfValue > width) width = widthOfValue
  }
  return Math.min(Math.max(width + 2, 10), 46)
}

function columnLetter(index: number): string {
  let num = index
  let letters = ''
  while (num > 0) {
    const remainder = (num - 1) % 26
    letters = String.fromCharCode(65 + remainder) + letters
    num = Math.floor((num - 1) / 26)
  }
  return letters
}

function uniqueSheetName(workbook: ExcelJS.Workbook, desired: string): string {
  const existing = new Set(workbook.worksheets.map((sheet) => sheet.name))
  if (!existing.has(desired)) return desired
  let index = 2
  while (existing.has(`${desired}${index}`)) index += 1
  return `${desired}${index}`
}

export async function exportReports(input: ExportReportsInput, targetPath: string): Promise<ExportReportResult> {
  const kinds = normalizeKinds(input)
  const filter: ExportFilter = { projectId: input.projectId, from: input.from, to: input.to }
  const workbook = new ExcelJS.Workbook()
  workbook.creator = '项目管家'
  workbook.created = new Date()
  workbook.modified = new Date()

  let totalRows = 0
  const sheets: string[] = []

  for (const kind of kinds) {
    const definition = REPORT_MAP.get(kind)
    if (!definition) continue
    const rows = definition.build(filter)
    totalRows += rows.length
    const sheet = workbook.addWorksheet(uniqueSheetName(workbook, definition.sheet), {
      views: [{ state: 'frozen', ySplit: 1 }],
      properties: { defaultRowHeight: 20 }
    })
    sheet.columns = definition.columns.map((column) => ({
      header: column.header,
      key: column.key,
      width: columnWidth(column, rows)
    }))

    const headerRow = sheet.getRow(1)
    headerRow.height = 26
    headerRow.font = { bold: true, size: 11, color: { argb: 'FF1F2329' } }
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F5FA' } }
    headerRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
    headerRow.eachCell((cell) => {
      cell.border = { bottom: { style: 'thin', color: { argb: 'FFD9DEE7' } } }
    })
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: definition.columns.length }
    }

    for (const row of rows) {
      const values: Record<string, string | number | null> = {}
      for (const column of definition.columns) {
        const value = row[column.key]
        values[column.key] = value === undefined ? null : value
      }
      const added = sheet.addRow(values)
      added.alignment = { vertical: 'middle' }
      definition.columns.forEach((column, index) => {
        const cell = added.getCell(index + 1)
        if (column.type === 'money') cell.numFmt = '#,##0.00'
        if (column.type === 'int') cell.numFmt = '0'
        if (column.type === 'percent') cell.numFmt = '0.00'
      })
    }
    sheets.push(sheet.name)
  }

  await workbook.xlsx.writeFile(targetPath)
  return { path: targetPath, rows: totalRows, sheets }
}

/** 导出文件名：单表用表名，多表用「项目管家报表」，统一带日期 */
export function reportFileName(kinds: ExportReportKind[], dateText: string): string {
  if (kinds.length === 1) {
    const definition = REPORT_MAP.get(kinds[0])
    return `${definition ? definition.sheet : '报表'}-${dateText.replace(/-/g, '')}.xlsx`
  }
  return `项目管家报表-${dateText.replace(/-/g, '')}.xlsx`
}

export { columnLetter }

/* ------------------------------------------------------------------ *
 * 资料齐全度矩阵（T2-10 / 02 §3.2 / 05 U-09）
 *
 * 口径：
 * - 列 = 项目类型对应 `doc_templates` 的目录节点（按 seq 排序，requiredOnly 时只留必备）；
 * - 行 = 项目；单元格 state：
 *   missing = 节点物理目录不存在；empty = 目录存在但没有命中文件；has_file = 至少 1 个命中文件；
 * - 命中 = `files.rel_dir` 等于节点目录或位于其下（含子目录），且 `deleted_at IS NULL`、`status <> 'ignored'`；
 * - 行/组齐全度只统计必备列。
 * ------------------------------------------------------------------ */

interface MatrixProjectRow {
  id: number
  name: string
  code: string | null
  status: string
  relDir: string
  typeId: number
  typeCode: string
  typeName: string
  typeSeq: number
}

interface MatrixTemplateRow {
  typeId: number
  name: string
  dirName: string
  required: number
  seq: number
}

interface MatrixFileDirRow {
  projectId: number
  relDir: string
  fileCount: number
}

interface MatrixTypeInfoRow {
  id: number
  code: string
  name: string
  seq: number
}

/** 内置类型缺失时的兜底（正常库不会发生：generic 为内置且不可删除） */
const FALLBACK_GENERIC_TYPE: MatrixTypeInfoRow = { id: -1, code: 'generic', name: '通用项目', seq: 5 }

/** 分类列 key：同类型内名称唯一时直接用名称，重名时追加模板 seq */
function matrixColumnKey(name: string, seq: number, duplicated: boolean): string {
  return duplicated ? `${name}#${seq}` : name
}

/** 某个节点目录命中的文件数（`files.rel_dir` 等于节点目录或位于其下，大小写不敏感） */
function matrixFileCount(entries: MatrixFileDirRow[] | undefined, nodeDir: string): number {
  if (!entries || entries.length === 0) return 0
  let total = 0
  for (const entry of entries) {
    if (isRelUnder(entry.relDir, nodeDir)) total += entry.fileCount
  }
  return total
}

/** 节点物理目录是否存在（长路径兼容；越界/非法路径按不存在处理） */
function matrixDirExists(projectAbsDir: string | null, nodeDir: string): boolean {
  if (projectAbsDir === null) return false
  try {
    return existsSync(toLongPath(join(projectAbsDir, nodeDir)))
  } catch {
    return false
  }
}

export function buildReadinessMatrix(query: ReadinessMatrixQuery): ReadinessMatrix {
  const genericType =
    get<MatrixTypeInfoRow>(
      `SELECT id AS id, code AS code, name AS name, seq AS seq
       FROM project_types
       WHERE code = 'generic' AND deleted_at IS NULL
       ORDER BY id ASC LIMIT 1`
    ) ?? FALLBACK_GENERIC_TYPE

  const where: string[] = ['p.deleted_at IS NULL']
  const params: Record<string, string | number> = {
    genericId: genericType.id,
    genericCode: genericType.code,
    genericName: genericType.name,
    genericSeq: genericType.seq
  }
  if (query.includeArchived !== true) where.push('p.archived = 0')
  if (typeof query.projectId === 'number' && Number.isInteger(query.projectId) && query.projectId > 0) {
    where.push('p.id = @projectId')
    params.projectId = query.projectId
  }
  if (typeof query.typeCode === 'string' && query.typeCode.trim() !== '') {
    where.push('COALESCE(t.code, @genericCode) = @typeCode')
    params.typeCode = query.typeCode.trim()
  }

  const projects = all<MatrixProjectRow>(
    `SELECT p.id AS id,
            p.name AS name,
            p.code AS code,
            p.status AS status,
            p.rel_dir AS relDir,
            COALESCE(t.id, @genericId) AS typeId,
            COALESCE(t.code, @genericCode) AS typeCode,
            COALESCE(t.name, @genericName) AS typeName,
            COALESCE(t.seq, @genericSeq) AS typeSeq
     FROM projects p
     LEFT JOIN project_types t ON t.id = p.type_id AND t.deleted_at IS NULL
     WHERE ${where.join(' AND ')}
     ORDER BY typeSeq ASC, p.archived ASC, p.name COLLATE NOCASE ASC`,
    params
  )
  if (projects.length === 0) return { groups: [], projectCount: 0, generatedAt: nowIso() }

  const templates = all<MatrixTemplateRow>(
    `SELECT type_id AS typeId, name AS name, dir_name AS dirName, required AS required, seq AS seq
     FROM doc_templates
     ORDER BY type_id ASC, seq ASC, id ASC`
  )
  const templatesByType = new Map<number, MatrixTemplateRow[]>()
  for (const template of templates) {
    const list = templatesByType.get(template.typeId) ?? []
    list.push(template)
    templatesByType.set(template.typeId, list)
  }

  // 一次取出项目范围内按目录聚合的文件数，命中判断在内存里按前缀做（与 02 §3.2 口径一致）
  const fileParams: Record<string, number> = {}
  const idPlaceholders = projects
    .map((project, index) => {
      const key = `matrixProject${index}`
      fileParams[key] = project.id
      return `@${key}`
    })
    .join(', ')
  const fileDirs = all<MatrixFileDirRow>(
    `SELECT project_id AS projectId, rel_dir AS relDir, COUNT(*) AS fileCount
     FROM files
     WHERE deleted_at IS NULL AND status <> 'ignored' AND project_id IN (${idPlaceholders})
     GROUP BY project_id, rel_dir`,
    fileParams
  )
  const filesByProject = new Map<number, MatrixFileDirRow[]>()
  for (const row of fileDirs) {
    const list = filesByProject.get(row.projectId) ?? []
    list.push(row)
    filesByProject.set(row.projectId, list)
  }

  const root = requireProjectRoot()
  const projectAbsByProject = new Map<number, string | null>()
  for (const project of projects) {
    try {
      projectAbsByProject.set(project.id, resolveInRoot(root, project.relDir))
    } catch {
      projectAbsByProject.set(project.id, null)
    }
  }

  const groupedProjects = new Map<number, { typeCode: string; typeName: string; typeSeq: number; projects: MatrixProjectRow[] }>()
  for (const project of projects) {
    const group = groupedProjects.get(project.typeId)
    if (group) {
      group.projects.push(project)
    } else {
      groupedProjects.set(project.typeId, {
        typeCode: project.typeCode,
        typeName: project.typeName,
        typeSeq: project.typeSeq,
        projects: [project]
      })
    }
  }

  const groups: ReadinessMatrixGroup[] = []
  for (const [typeId, group] of groupedProjects) {
    const typeTemplates = templatesByType.get(typeId) ?? []
    const visibleTemplates = query.requiredOnly === true ? typeTemplates.filter((item) => item.required === 1) : typeTemplates

    const nameCounts = new Map<string, number>()
    for (const template of visibleTemplates) {
      nameCounts.set(template.name, (nameCounts.get(template.name) ?? 0) + 1)
    }
    const columns: ReadinessMatrixColumn[] = visibleTemplates.map((template) => ({
      key: matrixColumnKey(template.name, template.seq, (nameCounts.get(template.name) ?? 0) > 1),
      name: template.name,
      required: template.required === 1
    }))

    let groupReady = 0
    let groupRequired = 0
    const rows: ReadinessMatrixRow[] = group.projects.map((project) => {
      const entries = filesByProject.get(project.id)
      const projectAbsDir = projectAbsByProject.get(project.id) ?? null
      const cells: Record<string, ReadinessMatrixCell> = {}
      let readyCount = 0
      let requiredCount = 0
      visibleTemplates.forEach((template, index) => {
        const column = columns[index]
        const fileCount = matrixFileCount(entries, template.dirName)
        const dirExists = matrixDirExists(projectAbsDir, template.dirName)
        const state: ReadinessCellState = !dirExists ? 'missing' : fileCount > 0 ? 'has_file' : 'empty'
        cells[column.key] = { state, fileCount }
        if (template.required === 1) {
          requiredCount += 1
          if (state === 'has_file') readyCount += 1
        }
      })
      groupReady += readyCount
      groupRequired += requiredCount
      return {
        projectId: project.id,
        projectName: project.name,
        projectCode: project.code,
        status: project.status,
        cells,
        readyCount,
        requiredCount,
        percent: requiredCount > 0 ? Math.round((readyCount / requiredCount) * 100) : null
      }
    })

    groups.push({
      typeCode: group.typeCode,
      typeName: group.typeName,
      columns,
      rows,
      totals: {
        requiredCount: groupRequired,
        readyCount: groupReady,
        percent: groupRequired > 0 ? Math.round((groupReady / groupRequired) * 100) : null
      }
    })
  }

  return { groups, projectCount: projects.length, generatedAt: nowIso() }
}

const MATRIX_HEADER_FILL = 'FFF2F5FA'
const MATRIX_SYMBOL: Record<ReadinessCellState, string> = {
  has_file: '✓',
  empty: '○',
  missing: '✗'
}
const MATRIX_CELL_FILL: Record<ReadinessCellState, string> = {
  has_file: 'FFC6EFCE',
  empty: 'FFFFEB9C',
  missing: 'FFD9D9D9'
}

/** Excel 工作表名：去非法字符、≤31 字符、同簿内唯一 */
function matrixSheetName(workbook: ExcelJS.Workbook, typeName: string): string {
  const cleaned = typeName
    .replace(/[[\]:*?/\\]/g, '_')
    .replace(/^'+|'+$/g, '')
    .trim()
  const base = (cleaned === '' ? '类型' : cleaned).slice(0, 28)
  return uniqueSheetName(workbook, base)
}

function styleMatrixHeader(cell: ExcelJS.Cell): void {
  cell.font = { bold: true, size: 11, color: { argb: 'FF1F2329' } }
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: MATRIX_HEADER_FILL } }
  cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
  cell.border = { bottom: { style: 'thin', color: { argb: 'FFD9DEE7' } } }
}

/**
 * 资料齐全度矩阵 Excel：每个项目类型一个 Sheet，表头两行（分类名 + 必备/选填），
 * 单元格 ✓/○/✗ 并按状态填充，末尾一行「齐全度」汇总。
 */
export async function exportReadinessMatrix(query: ReadinessMatrixQuery, targetPath: string): Promise<ExportReportResult> {
  const matrix = buildReadinessMatrix(query)
  const workbook = new ExcelJS.Workbook()
  workbook.creator = '项目管家'
  workbook.created = new Date()
  workbook.modified = new Date()

  const sheets: string[] = []
  let totalRows = 0

  if (matrix.groups.length === 0) {
    const sheet = workbook.addWorksheet('资料齐全度矩阵', { views: [{ state: 'frozen', ySplit: 1 }] })
    sheet.getCell(1, 1).value = '所选范围内没有数据，请调整筛选（类型 / 是否含已归档）'
    sheet.getCell(1, 1).font = { bold: true, size: 11 }
    sheets.push(sheet.name)
  }

  for (const group of matrix.groups) {
    const sheet = workbook.addWorksheet(matrixSheetName(workbook, group.typeName), {
      views: [{ state: 'frozen', xSplit: 1, ySplit: 2 }],
      properties: { defaultRowHeight: 20 }
    })
    sheet.columns = [{ width: 30 }, ...group.columns.map(() => ({ width: 14 }))]

    sheet.mergeCells(1, 1, 2, 1)
    const projectHeader = sheet.getCell(1, 1)
    projectHeader.value = '项目'
    styleMatrixHeader(projectHeader)
    sheet.getRow(1).height = 24
    sheet.getRow(2).height = 20

    group.columns.forEach((column, index) => {
      const nameCell = sheet.getCell(1, index + 2)
      nameCell.value = column.name
      styleMatrixHeader(nameCell)
      const requiredCell = sheet.getCell(2, index + 2)
      requiredCell.value = column.required ? '必备' : '选填'
      styleMatrixHeader(requiredCell)
    })

    for (const row of group.rows) {
      const values: string[] = [row.projectName]
      for (const column of group.columns) {
        const cell = row.cells[column.key]
        values.push(cell ? MATRIX_SYMBOL[cell.state] : '')
      }
      const added = sheet.addRow(values)
      added.height = 20
      added.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' }
      group.columns.forEach((column, index) => {
        const target = added.getCell(index + 2)
        target.alignment = { vertical: 'middle', horizontal: 'center' }
        const cell = row.cells[column.key]
        if (cell) {
          target.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: MATRIX_CELL_FILL[cell.state] } }
        }
      })
      totalRows += 1
    }

    const percentText = group.totals.percent === null ? '—' : `${group.totals.percent}%`
    const summary = sheet.addRow([])
    summary.height = 22
    if (group.columns.length === 0) {
      summary.getCell(1).value = `齐全度：${percentText}`
    } else {
      summary.getCell(1).value = '齐全度'
      summary.getCell(2).value = percentText
      if (group.columns.length > 1) {
        sheet.mergeCells(summary.number, 2, summary.number, group.columns.length + 1)
      }
    }
    const styledCellCount = group.columns.length === 0 ? 1 : 2
    for (let index = 1; index <= styledCellCount; index += 1) {
      const cell = summary.getCell(index)
      cell.font = { bold: true, size: 11 }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: MATRIX_HEADER_FILL } }
      cell.alignment = { vertical: 'middle', horizontal: 'center' }
    }
    sheets.push(sheet.name)
  }

  await workbook.xlsx.writeFile(targetPath)
  writeLog({
    action: 'report.exportReadiness',
    entityType: 'system',
    summary: `导出资料齐全度矩阵：${matrix.projectCount} 个项目 / ${matrix.groups.length} 个类型`,
    detail: { path: targetPath, rows: totalRows, sheets }
  })
  return { path: targetPath, rows: totalRows, sheets }
}
