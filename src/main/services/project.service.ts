/**
 * 项目域服务：列表、详情、新建（含物理目录）、编辑、状态、归档、软删/还原、迁移目录。
 */
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { all, count, get, insert, run, tx } from '@main/db'
import { assertInsideRoot, joinRel, pathExists, resolveInRoot } from '@main/fs/pathGuard'
import { sanitizeName } from '@main/fs/sanitize'
import { toLongPath } from '@main/fs/longPath'
import { requireProjectRoot } from '@main/services/settings.service'
import { trashRecord } from '@main/services/trash.service'
import { resolveTemplateForCreate } from '@main/services/template.service'
import { AppError } from '@shared/types/result'
import type { ProjectStatus } from '@shared/enums'
import type {
  CreateProjectInput,
  CreateProjectResult,
  ProjectDetail,
  ProjectListItem,
  ProjectListQuery,
  ProjectRelocateResult,
  SetProjectStatusInput,
  SkeletonNode,
  StageInput,
  UpdateProjectInput
} from '@shared/types/project'
import type { ReadinessInfo } from '@shared/types/common'
import { addDays, diffDays, isValidDateStr, nowIso, today } from '@shared/utils/date'
import { writeLog } from './oplog.service'

const PROJECT_STATUS_LIST: ProjectStatus[] = [
  'not_started',
  'in_progress',
  'paused',
  'completed',
  'terminated'
]

interface ProjectRow {
  id: number
  code: string | null
  name: string
  rel_dir: string
  type_id: number | null
  client_name: string | null
  client_contact: string | null
  owner: string | null
  contract_amount: number
  start_date: string | null
  end_date: string | null
  risk_note: string | null
  last_opened_at: string | null
  status: string
  archived: number
  deleted_at: string | null
  created_at: string
  updated_at: string
}

interface ProjectListRow extends ProjectRow {
  type_code: string | null
  type_name: string | null
  stage_total: number
  stage_done: number
  stage_skipped: number
  current_stage_name: string | null
  file_count: number
  overdue_payment_count: number
  required_total: number
  required_ready: number
}

const LIST_SELECT = `
  SELECT p.id, p.code, p.name, p.rel_dir, p.type_id, p.client_name, p.client_contact, p.owner,
         p.contract_amount, p.start_date, p.end_date, p.risk_note, p.last_opened_at,
         p.status, p.archived, p.deleted_at, p.created_at, p.updated_at,
         t.code AS type_code, t.name AS type_name,
         (SELECT COUNT(*) FROM project_stages s
           WHERE s.project_id = p.id AND s.deleted_at IS NULL) AS stage_total,
         (SELECT COUNT(*) FROM project_stages s
           WHERE s.project_id = p.id AND s.deleted_at IS NULL AND s.status = 'done') AS stage_done,
         (SELECT COUNT(*) FROM project_stages s
           WHERE s.project_id = p.id AND s.deleted_at IS NULL AND s.status = 'skipped') AS stage_skipped,
         (SELECT s.name FROM project_stages s
           WHERE s.project_id = p.id AND s.deleted_at IS NULL AND s.status NOT IN ('done','skipped')
           ORDER BY s.seq, s.id LIMIT 1) AS current_stage_name,
         (SELECT COUNT(*) FROM files f
           WHERE f.project_id = p.id AND f.deleted_at IS NULL AND f.status = 'ok') AS file_count,
         (SELECT COUNT(*) FROM payments pm
           WHERE pm.project_id = p.id AND pm.deleted_at IS NULL
             AND pm.status IN ('pending','partial')
             AND pm.planned_date IS NOT NULL
             AND pm.planned_date < date('now','localtime')) AS overdue_payment_count,
         (SELECT COUNT(*) FROM project_doc_nodes n
           WHERE n.project_id = p.id AND n.required = 1) AS required_total,
         (SELECT COUNT(*) FROM project_doc_nodes n
           WHERE n.project_id = p.id AND n.required = 1
             AND EXISTS (SELECT 1 FROM files f
                          WHERE f.project_id = n.project_id AND f.deleted_at IS NULL AND f.status = 'ok'
                            AND (f.node_id = n.id
                                 OR substr(f.rel_path, 1, length(n.rel_path) + 1) = n.rel_path || '/'))) AS required_ready
    FROM projects p
    LEFT JOIN project_types t ON t.id = p.type_id
`

