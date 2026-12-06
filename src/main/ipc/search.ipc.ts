/**
 * 全局搜索 IPC（T2-08）。
 */
import { z } from 'zod'
import { handle } from '@main/ipc/result'
import { querySearch } from '@main/services/search.service'

const GROUP_KEYS = ['projects', 'files', 'todos', 'payments'] as const

const querySchema = z.object({
  keyword: z.string().max(200, '关键词过长'),
  groups: z.array(z.enum(GROUP_KEYS)).max(GROUP_KEYS.length).optional(),
  limit: z.number().int().min(1).max(20).optional()
})

export function registerSearchIpc(): void {
  handle('search:query', (req) => querySearch(req), querySchema)
}
