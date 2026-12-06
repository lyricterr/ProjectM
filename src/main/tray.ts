/**
 * 托盘常驻（T5-06）：关闭窗口不退出，双击/菜单恢复。
 */
import { app, Menu, nativeImage, Tray } from 'electron'
import { existsSync } from 'node:fs'
import log from 'electron-log/main'
import { APP_NAME } from '@shared/constants'
import { resourcePath } from './utils/resources'
import { setQuitting, showMainWindow } from './window'
import { emit } from './ipc/events'

export interface TrayStats {
  todayCount: number
  overdueCount: number
  unread: number
}

let tray: Tray | null = null
let stats: TrayStats = { todayCount: 0, overdueCount: 0, unread: 0 }

function tooltipOf(s: TrayStats): string {
  const parts = [`${APP_NAME}`, `今日待办 ${s.todayCount} 条`]
  if (s.overdueCount > 0) parts.push(`逾期 ${s.overdueCount} 条`)
  if (s.unread > 0) parts.push(`未读提醒 ${s.unread} 条`)
  return parts.join('｜')
}

function buildMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: '打开项目管家',
      click: () => showMainWindow()
    },
    {
      label: `今日待办（${stats.todayCount}）`,
      click: () => {
        showMainWindow()
        emit('evt:nav:goto', { route: '/todos' })
      }
    },
    {
      label: stats.overdueCount > 0 ? `逾期未办（${stats.overdueCount}）` : '逾期未办',
      click: () => {
        showMainWindow()
        emit('evt:nav:goto', { route: '/todos', params: { filter: 'overdue' } })
      }
    },
    { type: 'separator' },
    {
      label: '提醒中心',
      click: () => {
        showMainWindow()
        emit('evt:nav:goto', { route: '/reminders' })
      }
    },
    {
      label: '设置',
      click: () => {
        showMainWindow()
        emit('evt:nav:goto', { route: '/settings' })
      }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        setQuitting(true)
        app.quit()
      }
    }
  ])
}

export function createTray(): Tray | null {
  if (tray) return tray
  const iconFile = resourcePath('tray.png')
  if (!existsSync(iconFile)) {
    log.warn('[tray] icon missing, tray disabled:', iconFile)
    return null
  }
  try {
    const image = nativeImage.createFromPath(iconFile)
    tray = new Tray(image.isEmpty() ? nativeImage.createFromPath(resourcePath('icon.png')) : image)
    tray.setToolTip(tooltipOf(stats))
    tray.setContextMenu(buildMenu())
    tray.on('double-click', () => showMainWindow())
    tray.on('click', () => {
      if (process.platform === 'win32') showMainWindow()
    })
    log.info('[tray] created')
    return tray
  } catch (e) {
    log.error('[tray] create failed', e)
    return null
  }
}

export function updateTray(next: Partial<TrayStats>): void {
  stats = { ...stats, ...next }
  if (!tray) return
  tray.setToolTip(tooltipOf(stats))
  tray.setContextMenu(buildMenu())
}

export function getTrayStats(): TrayStats {
  return stats
}

export function destroyTray(): void {
  if (!tray) return
  tray.destroy()
  tray = null
}