function progressPctOf(done: number, total: number, skipped: number): number | null {
  const denominator = total - skipped
  if (denominator <= 0) return null
  return Math.round((done * 100) / denominator)
}

function toListItem(row: ProjectListRow): ProjectListItem {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    relDir: row.rel_dir,
    typeCode: row.type_code,
    typeName: row.type_name,
    clientName: row.client_name,
    owner: row.owner,
    contractAmount: row.contract_amount,
    status: normalizeStatus(row.status),
    archived: row.archived === 1,
    startDate: row.start_date,
    endDate: row.end_date,
    progressPct: progressPctOf(row.stage_done, row.stage_total, row.stage_skipped),
    readyPct:
      row.required_total > 0 ? Math.round((row.required_ready * 100) / row.required_total) : null,
    stageTotal: row.stage_total,
    stageDone: row.stage_done,
    currentStageName: row.current_stage_name,
    fileCount: row.file_count,
    overduePaymentCount: row.overdue_payment_count,
    updatedAt: row.updated_at,
    lastOpenedAt: row.last_opened_at
  }
}

function normalizeStatus(status: string): ProjectStatus {
  return (PROJECT_STATUS_LIST as string[]).includes(status) ? (status as ProjectStatus) : 'not_started'
}

function compareNullable<T extends string | number>(
  a: T | null,
  b: T | null,
  order: 1 | -1
): number {
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  if (typeof a === 'number' && typeof b === 'number') return (a - b) * order
  return String(a).localeCompare(String(b), 'zh-CN') * order
}

/** 列表查询：筛选 + 排序 + 可选分页 */
export function listProjects(query: ProjectListQuery): ProjectListItem[] {
  const where: string[] = ['p.deleted_at IS NULL']
  const params: Record<string, unknown> = {}

  if (!query.includeArchived) where.push('p.archived = 0')
  if (query.status && query.status !== 'all') {
    if (!(PROJECT_STATUS_LIST as string[]).includes(query.status)) {
      throw new AppError('E_VALIDATION', '项目状态筛选值不正确')
    }
    where.push('p.status = @status')
    params.status = query.status
  }
  if (query.typeCode) {
    where.push('t.code = @typeCode')
    params.typeCode = query.typeCode
  }
  const keyword = (query.keyword ?? '').trim()
  if (keyword) {
    where.push(
      "(instr(lower(p.name), lower(@kw)) > 0 OR instr(lower(IFNULL(p.client_name,'')), lower(@kw)) > 0 OR instr(lower(IFNULL(p.code,'')), lower(@kw)) > 0)"
    )
    params.kw = keyword
  }

  const rows = all<ProjectListRow>(`${LIST_SELECT} WHERE ${where.join(' AND ')}`, params)
  const order: 1 | -1 = query.order === 'asc' ? 1 : -1
  const sortKey = query.sort ?? 'updated'

  rows.sort((a, b) => {
    switch (sortKey) {
      case 'name':
        return a.name.localeCompare(b.name, 'zh-CN') * order
      case 'created':
        return compareNullable(a.created_at, b.created_at, order)
      case 'amount':
        return compareNullable(a.contract_amount, b.contract_amount, order)
      case 'progress':
        return compareNullable(
          progressPctOf(a.stage_done, a.stage_total, a.stage_skipped),
          progressPctOf(b.stage_done, b.stage_total, b.stage_skipped),
          order
        )
      case 'lastOpened':
        return compareNullable(a.last_opened_at, b.last_opened_at, order)
      default:
        return compareNullable(a.updated_at, b.updated_at, order)
    }
  })

  const page = query.page ?? null
  const pageSize = query.pageSize ?? null
  const sliced =
    page !== null || pageSize !== null
      ? rows.slice(
          ((page ?? 1) - 1) * (pageSize ?? 50),
          (page ?? 1) * (pageSize ?? 50)
        )
      : rows
  return sliced.map(toListItem)
}

