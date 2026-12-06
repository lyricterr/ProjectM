/**
 * 文件域 IPC（04 §4.2）：全部通道按 ApiMap 严格实现。
 * 渲染层只提交来源 token，绝对路径永远在主进程内解析。
 */
import { z } from 'zod'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import type { ArchiveItemResult, ArchiveResult } from '@shared/types/file'
import { handle } from './result'
import { emitDataChanged } from './events'
import { consumeSource, registerSources } from '@main/services/sourceToken.service'
import * as fileService from '@main/services/file.service'
import * as scanService from '@main/services/scan.service'
import * as tagService from '@main/services/tag.service'

const projectIdSchema = z.number().int().positive()
const fileIdSchema = z.number().int().positive()

const fileIdsSchema = z.array(fileIdSchema).min(1, '请至少选择一个文件').max(500)

const listSchema = z.object({
  projectId: projectIdSchema,
  dirId: z.number().int().nullable().optional(),
  includeChildren: z.boolean().optional(),
  keyword: z.string().max(200).optional(),
  status: z.enum(['ok', 'missing', 'ignored', 'all']).optional(),
  sort: z.enum(['name', 'mtime', 'size']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(500).optional()
})

const versionsSchema = z.object({
  projectId: projectIdSchema,
  relDir: z.string().max(2000),
  baseName: z.string().min(1).max(200)
})

const registerSourcesSchema = z.object({
  absPaths: z.array(z.string().min(1)).min(1, '请选择文件').max(200)
})

const archiveSchema = z.object({
  projectId: projectIdSchema,
  dirId: z.number().int().nullable(),
  tokens: z.array(z.string().min(1)).min(1, '没有可归档的文件').max(200),
  mode: z.enum(['move', 'copy']),
  onConflict: z.enum(['overwrite', 'keep_both', 'skip']),
  confirmLarge: z.boolean().optional()
})

const fileActionSchema = z.object({
  projectId: projectIdSchema,
  fileId: fileIdSchema
})

const updateMetaSchema = z.object({
  projectId: projectIdSchema,
  fileId: fileIdSchema,
  name: z.string().min(1).max(200).optional(),
  tags: z.array(z.string().min(1).max(20)).max(20).optional(),
  note: z.string().max(2000).nullable().optional()
})

const deleteSchema = z.object({
  projectId: projectIdSchema,
  fileIds: fileIdsSchema,
  toSystemTrash: z.boolean().optional()
})

const relocateSchema = z.object({
  projectId: projectIdSchema,
  fileId: fileIdSchema,
  dirId: z.number().int().nullable()
})

const ignoreMissingSchema = z.object({
  projectId: projectIdSchema,
  fileIds: fileIdsSchema
})

const scanSchema = z.object({
  projectId: projectIdSchema,
  scope: z.enum(['light', 'full']).default('light')
})

const listUnindexedSchema = z.object({ projectId: projectIdSchema })

const acceptUnindexedSchema = z.object({
  projectId: projectIdSchema,
  relPaths: z.array(z.string().min(1)).min(1, '请选择要登记的文件').max(500),
  dirId: z.number().int().nullable()
})

const completenessSchema = z.object({ projectId: projectIdSchema })

const tagListSchema = z.object({ keyword: z.string().max(50).optional() })

const tagCreateSchema = z.object({
  name: z.string().min(1, '请输入标签名称').max(20),
  color: z.string().max(20).nullable().optional()
})

const tagUpdateSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1).max(20).optional(),
  color: z.string().max(20).nullable().optional()
})

const tagDeleteSchema = z.object({ id: z.number().int().positive() })

function fileNameOf(absPath: string): string {
  const parts = absPath.split(/[\\/]/)
  return parts[parts.length - 1] ?? absPath
}

