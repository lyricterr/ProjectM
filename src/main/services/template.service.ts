/**
 * 模板域服务：项目类型、目录节点模板、里程碑模板、骨架预览与补齐。
 *
 * 说明：doc_templates / stage_templates 在真实 DDL 中没有 parent_id，
 * 因此目录模板是「扁平」结构（与 shared 类型一致），不做树形模板。
 */
import { all, count, get, insert, run, tx } from '@main/db'
import { sanitizeName } from '@main/fs/sanitize'
import { AppError } from '@shared/types/result'
import type {
  CreateTemplateNodeInput,
  CreateTypeInput,
  FillMissingResult,
  ProjectTypeItem,
  ReorderInput,
  TemplateKind,
  TemplateListQuery,
  TemplateNode,
  TemplateSkeleton,
  UpdateTemplateNodeInput
} from '@shared/types/template'
import type { SkeletonNode, StageInput } from '@shared/types/project'
import { nowIso } from '@shared/utils/date'
import { writeLog } from './oplog.service'

const DIR_TABLE = 'doc_templates'
const STAGE_TABLE = 'stage_templates'
const SEQ_OFFSET = 100000

interface TypeRow {
  id: number
  code: string
  name: string
  seq: number
  description: string | null
  is_builtin: number
  deleted_at: string | null
}

interface NodeRow {
  id: number
  typeId: number
  typeCode: string
  kind: string
  name: string
  dirName: string | null
  required: number
  seq: number
  note: string | null
  isSystem: number
  plannedOffsetDays: number | null
}

interface CountRow {
  id: number
  docNodeCount: number
  stageCount: number
  projectCount: number
}

function tableOf(kind: TemplateKind): string {
  return kind === 'dir' ? DIR_TABLE : STAGE_TABLE
}

function ensureKind(kind: string): TemplateKind {
  if (kind !== 'dir' && kind !== 'stage') {
    throw new AppError('E_VALIDATION', '模板类型不正确（仅支持目录模板或里程碑模板）')
  }
  return kind
}

function normalizeName(raw: string, label: string): string {
  const name = raw.trim()
  if (!name) throw new AppError('E_VALIDATION', `请输入${label}`)
  return name.length > 100 ? name.slice(0, 100) : name
}

function toTypeItem(row: TypeRow, extra?: Partial<CountRow>): ProjectTypeItem {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    seq: row.seq,
    description: row.description,
    isBuiltin: row.is_builtin === 1,
    docNodeCount: extra?.docNodeCount ?? 0,
    stageCount: extra?.stageCount ?? 0,
    projectCount: extra?.projectCount ?? 0
  }
}

function toNode(row: NodeRow): TemplateNode {
  return {
    id: row.id,
    typeId: row.typeId,
    typeCode: row.typeCode,
    kind: ensureKind(row.kind),
    name: row.name,
    dirName: row.dirName,
    required: row.required === 1,
    seq: row.seq,
    note: row.note,
    isSystem: row.isSystem === 1,
    plannedOffsetDays: row.plannedOffsetDays
  }
}

function nodeSelectSql(kind: TemplateKind): string {
  if (kind === 'dir') {
    return `SELECT d.id AS id, d.type_id AS typeId, t.code AS typeCode, 'dir' AS kind,
                   d.name AS name, d.dir_name AS dirName, d.required AS required, d.seq AS seq,
                   d.note AS note, d.is_system AS isSystem, NULL AS plannedOffsetDays
              FROM doc_templates d
              JOIN project_types t ON t.id = d.type_id`
  }
  return `SELECT s.id AS id, s.type_id AS typeId, t.code AS typeCode, 'stage' AS kind,
                 s.name AS name, NULL AS dirName, 0 AS required, s.seq AS seq,
                 NULL AS note, 0 AS isSystem, s.planned_offset_days AS plannedOffsetDays
            FROM stage_templates s
            JOIN project_types t ON t.id = s.type_id`
}

