/**
 * 仪表盘 IPC（T6-01）。
 */
import log from 'electron-log/main'
import { handle } from '@main/ipc/result'
import { getDashboardOverview } from '@main/services/dashboard.service'

export function registerDashboardIpc(): void {
  handle(
    'dashboard:get',
    () => {
      try {
        return getDashboardOverview()
      } catch (e) {
        log.error('[dashboard] 读取仪表盘数据失败', e)
        throw e
      }
    },
    undefined
  )
}
