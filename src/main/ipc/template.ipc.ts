/**
 * 模板域 IPC 注册：项目类型、目录模板、里程碑模板、骨架预览、按模板补齐。
 */
import { handle } from '@main/ipc/result'
import { emitDataChanged } from '@main/ipc/events'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import { z } from 'zod'
import {
  cloneTemplate,
  createNode,
  createType,
  deleteNode,
  deleteType,
  fillMissing,
  listNodes,
  listTypes,
  previewSkeleton,
  reorderNodes,
  updateNode,
  updateType
} from '@main/services/template.service'

const kindSchema = z.enum(['dir', 'stage'])

const listSchema = z
  .object({
    kind: kindSchema,
    typeCode: z.string().min(1).optional()
  })
  .strict()

const typeCodeSchema = z.object({ typeCode: z.string().min(1) }).strict()

const nodePayloadSchema = z
  .object({
    name: z.string().min(1, '请输入模板名称').max(100),
    dirName: z.string().max(100).nullable().optional(),
    required: z.boolean().optional(),
    note: z.string().max(500).nullable().optional(),
    seq: z.number().int().min(1).optional(),
    plannedOffsetDays: z.number().int().min(0).nullable().optional()
  })
  .strict()

const createNodeSchema = z
  .object({
    typeCode: z.string().min(1),
    kind: kindSchema,
    node: nodePayloadSchema
  })
  .strict()

const updateNodeSchema = z
  .object({
    id: z.number().int().positive(),
    patch: z
      .object({
        name: z.string().min(1).max(100).optional(),
        dirName: z.string().min(1).max(100).nullable().optional(),
        required: z.boolean().optional(),
        note: z.string().max(500).nullable().optional(),
        seq: z.number().int().min(1).optional(),
        plannedOffsetDays: z.number().int().min(0).nullable().optional()
      })
      .strict()
  })
  .strict()

const deleteNodeSchema = z.object({ id: z.number().int().positive(), kind: kindSchema }).strict()

const reorderSchema = z
  .object({ kind: kindSchema, orderedIds: z.array(z.number().int().positive()).min(1) })
  .strict()

const createTypeSchema = z
  .object({
    name: z.string().min(1, '请输入类型名称').max(50),
    description: z.string().max(500).nullable().optional(),
    cloneFromCode: z.string().min(1).optional()
  })
  .strict()

const updateTypeSchema = z
  .object({
    id: z.number().int().positive(),
    patch: z
      .object({
        name: z.string().min(1).max(50).optional(),
        description: z.string().max(500).nullable().optional(),
        seq: z.number().int().optional()
      })
      .strict()
  })
  .strict()

const deleteTypeSchema = z
  .object({ id: z.number().int().positive(), fallbackToGeneric: z.boolean().optional() })
  .strict()

const cloneSchema = z.object({ typeCode: z.string().min(1), name: z.string().min(1).max(50) }).strict()

export function registerTemplateIpc(): void {
  handle(IPC_CHANNELS.templateListTypes, () => listTypes())

  handle(IPC_CHANNELS.templateList, (req) => listNodes(req), listSchema)

  handle(IPC_CHANNELS.templatePreviewSkeleton, (req) => previewSkeleton(req), typeCodeSchema)

  handle(
    IPC_CHANNELS.templateCreate,
    (req) => {
      const node = createNode(req)
      emitDataChanged('template')
      return node
    },
    createNodeSchema
  )

  handle(
    IPC_CHANNELS.templateUpdate,
    (req) => {
      const node = updateNode(req)
      emitDataChanged('template')
      return node
    },
    updateNodeSchema
  )

  handle(
    IPC_CHANNELS.templateDelete,
    (req) => {
      deleteNode(req)
      emitDataChanged('template')
    },
    deleteNodeSchema
  )

  handle(
    IPC_CHANNELS.templateReorder,
    (req) => {
      reorderNodes(req)
      emitDataChanged('template')
    },
    reorderSchema
  )

  handle(
    IPC_CHANNELS.templateCreateType,
    (req) => {
      const item = createType(req)
      emitDataChanged('template')
      return item
    },
    createTypeSchema
  )

  handle(
    IPC_CHANNELS.templateUpdateType,
    (req) => {
      const item = updateType(req)
      emitDataChanged('template')
      return item
    },
    updateTypeSchema
  )

  handle(
    IPC_CHANNELS.templateDeleteType,
    (req) => {
      deleteType(req)
      emitDataChanged('template')
      emitDataChanged('project')
    },
    deleteTypeSchema
  )

  handle(
    IPC_CHANNELS.templateClone,
    (req) => {
      const item = cloneTemplate(req)
      emitDataChanged('template')
      return item
    },
    cloneSchema
  )

  handle(
    IPC_CHANNELS.templateFillMissing,
    (req) => {
      const result = fillMissing(req)
      emitDataChanged('project', [req.projectId])
      emitDataChanged('stage', [req.projectId])
      emitDataChanged('template')
      return result
    },
    z.object({ projectId: z.number().int().positive() }).strict()
  )
}