function readNode(kind: TemplateKind, id: number): NodeRow | undefined {
  return get<NodeRow>(`${nodeSelectSql(kind)} WHERE ${kind === 'dir' ? 'd' : 's'}.id = @id`, { id })
}

function readTypeRowById(id: number): TypeRow {
  const row = get<TypeRow>('SELECT * FROM project_types WHERE id = @id AND deleted_at IS NULL', { id })
  if (!row) throw new AppError('E_NOT_FOUND', '项目类型不存在或已被删除')
  return row
}

function readTypeRowByCode(code: string): TypeRow {
  const row = get<TypeRow>(
    'SELECT * FROM project_types WHERE code = @code AND deleted_at IS NULL',
    { code }
  )
  if (!row) throw new AppError('E_NOT_FOUND', `项目类型「${code}」不存在或已被删除`)
  return row
}

function typeCounts(typeId: number): CountRow {
  const row = get<CountRow>(
    `SELECT @typeId AS id,
            (SELECT COUNT(*) FROM doc_templates WHERE type_id = @typeId) AS docNodeCount,
            (SELECT COUNT(*) FROM stage_templates WHERE type_id = @typeId) AS stageCount,
            (SELECT COUNT(*) FROM projects WHERE type_id = @typeId AND deleted_at IS NULL) AS projectCount`,
    { typeId }
  )
  return row ?? { id: typeId, docNodeCount: 0, stageCount: 0, projectCount: 0 }
}

/** 两阶段重排：先整体置为唯一负值，再按目标顺序写回，规避 UNIQUE(type_id,seq) 冲突 */
function rewriteSeq(table: string, typeId: number, orderedIds: number[]): void {
  run(`UPDATE ${table} SET seq = -(seq + 1) WHERE type_id = @typeId`, { typeId })
  let seq = 1
  for (const id of orderedIds) {
    run(`UPDATE ${table} SET seq = @seq WHERE id = @id`, { seq, id })
    seq += 1
  }
}

function orderedIdsOf(table: string, typeId: number): number[] {
  const rows = all<{ id: number }>(
    `SELECT id FROM ${table} WHERE type_id = @typeId ORDER BY seq, id`,
    { typeId }
  )
  return rows.map((r) => r.id)
}

/** 把某行移动到目标位置（1 起） */
function moveRowTo(table: string, typeId: number, id: number, targetSeq: number): void {
  const order = orderedIdsOf(table, typeId)
  const rest = order.filter((rowId) => rowId !== id)
  const position = Math.max(1, Math.min(Math.floor(targetSeq), rest.length + 1))
  rest.splice(position - 1, 0, id)
  rewriteSeq(table, typeId, rest)
}

function compactSeq(table: string, typeId: number): void {
  rewriteSeq(table, typeId, orderedIdsOf(table, typeId))
}

function assertNoTypeNameConflict(name: string, excludeId?: number): void {
  const row = get<{ id: number }>(
    `SELECT id FROM project_types
      WHERE deleted_at IS NULL AND name = @name COLLATE NOCASE AND id <> @excludeId`,
    { name, excludeId: excludeId ?? -1 }
  )
  if (row) throw new AppError('E_DUPLICATE', `项目类型「${name}」已存在，请换一个名称`)
}

function nextCustomCode(): string {
  let index = 1
  for (;;) {
    const code = `custom_${index}`
    const exists = get<{ id: number }>('SELECT id FROM project_types WHERE code = @code', { code })
    if (!exists) return code
    index += 1
  }
}

function nextTypeSeq(): number {
  return count('SELECT COALESCE(MAX(seq), 0) + 1 FROM project_types WHERE deleted_at IS NULL')
}

/* ------------------------------------------------------------------ 类型 */

