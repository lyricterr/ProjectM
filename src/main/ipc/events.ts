/**
 * 主进程 → 渲染层事件推送（04 §4.5）
 */
import { BrowserWindow, type WebContents } from 'electron'
import log from 'electron-log/main'
import type { EventChannel, EventMap } from '@shared/ipc-channels'

export function emit<C extends EventChannel>(channel: C, payload: EventMap[C]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    try {
      win.webContents.send(channel, payload)
    } catch (e) {
      log.warn('[event] send failed', channel, e)
    }
  }
}

export function emitTo<C extends EventChannel>(target: WebContents | number, channel: C, payload: EventMap[C]): void {
  try {
    if (typeof target === 'number') {
      const wc = BrowserWindow.getAllWindows().find((w) => w.webContents.id === target)?.webContents
      wc?.send(channel, payload)
      return
    }
    if (!target.isDestroyed()) target.send(channel, payload)
  } catch (e) {
    log.warn('[event] emitTo failed', channel, e)
  }
}

/** 数据变更通知：渲染层据此失效缓存（不传 ids 表示整域刷新） */
export function emitDataChanged(domain: string, ids?: number[]): void {
  emit('evt:data:changed', ids ? { domain, ids } : { domain })
}

export function emitJobDone(jobId: string, ok: boolean, result?: unknown, code?: string): void {
  emit('evt:job:done', { jobId, ok, result, code })
}
