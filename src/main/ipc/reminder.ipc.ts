/**
 * 提醒 IPC（T5-03 / T5-04）
 */
import { z } from 'zod'
import { handle } from './result'
import { emit, emitDataChanged } from './events'
import * as reminderService from '@main/services/reminder.service'

const emptySchema = z.object({}).strict()

const listSchema = z
  .object({
    status: z.enum(['unread', 'read', 'dismissed', 'all']).optional(),
    refType: z.enum(['payment', 'maintenance', 'todo', 'stage', 'system']).optional(),
    page: z.number().int().positive().optional(),
    pageSize: z.number().int().positive().max(500).optional()
  })
  .strict()

const idsSchema = z
  .object({
    ids: z.array(z.number().int().positive()).max(500)
  })
  .strict()

const tickSchema = z
  .object({
    force: z.boolean().optional()
  })
  .strict()

export function registerReminderIpc(): void {
  handle('reminder:list', (query) => reminderService.list(query), listSchema)

  handle('reminder:unreadCount', () => ({ unread: reminderService.unreadCount() }), emptySchema)

  handle('reminder:markRead', (req) => {
    const updated = reminderService.markRead(req.ids)
    emitDataChanged('reminder')
    return { updated }
  }, idsSchema)

  handle('reminder:markAllRead', () => {
    const updated = reminderService.markAllRead()
    emitDataChanged('reminder')
    return { updated }
  }, emptySchema)

  handle('reminder:dismiss', (req) => {
    const updated = reminderService.remove(req.ids)
    emitDataChanged('reminder')
    return { updated }
  }, idsSchema)

  handle('reminder:tick', (req) => {
    const result = reminderService.tick(req.force === true)
    if (result.created > 0) {
      emit('evt:reminder:new', {
        count: result.created,
        unread: reminderService.unreadCount()
      })
    }
    return result
  }, tickSchema)
}