export function listTypes(): ProjectTypeItem[] {
  const rows = all<TypeRow & CountRow>(
    `SELECT t.*,
            (SELECT COUNT(*) FROM doc_templates d WHERE d.type_id = t.id) AS docNodeCount,
            (SELECT COUNT(*) FROM stage_templates s WHERE s.type_id = t.id) AS stageCount,
            (SELECT COUNT(*) FROM projects p WHERE p.type_id = t.id AND p.deleted_at IS NULL) AS projectCount
       FROM project_types t
      WHERE t.deleted_at IS NULL
      ORDER BY t.seq, t.id`
  )
  return rows.map((row) => toTypeItem(row, row))
}

export function createType(input: CreateTypeInput): ProjectTypeItem {
  const name = normalizeName(input.name, '类型名称')
  assertNoTypeNameConflict(name)
  const description =
    typeof input.description === 'string' && input.description.trim() ? input.description.trim() : null
  const source = input.cloneFromCode ? readTypeRowByCode(input.cloneFromCode) : null
  const ts = nowIso()

  const newId = tx(() => {
    const id = insert(
      `INSERT INTO project_types (code, name, seq, description, is_builtin, created_at, updated_at)
       VALUES (@code, @name, @seq, @description, 0, @ts, @ts)`,
      { code: nextCustomCode(), name, seq: nextTypeSeq(), description, ts }
    )
    if (source) {
      const dirs = all<{ name: string; dir_name: string; required: number; seq: number; note: string | null; is_system: number }>(
        'SELECT name, dir_name, required, seq, note, is_system FROM doc_templates WHERE type_id = @typeId ORDER BY seq, id',
        { typeId: source.id }
      )
      for (const d of dirs) {
        insert(
          `INSERT INTO doc_templates (type_id, name, dir_name, required, seq, note, is_system, created_at, updated_at)
           VALUES (@typeId, @name, @dirName, @required, @seq, @note, @isSystem, @ts, @ts)`,
          {
            typeId: id,
            name: d.name,
            dirName: d.dir_name,
            required: d.required,
            seq: d.seq,
            note: d.note,
            isSystem: d.is_system,
            ts
          }
        )
      }
      const stages = all<{ name: string; seq: number; planned_offset_days: number | null }>(
        'SELECT name, seq, planned_offset_days FROM stage_templates WHERE type_id = @typeId ORDER BY seq, id',
        { typeId: source.id }
      )
      for (const s of stages) {
        insert(
          `INSERT INTO stage_templates (type_id, name, seq, planned_offset_days, created_at, updated_at)
           VALUES (@typeId, @name, @seq, @offset, @ts, @ts)`,
          { typeId: id, name: s.name, seq: s.seq, offset: s.planned_offset_days, ts }
        )
      }
    }
    return id
  })

  writeLog({
    action: 'template.createType',
    entityType: 'template',
    entityId: newId,
    summary: `新建项目类型「${name}」`,
    detail: { cloneFrom: source?.code ?? null }
  })
  const row = readTypeRowById(newId)
  return toTypeItem(row, typeCounts(newId))
}

export function updateType(input: {
  id: number
  patch: Partial<{ name: string; description: string | null; seq: number }>
}): ProjectTypeItem {
  const row = readTypeRowById(input.id)
  const patch = input.patch ?? {}
  const sets: string[] = []
  const params: Record<string, unknown> = { id: row.id, ts: nowIso() }

  if (patch.name !== undefined) {
    const name = normalizeName(patch.name, '类型名称')
    if (row.is_builtin === 1 && name !== row.name) {
      throw new AppError('E_STATE_INVALID', '内置类型的名称不可修改')
    }
    assertNoTypeNameConflict(name, row.id)
    sets.push('name = @name')
    params.name = name
  }
  if (patch.description !== undefined) {
    const description =
      typeof patch.description === 'string' && patch.description.trim()
        ? patch.description.trim()
        : null
    sets.push('description = @description')
    params.description = description
  }
  if (patch.seq !== undefined) {
    if (!Number.isInteger(patch.seq)) throw new AppError('E_VALIDATION', '排序号必须是整数')
    sets.push('seq = @seq')
    params.seq = patch.seq
  }
  if (!sets.length) return toTypeItem(row, typeCounts(row.id))

  run(`UPDATE project_types SET ${sets.join(', ')}, updated_at = @ts WHERE id = @id`, params)
  writeLog({
    action: 'template.updateType',
    entityType: 'template',
    entityId: row.id,
    summary: `修改项目类型「${row.name}」`,
    detail: patch
  })
  const next = readTypeRowById(row.id)
  return toTypeItem(next, typeCounts(next.id))
}

