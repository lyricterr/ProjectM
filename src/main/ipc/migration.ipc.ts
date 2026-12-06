/**
 * 迁移包导出 / 导入 IPC（T6-04）。
 */
import { join } from 'node:path'
import { app, BrowserWindow, dialog } from 'electron'
import log from 'electron-log/main'
import { z } from 'zod'
import { handle } from '@main/ipc/result'
import { emitJobDone } from '@main/ipc/events'
import { exportMigrationPackage, importMigrationPackage } from '@main/services/migration.service'
import { AppError } from '@shared/types/result'

const importSchema = z.object({
  zipPath: z.string().max(500).optional().default(''),
  mode: z.enum(['overwrite', 'new']),
  newRoot: z.string().max(500).optional()
})

const exportSchema = z.object({ targetPath: z.string().max(500).optional() })

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function defaultZipName(): string {
  const now = new Date()
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `projectm-migration-${date}-${time}.zip`
}

export function registerMigrationIpc(): void {
  handle(
    'migration:export',
    async (req, event) => {
      const jobId = `migration-export-${Date.now()}`
      let chosen = req.targetPath ?? ''
      if (!chosen) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const options = {
          title: '导出迁移包',
          defaultPath: join(app.getPath('documents'), defaultZipName()),
          filters: [{ name: '迁移包', extensions: ['zip'] }]
        }
        const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
        if (picked.canceled || !picked.filePath) throw new AppError('E_CANCELLED', '已取消导出迁移包')
        chosen = picked.filePath
      }
      const targetPath = chosen.toLowerCase().endsWith('.zip') ? chosen : `${chosen}.zip`
      try {
        const result = await exportMigrationPackage(targetPath)
        emitJobDone(jobId, true, result)
        return result
      } catch (e) {
        log.error('[migration] 导出迁移包失败', e)
        emitJobDone(jobId, false, undefined, e instanceof AppError ? e.code : 'E_UNKNOWN')
        throw e
      }
    },
    exportSchema
  )

  handle(
    'migration:import',
    async (req, event) => {
      const jobId = `migration-import-${Date.now()}`
      let zipPath = req.zipPath.trim()
      if (!zipPath) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const options = {
          title: '选择迁移包',
          filters: [{ name: '迁移包', extensions: ['zip'] }],
          properties: ['openFile'] as Array<'openFile'>
        }
        const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
        if (picked.canceled || picked.filePaths.length === 0) {
          throw new AppError('E_CANCELLED', '已取消导入迁移包')
        }
        zipPath = picked.filePaths[0]
      }
      try {
        const report = await importMigrationPackage({ ...req, zipPath })
        emitJobDone(jobId, true, report)
        return report
      } catch (e) {
        log.error('[migration] 导入迁移包失败', e)
        emitJobDone(jobId, false, undefined, e instanceof AppError ? e.code : 'E_UNKNOWN')
        throw e
      }
    },
    importSchema
  )
}
