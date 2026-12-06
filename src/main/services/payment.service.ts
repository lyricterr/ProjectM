/**
 * 收款服务（商务域 D / M4 T4-01～T4-04）。
 *
 * 口径（docs/02 §2.3、docs/05 U-07）：
 * - 金额一律「分」（integer），展示转换在渲染层完成；
 * - `status` 由 received_amount 与 amount 推导后落库（0 → pending、0<x<amount → partial、x>=amount → received，
 *   cancelled 为人工取消，仅允许显式设置后保留）；
 * - 逾期不落库，查询时按本地今天与 planned_date 计算 overdueDays/overdue；
 * - 日期一律 `YYYY-MM-DD`。
 */
import { all, count, get, insert, run, scalar, tx } from '@main/db'
import { AppError } from '@shared/types/result'
import type { InvoiceStatus, PaymentKind, PaymentStatus } from '@shared/enums'
import type {
  CreatePaymentInput,
  PaymentGlobalView,
  PaymentItem,
  PaymentListQuery,
  PaymentSummary,
  QuickPaymentNode,
  QuickPlanInput,
  ReceivePaymentInput,
  UpdatePaymentInput
} from '@shared/types/payment'
import type { PageResult } from '@shared/types/common'
import { addDays, isOverdue, isValidDateStr, nowIso, overdueDays as calcOverdueDays, today } from '@shared/utils/date'
import { formatMoney, ratioBp } from '@shared/utils/money'

/** 快捷节点模板（F4-01）：预付款 30%、进度款 30%、验收款 30%、质保金 10% */
const QUICK_NODES: QuickPaymentNode[] = [
  { name: '预付款', kind: 'prepay', ratioBp: 3000 },
  { name: '进度款', kind: 'progress', ratioBp: 3000 },
  { name: '验收款', kind: 'acceptance', ratioBp: 3000 },
  { name: '质保金', kind: 'retention', ratioBp: 1000 }
]

const MAX_NAME_LEN = 100

interface PaymentRow {
  id: number
  projectId: number
  projectName: string
  seq: number
  name: string
  kind: PaymentKind
  amount: number
  receivedAmount: number
  ratioBp: number
  conditionDesc: string | null
  plannedDate: string | null
  actualDate: string | null
  note: string | null
  invoiceStatus: InvoiceStatus
  status: PaymentStatus
  deletedAt: string | null
}

interface ProjectRef {
  id: number
  name: string
  contractAmount: number
}

const SELECT_PAYMENT = `
SELECT p.id, p.project_id AS projectId, pr.name AS projectName, p.seq, p.name, p.kind,
       p.amount, p.received_amount AS receivedAmount, p.ratio_bp AS ratioBp,
       p.condition_desc AS conditionDesc, p.planned_date AS plannedDate,
       p.actual_date AS actualDate, p.note, p.invoice_status AS invoiceStatus,
       p.status, p.deleted_at AS deletedAt
FROM payments p
JOIN projects pr ON pr.id = p.project_id
`

function decorate(row: PaymentRow, base: string = today()): PaymentItem {
  const open = row.status === 'pending' || row.status === 'partial'
  const overdue = open && isOverdue(row.plannedDate, base)
  return {
    id: row.id,
    projectId: row.projectId,
    projectName: row.projectName,
    seq: row.seq,
    name: row.name,
    kind: row.kind,
    amount: row.amount,
    receivedAmount: row.receivedAmount,
    outstanding: Math.max(0, row.amount - row.receivedAmount),
    ratioBp: row.ratioBp,
    conditionDesc: row.conditionDesc,
    plannedDate: row.plannedDate,
    actualDate: row.actualDate,
    note: row.note,
    invoiceStatus: row.invoiceStatus,
    status: row.status,
    overdueDays: overdue ? calcOverdueDays(row.plannedDate, base) : 0,
    overdue,
    deletedAt: row.deletedAt
  }
}

function getProjectRef(projectId: number): ProjectRef {
  const row = get<ProjectRef>(
    'SELECT id, name, contract_amount AS contractAmount FROM projects WHERE id = @id AND deleted_at IS NULL',
    { id: projectId }
  )
  if (!row) throw new AppError('E_NOT_FOUND', '项目不存在或已被删除')
  return row
}

function getPaymentRow(id: number): PaymentRow {
  const row = get<PaymentRow>(
    `${SELECT_PAYMENT} WHERE p.id = @id AND p.deleted_at IS NULL`,
    { id }
  )
  if (!row) throw new AppError('E_NOT_FOUND', '收款节点不存在或已被删除')
  return row
}