export function deleteType(input: { id: number; fallbackToGeneric?: boolean }): void {
  const row = readTypeRowById(input.id)
  if (row.is_builtin === 1) {
    throw new AppError('E_STATE_INVALID', '内置项目类型不可删除，如需使用请复制为新类型后修改')
  }
  const used = count('SELECT COUNT(*) FROM projects WHERE type_id = @id AND deleted_at IS NULL', {
    id: row.id
  })
  if (used > 0) {
    if (!input.fallbackToGeneric) {
      throw new AppError(
        'E_STATE_INVALID',
        `该类型下还有 ${used} 个项目，请先将项目改为其他类型，或选择回落到「通用项目」后删除`
      )
    }
    const generic = get<{ id: number }>(
      "SELECT id FROM project_types WHERE code = 'generic' AND deleted_at IS NULL"
    )
    if (!generic) throw new AppError('E_STATE_INVALID', '内置「通用项目」类型缺失，无法回落')
    run('UPDATE projects SET type_id = @genericId, updated_at = @ts WHERE type_id = @id AND deleted_at IS NULL', {
      genericId: generic.id,
      id: row.id,
      ts: nowIso()
    })
  }
  const ts = nowIso()
  run('UPDATE project_types SET deleted_at = @ts, updated_at = @ts WHERE id = @id', { id: row.id, ts })
  writeLog({
    action: 'template.deleteType',
    entityType: 'template',
    entityId: row.id,
    summary: `删除项目类型「${row.name}」`,
    detail: { fallbackToGeneric: Boolean(input.fallbackToGeneric), movedProjects: used }
  })
}

/** 复制模板（整棵目录节点 + 全部里程碑）为新类型 */
export function cloneTemplate(input: { typeCode: string; name: string }): ProjectTypeItem {
  const source = readTypeRowByCode(input.typeCode)
  return createType({
    name: input.name,
    description: source.description,
    cloneFromCode: source.code
  })
}

/* ------------------------------------------------------------- 节点模板 */

export function listNodes(query: TemplateListQuery): TemplateNode[] {
  const kind = ensureKind(query.kind)
  const alias = kind === 'dir' ? 'd' : 's'
  const where: string[] = ['t.deleted_at IS NULL']
  const params: Record<string, unknown> = {}
  if (query.typeCode) {
    where.push('t.code = @typeCode')
    params.typeCode = query.typeCode
  }
  const rows = all<NodeRow>(
    `${nodeSelectSql(kind)} WHERE ${where.join(' AND ')} ORDER BY t.seq, ${alias}.seq, ${alias}.id`,
    params
  )
  return rows.map(toNode)
}

