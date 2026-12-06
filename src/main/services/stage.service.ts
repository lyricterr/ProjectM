/**
 * 里程碑域服务：列表、增删改、排序、状态切换。
 * 进度 = done / (total - skipped)，分母为 0 时 progressPct = null。
 */
import { all, count, get, insert, run, tx } from '@main/db'
import { AppError } from '@shared/types/result'
import type { StageStatus } from '@shared/enums'
import type {
  CreateStageInput,
  SetStageStatusInput,
  SetStageStatusResult,
  StageItem,
  StageListResult,
  UpdateStageInput
} from '@shared/types/stage'
import type { ProgressInfo } from '@shared/types/common'
import { diffDays, isValidDateStr, nowIso, today } from '@shared/utils/date'
import { writeLog } from './oplog.service'

const STAGE_STATUS_LIST: StageStatus[] = ['pending', 'in_progress', 'done', 'skipped']

interface StageRow {
  id: number
  project_id: number
  template_id: number | null
  name: string
  seq: number
  planned_date: string | null
  actual_date: string | null
  note: string | null
  status: string
}

function normalizeStatus(status: string): StageStatus {
  return (STAGE_STATUS_LIST as string[]).includes(status) ? (status as StageStatus) : 'pending'
}

function assertProject(projectId: number): void {
  const row = get<{ id: number }>('SELECT id FROM projects WHERE id = @id AND deleted_at IS NULL', {
    id: projectId
  })
  if (!row) throw new AppError('E_NOT_FOUND', '项目不存在或已被删除')
}

function readStage(projectId: number, stageId: number): StageRow {
  const row = get<StageRow>(
    `SELECT id, project_id, template_id, name, seq, planned_date, actual_date, note, status
       FROM project_stages
      WHERE id = @stageId AND project_id = @projectId AND deleted_at IS NULL`,
    { stageId, projectId }
  )
  if (!row) throw new AppError('E_NOT_FOUND', '里程碑不存在或已被删除')
  return row
}

function normalizeDate(value: string | null | undefined, label: string): string | null {
  if (value === null || value === undefined || value === '') return null
  const date = String(value).slice(0, 10)
  if (!isValidDateStr(date)) throw new AppError('E_VALIDATION', `${label}格式应为 YYYY-MM-DD`)
  return date
}