function getPaymentItem(id: number, base: string = today()): PaymentItem {
  return decorate(getPaymentRow(id), base)
}

function assertDate(value: string | null | undefined, label: string): void {
  if (value === null || value === undefined || value === '') return
  if (!isValidDateStr(value)) throw new AppError('E_VALIDATION', `${label}格式不正确（应为 YYYY-MM-DD）`)
}

function assertName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) throw new AppError('E_VALIDATION', '节点名称不能为空')
  if (trimmed.length > MAX_NAME_LEN) throw new AppError('E_VALIDATION', `节点名称不能超过 ${MAX_NAME_LEN} 个字符`)
  return trimmed
}

function assertAmount(amount: number, label: string): void {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new AppError('E_VALIDATION', `${label}必须是不小于 0 的整数（单位：分）`)
  }
}

function assertRatioBp(bp: number): void {
  if (!Number.isInteger(bp) || bp < 0 || bp > 10000) {
    throw new AppError('E_VALIDATION', '比例必须在 0～10000 万分比之间（10000 = 100%）')
  }
}

/** 状态推导：只认金额，不信任前端传入（cancelled 需显式设置） */
function deriveStatus(amount: number, receivedAmount: number): PaymentStatus {
  if (receivedAmount <= 0) return 'pending'
  if (receivedAmount >= amount) return 'received'
  return 'partial'
}

function defaultSeq(projectId: number): number {
  return (scalar<number>('SELECT COALESCE(MAX(seq), 0) FROM payments WHERE project_id = @projectId', { projectId }) ?? 0) + 1
}

interface WhereClause {
  sql: string
  params: Record<string, unknown>
}

function buildWhere(query: PaymentListQuery, base: string): WhereClause {
  const conds: string[] = ['p.deleted_at IS NULL', 'pr.deleted_at IS NULL']
  const params: Record<string, unknown> = {}

  if (query.projectId !== undefined) {
    conds.push('p.project_id = @projectId')
    params.projectId = query.projectId
  }

  const status = query.status ?? 'all'
  if (status === 'open') {
    conds.push("p.status IN ('pending','partial')")
  } else if (status !== 'all') {
    conds.push('p.status = @status')
    params.status = status
  }

  const from = query.from
  const to = query.to
  assertDate(from, '开始日期')
  assertDate(to, '结束日期')

  let lower = from ?? null
  let upper = to ?? null
  if (query.window) {
    if (!upper) upper = addDays(base, query.window)
    if (!lower && !query.includeOverdue) lower = base
  }
  if (lower) {
    conds.push('p.planned_date IS NOT NULL AND p.planned_date >= @from')
    params.from = lower
  }
  if (upper) {
    conds.push('p.planned_date IS NOT NULL AND p.planned_date <= @to')
    params.to = upper
  }

  return { sql: conds.join(' AND '), params }
}

/** 收款节点分页列表（默认按计划日期升序，空日期排最后） */
export function listPayments(query: PaymentListQuery = {}): PageResult<PaymentItem> {
  const base = today()
  const page = Math.max(1, Math.trunc(query.page ?? 1))
  const pageSize = Math.min(500, Math.max(1, Math.trunc(query.pageSize ?? 50)))
  const { sql: where, params } = buildWhere(query, base)

  const total = count(
    `SELECT COUNT(*) FROM payments p JOIN projects pr ON pr.id = p.project_id WHERE ${where}`,
    params
  )
  const rows = all<PaymentRow>(
    `${SELECT_PAYMENT}
     WHERE ${where}
     ORDER BY CASE WHEN p.planned_date IS NULL THEN 1 ELSE 0 END,
              p.planned_date ASC, p.seq ASC, p.id ASC
     LIMIT @limit OFFSET @offset`,
    { ...params, limit: pageSize, offset: (page - 1) * pageSize }
  )
  return { rows: rows.map((row) => decorate(row, base)), total, page, pageSize }
}

/** 单节点查询（供面板刷新单行使用） */
export function getPayment(id: number): PaymentItem {
  return getPaymentItem(id)
}

