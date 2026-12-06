/**
 * 所有 domain ipc 的集中注册入口（在 app ready、db 就绪后调用一次）。
 */
import { registerAppIpc } from './app.ipc'
import { registerBackupIpc } from './backup.ipc'
import { registerDashboardIpc } from './dashboard.ipc'
import { registerDialogIpc } from './dialog.ipc'
import { registerDirIpc } from './dir.ipc'
import { registerFileIpc } from './file.ipc'
import { registerLogIpc } from './log.ipc'
import { registerMaintenanceIpc } from './maintenance.ipc'
import { registerMigrationIpc } from './migration.ipc'
import { registerPaymentIpc } from './payment.ipc'
import { registerProjectIpc } from './project.ipc'
import { registerReminderIpc } from './reminder.ipc'
import { registerReportIpc } from './report.ipc'
import { registerSearchIpc } from './search.ipc'
import { registerSettingsIpc } from './settings.ipc'
import { registerStageIpc } from './stage.ipc'
import { registerTemplateIpc } from './template.ipc'
import { registerTodoIpc } from './todo.ipc'
import { registerTrashIpc } from './trash.ipc'
import { registerWeeklyIpc } from './weekly.ipc'

export function registerAllIpc(): void {
  registerProjectIpc()
  registerFileIpc()
  registerDirIpc()
  registerStageIpc()
  registerPaymentIpc()
  registerMaintenanceIpc()
  registerTodoIpc()
  registerTemplateIpc()
  registerSearchIpc()
  registerDashboardIpc()
  registerReminderIpc()
  registerBackupIpc()
  registerMigrationIpc()
  registerReportIpc()
  registerWeeklyIpc()
  registerSettingsIpc()
  registerLogIpc()
  registerTrashIpc()
  registerDialogIpc()
  registerAppIpc()
}