export function createNode(input: CreateTemplateNodeInput): TemplateNode {
  const kind = ensureKind(input.kind)
  const type = readTypeRowByCode(input.typeCode)
  const table = tableOf(kind)
  const name = normalizeName(input.node.name, kind === 'dir' ? '目录名称' : '里程碑名称')

  let dirName: string | null = null
  if (kind === 'dir') {
    dirName = sanitizeName((input.node.dirName ?? '').trim() || name)
    if (!dirName) throw new AppError('E_VALIDATION', '目录名无效，请重新填写')
    const conflict = get<{ id: number }>(
      `SELECT id FROM doc_templates WHERE type_id = @typeId AND dir_name = @dirName COLLATE NOCASE`,
      { typeId: type.id, dirName }
    )
    if (conflict) throw new AppError('E_DUPLICATE', `该类型下已存在目录「${dirName}」，请换一个目录名`)
  } else {
    const conflict = get<{ id: number }>(
      `SELECT id FROM stage_templates WHERE type_id = @typeId AND name = @name COLLATE NOCASE`,
      { typeId: type.id, name }
    )
    if (conflict) throw new AppError('E_DUPLICATE', `该类型下已存在里程碑「${name}」`)
  }

  const plannedOffsetDays = normalizeOffset(input.node.plannedOffsetDays, kind)
  const maxSeq = count(`SELECT COALESCE(MAX(seq), 0) FROM ${table} WHERE type_id = @typeId`, {
    typeId: type.id
  })
  const target = Number.isInteger(input.node.seq) ? Math.max(1, Number(input.node.seq)) : maxSeq + 1
  const ts = nowIso()
  const note = typeof input.node.note === 'string' && input.node.note.trim() ? input.node.note.trim() : null

  const newId = tx(() => {
    const id =
      kind === 'dir'
        ? insert(
            `INSERT INTO doc_templates
               (type_id, name, dir_name, required, seq, note, is_system, created_at, updated_at)
             VALUES (@typeId, @name, @dirName, @required, @seq, @note, 0, @ts, @ts)`,
            {
              typeId: type.id,
              name,
              dirName,
              required: input.node.required ? 1 : 0,
              seq: maxSeq + 1,
              note,
              ts
            }
          )
        : insert(
            `INSERT INTO stage_templates (type_id, name, seq, planned_offset_days, created_at, updated_at)
             VALUES (@typeId, @name, @seq, @offset, @ts, @ts)`,
            { typeId: type.id, name, seq: maxSeq + 1, offset: plannedOffsetDays, ts }
          )
    moveRowTo(table, type.id, id, target)
    return id
  })

  writeLog({
    action: 'template.createNode',
    entityType: 'template',
    entityId: newId,
    summary: `新增${kind === 'dir' ? '目录' : '里程碑'}模板「${name}」（类型：${type.name}）`
  })
  const row = readNode(kind, newId)
  if (!row) throw new AppError('E_UNKNOWN', '模板创建后读取失败，请刷新后重试')
  return toNode(row)
}

function normalizeOffset(value: number | null | undefined, kind: TemplateKind): number | null {
  if (value === undefined || value === null) return null
  if (kind !== 'stage') {
    throw new AppError('E_VALIDATION', '目录模板不支持计划偏移天数')
  }
  if (!Number.isInteger(value) || value < 0) {
    throw new AppError('E_VALIDATION', '计划偏移天数必须是不小于 0 的整数')
  }
  return value
}

