/**
 * 对话框通道（04 §4.2）：选择文件 → 换 token 返回渲染层；选择目录/保存路径 → 直接返回字符串。
 * 渲染层永远拿不到、也不需要绝对路径（token 除外）。
 */
import { BrowserWindow, dialog } from 'electron'
import { handle } from './result'
import { registerSources } from '@main/services/sourceToken.service'
import { AppError } from '@shared/types/result'

function windowOf(sender: Electron.WebContents): BrowserWindow | null {
  return BrowserWindow.fromWebContents(sender)
}

export function registerDialogIpc(): void {
  handle('dialog:pickFiles', async (req, event) => {
    const win = windowOf(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: '选择要归档的文件',
      properties: ['openFile', 'multiSelections'],
      filters: req.filters && req.filters.length > 0 ? req.filters : undefined
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) {
      return { tokens: [], names: [], sizes: [] }
    }
    return registerSources(result.filePaths, event.sender.id)
  })

  handle('dialog:pickFolder', async (req, event) => {
    const win = windowOf(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: req.title ?? '选择文件夹',
      properties: ['openDirectory', 'createDirectory']
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return { path: '' }
    return { path: result.filePaths[0] }
  })

  handle('dialog:pickSave', async (req, event) => {
    const win = windowOf(event.sender)
    const options: Electron.SaveDialogOptions = {
      title: req.title ?? '保存文件',
      defaultPath: req.defaultName,
      filters: req.filters && req.filters.length > 0 ? req.filters : undefined
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { path: '' }
    if (!result.filePath.trim()) throw new AppError('E_VALIDATION', '保存路径不能为空')
    return { path: result.filePath }
  })
}