function readProjectRow(id: number, includeDeleted = false): ProjectRow {
  const row = get<ProjectRow>(
    `SELECT * FROM projects WHERE id = @id${includeDeleted ? '' : ' AND deleted_at IS NULL'}`,
    { id }
  )
  if (!row) throw new AppError('E_NOT_FOUND', '项目不存在或已被删除')
  return row
}

function readListRow(id: number): ProjectListRow | undefined {
  return get<ProjectListRow>(`${LIST_SELECT} WHERE p.id = @id AND p.deleted_at IS NULL`, { id })
}

function maintenanceLabel(
  manualStatus: string | null,
  endDate: string | null
): string | null {
  if (!manualStatus && !endDate) return null
  if (manualStatus === 'ended') return '已结束'
  if (endDate) {
    const days = diffDays(endDate, today())
    if (days < 0) return '已到期'
    if (manualStatus === 'renewed') return '已续期'
    if (days <= 30) return '即将到期'
    return '维保中'
  }
  return manualStatus === 'renewed' ? '已续期' : '维保中'
}

/** 项目详情（含统计、最近文件） */
export function getProjectDetail(id: number): ProjectDetail {
  const row = readListRow(id)
  if (!row) throw new AppError('E_NOT_FOUND', '项目不存在或已被删除')

  run('UPDATE projects SET last_opened_at = @ts WHERE id = @id', { id, ts: nowIso() })

  const payment = get<{ received: number; outstanding: number }>(
    `SELECT COALESCE(SUM(received_amount), 0) AS received,
            COALESCE(SUM(CASE WHEN status IN ('pending','partial') THEN amount - received_amount ELSE 0 END), 0) AS outstanding
       FROM payments
      WHERE project_id = @id AND deleted_at IS NULL AND status <> 'cancelled'`,
    { id }
  )
  const todoOpenCount = count(
    "SELECT COUNT(*) FROM todos WHERE project_id = @id AND deleted_at IS NULL AND status IN ('pending','in_progress')",
    { id }
  )
  const maintenance = get<{ manual_status: string | null; end_date: string | null }>(
    `SELECT manual_status, end_date FROM maintenances
      WHERE project_id = @id AND deleted_at IS NULL
      ORDER BY start_date DESC, id DESC LIMIT 1`,
    { id }
  )
  const recentFiles = all<{
    id: number
    name: string
    relPath: string
    mtime: string | null
    size: number
  }>(
    `SELECT id, name, rel_path AS relPath, mtime, size FROM files
      WHERE project_id = @id AND deleted_at IS NULL AND status = 'ok'
      ORDER BY COALESCE(mtime, updated_at) DESC, id DESC LIMIT 5`,
    { id }
  )
  const readiness: ReadinessInfo = {
    requiredTotal: row.required_total,
    requiredReady: row.required_ready,
    readyPct: row.required_total > 0 ? Math.round((row.required_ready * 100) / row.required_total) : null
  }

  return {
    ...toListItem(row),
    clientContact: row.client_contact,
    riskNote: row.risk_note,
    createdAt: row.created_at,
    readiness,
    milestoneCount: row.stage_total,
    paymentReceivedAmount: payment?.received ?? 0,
    paymentOutstandingAmount: payment?.outstanding ?? 0,
    todoOpenCount,
    maintenanceStatusLabel: maintenanceLabel(maintenance?.manual_status ?? null, maintenance?.end_date ?? null),
    maintenanceEndDate: maintenance?.end_date ?? null,
    recentFiles
  }
}

/* --------------------------------------------------------------- 新建 */

function normalizeProjectName(raw: string): string {
  const name = (raw ?? '').trim()
  if (!name) throw new AppError('E_VALIDATION', '请输入项目名称')
  if (name.length > 100) throw new AppError('E_VALIDATION', '项目名称不能超过 100 个字符')
  return name
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text ? text : null
}

function normalizeDate(value: string | null | undefined, label: string): string | null {
  if (value === null || value === undefined || value === '') return null
  const date = String(value).slice(0, 10)
  if (!isValidDateStr(date)) throw new AppError('E_VALIDATION', `${label}格式应为 YYYY-MM-DD`)
  return date
}

function normalizeAmount(value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new AppError('E_VALIDATION', '合同金额必须是不小于 0 的整数（单位：分）')
  }
  return value
}