export function registerFileIpc(): void {
  handle(IPC_CHANNELS.fileList, (req) => fileService.list(req), listSchema)

  handle(IPC_CHANNELS.fileListVersions, (req) => fileService.listVersions(req.projectId, req.relDir, req.baseName), versionsSchema)

  handle(IPC_CHANNELS.fileRegisterSources, (req, event) => registerSources(req.absPaths, event.sender.id), registerSourcesSchema)

  handle(
    IPC_CHANNELS.fileArchive,
    async (req, event) => {
      const result: ArchiveResult = { archived: [], skipped: [], failed: [], conflicts: [] }
      const tokenMap = new Map<string, string[]>()
      const sources: string[] = []
      for (const token of req.tokens) {
        try {
          const absPath = consumeSource(token, event.sender.id)
          sources.push(absPath)
          const list = tokenMap.get(absPath) ?? []
          list.push(token)
          tokenMap.set(absPath, list)
        } catch (e) {
          const err = e as { message?: string }
          result.failed.push({
            token,
            ok: false,
            fileName: '',
            reason: err?.message ?? '文件授权已失效，请重新选择文件'
          })
        }
      }
      if (sources.length === 0) return result
      const outcome = await fileService.archiveToDir({
        projectId: req.projectId,
        dirId: req.dirId,
        sources,
        mode: req.mode,
        conflict: req.onConflict,
        confirmLarge: req.confirmLarge
      })
      for (const item of outcome.items) {
        const tokens = tokenMap.get(item.sourcePath) ?? []
        const token = tokens.shift() ?? ''
        const mapped: ArchiveItemResult = {
          token,
          ok: item.ok,
          fileName: item.targetName ?? fileNameOf(item.sourcePath),
          relPath: item.targetRelPath,
          reason: item.reason
        }
        if (item.skipped) result.skipped.push(mapped)
        else if (item.ok) result.archived.push(mapped)
        else result.failed.push(mapped)
      }
      result.conflicts = outcome.conflicts
      return result
    },
    archiveSchema
  )

  handle(
    IPC_CHANNELS.fileOpen,
    async (req) => {
      await fileService.openFile(req.projectId, req.fileId)
    },
    fileActionSchema
  )

  handle(
    IPC_CHANNELS.fileReveal,
    async (req) => {
      await fileService.revealFile(req.projectId, req.fileId)
    },
    fileActionSchema
  )

  handle(
    IPC_CHANNELS.fileOpenTempDir,
    async (req) => {
      await fileService.openTempDir(req.projectId, req.fileId)
    },
    fileActionSchema
  )

  handle(
    IPC_CHANNELS.fileUpdateMeta,
    (req) => {
      const item = fileService.updateMeta({ projectId: req.projectId, fileId: req.fileId, name: req.name, tags: req.tags, note: req.note })
      emitDataChanged('file', [req.fileId])
      return item
    },
    updateMetaSchema
  )

  handle(
    IPC_CHANNELS.fileSetCurrent,
    (req) => {
      fileService.setCurrent(req.projectId, req.fileId)
      emitDataChanged('file', [req.fileId])
    },
    fileActionSchema
  )

  handle(IPC_CHANNELS.fileDelete, (req) => fileService.deleteFiles(req), deleteSchema)

  handle(IPC_CHANNELS.fileRelocate, (req) => {
    const item = fileService.relocateFile(req.projectId, req.fileId, req.dirId)
    emitDataChanged('file', [req.fileId])
    return item
  }, relocateSchema)

  handle(IPC_CHANNELS.fileIgnoreMissing, (req) => {
    fileService.ignoreMissing(req.projectId, req.fileIds)
    emitDataChanged('file')
  }, ignoreMissingSchema)

  handle(IPC_CHANNELS.fileScan, (req) => scanService.scanProject(req.projectId, req.scope), scanSchema)

  handle(IPC_CHANNELS.fileListUnindexed, (req) => scanService.listUnindexed(req.projectId), listUnindexedSchema)

  handle(
    IPC_CHANNELS.fileAcceptUnindexed,
    (req) => scanService.acceptUnindexed(req.projectId, req.relPaths, req.dirId),
    acceptUnindexedSchema
  )

  handle(IPC_CHANNELS.fileCompleteness, (req) => fileService.completeness(req.projectId), completenessSchema)

  handle(IPC_CHANNELS.tagList, (req) => tagService.listTags(req.keyword), tagListSchema)

  handle(IPC_CHANNELS.tagCreate, (req) => tagService.createTag(req.name, req.color ?? null), tagCreateSchema)

  handle(IPC_CHANNELS.tagUpdate, (req) => tagService.updateTag(req.id, { name: req.name, color: req.color }), tagUpdateSchema)

  handle(IPC_CHANNELS.tagDelete, (req) => {
    tagService.deleteTag(req.id)
    emitDataChanged('file')
  }, tagDeleteSchema)
}
