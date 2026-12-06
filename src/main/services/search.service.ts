/**
 * 全局搜索服务（T2-08 / 02 §8）。
 *
 * 约束：
 * - 关键词按空格拆分，全部命中（AND）；英文大小写不敏感；全角半角归一化。
 * - 匹配字段：项目名/甲方/编号、文件名/目录名/标签/备注、待办标题/详情、收款节点名称/条件/备注。
 * - 排序：名称完全匹配 > 前缀匹配 > 包含匹配；同分按修改时间倒序。
 * - 每组最多 5 条，总预算 250ms（超时返回已得结果），候选集上限 200。
 *
 * 说明：DDL 未提供 name_norm/tag_norm/note_norm 预归一化列（A 组维护），
 * 这里用 lower(COALESCE(col,'')) LIKE 并对关键词同时尝试半角/全角变体兜底，
 * 应用层再用 splitKeywords/normalizeText 做 NFKC 归一化。
 */
import log from 'electron-log/main'
import { all } from '@main/db'
import { SEARCH_CANDIDATE_LIMIT, SEARCH_LIMIT_PER_GROUP, SEARCH_TIMEOUT_MS } from '@shared/constants'
import { PaymentKind, ProjectStatus, TodoPriority } from '@shared/enums'
import type { SearchGroupKey, SearchHit, SearchResultGroups } from '@shared/types/dashboard'
import { formatDate } from '@shared/utils/date'
import { formatMoney } from '@shared/utils/money'
import { splitKeywords } from '@shared/utils/text'

const ALL_GROUPS: SearchGroupKey[] = ['projects', 'files', 'todos', 'payments']

/** 半角可打印字符 → 全角，用于匹配数据库里的全角文本（输入已被 NFKC 归一化为半角） */
function toFullWidth(text: string): string {
  return text.replace(/[\u0021-\u007e]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)).replace(/ /g, '\u3000')
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

interface BuiltWhere {
  where: string
  params: Record<string, string>
}

/**
 * 为若干字段生成「每个关键词都命中」的 AND 条件。
 * 每个关键词同时尝试原样与全角变体，保证全角/半角数据都能命中。
 */
function buildKeywordWhere(columns: string[], keywords: string[]): BuiltWhere {
  const params: Record<string, string> = {}
  const groups = keywords.map((keyword, index) => {
    const variants = Array.from(new Set([keyword, toFullWidth(keyword)].filter(Boolean)))
    const pieces: string[] = []
    variants.forEach((variant, variantIndex) => {
      const key = `kw${index}_${variantIndex}`
      params[key] = `%${escapeLike(variant)}%`
      for (const column of columns) {
        pieces.push(`lower(COALESCE(${column}, '')) LIKE @${key} ESCAPE '\\'`)
      }
    })
    return `(${pieces.join(' OR ')})`
  })
  return { where: groups.length ? groups.join(' AND ') : '1 = 1', params }
}

/** 名称列打分：0 完全匹配、1 前缀匹配、2 包含匹配 */
function buildScore(nameColumn: string, keyword: string): { expr: string; params: Record<string, string> } {
  return {
    expr: `CASE
             WHEN lower(COALESCE(${nameColumn}, '')) = @scoreExact THEN 0
             WHEN lower(COALESCE(${nameColumn}, '')) LIKE @scorePrefix ESCAPE '\\' THEN 1
             ELSE 2
           END`,
    params: { scoreExact: keyword, scorePrefix: `${escapeLike(keyword)}%` }
  }
}