function assertProjectNameFree(name: string, excludeId?: number): void {
  const hit = get<{ id: number }>(
    'SELECT id FROM projects WHERE name = @name COLLATE NOCASE AND deleted_at IS NULL AND id <> @exclude',
    { name, exclude: excludeId ?? -1 }
  )
  if (hit) throw new AppError('E_DUPLICATE', '该项目名称已存在，请换一个名称')
}

function ensureUniqueRelDir(root: string, preferred: string, excludeId?: number): string {
  const base = sanitizeName((preferred ?? '').trim() || '未命名项目')
  let index = 0
  for (;;) {
    const candidate = index === 0 ? base : `${base}(${index})`
    const hit = get<{ id: number }>(
      'SELECT id FROM projects WHERE rel_dir = @rel COLLATE NOCASE AND deleted_at IS NULL AND id <> @exclude',
      { rel: candidate, exclude: excludeId ?? -1 }
    )
    if (!hit && !pathExists(resolveInRoot(root, candidate))) return candidate
    index += 1
  }
}

function resolveTypeId(typeCode: string | null | undefined): number | null {
  if (typeCode === null || typeCode === undefined || typeCode === '') {
    const generic = get<{ id: number }>(
      "SELECT id FROM project_types WHERE code = 'generic' AND deleted_at IS NULL"
    )
    return generic?.id ?? null
  }
  const type = get<{ id: number }>(
    'SELECT id FROM project_types WHERE code = @code AND deleted_at IS NULL',
    { code: typeCode }
  )
  if (!type) throw new AppError('E_NOT_FOUND', `项目类型「${typeCode}」不存在或已被删除`)
  return type.id
}

/** 递归创建文档节点实例与物理目录，返回新建目录数量 */
function insertDocNodes(input: {
  projectId: number
  projectRoot: string
  relDir: string
  nodes: SkeletonNode[]
  parentId: number | null
  parentRel: string
  createdDirs: string[]
  depth: number
}): void {
  if (input.depth > 8) throw new AppError('E_VALIDATION', '目录层级过深（最多 8 层）')
  const used = new Set<string>()
  let seq = 0
  for (const node of input.nodes) {
    const rawName = String(node?.name ?? '').trim()
    if (!rawName) throw new AppError('E_VALIDATION', '目录名称不能为空')
    const base = sanitizeName(rawName)
    let dirName = base
    let suffix = 1
    while (used.has(dirName.toLowerCase())) {
      suffix += 1
      dirName = `${base}(${suffix})`
    }
    used.add(dirName.toLowerCase())
    seq += 1

    const relPath = joinRel(input.parentRel, dirName)
    const absPath = assertInsideRoot(input.projectRoot, resolveInRoot(input.projectRoot, joinRel(input.relDir, relPath)))
    if (!existsSync(toLongPath(absPath))) {
      mkdirSync(toLongPath(absPath), { recursive: true })
      input.createdDirs.push(absPath)
    }

    const nodeId = insert(
      `INSERT INTO project_doc_nodes
         (project_id, parent_id, template_id, name, dir_name, rel_path, required, seq, note, is_system, created_at, updated_at)
       VALUES (@projectId, @parentId, NULL, @name, @dirName, @relPath, @required, @seq, @note, @isSystem, @ts, @ts)`,
      {
        projectId: input.projectId,
        parentId: input.parentId,
        name: rawName,
        dirName,
        relPath,
        required: node.required ? 1 : 0,
        seq,
        note: node.note ?? null,
        isSystem: node.isSystem ? 1 : 0,
        ts: nowIso()
      }
    )
    if (node.children && node.children.length) {
      insertDocNodes({ ...input, parentId: nodeId, parentRel: relPath, nodes: node.children, depth: input.depth + 1 })
    }
  }
}

function normalizeStages(stages: StageInput[] | undefined, startDate: string | null): Array<{ name: string; plannedDate: string | null }> {
  const list = Array.isArray(stages) ? stages : []
  const result: Array<{ name: string; plannedDate: string | null }> = []
  for (const stage of list) {
    const name = String(stage?.name ?? '').trim()
    if (!name) throw new AppError('E_VALIDATION', '里程碑名称不能为空')
    let planned = normalizeDate(stage.plannedDate, '里程碑计划日期')
    if (!planned && typeof stage.plannedOffsetDays === 'number' && startDate) {
      planned = addDays(startDate, stage.plannedOffsetDays)
    }
    result.push({ name: name.slice(0, 100), plannedDate: planned })
  }
  return result
}

