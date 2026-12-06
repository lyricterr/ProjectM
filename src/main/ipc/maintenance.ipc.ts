/**
 * 维保通道（T4-03 / T4-04）：周期 CRUD、续保、记录 CRUD 与到期总览。
 * 派生状态（有效/即将到期/已到期/已结束）不落库，由 service 按日期与 manual_status 计算。
 */
import { z } from 'zod'
import { handle } from './result'
import { emitDataChanged } from './events'
import { writeLog } from '@main/services/oplog.service'
import {
  addTicket,
  createMaintenance,
  currentMaintenance,
  deleteMaintenance,
  deleteTicket,
  getMaintenance,
  getTicket,
  listMaintenances,
  listTickets,
  maintenanceOverview,
  renewMaintenance,
  updateMaintenance,
  updateTicket,
  upcomingMaintenances
} from '@main/services/maintenance.service'
import { isValidDateStr } from '@shared/utils/date'

const dateSchema = z.string().refine(isValidDateStr, { message: '日期格式应为 YYYY-MM-DD' })

const listSchema = z.object({
  projectId: z.number().int().positive().optional(),
  dueWithin: z.union([z.literal(30), z.literal(60), z.literal(90)]).optional(),
  includeEnded: z.boolean().optional()
})

const createSchema = z.object({
  projectId: z.number().int().positive(),
  startDate: dateSchema,
  endDate: dateSchema,
  scope: z.string().max(200, '维保范围不能超过 200 个字符').nullable().optional(),
  autoRenew: z.boolean().optional(),
  note: z.string().max(500, '备注不能超过 500 个字符').nullable().optional()
})

const updateSchema = z.object({
  id: z.number().int().positive(),
  patch: z.object({
    startDate: dateSchema.optional(),
    endDate: dateSchema.optional(),
    scope: z.string().max(200).nullable().optional(),
    autoRenew: z.boolean().optional(),
    note: z.string().max(500).nullable().optional(),
    manualStatus: z.enum(['active', 'renewed', 'ended']).optional()
  })
})

const renewSchema = z.object({
  id: z.number().int().positive(),
  startDate: dateSchema,
  endDate: dateSchema,
  scope: z.string().max(200).nullable().optional()
})

const addTicketSchema = z.object({
  maintenanceId: z.number().int().positive(),
  date: dateSchema,
  summary: z.string().trim().min(1, '维保内容不能为空').max(200, '维保内容不能超过 200 个字符'),
  handler: z.string().max(50, '经办人不能超过 50 个字符').nullable().optional(),
  hours: z.number().min(0, '工时不能为负数').max(10000, '工时不能超过 10000 小时').nullable().optional(),
  note: z.string().max(500, '备注不能超过 500 个字符').nullable().optional()
})

const updateTicketSchema = z.object({
  id: z.number().int().positive(),
  patch: z.object({
    date: dateSchema.optional(),
    summary: z.string().trim().min(1, '维保内容不能为空').max(200).optional(),
    handler: z.string().max(50).nullable().optional(),
    hours: z.number().min(0).max(10000).nullable().optional(),
    note: z.string().max(500).nullable().optional()
  })
})

const idSchema = z.object({ id: z.number().int().positive() })
const projectIdSchema = z.object({ projectId: z.number().int().positive() })
const ticketListSchema = z.object({
  projectId: z.number().int().positive(),
  maintenanceId: z.number().int().positive().optional()
})
const upcomingSchema = z.object({ days: z.number().int().min(1).max(3650) })

export function registerMaintenanceIpc(): void {
  handle('maintenance:list', (req) => listMaintenances(req), listSchema)

  handle('maintenance:current', (req) => currentMaintenance(req.projectId), projectIdSchema)

  handle('maintenance:overview', () => maintenanceOverview())

  handle('maintenance:upcoming', (req) => upcomingMaintenances(req.days), upcomingSchema)

  handle(
    'maintenance:create',
    (req) => {
      const item = createMaintenance(req)
      writeLog({
        action: 'maintenance.create',
        entityType: 'maintenance',
        entityId: item.id,
        projectId: item.projectId,
        summary: `新增维保周期 ${item.startDate} 至 ${item.endDate}`,
        detail: { scope: item.scope, autoRenew: item.autoRenew }
      })
      emitDataChanged('maintenance', [item.id])
      return item
    },
    createSchema
  )

  handle(
    'maintenance:update',
    (req) => {
      const item = updateMaintenance(req)
      writeLog({
        action: 'maintenance.update',
        entityType: 'maintenance',
        entityId: item.id,
        projectId: item.projectId,
        summary: `修改维保周期 ${item.startDate} 至 ${item.endDate}`,
        detail: req.patch
      })
      emitDataChanged('maintenance', [item.id])
      return item
    },
    updateSchema
  )

  handle(
    'maintenance:renew',
    (req) => {
      const item = renewMaintenance(req)
      writeLog({
        action: 'maintenance.renew',
        entityType: 'maintenance',
        entityId: item.id,
        projectId: item.projectId,
        summary: `维保续保：新周期 ${item.startDate} 至 ${item.endDate}`,
        detail: { fromId: req.id }
      })
      emitDataChanged('maintenance', [item.id, req.id])
      return item
    },
    renewSchema
  )

  handle(
    'maintenance:delete',
    (req) => {
      const item = getMaintenance(req.id)
      deleteMaintenance(req.id)
      writeLog({
        action: 'maintenance.delete',
        entityType: 'maintenance',
        entityId: req.id,
        projectId: item.projectId,
        summary: `删除维保周期 ${item.startDate} 至 ${item.endDate}`
      })
      emitDataChanged('maintenance', [req.id])
      return undefined
    },
    idSchema
  )

  handle('maintenance:listTickets', (req) => listTickets(req.projectId, req.maintenanceId), ticketListSchema)

  handle(
    'maintenance:addTicket',
    (req) => {
      const ticket = addTicket(req)
      writeLog({
        action: 'maintenance.ticket.add',
        entityType: 'maintenance',
        entityId: ticket.maintenanceId,
        projectId: ticket.projectId,
        summary: `新增维保记录：${ticket.date} ${ticket.summary}`,
        detail: { ticketId: ticket.id, handler: ticket.handler, hours: ticket.hours }
      })
      emitDataChanged('maintenance', [ticket.maintenanceId])
      return ticket
    },
    addTicketSchema
  )

  handle(
    'maintenance:updateTicket',
    (req) => {
      const ticket = updateTicket(req)
      writeLog({
        action: 'maintenance.ticket.update',
        entityType: 'maintenance',
        entityId: ticket.maintenanceId,
        projectId: ticket.projectId,
        summary: `修改维保记录：${ticket.date} ${ticket.summary}`,
        detail: { ticketId: ticket.id }
      })
      emitDataChanged('maintenance', [ticket.maintenanceId])
      return ticket
    },
    updateTicketSchema
  )

  handle(
    'maintenance:deleteTicket',
    (req) => {
      const ticket = getTicket(req.id)
      deleteTicket(req.id)
      writeLog({
        action: 'maintenance.ticket.delete',
        entityType: 'maintenance',
        entityId: ticket.maintenanceId,
        projectId: ticket.projectId,
        summary: `删除维保记录：${ticket.date} ${ticket.summary}`,
        detail: { ticketId: ticket.id }
      })
      emitDataChanged('maintenance', [ticket.maintenanceId])
      return undefined
    },
    idSchema
  )
}