export function updateNode(input: UpdateTemplateNodeInput): TemplateNode {
  const patch = input.patch ?? {}
  let kind: TemplateKind = 'dir'
  let row = readNode('dir', input.id)
  if (!row) {
    kind = 'stage'
    row = readNode('stage', input.id)
  }
  if (!row) throw new AppError('E_NOT_FOUND', '模板节点不存在或已被删除')

  const systemLocked =
    row.isSystem === 1 &&
    (patch.name !== undefined ||
      patch.dirName !== undefined ||
      patch.seq !== undefined ||
      patch.plannedOffsetDays !== undefined)
  if (systemLocked) {
    throw new AppError('E_STATE_INVALID', '系统内置节点不可重命名、排序或删除')
  }

  const table = tableOf(kind)
  const sets: string[] = []
  const params: Record<string, unknown> = { id: row.id, ts: nowIso() }

  if (patch.name !== undefined) {
    const name = normalizeName(patch.name, kind === 'dir' ? '目录名称' : '里程碑名称')
    if (kind === 'stage') {
      const conflict = get<{ id: number }>(
        `SELECT id FROM stage_templates WHERE type_id = @typeId AND name = @name COLLATE NOCASE AND id <> @id`,
        { typeId: row.typeId, name, id: row.id }
      )
      if (conflict) throw new AppError('E_DUPLICATE', `该类型下已存在里程碑「${name}」`)
    }
    sets.push('name = @name')
    params.name = name
  }
  if (patch.dirName !== undefined) {
    if (kind !== 'dir') throw new AppError('E_VALIDATION', '里程碑模板没有目录名')
    const dirName = sanitizeName((patch.dirName ?? '').trim())
    if (!dirName) throw new AppError('E_VALIDATION', '目录名不能为空')
    const conflict = get<{ id: number }>(
      `SELECT id FROM doc_templates WHERE type_id = @typeId AND dir_name = @dirName COLLATE NOCASE AND id <> @id`,
      { typeId: row.typeId, dirName, id: row.id }
    )
    if (conflict) throw new AppError('E_DUPLICATE', `该类型下已存在目录「${dirName}」`)
    sets.push('dir_name = @dirName')
    params.dirName = dirName
  }
  if (patch.required !== undefined) {
    if (kind !== 'dir') throw new AppError('E_VALIDATION', '里程碑模板没有「必备」属性')
    sets.push('required = @required')
    params.required = patch.required ? 1 : 0
  }
  if (patch.note !== undefined) {
    if (kind !== 'dir') throw new AppError('E_VALIDATION', '里程碑模板不支持备注字段')
    const note = typeof patch.note === 'string' && patch.note.trim() ? patch.note.trim() : null
    sets.push('note = @note')
    params.note = note
  }
  if (patch.plannedOffsetDays !== undefined) {
    const offset = normalizeOffset(patch.plannedOffsetDays, kind)
    sets.push('planned_offset_days = @offset')
    params.offset = offset
  }
  if (patch.seq !== undefined) {
    if (!Number.isInteger(patch.seq)) throw new AppError('E_VALIDATION', '排序号必须是整数')
    params.targetSeq = patch.seq
  }

  tx(() => {
    if (sets.length) {
      run(`UPDATE ${table} SET ${sets.join(', ')}, updated_at = @ts WHERE id = @id`, params)
    }
    if (patch.seq !== undefined) {
      moveRowTo(table, row.typeId, row.id, Number(params.targetSeq))
    }
  })

  writeLog({
    action: 'template.updateNode',
    entityType: 'template',
    entityId: row.id,
    summary: `修改${kind === 'dir' ? '目录' : '里程碑'}模板「${row.name}」`,
    detail: patch
  })
  const next = readNode(kind, row.id)
  if (!next) throw new AppError('E_UNKNOWN', '模板修改后读取失败，请刷新后重试')
  return toNode(next)
}

export function deleteNode(input: { id: number; kind: TemplateKind }): void {
  const kind = ensureKind(input.kind)
  const row = readNode(kind, input.id)
  if (!row) throw new AppError('E_NOT_FOUND', '模板节点不存在或已被删除')
  if (row.isSystem === 1) throw new AppError('E_STATE_INVALID', '系统内置节点不可删除')
  const table = tableOf(kind)
  tx(() => {
    run(`DELETE FROM ${table} WHERE id = @id`, { id: row.id })
    compactSeq(table, row.typeId)
  })
  writeLog({
    action: 'template.deleteNode',
    entityType: 'template',
    entityId: row.id,
    summary: `删除${kind === 'dir' ? '目录' : '里程碑'}模板「${row.name}」`
  })
}

export function reorderNodes(input: ReorderInput): TemplateNode[] {
  const kind = ensureKind(input.kind)
  const table = tableOf(kind)
  const ids = input.orderedIds.map((id) => Number(id))
  if (!ids.length) throw new AppError('E_VALIDATION', '排序列表不能为空')
  if (new Set(ids).size !== ids.length) throw new AppError('E_VALIDATION', '排序列表存在重复节点')

  const rows = all<{ id: number; typeId: number }>(
    `SELECT id, type_id AS typeId FROM ${table} WHERE id IN (${ids.map(() => '?').join(',')})`,
    ids
  )
  if (rows.length !== ids.length) throw new AppError('E_NOT_FOUND', '部分模板节点不存在')
  const typeId = rows[0].typeId
  if (rows.some((row) => row.typeId !== typeId)) {
    throw new AppError('E_VALIDATION', '不能跨项目类型排序模板节点')
  }
  const allIds = orderedIdsOf(table, typeId)
  if (allIds.length !== ids.length || !allIds.every((id) => ids.includes(id))) {
    throw new AppError('E_VALIDATION', '排序列表不完整，请刷新后重试')
  }
  tx(() => rewriteSeq(table, typeId, ids))
  writeLog({
    action: 'template.reorder',
    entityType: 'template',
    summary: `调整${kind === 'dir' ? '目录' : '里程碑'}模板排序`
  })
  return listNodes({ kind, typeCode: readTypeRowById(typeId).code })
}