/** 新建项目：唯一校验 → 建物理目录 → 事务写库（失败回滚并清理目录） */
export function createProject(input: CreateProjectInput): CreateProjectResult {
  const projectRoot = requireProjectRoot()
  const name = normalizeProjectName(input.name)
  assertProjectNameFree(name)

  const startDate = normalizeDate(input.startDate, '开始日期')
  const endDate = normalizeDate(input.endDate, '结束日期')
  if (startDate && endDate && endDate < startDate) {
    throw new AppError('E_VALIDATION', '结束日期不能早于开始日期')
  }
  const contractAmount = normalizeAmount(input.contractAmount)
  const relDir = ensureUniqueRelDir(projectRoot, input.relDir?.trim() || name)
  const typeId = resolveTypeId(input.typeCode)
  const stages = normalizeStages(input.stages, startDate)
  const skeleton = Array.isArray(input.skeleton) ? input.skeleton : []
  const template = resolveTemplateForCreate(input.typeCode ?? null)

  const projectAbs = assertInsideRoot(projectRoot, resolveInRoot(projectRoot, relDir))
  const createdDirs: string[] = []
  const ts = nowIso()

  try {
    if (!existsSync(toLongPath(projectAbs))) {
      mkdirSync(toLongPath(projectAbs), { recursive: true })
      createdDirs.push(projectAbs)
    }
    const projectId = tx(() => {
      const id = insert(
        `INSERT INTO projects
           (code, name, rel_dir, type_id, client_name, client_contact, owner, contract_amount,
            start_date, end_date, risk_note, last_opened_at, status, archived, created_at, updated_at)
         VALUES (@code, @name, @relDir, @typeId, @clientName, @clientContact, @owner, @amount,
            @startDate, @endDate, @riskNote, @ts, 'not_started', 0, @ts, @ts)`,
        {
          code: normalizeOptionalText(input.code),
          name,
          relDir,
          typeId,
          clientName: normalizeOptionalText(input.clientName),
          clientContact: normalizeOptionalText(input.clientContact),
          owner: normalizeOptionalText(input.owner),
          amount: contractAmount,
          startDate,
          endDate,
          riskNote: normalizeOptionalText(input.riskNote),
          ts
        }
      )
      insertDocNodes({
        projectId: id,
        projectRoot,
        relDir,
        nodes: skeleton,
        parentId: null,
        parentRel: '',
        createdDirs,
        depth: 1
      })
      let seq = 0
      for (const stage of stages) {
        seq += 1
        insert(
          `INSERT INTO project_stages
             (project_id, template_id, name, seq, planned_date, actual_date, note, status, created_at, updated_at)
           VALUES (@projectId, NULL, @name, @seq, @plannedDate, NULL, NULL, 'pending', @ts, @ts)`,
          { projectId: id, name: stage.name, seq, plannedDate: stage.plannedDate, ts }
        )
      }
      return id
    })

    writeLog({
      action: 'project.create',
      entityType: 'project',
      entityId: projectId,
      projectId,
      summary: `新建项目「${name}」`,
      detail: {
        relDir,
        typeCode: template.type?.code ?? null,
        dirsCreated: createdDirs.length,
        stagesCreated: stages.length
      }
    })
    return { id: projectId, dirsCreated: createdDirs.length, stagesCreated: stages.length }
  } catch (error) {
    // 回滚物理目录：后建的先删
    for (const dir of createdDirs.reverse()) {
      try {
        rmSync(toLongPath(dir), { recursive: true, force: true })
      } catch {
        // 清理失败不覆盖原始错误
      }
    }
    throw error
  }
}

/* --------------------------------------------------------------- 编辑 */