function sizeText(size: number): string {
  if (size >= 1024 * 1024 * 1024) return `${(size / 1024 / 1024 / 1024).toFixed(1)} GB`
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`
  if (size >= 1024) return `${(size / 1024).toFixed(0)} KB`
  return `${size} B`
}

interface ProjectRow {
  id: number
  name: string
  clientName: string | null
  status: string
  typeName: string | null
}

interface FileRow {
  id: number
  projectId: number
  projectName: string
  name: string
  relDir: string
  ext: string
  size: number
  mtime: string | null
  status: string
}

interface TodoRow {
  id: number
  projectId: number
  projectName: string
  title: string
  priority: string
  dueDate: string | null
  status: string
  overdueDays: number
}

interface PaymentRow {
  id: number
  projectId: number
  projectName: string
  name: string
  kind: string
  amount: number
  plannedDate: string | null
  status: string
  overdueDays: number
}

function searchProjects(keyword: string, where: BuiltWhere, score: { expr: string; params: Record<string, string> }, limit: number): SearchHit[] {
  const params = { ...where.params, ...score.params, limit }
  const rows = all<ProjectRow>(
    `SELECT p.id, p.name, p.client_name AS clientName, p.status, t.name AS typeName
     FROM projects p
     LEFT JOIN project_types t ON t.id = p.type_id
     WHERE p.deleted_at IS NULL
       AND p.archived = 0
       AND (${where.where})
     ORDER BY ${score.expr} ASC, COALESCE(p.last_opened_at, p.updated_at) DESC
     LIMIT @limit`,
    params
  )
  return rows.map((row) => ({
    id: row.id,
    kind: 'projects',
    title: row.name,
    subtitle: [row.typeName, row.clientName, ProjectStatus[row.status as keyof typeof ProjectStatus] ?? row.status]
      .filter((part) => part !== null && part !== '')
      .join(' · '),
    projectId: row.id,
    projectName: ''
  }))
}

function searchFiles(keyword: string, where: BuiltWhere, score: { expr: string; params: Record<string, string> }, limit: number): SearchHit[] {
  const params = { ...where.params, ...score.params, limit, candidateLimit: SEARCH_CANDIDATE_LIMIT }
  const sql = `SELECT * FROM (
      SELECT f.id AS id,
             f.project_id AS projectId,
             p.name AS projectName,
             f.name AS name,
             f.rel_dir AS relDir,
             f.ext AS ext,
             f.size AS size,
             f.mtime AS mtime,
             f.status AS status,
             ${score.expr} AS score,
             COALESCE(NULLIF(f.mtime, ''), f.updated_at) AS sortTs
      FROM files f
      JOIN projects p ON p.id = f.project_id
      WHERE f.deleted_at IS NULL
        AND p.deleted_at IS NULL
        AND p.archived = 0
        AND (${where.where})
      ORDER BY score ASC, sortTs DESC
      LIMIT @candidateLimit
    )
    ORDER BY score ASC, sortTs DESC
    LIMIT @limit`
  const rows = all<FileRow & { score: number; sortTs: string }>(sql, params)
  return rows.map((row) => ({
    id: row.id,
    kind: 'files',
    title: row.name,
    subtitle: row.relDir || '未归类',
    projectId: row.projectId,
    projectName: row.projectName,
    extra: `${sizeText(row.size)}${row.status === 'missing' ? ' · 缺失' : ''}`
  }))
}

function searchTodos(keyword: string, where: BuiltWhere, score: { expr: string; params: Record<string, string> }, limit: number): SearchHit[] {
  const params = { ...where.params, ...score.params, limit }
  const rows = all<TodoRow>(
    `SELECT t.id AS id,
            t.project_id AS projectId,
            p.name AS projectName,
            t.title AS title,
            t.priority AS priority,
            t.due_date AS dueDate,
            t.status AS status,
            CASE
              WHEN t.due_date IS NOT NULL AND t.due_date < date('now', 'localtime')
                THEN CAST(julianday(date('now', 'localtime')) - julianday(t.due_date) AS INTEGER)
              ELSE 0
            END AS overdueDays
     FROM todos t
     JOIN projects p ON p.id = t.project_id
     WHERE t.deleted_at IS NULL
       AND p.deleted_at IS NULL
       AND (${where.where})
     ORDER BY ${score.expr} ASC, COALESCE(t.updated_at, t.created_at) DESC
     LIMIT @limit`,
    params
  )
  return rows.map((row) => ({
    id: row.id,
    kind: 'todos',
    title: row.title,
    subtitle: [
      TodoPriority[row.priority as keyof typeof TodoPriority] ?? row.priority,
      row.dueDate ? `截止 ${formatDate(row.dueDate)}` : '未设截止',
      row.overdueDays > 0 ? `已逾期 ${row.overdueDays} 天` : ''
    ]
      .filter(Boolean)
      .join(' · '),
    projectId: row.projectId,
    projectName: row.projectName,
    priority: row.priority
  }))
}

function searchPayments(keyword: string, where: BuiltWhere, score: { expr: string; params: Record<string, string> }, limit: number): SearchHit[] {
  const params = { ...where.params, ...score.params, limit }
  const rows = all<PaymentRow>(
    `SELECT pay.id AS id,
            pay.project_id AS projectId,
            p.name AS projectName,
            pay.name AS name,
            pay.kind AS kind,
            pay.amount AS amount,
            pay.planned_date AS plannedDate,
            pay.status AS status,
            CASE
              WHEN pay.planned_date IS NOT NULL
                AND pay.status IN ('pending', 'partial')
                AND pay.planned_date < date('now', 'localtime')
                THEN CAST(julianday(date('now', 'localtime')) - julianday(pay.planned_date) AS INTEGER)
              ELSE 0
            END AS overdueDays
     FROM payments pay
     JOIN projects p ON p.id = pay.project_id
     WHERE pay.deleted_at IS NULL
       AND p.deleted_at IS NULL
       AND (${where.where})
     ORDER BY ${score.expr} ASC, COALESCE(pay.planned_date, pay.updated_at) DESC
     LIMIT @limit`,
    params
  )
  return rows.map((row) => ({
    id: row.id,
    kind: 'payments',
    title: row.name,
    subtitle: [
      PaymentKind[row.kind as keyof typeof PaymentKind] ?? row.kind,
      row.plannedDate ? `计划 ${formatDate(row.plannedDate)}` : '未定计划',
      row.overdueDays > 0 ? `逾期 ${row.overdueDays} 天` : ''
    ]
      .filter(Boolean)
      .join(' · '),
    projectId: row.projectId,
    projectName: row.projectName,
    extra: formatMoney(row.amount),
    paymentKind: (row.kind as keyof typeof PaymentKind) ?? null
  }))
}

function emptyGroups(keyword: string): SearchResultGroups {
  return { projects: [], files: [], todos: [], payments: [], keyword, elapsedMs: 0 }
}

export function querySearch(input: { keyword: string; groups?: string[]; limit?: number }): SearchResultGroups {
  const started = Date.now()
  const keywords = splitKeywords(input.keyword ?? '')
  if (keywords.length === 0) return emptyGroups(input.keyword ?? '')

  const limit = Math.min(Math.max(Math.trunc(input.limit ?? SEARCH_LIMIT_PER_GROUP), 1), 20)
  const requested = Array.isArray(input.groups) && input.groups.length > 0 ? input.groups : ALL_GROUPS
  const groups = ALL_GROUPS.filter((group) => requested.includes(group))
  const result = emptyGroups(keywords.join(' '))
  const primary = keywords[0]

  const runGroup = (task: () => SearchHit[]): SearchHit[] => {
    if (Date.now() - started >= SEARCH_TIMEOUT_MS) return []
    try {
      return task()
    } catch (e) {
      log.warn('[search] 分组检索失败，已跳过', e)
      return []
    }
  }

  if (groups.includes('projects')) {
    const where = buildKeywordWhere(['p.name', 'p.code', 'p.client_name', 'p.rel_dir'], keywords)
    const score = buildScore('p.name', primary)
    result.projects = runGroup(() => searchProjects(primary, where, score, limit))
  }
  if (groups.includes('files')) {
    const tagNames = "(SELECT group_concat(tg.name, ' ') FROM file_tags ft JOIN tags tg ON tg.id = ft.tag_id WHERE ft.file_id = f.id)"
    const where = buildKeywordWhere(['f.name', 'f.rel_dir', 'f.base_name', 'f.note', tagNames], keywords)
    const score = buildScore('f.name', primary)
    result.files = runGroup(() => searchFiles(primary, where, score, limit))
  }
  if (groups.includes('todos')) {
    const where = buildKeywordWhere(['t.title', 't.detail'], keywords)
    const score = buildScore('t.title', primary)
    result.todos = runGroup(() => searchTodos(primary, where, score, limit))
  }
  if (groups.includes('payments')) {
    const where = buildKeywordWhere(['pay.name', 'pay.condition_desc', 'pay.note'], keywords)
    const score = buildScore('pay.name', primary)
    result.payments = runGroup(() => searchPayments(primary, where, score, limit))
  }

  result.elapsedMs = Date.now() - started
  return result
}
