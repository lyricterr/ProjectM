/**
 * 标签库服务（02 §5.5 / 06 T2-07）。
 * 标签是全局词表，文件与标签多对多；删除标签自动解绑（file_tags 外键级联 + 显式清理）。
 */
import type { TagItem } from '@shared/types/common'
import type { TagUsageItem } from '@shared/types/file'
import { AppError } from '@shared/types/result'
import { nowIso } from '@shared/utils/date'
import { all, get, insert, run } from '@main/db'
import { writeLog } from '@main/services/oplog.service'

const MAX_TAG_NAME = 20
const MAX_TAGS_PER_FILE = 20

interface TagRow {
  id: number
  name: string
  color: string | null
}

export function normalizeTagName(input: string): string {
  return typeof input === 'string' ? input.trim().replace(/\s+/g, ' ') : ''
}

/** 标签库（按使用次数倒序） */
export function listTags(keyword?: string): TagUsageItem[] {
  const kw = typeof keyword === 'string' ? keyword.trim() : ''
  const rows = all<{ id: number; name: string; color: string | null; usage: number }>(
    `SELECT t.id, t.name, t.color, COUNT(f.id) AS usage
     FROM tags t
     LEFT JOIN file_tags ft ON ft.tag_id = t.id
     LEFT JOIN files f ON f.id = ft.file_id AND f.deleted_at IS NULL
     ${kw ? 'WHERE t.name LIKE @kw ESCAPE \'\\\'' : ''}
     GROUP BY t.id
     ORDER BY usage DESC, t.name COLLATE NOCASE ASC`,
    kw ? { kw: `%${escapeLike(kw)}%` } : {}
  )
  return rows
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (m) => `\\${m}`)
}

function findTagByName(name: string): TagRow | undefined {
  return get<TagRow>('SELECT id, name, color FROM tags WHERE name = @name COLLATE NOCASE', { name })
}

/** 新建标签 */
export function createTag(rawName: string, color?: string | null): TagItem {
  const name = normalizeTagName(rawName)
  if (name === '') throw new AppError('E_VALIDATION', '请输入标签名称')
  if (Array.from(name).length > MAX_TAG_NAME) {
    throw new AppError('E_VALIDATION', `标签名称最多 ${MAX_TAG_NAME} 个字符`)
  }
  if (findTagByName(name)) throw new AppError('E_DUPLICATE', `标签「${name}」已存在`)
  const now = nowIso()
  const id = insert('INSERT INTO tags (name, color, created_at, updated_at) VALUES (@name, @color, @now, @now)', {
    name,
    color: color ?? null,
    now
  })
  writeLog({ action: 'tag.create', entityType: 'system', entityId: id, summary: `新建标签「${name}」` })
  return { id, name, color: color ?? null }
}

/** 修改标签名称/颜色 */
export function updateTag(id: number, patch: { name?: string; color?: string | null }): TagItem {
  const row = get<TagRow>('SELECT id, name, color FROM tags WHERE id = @id', { id })
  if (!row) throw new AppError('E_NOT_FOUND', '标签不存在')
  let name = row.name
  if (typeof patch.name === 'string') {
    name = normalizeTagName(patch.name)
    if (name === '') throw new AppError('E_VALIDATION', '请输入标签名称')
    if (Array.from(name).length > MAX_TAG_NAME) {
      throw new AppError('E_VALIDATION', `标签名称最多 ${MAX_TAG_NAME} 个字符`)
    }
    const dup = findTagByName(name)
    if (dup && dup.id !== id) throw new AppError('E_DUPLICATE', `标签「${name}」已存在`)
  }
  const color = patch.color === undefined ? row.color : patch.color
  run('UPDATE tags SET name = @name, color = @color, updated_at = @now WHERE id = @id', {
    id,
    name,
    color,
    now: nowIso()
  })
  writeLog({ action: 'tag.update', entityType: 'system', entityId: id, summary: `修改标签「${name}」` })
  return { id, name, color }
}

/** 删除标签（同时清 file_tags） */
export function deleteTag(id: number): void {
  const row = get<TagRow>('SELECT id, name, color FROM tags WHERE id = @id', { id })
  if (!row) throw new AppError('E_NOT_FOUND', '标签不存在')
  run('DELETE FROM file_tags WHERE tag_id = @id', { id })
  run('DELETE FROM tags WHERE id = @id', { id })
  writeLog({ action: 'tag.delete', entityType: 'system', entityId: id, summary: `删除标签「${row.name}」` })
}

/** 一次读取多个文件的标签 */
export function tagsOfFiles(fileIds: number[]): Map<number, TagItem[]> {
  const result = new Map<number, TagItem[]>()
  if (fileIds.length === 0) return result
  const rows = all<{ file_id: number; id: number; name: string; color: string | null }>(
    `SELECT ft.file_id, t.id, t.name, t.color
     FROM file_tags ft JOIN tags t ON t.id = ft.tag_id
     WHERE ft.file_id IN (${fileIds.map(() => '?').join(',')})
     ORDER BY t.name COLLATE NOCASE ASC`,
    fileIds
  )
  for (const row of rows) {
    const list = result.get(row.file_id) ?? []
    list.push({ id: row.id, name: row.name, color: row.color })
    result.set(row.file_id, list)
  }
  return result
}

/** 读取单个文件的标签 */
export function tagsOfFile(fileId: number): TagItem[] {
  return tagsOfFiles([fileId]).get(fileId) ?? []
}

/**
 * 覆盖设置文件标签（按名称，不存在则自动建）。
 * 传空数组表示清空标签。
 */
export function setFileTags(fileId: number, tagNames: string[]): TagItem[] {
  const names: string[] = []
  for (const raw of tagNames) {
    const name = normalizeTagName(raw)
    if (name === '') continue
    if (names.some((n) => n.toLowerCase() === name.toLowerCase())) continue
    names.push(name)
  }
  if (names.length > MAX_TAGS_PER_FILE) {
    throw new AppError('E_VALIDATION', `单个文件最多 ${MAX_TAGS_PER_FILE} 个标签`)
  }
  const tagIds: number[] = []
  for (const name of names) {
    const existing = findTagByName(name)
    if (existing) {
      tagIds.push(existing.id)
      continue
    }
    const now = nowIso()
    const id = insert('INSERT INTO tags (name, color, created_at, updated_at) VALUES (@name, NULL, @now, @now)', {
      name,
      now
    })
    tagIds.push(id)
  }
  run('DELETE FROM file_tags WHERE file_id = @fileId', { fileId })
  for (const tagId of tagIds) {
    run('INSERT OR IGNORE INTO file_tags (file_id, tag_id, created_at) VALUES (@fileId, @tagId, @now)', {
      fileId,
      tagId,
      now: nowIso()
    })
  }
  return tagsOfFile(fileId)
}