export function updateProject(input: UpdateProjectInput): ProjectDetail {
  const row = readProjectRow(input.id)
  const patch = input.patch ?? {}
  const sets: string[] = []
  const params: Record<string, unknown> = { id: row.id, ts: nowIso() }

  if (patch.name !== undefined) {
    const name = normalizeProjectName(patch.name)
    assertProjectNameFree(name, row.id)
    sets.push('name = @name')
    params.name = name
  }
  if (patch.code !== undefined) {
    sets.push('code = @code')
    params.code = normalizeOptionalText(patch.code)
  }
  if (patch.clientName !== undefined) {
    sets.push('client_name = @clientName')
    params.clientName = normalizeOptionalText(patch.clientName)
  }
  if (patch.clientContact !== undefined) {
    sets.push('client_contact = @clientContact')
    params.clientContact = normalizeOptionalText(patch.clientContact)
  }
  if (patch.owner !== undefined) {
    sets.push('owner = @owner')
    params.owner = normalizeOptionalText(patch.owner)
  }
  if (patch.riskNote !== undefined) {
    sets.push('risk_note = @riskNote')
    params.riskNote = normalizeOptionalText(patch.riskNote)
  }
  if (patch.contractAmount !== undefined) {
    sets.push('contract_amount = @amount')
    params.amount = normalizeAmount(patch.contractAmount)
  }
  if (patch.typeCode !== undefined) {
    sets.push('type_id = @typeId')
    params.typeId = resolveTypeId(patch.typeCode)
  }

  const nextStart =
    patch.startDate !== undefined ? normalizeDate(patch.startDate, '开始日期') : row.start_date
  const nextEnd = patch.endDate !== undefined ? normalizeDate(patch.endDate, '结束日期') : row.end_date
  if (nextStart && nextEnd && nextEnd < nextStart) {
    throw new AppError('E_VALIDATION', '结束日期不能早于开始日期')
  }
  if (patch.startDate !== undefined) {
    sets.push('start_date = @startDate')
    params.startDate = nextStart
  }
  if (patch.endDate !== undefined) {
    sets.push('end_date = @endDate')
    params.endDate = nextEnd
  }

  if (!sets.length) return getProjectDetail(row.id)
  run(`UPDATE projects SET ${sets.join(', ')}, updated_at = @ts WHERE id = @id`, params)
  writeLog({
    action: 'project.update',
    entityType: 'project',
    entityId: row.id,
    projectId: row.id,
    summary: `修改项目「${row.name}」`,
    detail: patch
  })
  return getProjectDetail(row.id)
}

export function setProjectStatus(input: SetProjectStatusInput): ProjectDetail {
  const row = readProjectRow(input.id)
  if (!(PROJECT_STATUS_LIST as string[]).includes(input.status)) {
    throw new AppError('E_VALIDATION', '项目状态值不正确')
  }
  const ts = nowIso()
  tx(() => {
    if (input.status === 'completed' && input.skipUnfinished) {
      run(
        `UPDATE project_stages SET status = 'skipped', updated_at = @ts
          WHERE project_id = @id AND deleted_at IS NULL AND status NOT IN ('done','skipped')`,
        { id: row.id, ts }
      )
    }
    run('UPDATE projects SET status = @status, updated_at = @ts WHERE id = @id', {
      id: row.id,
      status: input.status,
      ts
    })
  })
  writeLog({
    action: 'project.setStatus',
    entityType: 'project',
    entityId: row.id,
    projectId: row.id,
    summary: `项目「${row.name}」状态改为${input.status}`,
    detail: { skipUnfinished: Boolean(input.skipUnfinished) }
  })
  return getProjectDetail(row.id)
}

export function archiveProject(input: { id: number; archived: boolean }): void {
  const row = readProjectRow(input.id)
  run('UPDATE projects SET archived = @archived, updated_at = @ts WHERE id = @id', {
    id: row.id,
    archived: input.archived ? 1 : 0,
    ts: nowIso()
  })
  writeLog({
    action: input.archived ? 'project.archive' : 'project.unarchive',
    entityType: 'project',
    entityId: row.id,
    projectId: row.id,
    summary: `${input.archived ? '归档' : '取消归档'}项目「${row.name}」`
  })
}