/** 收款汇总：合同额、节点合计、已收、未收、回款率、节点/已回款/逾期数量 */
export function paymentSummary(projectId?: number): PaymentSummary {
  const base = today()
  const projectFilter = projectId !== undefined ? 'p.project_id = @projectId' : '1 = 1'
  const params: Record<string, unknown> = projectId !== undefined ? { projectId } : {}

  const agg = get<{ totalAmount: number; receivedAmount: number; outstanding: number; nodeCount: number }>(
    `SELECT COALESCE(SUM(p.amount), 0) AS totalAmount,
            COALESCE(SUM(p.received_amount), 0) AS receivedAmount,
            COALESCE(SUM(MAX(p.amount - p.received_amount, 0)), 0) AS outstanding,
            COUNT(*) AS nodeCount
     FROM payments p
     JOIN projects pr ON pr.id = p.project_id
     WHERE p.deleted_at IS NULL AND pr.deleted_at IS NULL AND ${projectFilter}`,
    params
  )

  const receivedCount = count(
    `SELECT COUNT(*) FROM payments p JOIN projects pr ON pr.id = p.project_id
     WHERE p.deleted_at IS NULL AND pr.deleted_at IS NULL AND p.status = 'received' AND ${projectFilter}`,
    params
  )
  const overdueCount = count(
    `SELECT COUNT(*) FROM payments p JOIN projects pr ON pr.id = p.project_id
     WHERE p.deleted_at IS NULL AND pr.deleted_at IS NULL
       AND p.status IN ('pending','partial')
       AND p.planned_date IS NOT NULL AND p.planned_date < @base AND ${projectFilter}`,
    { ...params, base }
  )

  const contractAmount =
    projectId !== undefined
      ? getProjectRef(projectId).contractAmount
      : scalar<number>('SELECT COALESCE(SUM(contract_amount), 0) FROM projects WHERE deleted_at IS NULL') ?? 0

  const totalAmount = agg?.totalAmount ?? 0
  const receivedAmount = agg?.receivedAmount ?? 0
  const outstanding = agg?.outstanding ?? 0
  const receivedPct = contractAmount > 0 ? Math.round((receivedAmount * 100) / contractAmount) : 0

  return {
    contractAmount,
    totalAmount,
    receivedAmount,
    outstanding,
    receivedPct,
    nodeCount: agg?.nodeCount ?? 0,
    receivedCount,
    overdueCount,
    amountMismatch: projectId !== undefined && totalAmount !== contractAmount
  }
}

/** 新增收款节点：已收为 0，状态固定 pending */
export function createPayment(input: CreatePaymentInput): PaymentItem {
  const project = getProjectRef(input.projectId)
  const name = assertName(input.name)
  assertAmount(input.amount, '节点金额')
  if (input.ratioBp !== undefined) assertRatioBp(input.ratioBp)
  assertDate(input.plannedDate, '计划收款日期')

  const ts = nowIso()
  const seq = input.seq ?? defaultSeq(input.projectId)
  const bp = input.ratioBp ?? ratioBp(input.amount, project.contractAmount)
  const id = insert(
    `INSERT INTO payments
       (project_id, seq, name, kind, amount, received_amount, ratio_bp, condition_desc,
        planned_date, actual_date, note, invoice_status, status, created_at, updated_at)
     VALUES
       (@projectId, @seq, @name, @kind, @amount, 0, @ratioBp, @conditionDesc,
        @plannedDate, NULL, @note, @invoiceStatus, 'pending', @ts, @ts)`,
    {
      projectId: input.projectId,
      seq,
      name,
      kind: input.kind,
      amount: input.amount,
      ratioBp: bp,
      conditionDesc: input.conditionDesc ?? null,
      plannedDate: input.plannedDate ?? null,
      note: null,
      invoiceStatus: input.invoiceStatus ?? 'none',
      ts
    }
  )
  return getPaymentItem(id)
}

