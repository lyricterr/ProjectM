/**
 * 应用级 IPC（窗口控制、版本信息、退出、最小化到托盘）
 */
import { app } from 'electron'
import { handle } from './result'
import type { AppInfo } from '@shared/types/settings'
import { getBootInfo } from '../bootstrap'
import {
  applyCsp,
  closeToTray,
  getMainWindow,
  minimizeWindow,
  setQuitting,
  toggleMaximizeWindow
} from '../window'
import { destroyTray } from '../tray'
import { emitDataChanged } from './events'
import { getProjectRoot, isWizardCompleted } from '../services/settings.service'

export function registerAppIpc(): void {
  handle('app:info', (): AppInfo => {
    const boot = getBootInfo()
    return {
      version: app.getVersion(),
      electronVersion: process.versions.electron,
      schemaVersion: boot?.schemaVersion ?? 0,
      dataDir: boot?.paths.dataDir ?? '',
      dbPath: boot?.paths.dbPath ?? '',
      projectRoot: getProjectRoot() ?? '',
      logDir: boot?.paths.logDir ?? '',
      isGreen: boot?.paths.isGreen ?? false,
      firstRun: !isWizardCompleted(),
      platform: process.platform
    }
  })

  handle('app:quit', () => {
    setQuitting(true)
    destroyTray()
    app.quit()
  })

  handle('app:minimizeToTray', () => {
    closeToTray()
  })

  handle('app:windowState', () => ({ maximized: getMainWindow()?.isMaximized() ?? false }))

  handle('app:minimize', () => {
    minimizeWindow()
  })

  handle('app:toggleMaximize', () => ({ maximized: toggleMaximizeWindow() }))

  applyCsp()
  emitDataChanged('app')
}
