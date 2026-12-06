/**
 * 操作日志 IPC（T6-05 / 02 §7 / 05 U-14）。
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, BrowserWindow, dialog } from 'electron'
import log from 'electron-log/main'
import { z } from 'zod'
import { all, count } from '@main/db'
import { handle } from '@main/ipc/result'
import { cleanupOldLogs, writeLog } from '@main/services/oplog.service'
import { getSettings } from '@main/services/settings.service'
import { LogEntityType } from '@shared/enums'
import type { OperationLogItem } from '@shared/types/settings'
import { AppError } from '@shared/types/result'
import { today } from '@shared/utils/date'
import type { PageResult } from '@shared/types/common'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const listSchema = z.object({
  from: z.string().regex(DATE_RE, '起始日期格式应为 YYYY-MM-DD').optional(),
  to: z.string().regex(DATE_RE, '结束日期格式应为 YYYY-MM-DD').optional(),
  actions: z.array(z.string().min(1).max(60)).max(50).optional(),
  keyword: z.string().max(100).optional(),
  projectId: z.number().int().positive().optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(200).optional()
})

const exportSchema = z.object({
  from: z.string().regex(DATE_RE, '起始日期格式应为 YYYY-MM-DD').optional(),
  to: z.string().regex(DATE_RE, '结束日期格式应为 YYYY-MM-DD').optional()
})

const ACTION_LABEL: Record<string, string> = {
  'file.archive': '归档文件',
  'file.move': '移动文件',
  'file.rename': '重命名文件',
  'file.delete': '删除文件',
  'file.restore': '还原文件',
  'file.relocate': '重新定位文件',
  'file.tag': '文件标签变更',
  'project.create': '新建项目',
  'project.update': '修改项目',
  'project.archive': '归档项目',
  'project.delete': '删除项目',
  'project.restore': '还原项目',
  'project.status': '项目状态变更',
  'project.open': '打开项目',
  'payment.create': '新建收款节点',
  'payment.update': '修改收款节点',
  'payment.delete': '删除收款节点',
  'payment.receive': '登记回款',
  'payment.restore': '还原收款节点',
  'maintenance.create': '新建维保周期',
  'maintenance.update': '修改维保周期',
  'maintenance.renew': '续保',
  'maintenance.delete': '删除维保周期',
  'todo.create': '新建待办',
  'todo.update': '修改待办',
  'todo.done': '完成待办',
  'todo.status': '待办状态变更',
  'todo.delete': '删除待办',
  'todo.restore': '还原待办',
  'stage.create': '新增里程碑',
  'stage.update': '更新里程碑',
  'stage.delete': '删除里程碑',
  'template.create': '新建模板',
  'template.update': '修改模板',
  'template.delete': '删除模板',
  'settings.update': '修改设置',
  'backup.create': '创建备份',
  'backup.restore': '还原备份',
  'backup.delete': '删除备份',
  'migration.export': '导出迁移包',
  'migration.import': '导入迁移包',
  'report.export': '导出报表',
  'log.export': '导出操作日志',
  'trash.restore': '还原回收站',
  'trash.purge': '彻底删除回收站',
  'trash.empty': '清空回收站'
}

function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? action
}

function entityLabel(entityType: string): string {
  return LogEntityType[entityType as keyof typeof LogEntityType] ?? entityType
}

interface LogRow {
  id: number
  ts: string
  action: string
  entityType: string
  entityId: number | null
  projectId: number | null
  projectName: string | null
  summary: string
  detailJson: string | null
}

interface QueryParts {
  where: string[]
  params: Record<string, string | number>
}

function buildWhere(query: {
  from?: string
  to?: string
  actions?: string[]
  keyword?: string
  projectId?: number
}): QueryParts {
  const where: string[] = ['1 = 1']
  const params: Record<string, string | number> = {}
  if (query.from) {
    where.push(`substr(l.ts, 1, 10) >= @from`)
    params.from = query.from
  }
  if (query.to) {
    where.push(`substr(l.ts, 1, 10) <= @to`)
    params.to = query.to
  }
  if (query.actions && query.actions.length > 0) {
    const pieces: string[] = []
    query.actions.forEach((action, index) => {
      const key = `a${index}`
      pieces.push(`(l.action = @${key} OR l.action LIKE @${key}p)`)
      params[key] = action
      params[`${key}p`] = `${action}.%`
    })
    where.push(`(${pieces.join(' OR ')})`)
  }
  if (query.keyword && query.keyword.trim() !== '') {
    where.push(
      `(l.summary LIKE @kw ESCAPE '\\' OR l.action LIKE @kw ESCAPE '\\' OR COALESCE(l.detail_json, '') LIKE @kw ESCAPE '\\')`
    )
    params.kw = `%${query.keyword.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
  }
  if (query.projectId) {
    where.push(`l.project_id = @projectId`)
    params.projectId = query.projectId
  }
  return { where, params }
}

function selectLogs(where: string[], params: Record<string, string | number>, extra: string): LogRow[] {
  return all<LogRow>(
    `SELECT l.id AS id,
            l.ts AS ts,
            l.action AS action,
            l.entity_type AS entityType,
            l.entity_id AS entityId,
            l.project_id AS projectId,
            p.name AS projectName,
            l.summary AS summary,
            l.detail_json AS detailJson
     FROM operation_logs l
     LEFT JOIN projects p ON p.id = l.project_id
     WHERE ${where.join(' AND ')}
     ${extra}`,
    params
  )
}

function toItem(row: LogRow): OperationLogItem {
  return {
    id: row.id,
    ts: row.ts,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    projectId: row.projectId,
    projectName: row.projectName,
    summary: row.summary,
    detailJson: row.detailJson
  }
}

function csvCell(value: string | number | null): string {
  const text = value === null || value === undefined ? '' : String(value)
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

export function registerLogIpc(): void {
  handle(
    'log:list',
    (req) => {
      const page = req.page && req.page > 0 ? req.page : 1
      const pageSize = req.pageSize && req.pageSize > 0 ? Math.min(req.pageSize, 200) : 50
      const { where, params } = buildWhere(req)
      const total = count(
        `SELECT COUNT(*) AS n FROM operation_logs l WHERE ${where.join(' AND ')}`,
        params
      )
      const rows = selectLogs(where, { ...params, limit: pageSize, offset: (page - 1) * pageSize }, 'ORDER BY l.ts DESC, l.id DESC LIMIT @limit OFFSET @offset')
      const result: PageResult<OperationLogItem> = {
        rows: rows.map(toItem),
        total,
        page,
        pageSize
      }
      return result
    },
    listSchema
  )

  handle(
    'log:exportCsv',
    async (req, event) => {
      const { where, params } = buildWhere(req)
      const rows = selectLogs(where, params, 'ORDER BY l.ts ASC, l.id ASC LIMIT 100000')
      const header = ['时间', '类型', '操作', '对象ID', '项目', '摘要', '详情']
      const lines = [header.map(csvCell).join(',')]
      for (const row of rows) {
        lines.push(
          [
            row.ts.replace('T', ' ').slice(0, 19),
            entityLabel(row.entityType),
            actionLabel(row.action),
            row.entityId,
            row.projectName,
            row.summary,
            row.detailJson
          ]
            .map((value) => csvCell(value === undefined ? null : value))
            .join(',')
        )
      }

      const fromLabel = (req.from ?? today()).replace(/-/g, '')
      const toLabel = (req.to ?? today()).replace(/-/g, '')
      const fileName = `操作日志-${fromLabel}-${toLabel}.csv`
      const win = BrowserWindow.fromWebContents(event.sender)
      const options = {
        title: '导出操作日志',
        defaultPath: join(app.getPath('documents'), fileName),
        filters: [{ name: 'CSV 文件', extensions: ['csv'] }]
      }
      const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (picked.canceled || !picked.filePath) throw new AppError('E_CANCELLED', '已取消导出')
      const targetPath = picked.filePath.toLowerCase().endsWith('.csv') ? picked.filePath : `${picked.filePath}.csv`
      try {
        mkdirSync(dirname(targetPath), { recursive: true })
        writeFileSync(targetPath, `\uFEFF${lines.join('\r\n')}`, 'utf8')
      } catch (e) {
        throw new AppError('E_PERMISSION', `写入 CSV 失败：${e instanceof Error ? e.message : String(e)}`)
      }
      writeLog({
        action: 'log.export',
        entityType: 'system',
        summary: `导出操作日志（${rows.length} 条）`,
        detail: { path: targetPath, from: req.from ?? null, to: req.to ?? null }
      })
      return { path: targetPath }
    },
    exportSchema
  )

  // 启动时按 settings.operationLogKeepDays 清理过期日志（默认 90 天）
  try {
    const keepDays = getSettings().operationLogKeepDays
    const removed = cleanupOldLogs(keepDays)
    if (removed > 0 && existsSync(app.getPath('logs'))) {
      log.info(`[log] 已清理 ${removed} 条超过 ${keepDays} 天的操作日志`)
    }
  } catch (e) {
    log.warn('[log] 清理过期日志失败', e)
  }
}