/** 修改收款节点：金额/已收/日期合并校验，status 重新推导 */
export function updatePayment(input: UpdatePaymentInput): PaymentItem {
  const current = getPaymentRow(input.id)
  const patch = input.patch

  const name = patch.name !== undefined ? assertName(patch.name) : current.name
  const amount = patch.amount ?? current.amount
  const receivedAmount = patch.receivedAmount ?? current.receivedAmount
  assertAmount(amount, '节点金额')
  assertAmount(receivedAmount, '已收金额')
  if (receivedAmount > amount) {
    throw new AppError('E_VALIDATION', `已收金额不能大于节点金额（节点 ${formatMoney(amount)}）`)
  }

  const plannedDate = patch.plannedDate !== undefined ? patch.plannedDate : current.plannedDate
  let actualDate = patch.actualDate !== undefined ? patch.actualDate : current.actualDate
  assertDate(plannedDate, '计划收款日期')
  assertDate(actualDate, '实际收款日期')
  if (receivedAmount > 0 && !actualDate) {
    throw new AppError('E_VALIDATION', '已收金额大于 0 时必须填写实际收款日期')
  }
  if (receivedAmount <= 0 && patch.actualDate === undefined) actualDate = null

  const ratioBpValue =
    patch.ratioBp ?? (patch.amount !== undefined ? ratioBp(amount, getProjectRef(current.projectId).contractAmount) : current.ratioBp)
  assertRatioBp(ratioBpValue)

  // 状态：显式 cancelled 保留；其余一律按金额推导；已取消节点在未显式恢复时保持取消
  let status: PaymentStatus
  if (patch.status === 'cancelled') {
    status = 'cancelled'
  } else if (patch.status === undefined && current.status === 'cancelled') {
    status = 'cancelled'
  } else {
    status = deriveStatus(amount, receivedAmount)
  }

  run(
    `UPDATE payments SET
       seq = @seq, name = @name, kind = @kind, amount = @amount, received_amount = @receivedAmount,
       ratio_bp = @ratioBp, condition_desc = @conditionDesc, planned_date = @plannedDate,
       actual_date = @actualDate, note = @note, invoice_status = @invoiceStatus,
       status = @status, updated_at = @ts
     WHERE id = @id AND deleted_at IS NULL`,
    {
      id: input.id,
      seq: patch.seq ?? current.seq,
      name,
      kind: patch.kind ?? current.kind,
      amount,
      receivedAmount,
      ratioBp: ratioBpValue,
      conditionDesc: patch.conditionDesc !== undefined ? patch.conditionDesc : current.conditionDesc,
      plannedDate,
      actualDate,
      note: patch.note !== undefined ? patch.note : current.note,
      invoiceStatus: patch.invoiceStatus ?? current.invoiceStatus,
      status,
      ts: nowIso()
    }
  )
  return getPaymentItem(input.id)
}

/** 软删收款节点 */
export function deletePayment(id: number): void {
  getPaymentRow(id)
  const ts = nowIso()
  run('UPDATE payments SET deleted_at = @ts, updated_at = @ts WHERE id = @id AND deleted_at IS NULL', { id, ts })
}

/**
 * 快捷生成 4 个收款节点（30/30/30/10）。
 * 金额按累计万分比四舍五入，最后一节点吃尾差，保证合计恰好等于合同额（单位分）。
 */
export function quickPlanPayments(input: QuickPlanInput): PaymentItem[] {
  getProjectRef(input.projectId)
  assertAmount(input.contractAmount, '合同金额')
  const startDate = input.startDate ?? today()
  assertDate(startDate, '首个节点计划日期')
  const intervalDays = Math.trunc(input.intervalDays ?? 30)
  if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365) {
    throw new AppError('E_VALIDATION', '节点间隔天数需为 1～365 的整数')
  }

  const existed = count('SELECT COUNT(*) FROM payments WHERE project_id = @projectId AND deleted_at IS NULL', {
    projectId: input.projectId
  })
  if (existed > 0 && !input.replace) {
    throw new AppError('E_STATE_INVALID', '该项目已有收款节点，如需按 30/30/30/10 重新生成，请确认覆盖已有节点')
  }

  const contractAmount = input.contractAmount
  // 累计万分比取整，天然吸收尾差
  const cumulative = [0, 3000, 6000, 9000, 10000]
  const amounts: number[] = []
  for (let i = 0; i < QUICK_NODES.length; i += 1) {
    const prev = Math.round((contractAmount * cumulative[i]) / 10000)
    const next = Math.round((contractAmount * cumulative[i + 1]) / 10000)
    amounts.push(next - prev)
  }

  const ts = nowIso()
  const ids: number[] = []
  tx(() => {
    if (input.replace && existed > 0) {
      run('UPDATE payments SET deleted_at = @ts, updated_at = @ts WHERE project_id = @projectId AND deleted_at IS NULL', {
        projectId: input.projectId,
        ts
      })
    }
    QUICK_NODES.forEach((node, index) => {
      const id = insert(
        `INSERT INTO payments
           (project_id, seq, name, kind, amount, received_amount, ratio_bp, condition_desc,
            planned_date, actual_date, note, invoice_status, status, created_at, updated_at)
         VALUES
           (@projectId, @seq, @name, @kind, @amount, 0, @ratioBp, NULL,
            @plannedDate, NULL, NULL, 'none', 'pending', @ts, @ts)`,
        {
          projectId: input.projectId,
          seq: index + 1,
          name: node.name,
          kind: node.kind,
          amount: amounts[index] ?? 0,
          ratioBp: node.ratioBp,
          plannedDate: addDays(startDate, index * intervalDays),
          ts
        }
      )
      ids.push(id)
    })
  })

  // 合同额为 0 时也允许生成，金额均为 0，由用户自行调整
  return ids.map((id) => getPaymentItem(id))
}

