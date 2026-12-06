/**
 * 目录（项目文档分类节点）IPC（04 §4.2）。
 */
import { z } from 'zod'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import { handle } from './result'
import { emitDataChanged } from './events'
import * as dirService from '@main/services/dir.service'

const projectIdSchema = z.number().int().positive()

const createSchema = z.object({
  projectId: projectIdSchema,
  parentId: z.number().int().positive().nullable().optional(),
  name: z.string().min(1, '请输入分类名称').max(100),
  required: z.boolean().optional(),
  note: z.string().max(500).nullable().optional()
})

const renameSchema = z.object({
  projectId: projectIdSchema,
  dirId: z.number().int().positive(),
  name: z.string().min(1, '请输入分类名称').max(100)
})

const deleteSchema = z.object({
  projectId: projectIdSchema,
  dirId: z.number().int().positive()
})

const reorderSchema = z.object({
  projectId: projectIdSchema,
  orderedIds: z.array(z.number().int().positive()).max(500)
})

const openSchema = z.object({
  projectId: projectIdSchema,
  dirId: z.number().int().positive().nullable()
})

export function registerDirIpc(): void {
  handle(IPC_CHANNELS.dirTree, (req) => dirService.listTree(req.projectId), z.object({ projectId: projectIdSchema }))

  handle(
    IPC_CHANNELS.dirCreate,
    async (req) => {
      const node = await dirService.createNode({
        projectId: req.projectId,
        parentId: req.parentId ?? null,
        name: req.name,
        required: req.required,
        note: req.note
      })
      emitDataChanged('dir', [node.id])
      return node
    },
    createSchema
  )

  handle(
    IPC_CHANNELS.dirRename,
    async (req) => {
      const node = await dirService.renameNode({ projectId: req.projectId, dirId: req.dirId, name: req.name })
      emitDataChanged('dir', [node.id])
      return node
    },
    renameSchema
  )

  handle(
    IPC_CHANNELS.dirDelete,
    async (req) => {
      await dirService.removeNode(req.projectId, req.dirId)
      emitDataChanged('dir')
      emitDataChanged('file')
    },
    deleteSchema
  )

  handle(
    IPC_CHANNELS.dirReorder,
    (req) => {
      dirService.reorderNodes(req.projectId, req.orderedIds)
      emitDataChanged('dir')
    },
    reorderSchema
  )

  handle(
    IPC_CHANNELS.dirOpen,
    async (req) => {
      await dirService.openNodeDir(req.projectId, req.dirId)
    },
    openSchema
  )
}
