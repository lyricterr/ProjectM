/**
 * 里程碑域 IPC 注册。
 */
import { handle } from '@main/ipc/result'
import { emitDataChanged } from '@main/ipc/events'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import { z } from 'zod'
import {
  createStage,
  deleteStage,
  listStages,
  reorderStages,
  setStageStatus,
  updateStage
} from '@main/services/stage.service'

const stageStatusSchema = z.enum(['pending', 'in_progress', 'done', 'skipped'])

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  .nullable()
  .optional()

const listSchema = z.object({ projectId: z.number().int().positive() }).strict()

const createSchema = z
  .object({
    projectId: z.number().int().positive(),
    name: z.string().min(1, '请输入里程碑名称').max(100),
    plannedDate: dateSchema,
    seq: z.number().int().min(1).optional()
  })
  .strict()

const updateSchema = z
  .object({
    projectId: z.number().int().positive(),
    stageId: z.number().int().positive(),
    patch: z
      .object({
        name: z.string().min(1).max(100).optional(),
        plannedDate: dateSchema,
        actualDate: dateSchema,
        note: z.string().max(1000).nullable().optional()
      })
      .strict()
  })
  .strict()

const deleteSchema = z
  .object({ projectId: z.number().int().positive(), stageId: z.number().int().positive() })
  .strict()

const reorderSchema = z
  .object({
    projectId: z.number().int().positive(),
    orderedIds: z.array(z.number().int().positive()).min(1)
  })
  .strict()

const setStatusSchema = z
  .object({
    projectId: z.number().int().positive(),
    stageId: z.number().int().positive(),
    status: stageStatusSchema,
    actualDate: dateSchema
  })
  .strict()

function emitStage(projectId: number): void {
  emitDataChanged('stage', [projectId])
  emitDataChanged('project', [projectId])
}

export function registerStageIpc(): void {
  handle(IPC_CHANNELS.stageList, (req) => listStages(req), listSchema)

  handle(
    IPC_CHANNELS.stageCreate,
    (req) => {
      const stage = createStage(req)
      emitStage(req.projectId)
      return stage
    },
    createSchema
  )

  handle(
    IPC_CHANNELS.stageUpdate,
    (req) => {
      const stage = updateStage(req)
      emitStage(req.projectId)
      return stage
    },
    updateSchema
  )

  handle(
    IPC_CHANNELS.stageDelete,
    (req) => {
      const progress = deleteStage(req)
      emitStage(req.projectId)
      return { progress }
    },
    deleteSchema
  )

  handle(
    IPC_CHANNELS.stageReorder,
    (req) => {
      const stages = reorderStages(req)
      emitStage(req.projectId)
      return stages
    },
    reorderSchema
  )

  handle(
    IPC_CHANNELS.stageSetStatus,
    (req) => {
      const result = setStageStatus(req)
      emitStage(req.projectId)
      return result
    },
    setStatusSchema
  )
}
