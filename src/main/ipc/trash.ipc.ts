/**
 * 回收站 IPC（T6-07 后端）：薄封装 trash.service，不重写业务逻辑。
 */
import { z } from 'zod'
import { handle } from '@main/ipc/result'
import { emitDataChanged } from '@main/ipc/events'
import { writeLog } from '@main/services/oplog.service'
import { emptyTrash, listTrash, purgeTrash, restoreTrash } from '@main/services/trash.service'

const listSchema = z.object({
  kind: z.enum(['file', 'record']).optional(),
  includeRestored: z.boolean().optional()
})

const idsSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请选择要操作的记录').max(500, '一次最多处理 500 项')
})

const emptySchema = z.object({
  olderThanDays: z.number().int().min(1).max(3650).optional()
})

export function registerTrashIpc(): void {
  handle('trash:list', (req) => listTrash(req), listSchema)

  handle(
    'trash:restore',
    async (req) => {
      const result = await restoreTrash(req.ids)
      writeLog({
        action: 'trash.restore',
        entityType: 'system',
        summary: `从回收站还原 ${result.restored} 项${result.failed.length > 0 ? `，失败 ${result.failed.length} 项` : ''}`,
        detail: { ids: req.ids, restored: result.restored, failed: result.failed }
      })
      emitDataChanged('trash')
      emitDataChanged('file')
      return result
    },
    idsSchema
  )

  handle(
    'trash:purge',
    (req) => {
      const result = purgeTrash(req.ids)
      writeLog({
        action: 'trash.purge',
        entityType: 'system',
        summary: `彻底删除回收站 ${result.purged} 项，释放 ${(result.freedBytes / 1024 / 1024).toFixed(1)} MB`,
        detail: { ids: req.ids, purged: result.purged, freedBytes: result.freedBytes, failed: result.failed }
      })
      emitDataChanged('trash')
      return result
    },
    idsSchema
  )

  handle(
    'trash:empty',
    (req) => {
      const result = emptyTrash(req.olderThanDays)
      writeLog({
        action: 'trash.empty',
        entityType: 'system',
        summary:
          req.olderThanDays && req.olderThanDays > 0
            ? `清空回收站（超过 ${req.olderThanDays} 天）共 ${result.purged} 项`
            : `清空回收站共 ${result.purged} 项`,
        detail: { olderThanDays: req.olderThanDays ?? null, ...result }
      })
      emitDataChanged('trash')
      return result
    },
    emptySchema
  )
}
