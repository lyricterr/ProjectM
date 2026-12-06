/**
 * 资源路径解析：开发态取项目根 resources/，打包后取 process.resourcesPath/resources
 */
import { app } from 'electron'
import { join } from 'node:path'

export function resourcePath(...parts: string[]): string {
  const base = app.isPackaged
    ? join(process.resourcesPath, 'resources')
    : join(app.getAppPath(), 'resources')
  return join(base, ...parts)
}
