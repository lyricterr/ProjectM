import type { InvoiceStatus, PaymentKind, PaymentStatus } from '../enums'

export interface PaymentItem {
  id: number
  projectId: number
  projectName?: string
  seq: number
  name: string
  kind: PaymentKind
  amount: number
  receivedAmount: number
  /** 未回款 = amount - receivedAmount */
  outstanding: number
  ratioBp: number
  conditionDesc: string | null
  plannedDate: string | null
  actualDate: string | null
  note: string | null
  invoiceStatus: InvoiceStatus
  status: PaymentStatus
  /** 逾期天数（不落库，02 §2.3） */
  overdueDays: number
  overdue: boolean
  deletedAt: string | null
}

export interface PaymentListQuery {
  projectId?: number
  status?: PaymentStatus | 'all' | 'open'
  window?: 30 | 60 | 90
  includeOverdue?: boolean
  from?: string
  to?: string
  page?: number
  pageSize?: number
}

export interface PaymentSummary {
  contractAmount: number
  totalAmount: number
  receivedAmount: number
  outstanding: number
  receivedPct: number
  nodeCount: number
  receivedCount: number
  overdueCount: number
  /** 节点金额合计与合同额不一致（只提示不阻断） */
  amountMismatch: boolean
}

export interface CreatePaymentInput {
  projectId: number
  name: string
  kind: PaymentKind
  amount: number
  ratioBp?: number
  conditionDesc?: string | null
  plannedDate?: string | null
  invoiceStatus?: InvoiceStatus
  seq?: number
}

export interface UpdatePaymentInput {
  id: number
  patch: Partial<{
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
    seq: number
  }>
}

/** 快捷节点模板（F4-01）：预付款 30%、进度款 30%、验收款 30%、质保金 10% */
export interface QuickPaymentNode {
  name: string
  kind: PaymentKind
  ratioBp: number
}

/**
 * 快捷生成 4 个收款节点（T4-01）。
 * 金额按万分比计算，尾差由最后一个节点（质保金）吸收，单位分。
 */
export interface QuickPlanInput {
  projectId: number
  contractAmount: number
  /** 第一个节点的计划日期，默认今天 */
  startDate?: string
  /** 节点间隔天数，默认 30 天 */
  intervalDays?: number
  /** 是否覆盖已有节点（软删后重建） */
  replace?: boolean
}

/**
 * 登记收款（T4-03）。
 * receivedAmount 为「累计已收总额」（绝对金额，单位分），不是本次增量。
 */
export interface ReceivePaymentInput {
  id: number
  receivedAmount: number
  receivedDate: string
  note?: string | null
}

/** 全局收款视图（U-07 的未来 30/60/90 天视图） */
export interface PaymentGlobalView {
  range: 30 | 60 | 90
  contractAmount: number
  totalAmount: number
  receivedAmount: number
  outstanding: number
  overdueAmount: number
  upcomingAmount: number
  overdueCount: number
  upcomingCount: number
  overdue: PaymentItem[]
  upcoming: PaymentItem[]
}
