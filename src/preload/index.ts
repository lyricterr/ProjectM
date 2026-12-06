/**
 * preload：contextBridge 白名单桥接（04 §3.3）
 * 渲染层只能调用 ALL_API_CHANNELS 中的通道与 ALL_EVENT_CHANNELS 中的事件。
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { ALL_API_CHANNELS, ALL_EVENT_CHANNELS } from '@shared/ipc-channels'
import type { Result } from '@shared/types/result'

const apiSet = new Set<string>(ALL_API_CHANNELS)
const eventSet = new Set<string>(ALL_EVENT_CHANNELS)

const bridge = {
  invoke(channel: string, payload: unknown): Promise<Result<unknown>> {
    if (!apiSet.has(channel)) {
      return Promise.resolve({
        ok: false,
        code: 'E_UNSUPPORTED',
        message: `未授权的接口通道：${channel}`
      })
    }
    return ipcRenderer.invoke(channel, payload) as Promise<Result<unknown>>
  },
  on(channel: string, cb: (payload: unknown) => void): () => void {
    if (!eventSet.has(channel)) return () => undefined
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown): void => cb(payload)
    ipcRenderer.on(channel, listener)
    return () => {
      ipcRenderer.removeListener(channel, listener)
    }
  },
  getPathForFile(file: File): string {
    return webUtils.getPathForFile(file)
  },
  platform: process.platform,
  versions: {
    app: process.env['npm_package_version'] ?? '1.0.0',
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }
}

contextBridge.exposeInMainWorld('projectm', bridge)