/**
 * 登记收款：receivedAmount 为累计已收总额（绝对金额），回写 actual_date 并重算 status。
 */
export function receivePayment(input: ReceivePaymentInput): PaymentItem {
  const current = getPaymentRow(input.id)
  if (current.status === 'cancelled') {
    throw new AppError('E_STATE_INVALID', '该收款节点已取消，不能登记收款')
  }
  assertAmount(input.receivedAmount, '累计已收金额')
  assertDate(input.receivedDate, '收款日期')
  if (!input.receivedDate) throw new AppError('E_VALIDATION', '请填写收款日期')
  if (input.receivedAmount > current.amount) {
    throw new AppError('E_VALIDATION', `累计已收不能大于节点金额（节点 ${formatMoney(current.amount)}）`)
  }

  const status = deriveStatus(current.amount, input.receivedAmount)
  run(
    `UPDATE payments SET received_amount = @receivedAmount, actual_date = @actualDate,
       note = @note, status = @status, updated_at = @ts
     WHERE id = @id AND deleted_at IS NULL`,
    {
      id: input.id,
      receivedAmount: input.receivedAmount,
      actualDate: input.receivedAmount > 0 ? input.receivedDate : null,
      note: input.note !== undefined ? input.note : current.note,
      status,
      ts: nowIso()
    }
  )
  return getPaymentItem(input.id)
}

/** 全部逾期收款（状态为待回款/部分回款且计划日期早于今天），按逾期天数倒序 */
export function overduePayments(): PaymentItem[] {
  const base = today()
  const rows = all<PaymentRow>(
    `${SELECT_PAYMENT}
     WHERE p.deleted_at IS NULL AND pr.deleted_at IS NULL
       AND p.status IN ('pending','partial')
       AND p.planned_date IS NOT NULL AND p.planned_date < @base
     ORDER BY p.planned_date ASC, p.seq ASC, p.id ASC`,
    { base }
  )
  return rows.map((row) => decorate(row, base))
}

/** 未来 N 天内到期（含今天）的收款节点，按计划日期升序（E 组 scheduler 用） */
export function upcomingPayments(days: number, projectId?: number): PaymentItem[] {
  const span = Math.trunc(days)
  if (!Number.isInteger(span) || span < 1 || span > 3650) {
    throw new AppError('E_VALIDATION', '查询天数需为 1～3650 的整数')
  }
  const base = today()
  const to = addDays(base, span)
  const params: Record<string, unknown> = { base, to }
  let projectCond = ''
  if (projectId !== undefined) {
    projectCond = 'AND p.project_id = @projectId'
    params.projectId = projectId
  }
  const rows = all<PaymentRow>(
    `${SELECT_PAYMENT}
     WHERE p.deleted_at IS NULL AND pr.deleted_at IS NULL
       AND p.status IN ('pending','partial')
       AND p.planned_date IS NOT NULL AND p.planned_date >= @base AND p.planned_date <= @to
       ${projectCond}
     ORDER BY p.planned_date ASC, p.seq ASC, p.id ASC`,
    params
  )
  return rows.map((row) => decorate(row, base))
}

/** 全局收款视图（U-07）：已逾期 + 未来 N 天，附合计金额 */
export function globalPaymentView(range: 30 | 60 | 90): PaymentGlobalView {
  const summary = paymentSummary()
  const overdue = overduePayments()
  const upcoming = upcomingPayments(range)
  const overdueAmount = overdue.reduce((sum, item) => sum + item.outstanding, 0)
  const upcomingAmount = upcoming.reduce((sum, item) => sum + item.outstanding, 0)
  return {
    range,
    contractAmount: summary.contractAmount,
    totalAmount: summary.totalAmount,
    receivedAmount: summary.receivedAmount,
    outstanding: summary.outstanding,
    overdueAmount,
    upcomingAmount,
    overdueCount: overdue.length,
    upcomingCount: upcoming.length,
    overdue,
    upcoming
  }
}

/** 兼容命名：按项目列出全部节点（默认 200 条） */
export function listProjectPayments(projectId: number): PaymentItem[] {
  return listPayments({ projectId, page: 1, pageSize: 200 }).rows
}
