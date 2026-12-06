/**
 * 备份与还原 IPC（T6-03）。
 */
import { z } from 'zod'
import log from 'electron-log/main'
import { handle } from '@main/ipc/result'
import {
  createBackup,
  deleteBackup,
  ensureDailyBackup,
  listBackups,
  openBackupDir,
  restoreBackup
} from '@main/services/backup.service'

const createSchema = z.object({
  reason: z.enum(['manual', 'daily', 'preRestore'])
})

const fileNameSchema = z.object({
  fileName: z.string().min(1, '请指定备份文件').max(260, '备份文件名过长')
})

export function registerBackupIpc(): void {
  handle('backup:list', () => listBackups())

  handle('backup:create', (req) => createBackup(req.reason), createSchema)

  handle('backup:restore', (req) => restoreBackup(req.fileName), fileNameSchema)

  handle('backup:delete', async (req) => {
    await deleteBackup(req.fileName)
  }, fileNameSchema)

  handle('backup:openDir', async () => {
    await openBackupDir()
  })

  // 启动即检查「今天是否已备份」，未备份则自动生成一份（T6-03 验收点）
  void ensureDailyBackup().catch((e: unknown) => {
    log.warn('[backup] 启动每日备份检查失败', e)
  })
}
