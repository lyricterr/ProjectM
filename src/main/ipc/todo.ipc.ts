/**
 * 待办 IPC（T5-01 / T5-02）
 */
import { z } from 'zod'
import { handle } from './result'
import { emitDataChanged } from './events'
import * as todoService from '@main/services/todo.service'

const prioritySchema = z.enum(['P0', 'P1', 'P2', 'P3'])
const repeatRuleSchema = z.enum(['none', 'daily', 'weekly', 'monthly', 'weekday'])
const statusSchema = z.enum(['pending', 'in_progress', 'done', 'cancelled'])

const emptySchema = z.object({}).strict()

const listSchema = z
  .object({
    projectId: z.number().int().positive().optional(),
    status: z.enum(['pending', 'in_progress', 'done', 'cancelled', 'open', 'all']).optional(),
    priority: prioritySchema.optional(),
    overdueOnly: z.boolean().optional(),
    keyword: z.string().max(200).optional(),
    dueFrom: z.string().max(10).optional(),
    dueTo: z.string().max(10).optional(),
    sort: z.enum(['due', 'priority', 'created']).optional(),
    order: z.enum(['asc', 'desc']).optional(),
    page: z.number().int().positive().optional(),
    pageSize: z.number().int().positive().max(500).optional()
  })
  .strict()

const createSchema = z
  .object({
    projectId: z.number().int().positive(),
    title: z.string().trim().min(1).max(200),
    detail: z.string().max(2000).optional(),
    priority: prioritySchema.optional(),
    dueDate: z.string().max(10).nullable().optional(),
    repeatRule: repeatRuleSchema.optional(),
    repeatUntil: z.string().max(10).nullable().optional(),
    remindEnabled: z.boolean().optional(),
    pinned: z.boolean().optional()
  })
  .strict()

const updateSchema = z
  .object({
    id: z.number().int().positive(),
    patch: z
      .object({
        title: z.string().trim().min(1).max(200).optional(),
        detail: z.string().max(2000).nullable().optional(),
        priority: prioritySchema.optional(),
        dueDate: z.string().max(10).nullable().optional(),
        repeatRule: repeatRuleSchema.optional(),
        repeatUntil: z.string().max(10).nullable().optional(),
        remindEnabled: z.boolean().optional(),
        pinned: z.boolean().optional(),
        status: statusSchema.optional(),
        projectId: z.number().int().positive().optional()
      })
      .strict()
  })
  .strict()

const setStatusSchema = z
  .object({
    id: z.number().int().positive(),
    status: statusSchema
  })
  .strict()

const pinSchema = z
  .object({
    id: z.number().int().positive(),
    pinned: z.boolean()
  })
  .strict()

const idSchema = z
  .object({
    id: z.number().int().positive()
  })
  .strict()

const reorderSchema = z
  .object({
    projectId: z.number().int().positive().nullable().optional(),
    ids: z.array(z.number().int().positive()).max(500)
  })
  .strict()

export function registerTodoIpc(): void {
  handle('todo:today', () => todoService.todayGroups(), emptySchema)

  handle('todo:list', (query) => todoService.list(query), listSchema)

  handle('todo:create', (input) => {
    const item = todoService.create(input)
    emitDataChanged('todo', [item.id])
    return item
  }, createSchema)

  handle('todo:update', (input) => {
    const item = todoService.update(input)
    emitDataChanged('todo', [item.id])
    return item
  }, updateSchema)

  handle('todo:setStatus', (req) => {
    const result = todoService.setStatus(req.id, req.status)
    const ids = [result.todo.id]
    if (result.nextTodo) ids.push(result.nextTodo.id)
    emitDataChanged('todo', ids)
    return result
  }, setStatusSchema)

  handle('todo:pin', (req) => {
    const item = todoService.setPinned(req.id, req.pinned)
    emitDataChanged('todo', [item.id])
    return item
  }, pinSchema)

  handle('todo:delete', (req) => {
    todoService.remove(req.id)
    emitDataChanged('todo', [req.id])
    return undefined
  }, idSchema)

  handle('todo:reorder', (req) => {
    const result = todoService.reorder({ projectId: req.projectId ?? null, ids: req.ids })
    emitDataChanged('todo', req.ids)
    return result
  }, reorderSchema)
}
