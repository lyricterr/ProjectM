/**
 * 主进程入口（T0-01）：单实例、启动引导、窗口、托盘、退出清理
 */
import { app, dialog } from 'electron'
import log from 'electron-log/main'
import { bootstrapApp, shutdown } from './bootstrap'
import { createMainWindow, setQuitting, showMainWindow } from './window'
import { createTray, destroyTray } from './tray'
import { stopScheduler } from './scheduler'
import { emit } from './ipc/events'
import { runSmoke } from './smoke'
import { AppError } from '@shared/types/result'

/** 冒烟模式：不创建窗口/托盘，跑完全链路后按结果退出（scripts/smoke.mjs 会设置该变量） */
const SMOKE_MODE = process.env.PROJECTM_SMOKE === '1'

const gotLock = app.requestSingleInstanceLock()

/** T7-01 兜底：主进程未捕获异常只记录日志并提示一次，不静默丢失 */
let fatalShown = false
function reportFatal(scope: string, err: unknown): void {
  const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)
  log.error(`[${scope}] 未捕获异常:`, detail)
  if (fatalShown) return
  fatalShown = true
  dialog.showErrorBox('项目管家遇到意外错误', `${detail}\n\n详细信息已写入日志，程序将尝试继续运行。`)
}

process.on('uncaughtException', (err) => reportFatal('uncaughtException', err))
process.on('unhandledRejection', (reason) => reportFatal('unhandledRejection', reason))

function fatal(title: string, detail: string): void {
  log.error(`[fatal] ${title}: ${detail}`)
  dialog.showErrorBox(title, detail)
  app.exit(1)
}

function main(): void {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.whenReady().then(async () => {
    try {
      bootstrapApp()
    } catch (e) {
      const detail =
        e instanceof AppError ? `${e.message}${e.detail ? `\n${e.detail}` : ''}` : String(e)
      fatal('项目管家启动失败', detail)
      return
    }

    if (SMOKE_MODE) {
      try {
        const passed = await runSmoke()
        stopScheduler()
        try {
          shutdown()
        } catch (e) {
          log.error('[smoke] cleanup failed', e)
        }
        app.exit(passed ? 0 : 1)
      } catch (e) {
        log.error('[smoke] 冒烟异常退出', e)
        app.exit(1)
      }
      return
    }

    createMainWindow()
    createTray()

    app.on('activate', () => {
      showMainWindow()
    })
  })

  app.on('before-quit', () => {
    setQuitting(true)
    emit('evt:app:before-quit', { reason: 'quit' })
    stopScheduler()
    try {
      shutdown()
    } catch (e) {
      log.error('[quit] cleanup failed', e)
    }
    destroyTray()
  })

  // 托盘常驻：关闭所有窗口不退出应用
  app.on('window-all-closed', () => {
    log.info('[app] all windows closed, staying in tray')
  })
}

if (!gotLock) {
  app.quit()
} else {
  main()
}
