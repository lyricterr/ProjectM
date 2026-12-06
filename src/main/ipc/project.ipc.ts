/**
 * 项目域 IPC 注册：列表、详情、新建、编辑、状态、归档、删除/还原、迁移目录。
 */
import { handle } from '@main/ipc/result'
import { emitDataChanged } from '@main/ipc/events'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import { z } from 'zod'
import type { SkeletonNode } from '@shared/types/project'
import {
  archiveProject,
  createProject,
  deleteProject,
  getProjectDetail,
  listProjects,
  relocateProject,
  restoreProject,
  setProjectStatus,
  updateProject
} from '@main/services/project.service'

const projectStatusSchema = z.enum([
  'not_started',
  'in_progress',
  'paused',
  'completed',
  'terminated'
])

const listSchema = z
  .object({
    typeCode: z.string().min(1).optional(),
    status: z.union([projectStatusSchema, z.literal('all')]).optional(),
    keyword: z.string().max(100).optional(),
    sort: z.enum(['updated', 'created', 'name', 'progress', 'amount', 'lastOpened']).optional(),
    order: z.enum(['asc', 'desc']).optional(),
    includeArchived: z.boolean().optional(),
    page: z.number().int().min(1).optional(),
    pageSize: z.number().int().min(1).max(1000).optional()
  })
  .strict()

const skeletonSchema: z.ZodType<SkeletonNode, z.ZodTypeDef, unknown> = z.lazy(() =>
  z.object({
    name: z.string().min(1, '目录名称不能为空').max(100),
    required: z.boolean().default(false),
    isSystem: z.boolean().optional(),
    note: z.string().max(500).nullable().optional(),
    children: z.array(skeletonSchema).optional()
  })
)

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  .nullable()
  .optional()

const createSchema = z
  .object({
    name: z.string().min(1, '请输入项目名称').max(100),
    typeCode: z.string().min(1).optional(),
    code: z.string().max(50).nullable().optional(),
    clientName: z.string().max(100).nullable().optional(),
    clientContact: z.string().max(100).nullable().optional(),
    owner: z.string().max(50).nullable().optional(),
    contractAmount: z.number().int().min(0),
    startDate: dateSchema,
    endDate: dateSchema,
    riskNote: z.string().max(2000).nullable().optional(),
    skeleton: z.array(skeletonSchema),
    stages: z.array(
      z.object({
        name: z.string().min(1, '里程碑名称不能为空').max(100),
        plannedDate: dateSchema,
        plannedOffsetDays: z.number().int().min(0).nullable().optional()
      })
    ),
    relDir: z.string().max(100).optional()
  })
  .strict()

const updateSchema = z
  .object({
    id: z.number().int().positive(),
    patch: z
      .object({
        name: z.string().min(1).max(100).optional(),
        code: z.string().max(50).nullable().optional(),
        typeCode: z.string().min(1).nullable().optional(),
        clientName: z.string().max(100).nullable().optional(),
        clientContact: z.string().max(100).nullable().optional(),
        owner: z.string().max(50).nullable().optional(),
        contractAmount: z.number().int().min(0).optional(),
        startDate: dateSchema,
        endDate: dateSchema,
        riskNote: z.string().max(2000).nullable().optional()
      })
      .strict()
  })
  .strict()

const idSchema = z.object({ id: z.number().int().positive() }).strict()

const archiveSchema = z
  .object({ id: z.number().int().positive(), archived: z.boolean() })
  .strict()

const setStatusSchema = z
  .object({
    id: z.number().int().positive(),
    status: projectStatusSchema,
    skipUnfinished: z.boolean().optional()
  })
  .strict()

const relocateSchema = z
  .object({ id: z.number().int().positive(), newRelDir: z.string().min(1).max(100) })
  .strict()

export function registerProjectIpc(): void {
  handle(IPC_CHANNELS.projectList, (req) => listProjects(req), listSchema)

  handle(IPC_CHANNELS.projectGet, (req) => getProjectDetail(req.id), idSchema)

  handle(
    IPC_CHANNELS.projectCreate,
    (req) => {
      const result = createProject(req)
      emitDataChanged('project', [result.id])
      emitDataChanged('stage', [result.id])
      return result
    },
    createSchema
  )

  handle(
    IPC_CHANNELS.projectUpdate,
    (req) => {
      const detail = updateProject(req)
      emitDataChanged('project', [req.id])
      return detail
    },
    updateSchema
  )

  handle(
    IPC_CHANNELS.projectSetStatus,
    (req) => {
      const detail = setProjectStatus(req)
      emitDataChanged('project', [req.id])
      emitDataChanged('stage', [req.id])
      return detail
    },
    setStatusSchema
  )

  handle(
    IPC_CHANNELS.projectArchive,
    (req) => {
      archiveProject(req)
      emitDataChanged('project', [req.id])
    },
    archiveSchema
  )

  handle(
    IPC_CHANNELS.projectDelete,
    (req) => {
      deleteProject(req)
      emitDataChanged('project', [req.id])
      emitDataChanged('trash')
    },
    idSchema
  )

  handle(
    IPC_CHANNELS.projectRestore,
    (req) => {
      restoreProject(req)
      emitDataChanged('project', [req.id])
      emitDataChanged('trash')
    },
    idSchema
  )

  handle(
    IPC_CHANNELS.projectRelocate,
    (req) => {
      const result = relocateProject(req)
      emitDataChanged('project', [req.id])
      return result
    },
    relocateSchema
  )
}
