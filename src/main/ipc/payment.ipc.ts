/**
 * 收款通道（T4-01～T4-04）：节点 CRUD、快捷计划、登记收款与统计查询。
 * 约定：所有写操作走 service 校验 + 落库，再写操作日志并广播 payment 域变更。
 */
import { z } from 'zod'
import { handle } from './result'
import { emitDataChanged } from './events'
import { writeLog } from '@main/services/oplog.service'
import {
  createPayment,
  deletePayment,
  getPayment,
  globalPaymentView,
  listPayments,
  overduePayments,
  paymentSummary,
  quickPlanPayments,
  receivePayment,
  updatePayment,
  upcomingPayments
} from '@main/services/payment.service'
import { isValidDateStr } from '@shared/utils/date'
import { formatMoney } from '@shared/utils/money'

const kindSchema = z.enum(['prepay', 'progress', 'online', 'acceptance', 'retention', 'other'])
const invoiceSchema = z.enum(['none', 'partial', 'invoiced'])
const statusSchema = z.enum(['pending', 'partial', 'received', 'cancelled'])
const dateSchema = z.string().refine(isValidDateStr, { message: '日期格式应为 YYYY-MM-DD' })

const listSchema = z.object({
  projectId: z.number().int().positive().optional(),
  status: z.enum(['pending', 'partial', 'received', 'cancelled', 'all', 'open']).optional(),
  window: z.union([z.literal(30), z.literal(60), z.literal(90)]).optional(),
  includeOverdue: z.boolean().optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(500).optional()
})

const summarySchema = z.object({ projectId: z.number().int().positive().optional() })

const createSchema = z.object({
  projectId: z.number().int().positive(),
  name: z.string().trim().min(1, '节点名称不能为空').max(100, '节点名称不能超过 100 个字符'),
  kind: kindSchema,
  amount: z.number().int().min(0, '节点金额不能为负数'),
  ratioBp: z.number().int().min(0).max(10000).optional(),
  conditionDesc: z.string().max(200, '付款条件不能超过 200 个字符').nullable().optional(),
  plannedDate: dateSchema.nullable().optional(),
  invoiceStatus: invoiceSchema.optional(),
  seq: z.number().int().min(0).optional()
})

const updateSchema = z.object({
  id: z.number().int().positive(),
  patch: z.object({
    name: z.string().trim().min(1, '节点名称不能为空').max(100, '节点名称不能超过 100 个字符').optional(),
    kind: kindSchema.optional(),
    amount: z.number().int().min(0, '节点金额不能为负数').optional(),
    receivedAmount: z.number().int().min(0, '已收金额不能为负数').optional(),
    ratioBp: z.number().int().min(0).max(10000).optional(),
    conditionDesc: z.string().max(200).nullable().optional(),
    plannedDate: dateSchema.nullable().optional(),
    actualDate: dateSchema.nullable().optional(),
    note: z.string().max(500, '备注不能超过 500 个字符').nullable().optional(),
    invoiceStatus: invoiceSchema.optional(),
    status: statusSchema.optional(),
    seq: z.number().int().min(0).optional()
  })
})

const idSchema = z.object({ id: z.number().int().positive() })

const quickPlanSchema = z.object({
  projectId: z.number().int().positive(),
  contractAmount: z.number().int().min(0, '合同金额不能为负数'),
  startDate: dateSchema.optional(),
  intervalDays: z.number().int().min(1).max(365).optional(),
  replace: z.boolean().optional()
})

const receiveSchema = z.object({
  id: z.number().int().positive(),
  receivedAmount: z.number().int().min(0, '累计已收不能为负数'),
  receivedDate: dateSchema,
  note: z.string().max(500, '备注不能超过 500 个字符').nullable().optional()
})

const upcomingSchema = z.object({
  days: z.number().int().min(1).max(3650),
  projectId: z.number().int().positive().optional()
})

const globalViewSchema = z.object({ range: z.union([z.literal(30), z.literal(60), z.literal(90)]) })

export function registerPaymentIpc(): void {
  handle('payment:list', (req) => listPayments(req), listSchema)

  handle('payment:summary', (req) => paymentSummary(req.projectId), summarySchema)

  handle('payment:overdue', () => overduePayments())

  handle('payment:upcoming', (req) => upcomingPayments(req.days, req.projectId), upcomingSchema)

  handle('payment:globalView', (req) => globalPaymentView(req.range), globalViewSchema)

  handle(
    'payment:create',
    (req) => {
      const item = createPayment(req)
      writeLog({
        action: 'payment.create',
        entityType: 'payment',
        entityId: item.id,
        projectId: item.projectId,
        summary: `新增收款节点「${item.name}」${formatMoney(item.amount)}`,
        detail: { kind: item.kind, plannedDate: item.plannedDate }
      })
      emitDataChanged('payment', [item.id])
      return item
    },
    createSchema
  )

  handle(
    'payment:update',
    (req) => {
      const item = updatePayment(req)
      writeLog({
        action: 'payment.update',
        entityType: 'payment',
        entityId: item.id,
        projectId: item.projectId,
        summary: `修改收款节点「${item.name}」`,
        detail: req.patch
      })
      emitDataChanged('payment', [item.id])
      return item
    },
    updateSchema
  )

  handle(
    'payment:delete',
    (req) => {
      const item = getPayment(req.id)
      deletePayment(req.id)
      writeLog({
        action: 'payment.delete',
        entityType: 'payment',
        entityId: req.id,
        projectId: item.projectId,
        summary: `删除收款节点「${item.name}」${formatMoney(item.amount)}`
      })
      emitDataChanged('payment', [req.id])
      return undefined
    },
    idSchema
  )

  handle(
    'payment:quickNodes',
    (req) => {
      const items = quickPlanPayments(req)
      const total = items.reduce((sum, item) => sum + item.amount, 0)
      writeLog({
        action: 'payment.quickPlan',
        entityType: 'payment',
        projectId: req.projectId,
        summary: `快捷生成 ${items.length} 个收款节点，合计 ${formatMoney(total)}`,
        detail: { startDate: items[0]?.plannedDate ?? null, replace: req.replace === true }
      })
      emitDataChanged('payment')
      return items
    },
    quickPlanSchema
  )

  handle(
    'payment:receive',
    (req) => {
      const item = receivePayment(req)
      writeLog({
        action: 'payment.receive',
        entityType: 'payment',
        entityId: item.id,
        projectId: item.projectId,
        summary: `登记收款：「${item.name}」累计已收 ${formatMoney(item.receivedAmount)}`,
        detail: { receivedDate: req.receivedDate, note: req.note ?? null, status: item.status }
      })
      emitDataChanged('payment', [item.id])
      return item
    },
    receiveSchema
  )
}
