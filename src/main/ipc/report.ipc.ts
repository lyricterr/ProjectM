/**
 * 报表导出 IPC（T6-02）。
 */
import { existsSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { app, BrowserWindow, dialog, shell } from 'electron'
import log from 'electron-log/main'
import { z } from 'zod'
import { handle } from '@main/ipc/result'
import { emitJobDone } from '@main/ipc/events'
import { writeLog } from '@main/services/oplog.service'
import {
  buildReadinessMatrix,
  exportReadinessMatrix,
  exportReports,
  normalizeKinds,
  reportFileName
} from '@main/services/report.service'
import { AppError } from '@shared/types/result'
import { today } from '@shared/utils/date'

const KINDS = ['projects', 'payments', 'todos', 'maintenance', 'documents', 'readiness'] as const

const exportSchema = z.object({
  kind: z.enum(KINDS),
  kinds: z.array(z.enum(KINDS)).max(KINDS.length).optional(),
  projectId: z.number().int().positive().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '起始日期格式应为 YYYY-MM-DD').optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '结束日期格式应为 YYYY-MM-DD').optional(),
  saveAs: z.boolean().optional(),
  targetPath: z.string().min(1).optional()
})

const openFolderSchema = z.object({ path: z.string().optional() })

const readinessQuerySchema = z.object({
  projectId: z.number().int().positive().optional(),
  typeCode: z.string().min(1).optional(),
  includeArchived: z.boolean().optional(),
  requiredOnly: z.boolean().optional()
})

const exportReadinessSchema = readinessQuerySchema.extend({
  targetPath: z.string().min(1).optional()
})

export function registerReportIpc(): void {
  handle(
    'report:exportExcel',
    async (req, event) => {
      const jobId = `report-${Date.now()}`
      const kinds = normalizeKinds(req)
      const fileName = reportFileName(kinds, today())
      let chosenPath = req.targetPath ?? ''
      if (!chosenPath) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const result = win
          ? await dialog.showSaveDialog(win, {
              title: '导出 Excel 报表',
              defaultPath: join(app.getPath('documents'), fileName),
              filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
            })
          : await dialog.showSaveDialog({
              title: '导出 Excel 报表',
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
        const exported = await exportReports(req, targetPath)
        writeLog({
          action: 'report.export',
          entityType: 'system',
          summary: `导出报表：${exported.sheets.join('、')}（${exported.rows} 行）`,
          detail: { path: exported.path, rows: exported.rows, sheets: exported.sheets }
        })
        emitJobDone(jobId, true, exported)
        return exported
      } catch (e) {
        log.error('[report] 导出 Excel 失败', e)
        const code = e instanceof AppError ? e.code : 'E_UNKNOWN'
        emitJobDone(jobId, false, undefined, code)
        throw e
      }
    },
    exportSchema
  )

  // 只读：不写 operation_logs
  handle('report:readinessMatrix', (req) => buildReadinessMatrix(req), readinessQuerySchema)

  handle(
    'report:exportReadiness',
    async (req, event) => {
      const jobId = `readiness-${Date.now()}`
      const fileName = `资料齐全度矩阵-${today().replace(/-/g, '')}.xlsx`
      let chosenPath = req.targetPath ?? ''
      if (!chosenPath) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const result = win
          ? await dialog.showSaveDialog(win, {
              title: '导出资料齐全度矩阵',
              defaultPath: join(app.getPath('documents'), fileName),
              filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
            })
          : await dialog.showSaveDialog({
              title: '导出资料齐全度矩阵',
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
        const exported = await exportReadinessMatrix(req, targetPath)
        emitJobDone(jobId, true, exported)
        return exported
      } catch (e) {
        log.error('[report] 导出资料齐全度矩阵失败', e)
        const code = e instanceof AppError ? e.code : 'E_UNKNOWN'
        emitJobDone(jobId, false, undefined, code)
        throw e
      }
    },
    exportReadinessSchema
  )

  handle(
    'report:openFolder',
    (req) => {
      if (!req.path || !existsSync(req.path)) {
        throw new AppError('E_PATH_MISSING', '导出文件不存在或已被移动')
      }
      if (!statSync(req.path).isFile()) {
        throw new AppError('E_PATH_INVALID', `无法打开：${basename(req.path)} 不是文件`)
      }
      shell.showItemInFolder(req.path)
    },
    openFolderSchema
  )
}
