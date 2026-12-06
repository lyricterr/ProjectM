/**
 * 每周复盘 IPC（T5-07）：读取统计 + 导出 Excel。
 */
import { extname, join } from 'node:path'
import { app, BrowserWindow, dialog } from 'electron'
import log from 'electron-log/main'
import { z } from 'zod'
import { emitJobDone } from '@main/ipc/events'
import { handle } from '@main/ipc/result'
import { writeLog } from '@main/services/oplog.service'
import { exportWeeklyReviewExcel, getWeeklyReview } from '@main/services/weeklyReview.service'
import { AppError } from '@shared/types/result'
import { today } from '@shared/utils/date'

const dateSchema = z.object({
  weekStart: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
    .optional()
})

const exportSchema = dateSchema.extend({
  targetPath: z.string().min(1).optional()
})

export function registerWeeklyIpc(): void {
  handle('report:weeklyReview', (req) => getWeeklyReview(req), dateSchema)

  handle(
    'report:exportWeeklyReview',
    async (req, event) => {
      const jobId = `weekly-review-${Date.now()}`
      const fileName = `每周复盘-${today().replace(/-/g, '')}.xlsx`
      let chosenPath = req.targetPath ?? ''
      if (!chosenPath) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const result = win
          ? await dialog.showSaveDialog(win, {
              title: '导出每周复盘',
              defaultPath: join(app.getPath('documents'), fileName),
              filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
            })
          : await dialog.showSaveDialog({
              title: '导出每周复盘',
              defaultPath: join(app.getPath('documents'), fileName),
              filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
            })
        if (result.canceled || !result.filePath) {
          throw new AppError('E_CANCELLED', '已取消导出')
        }
        chosenPath = result.filePath
      }
      const targetPath = extname(chosenPath).toLowerCase() === '.xlsx' ? chosenPath : `${chosenPath}.xlsx`

      try {
        const exported = await exportWeeklyReviewExcel(req, targetPath)
        writeLog({
          action: 'report.exportWeeklyReview',
          entityType: 'system',
          summary: `导出每周复盘：${exported.sheets.join('、')}（${exported.rows} 行）`,
          detail: { path: exported.path, rows: exported.rows, sheets: exported.sheets }
        })
        emitJobDone(jobId, true, exported)
        return exported
      } catch (e) {
        log.error('[weekly] 导出每周复盘失败', e)
        const code = e instanceof AppError ? e.code : 'E_UNKNOWN'
        emitJobDone(jobId, false, undefined, code)
        throw e
      }
    },
    exportSchema
  )
}