function progressOf(projectId: number): ProgressInfo {
  const row = get<{ total: number; done: number; skipped: number }>(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS done,
            COALESCE(SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END), 0) AS skipped
       FROM project_stages
      WHERE project_id = @projectId AND deleted_at IS NULL`,
    { projectId }
  )
  const total = row?.total ?? 0
  const done = row?.done ?? 0
  const skipped = row?.skipped ?? 0
  const denominator = total - skipped
  return {
    total,
    done,
    skipped,
    progressPct: denominator > 0 ? Math.round((done * 100) / denominator) : null
  }
}

function toStageItem(row: StageRow, currentId: number | null): StageItem {
  const status = normalizeStatus(row.status)
  const unfinished = status !== 'done' && status !== 'skipped'
  let delayed = false
  let delayDays = 0
  if (row.planned_date && unfinished && row.planned_date < today()) {
    delayed = true
    delayDays = diffDays(today(), row.planned_date)
  } else if (row.planned_date && status === 'done' && row.actual_date && row.actual_date > row.planned_date) {
    delayed = true
    delayDays = diffDays(row.actual_date, row.planned_date)
  }
  return {
    id: row.id,
    projectId: row.project_id,
    templateId: row.template_id,
    name: row.name,
    seq: row.seq,
    plannedDate: row.planned_date,
    actualDate: row.actual_date,
    note: row.note,
    status,
    isCurrent: currentId !== null && row.id === currentId,
    delayed,
    delayDays
  }
}

function currentStageId(projectId: number): number | null {
  return (
    get<{ id: number }>(
      `SELECT id FROM project_stages
        WHERE project_id = @projectId AND deleted_at IS NULL AND status NOT IN ('done','skipped')
        ORDER BY seq, id LIMIT 1`,
      { projectId }
    )?.id ?? null
  )
}

function listRows(projectId: number): StageRow[] {
  return all<StageRow>(
    `SELECT id, project_id, template_id, name, seq, planned_date, actual_date, note, status
       FROM project_stages
      WHERE project_id = @projectId AND deleted_at IS NULL
      ORDER BY seq, id`,
    { projectId }
  )
}

export function listStages(input: { projectId: number }): StageListResult {
  assertProject(input.projectId)
  return listResult(input.projectId)
}

function listResult(projectId: number): StageListResult {
  const currentId = currentStageId(projectId)
  return {
    stages: listRows(projectId).map((row) => toStageItem(row, currentId)),
    progress: progressOf(projectId)
  }
}

export function createStage(input: CreateStageInput): StageItem {
  assertProject(input.projectId)
  const name = String(input.name ?? '').trim()
  if (!name) throw new AppError('E_VALIDATION', '请输入里程碑名称')
  const plannedDate = normalizeDate(input.plannedDate, '计划日期')
  const maxSeq = count(
    'SELECT COALESCE(MAX(seq), 0) FROM project_stages WHERE project_id = @projectId',
    { projectId: input.projectId }
  )
  const target = Number.isInteger(input.seq) ? Math.max(1, Number(input.seq)) : maxSeq + 1
  const ts = nowIso()

  const id = tx(() => {
    // 先落一条临时序号，再整体重排，避免插入位置的序号冲突
    const newId = insert(
      `INSERT INTO project_stages
         (project_id, template_id, name, seq, planned_date, actual_date, note, status, created_at, updated_at)
       VALUES (@projectId, NULL, @name, @seq, @plannedDate, NULL, NULL, 'pending', @ts, @ts)`,
      { projectId: input.projectId, name: name.slice(0, 100), seq: maxSeq + 1, plannedDate, ts }
    )
    const ids = listRows(input.projectId).map((row) => row.id).filter((rowId) => rowId !== newId)
    ids.splice(Math.min(target - 1, ids.length), 0, newId)
    ids.forEach((rowId, index) => {
      run('UPDATE project_stages SET seq = @seq WHERE id = @id', { seq: index + 1, id: rowId })
    })
    return newId
  })

  writeLog({
    action: 'stage.create',
    entityType: 'stage',
    entityId: id,
    projectId: input.projectId,
    summary: `新增里程碑「${name}」`
  })
  const row = readStage(input.projectId, id)
  return toStageItem(row, currentStageId(input.projectId))
}

export function updateStage(input: UpdateStageInput): StageItem {
  const row = readStage(input.projectId, input.stageId)
  const patch = input.patch ?? {}
  const sets: string[] = []
  const params: Record<string, unknown> = { id: row.id, ts: nowIso() }

  if (patch.name !== undefined) {
    const name = String(patch.name ?? '').trim()
    if (!name) throw new AppError('E_VALIDATION', '请输入里程碑名称')
    sets.push('name = @name')
    params.name = name.slice(0, 100)
  }
  if (patch.plannedDate !== undefined) {
    sets.push('planned_date = @plannedDate')
    params.plannedDate = normalizeDate(patch.plannedDate, '计划日期')
  }
  if (patch.actualDate !== undefined) {
    const actualDate = normalizeDate(patch.actualDate, '实际完成日期')
    if (normalizeStatus(row.status) === 'done' && actualDate === null) {
      throw new AppError('E_STATE_INVALID', '已完成的里程碑必须填写实际完成日期')
    }
    sets.push('actual_date = @actualDate')
    params.actualDate = actualDate
  }
  if (patch.note !== undefined) {
    const note = patch.note === null ? null : String(patch.note).trim() || null
    sets.push('note = @note')
    params.note = note
  }
  if (!sets.length) return toStageItem(row, currentStageId(input.projectId))

  run(`UPDATE project_stages SET ${sets.join(', ')}, updated_at = @ts WHERE id = @id`, params)
  writeLog({
    action: 'stage.update',
    entityType: 'stage',
    entityId: row.id,
    projectId: input.projectId,
    summary: `修改里程碑「${row.name}」`,
    detail: patch
  })
  const next = readStage(input.projectId, row.id)
  return toStageItem(next, currentStageId(input.projectId))
}

export function deleteStage(input: { projectId: number; stageId: number }): ProgressInfo {
  const row = readStage(input.projectId, input.stageId)
  const ts = nowIso()
  run('UPDATE project_stages SET deleted_at = @ts, updated_at = @ts WHERE id = @id', {
    id: row.id,
    ts
  })
  writeLog({
    action: 'stage.delete',
    entityType: 'stage',
    entityId: row.id,
    projectId: input.projectId,
    summary: `删除里程碑「${row.name}」`
  })
  return progressOf(input.projectId)
}

export function reorderStages(input: { projectId: number; orderedIds: number[] }): StageItem[] {
  assertProject(input.projectId)
  const existing = listRows(input.projectId).map((row) => row.id)
  const ids = input.orderedIds.map((id) => Number(id))
  if (!ids.length) throw new AppError('E_VALIDATION', '排序列表不能为空')
  if (new Set(ids).size !== ids.length) throw new AppError('E_VALIDATION', '排序列表存在重复里程碑')
  if (existing.length !== ids.length || !existing.every((id) => ids.includes(id))) {
    throw new AppError('E_VALIDATION', '排序列表不完整，请刷新后重试')
  }
  tx(() => {
    ids.forEach((id, index) => {
      run('UPDATE project_stages SET seq = @seq, updated_at = @ts WHERE id = @id', {
        seq: index + 1,
        ts: nowIso(),
        id
      })
    })
  })
  writeLog({
    action: 'stage.reorder',
    entityType: 'stage',
    projectId: input.projectId,
    summary: '调整里程碑顺序'
  })
  return listResult(input.projectId).stages
}

export function setStageStatus(input: SetStageStatusInput): SetStageStatusResult {
  const row = readStage(input.projectId, input.stageId)
  if (!(STAGE_STATUS_LIST as string[]).includes(input.status)) {
    throw new AppError('E_VALIDATION', '里程碑状态值不正确')
  }
  let actualDate: string | null
  if (input.status === 'done') {
    actualDate = normalizeDate(input.actualDate ?? null, '实际完成日期') ?? today()
  } else {
    // 置回未完成/跳过时清空实际完成日期
    actualDate = null
  }
  run(
    'UPDATE project_stages SET status = @status, actual_date = @actualDate, updated_at = @ts WHERE id = @id',
    { id: row.id, status: input.status, actualDate, ts: nowIso() }
  )
  writeLog({
    action: 'stage.setStatus',
    entityType: 'stage',
    entityId: row.id,
    projectId: input.projectId,
    summary: `里程碑「${row.name}」状态改为${input.status}`,
    detail: { actualDate }
  })
  const next = readStage(input.projectId, row.id)
  return {
    stage: toStageItem(next, currentStageId(input.projectId)),
    progress: progressOf(input.projectId)
  }
}