export function deleteProject(input: { id: number }): void {
  const row = readProjectRow(input.id)
  const ts = nowIso()
  tx(() => {
    run('UPDATE projects SET deleted_at = @ts WHERE id = @id', { id: row.id, ts })
    trashRecord({ kind: 'record', projectId: row.id, name: row.name, table: 'projects', id: row.id })
  })
  writeLog({
    action: 'project.delete',
    entityType: 'project',
    entityId: row.id,
    projectId: row.id,
    summary: `删除项目「${row.name}」（可在回收站还原）`
  })
}

/** 从回收站还原项目（保持原 rel_dir；冲突则报错提示） */
export function restoreProject(input: { id: number }): void {
  const row = readProjectRow(input.id, true)
  if (row.deleted_at === null) return
  assertProjectNameFree(row.name, row.id)
  const conflict = get<{ id: number }>(
    'SELECT id FROM projects WHERE rel_dir = @rel COLLATE NOCASE AND deleted_at IS NULL AND id <> @id',
    { rel: row.rel_dir, id: row.id }
  )
  if (conflict) throw new AppError('E_CONFLICT', '同名项目文件夹已被占用，无法还原，请先处理冲突')
  run('UPDATE projects SET deleted_at = NULL, updated_at = @ts WHERE id = @id', {
    id: row.id,
    ts: nowIso()
  })
  writeLog({
    action: 'project.restore',
    entityType: 'project',
    entityId: row.id,
    projectId: row.id,
    summary: `从回收站还原项目「${row.name}」`
  })
}

/** 迁移项目文件夹（改名/换根后重新挂载） */
export function relocateProject(input: { id: number; newRelDir: string }): ProjectRelocateResult {
  const row = readProjectRow(input.id)
  const projectRoot = requireProjectRoot()
  const newRel = ensureUniqueRelDir(projectRoot, input.newRelDir, row.id)
  const oldRel = row.rel_dir
  if (newRel.toLowerCase() === oldRel.toLowerCase()) {
    const files = count('SELECT COUNT(*) FROM files WHERE project_id = @id AND deleted_at IS NULL', {
      id: row.id
    })
    return { remounted: 0, files }
  }
  const oldAbs = assertInsideRoot(projectRoot, resolveInRoot(projectRoot, oldRel))
  const newAbs = assertInsideRoot(projectRoot, resolveInRoot(projectRoot, newRel))
  if (!existsSync(toLongPath(oldAbs))) {
    throw new AppError('E_PATH_MISSING', '原项目文件夹不存在，无法迁移')
  }
  if (existsSync(toLongPath(newAbs))) {
    throw new AppError('E_CONFLICT', `目标文件夹「${newRel}」已存在，请换一个名称`)
  }
  mkdirSync(toLongPath(dirname(newAbs)), { recursive: true })
  renameSync(toLongPath(oldAbs), toLongPath(newAbs))
  run('UPDATE projects SET rel_dir = @rel, updated_at = @ts WHERE id = @id', {
    id: row.id,
    rel: newRel,
    ts: nowIso()
  })
  const files = count('SELECT COUNT(*) FROM files WHERE project_id = @id AND deleted_at IS NULL', {
    id: row.id
  })
  writeLog({
    action: 'project.relocate',
    entityType: 'project',
    entityId: row.id,
    projectId: row.id,
    summary: `项目「${row.name}」文件夹迁移：${oldRel} → ${newRel}`,
    detail: { from: oldRel, to: newRel, files }
  })
  return { remounted: 1, files }
}

/** 供其它域使用：取项目根目录下的绝对路径 */
export function projectAbsDir(projectId: number): string {
  const row = get<{ rel_dir: string }>(
    'SELECT rel_dir FROM projects WHERE id = @id AND deleted_at IS NULL',
    { id: projectId }
  )
  if (!row) throw new AppError('E_NOT_FOUND', '项目不存在或已被删除')
  const projectRoot = requireProjectRoot()
  return resolveInRoot(projectRoot, row.rel_dir)
}

/** 供前端/其它域使用：项目名称（用于提示文案） */
export function projectName(projectId: number): string | null {
  return (
    get<{ name: string }>('SELECT name FROM projects WHERE id = @id', { id: projectId })?.name ?? null
  )
}

export type { ProjectListItem, ProjectDetail }