/* --------------------------------------------------------------- 骨架 */

export function getSkeletonByTypeCode(typeCode: string): TemplateSkeleton {
  const type = readTypeRowByCode(typeCode)
  return buildSkeletonForType(type)
}

function buildSkeletonForType(type: TypeRow): TemplateSkeleton {
  const dirs = all<{ name: string; required: number; note: string | null; is_system: number }>(
    `SELECT name, required, note, is_system FROM doc_templates WHERE type_id = @typeId ORDER BY seq, id`,
    { typeId: type.id }
  ).map<SkeletonNode>((row) => ({
    name: row.name,
    required: row.required === 1,
    isSystem: row.is_system === 1,
    note: row.note
  }))
  const stages = all<{ name: string; planned_offset_days: number | null }>(
    `SELECT name, planned_offset_days FROM stage_templates WHERE type_id = @typeId ORDER BY seq, id`,
    { typeId: type.id }
  ).map<StageInput>((row) => ({
    name: row.name,
    plannedDate: null,
    plannedOffsetDays: row.planned_offset_days
  }))
  return { dirs, stages }
}

export function previewSkeleton(input: { typeCode: string }): TemplateSkeleton {
  const type = readTypeRowByCode(input.typeCode)
  return buildSkeletonForType(type)
}

/** 供项目域使用：按类型编码（可空）取骨架与类型信息；typeCode 为空时回落到通用类型 */
export function resolveTemplateForCreate(typeCode?: string | null): {
  type: ProjectTypeItem | null
  dirs: SkeletonNode[]
  stages: StageInput[]
} {
  if (!typeCode) {
    const generic = get<TypeRow>(
      "SELECT * FROM project_types WHERE code = 'generic' AND deleted_at IS NULL"
    )
    if (!generic) return { type: null, dirs: [], stages: [] }
    const skeleton = buildSkeletonForType(generic)
    return { type: toTypeItem(generic, typeCounts(generic.id)), dirs: skeleton.dirs, stages: skeleton.stages }
  }
  const type = readTypeRowByCode(typeCode)
  const skeleton = buildSkeletonForType(type)
  return { type: toTypeItem(type, typeCounts(type.id)), dirs: skeleton.dirs, stages: skeleton.stages }
}

/* --------------------------------------------------------- 按模板补齐 */

