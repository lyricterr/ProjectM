/**
 * 设置通道（T0-05 / T6-06）。
 */
import { z } from 'zod'
import { handle } from './result'
import {
  checkRoot,
  completeWizard,
  getSettings,
  requireProjectRoot,
  setProjectRoot,
  updateSettings
} from '@main/services/settings.service'
import { writeLog } from '@main/services/oplog.service'
import { emitDataChanged } from './events'

const patchSchema = z.object({
  patch: z
    .object({
      projectRoot: z.string().optional(),
      backupDir: z.string().optional(),
      backupKeep: z.number().int().optional(),
      remindEnabled: z.boolean().optional(),
      dndStart: z.string().optional(),
      dndEnd: z.string().optional(),
      toastEnabled: z.boolean().optional(),
      archiveMode: z.enum(['move', 'copy']).optional(),
      conflictPolicy: z.enum(['overwrite', 'keep_both', 'skip']).optional(),
      deleteMode: z.enum(['app_trash', 'win_recycle']).optional(),
      scanOnOpen: z.boolean().optional(),
      operationLogKeepDays: z.number().int().optional(),
      theme: z.enum(['light', 'dark', 'system']).optional(),
      listDensity: z.enum(['default', 'middle', 'small']).optional()
    })
    .strict()
})

const rootSchema = z.object({ path: z.string().min(1, '请选择目录') })

const wizardSchema = z.object({
  projectRoot: z.string().min(1, '请选择项目根目录'),
  backupDir: z.string().min(1, '请选择备份目录')
})

export function registerSettingsIpc(): void {
  handle('settings:get', () => getSettings())

  handle(
    'settings:update',
    (req) => {
      const next = updateSettings(req.patch)
      writeLog({ action: 'settings.update', entityType: 'settings', summary: '修改设置', detail: req.patch })
      emitDataChanged('settings')
      return next
    },
    patchSchema
  )

  handle(
    'settings:checkRoot',
    (req) => checkRoot(req.path),
    rootSchema
  )

  handle(
    'settings:completeWizard',
    (req) => {
      const next = completeWizard(req)
      writeLog({ action: 'settings.wizard', entityType: 'settings', summary: `初始化完成，项目根目录：${next.projectRoot}` })
      emitDataChanged('settings')
      return next
    },
    wizardSchema
  )

  handle(
    'settings:setProjectRoot',
    (req) => {
      const next = setProjectRoot(req.path)
      writeLog({ action: 'settings.projectRoot', entityType: 'settings', summary: `修改项目根目录为：${next.projectRoot}` })
      emitDataChanged('settings')
      return next
    },
    rootSchema
  )
}

/** 供其他域复用：拿根目录并在缺失时给出统一中文错误 */
export { requireProjectRoot }
