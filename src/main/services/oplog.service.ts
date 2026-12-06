/**
 * 操作日志（T6-05）：关键写操作留痕，供「操作日志」页查看与导出。
 * 约定：writeLog 永不抛异常，避免日志失败影响主流程。
 */
import log from 'electron-log/main'
import { run } from '@main/db'
import type { LogEntityType } from '@shared/enums'
import { nowIso } from '@shared/utils/date'

export interface WriteLogInput {
  /** 动作标识，如 'project.create' / 'file.archive' */
  action: string
  entityType: LogEntityType | string
  entityId?: number | null
  projectId?: number | null
  /** 中文摘要，直接展示给用户 */
  summary: string
  /** 附加信息，落库前 JSON 序列化 */
  detail?: unknown
}

export function writeLog(input: WriteLogInput): void {
  try {
    run(
      `INSERT INTO operation_logs (ts, action, entity_type, entity_id, project_id, summary, detail_json, created_at)
       VALUES (@ts, @action, @entityType, @entityId, @projectId, @summary, @detail, @ts)`,
      {
        ts: nowIso(),
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        projectId: input.projectId ?? null,
        summary: input.summary,
        detail: input.detail === undefined ? null : JSON.stringify(input.detail)
      }
    )
  } catch (e) {
    log.warn('[oplog] 写入操作日志失败', e)
  }
}

/** 清理超过保留天数的日志，返回删除条数 */
export function cleanupOldLogs(keepDays: number): number {
  try {
    const result = run(
      `DELETE FROM operation_logs WHERE julianday('now','localtime') - julianday(substr(ts, 1, 10)) > @days`,
      { days: keepDays }
    )
    return result.changes
  } catch (e) {
    log.warn('[oplog] 清理操作日志失败', e)
    return 0
  }
}