export function fillMissing(input: { projectId: number }): FillMissingResult {
  const project = get<{ id: number; name: string; rel_dir: string; type_id: number | null; start_date: string | null }>(
    'SELECT id, name, rel_dir, type_id, start_date FROM projects WHERE id = @id AND deleted_at IS NULL',
    { id: input.projectId }
  )
  if (!project) throw new AppError('E_NOT_FOUND', '项目不存在或已被删除')

  let typeId = project.type_id
  if (typeId === null) {
    const generic = get<{ id: number }>(
      "SELECT id FROM project_types WHERE code = 'generic' AND deleted_at IS NULL"
    )
    typeId = generic?.id ?? null
  }
  if (typeId === null) {
    throw new AppError('E_STATE_INVALID', '项目未关联模板类型，无法按模板补齐')
  }
  const type = readTypeRowById(typeId)

  const existingNodes = all<{ id: number; rel_path: string }>(
    'SELECT id, rel_path FROM project_doc_nodes WHERE project_id = @projectId',
    { projectId: project.id }
  )
  const existingPaths = new Set(existingNodes.map((node) => node.rel_path.toLowerCase()))
  const existingNames = new Set(
    all<{ name: string }>('SELECT name FROM project_doc_nodes WHERE project_id = @projectId', {
      projectId: project.id
    }).map((row) => row.name.toLowerCase())
  )

  const templateDirs = all<{ id: number; name: string; dir_name: string; required: number; seq: number; note: string | null; is_system: number }>(
    'SELECT id, name, dir_name, required, seq, note, is_system FROM doc_templates WHERE type_id = @typeId ORDER BY seq, id',
    { typeId }
  )

  const addedDirs: string[] = []
  const ts = nowIso()
  tx(() => {
    for (const dir of templateDirs) {
      if (existingNames.has(dir.name.toLowerCase())) continue
      let relPath = sanitizeName(dir.dir_name)
      let suffix = 1
      while (existingPaths.has(relPath.toLowerCase())) {
        suffix += 1
        relPath = `${sanitizeName(dir.dir_name)}(${suffix})`
      }
      insert(
        `INSERT INTO project_doc_nodes
           (project_id, parent_id, template_id, name, dir_name, rel_path, required, seq, note, is_system, created_at, updated_at)
         VALUES (@projectId, NULL, @templateId, @name, @dirName, @relPath, @required, @seq, @note, @isSystem, @ts, @ts)`,
        {
          projectId: project.id,
          templateId: dir.id,
          name: dir.name,
          dirName: relPath,
          relPath,
          required: dir.required,
          seq: dir.seq,
          note: dir.note,
          isSystem: dir.is_system,
          ts
        }
      )
      existingPaths.add(relPath.toLowerCase())
      existingNames.add(dir.name.toLowerCase())
      addedDirs.push(relPath)
    }
  })

  const existingStageNames = new Set(
    all<{ name: string }>(
      'SELECT name FROM project_stages WHERE project_id = @projectId AND deleted_at IS NULL',
      { projectId: project.id }
    ).map((row) => row.name.toLowerCase())
  )
  const templateStages = all<{ id: number; name: string; planned_offset_days: number | null }>(
    'SELECT id, name, planned_offset_days FROM stage_templates WHERE type_id = @typeId ORDER BY seq, id',
    { typeId }
  )
  let nextSeq = count(
    'SELECT COALESCE(MAX(seq), 0) FROM project_stages WHERE project_id = @projectId',
    { projectId: project.id }
  )
  const addedStages: string[] = []
  tx(() => {
    for (const stage of templateStages) {
      if (existingStageNames.has(stage.name.toLowerCase())) continue
      nextSeq += 1
      let plannedDate: string | null = null
      if (project.start_date && stage.planned_offset_days !== null) {
        const base = new Date(`${project.start_date}T00:00:00`)
        if (!Number.isNaN(base.getTime())) {
          base.setDate(base.getDate() + stage.planned_offset_days)
          plannedDate = base.toISOString().slice(0, 10)
        }
      }
      insert(
        `INSERT INTO project_stages
           (project_id, template_id, name, seq, planned_date, actual_date, note, status, created_at, updated_at)
         VALUES (@projectId, @templateId, @name, @seq, @plannedDate, NULL, NULL, 'pending', @ts, @ts)`,
        {
          projectId: project.id,
          templateId: stage.id,
          name: stage.name,
          seq: nextSeq,
          plannedDate,
          ts
        }
      )
      existingStageNames.add(stage.name.toLowerCase())
      addedStages.push(stage.name)
    }
  })

  writeLog({
    action: 'template.fillMissing',
    entityType: 'project',
    entityId: project.id,
    projectId: project.id,
    summary: `按模板补齐项目「${project.name}」：目录 ${addedDirs.length} 个、里程碑 ${addedStages.length} 个`,
    detail: { addedDirs, addedStages }
  })
  return { addedDirs: addedDirs.length, addedStages: addedStages.length }
}

export type { ProjectTypeItem, TemplateKind }
