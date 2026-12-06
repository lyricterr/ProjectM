/**
 * 主窗口（T0-01）：默认 1400×900，最小 1200×760，记忆尺寸位置，关闭=隐藏到托盘。
 */
import { app, BrowserWindow, screen, session, shell } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import log from 'electron-log/main'
import { APP_NAME } from '@shared/constants'
import { getPaths } from './bootstrap/paths'
import { resourcePath } from './utils/resources'
import { emit } from './ipc/events'

interface WindowState {
  width: number
  height: number
  x?: number
  y?: number
  maximized: boolean
}

const DEFAULT_STATE: WindowState = { width: 1400, height: 900, maximized: false }
const MIN_WIDTH = 1200
const MIN_HEIGHT = 760

let mainWindow: BrowserWindow | null = null
let quitting = false
let saveTimer: NodeJS.Timeout | null = null

function readState(): WindowState {
  const file = getPaths().windowStateFile
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<WindowState>
    const state: WindowState = {
      width: Math.max(MIN_WIDTH, Number(raw.width) || DEFAULT_STATE.width),
      height: Math.max(MIN_HEIGHT, Number(raw.height) || DEFAULT_STATE.height),
      maximized: Boolean(raw.maximized)
    }
    if (typeof raw.x === 'number' && typeof raw.y === 'number') {
      state.x = raw.x
      state.y = raw.y
    }
    return state
  } catch {
    return { ...DEFAULT_STATE }
  }
}

function ensureVisible(state: WindowState): WindowState {
  if (state.x === undefined || state.y === undefined) return state
  const displays = screen.getAllDisplays()
  const visible = displays.some((d) => {
    const b = d.workArea
    return state.x! >= b.x - 50 && state.y! >= b.y - 50 && state.x! + 200 <= b.x + b.width && state.y! + 100 <= b.y + b.height
  })
  if (!visible) {
    delete state.x
    delete state.y
  }
  return state
}

export function saveWindowState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  try {
    const bounds = mainWindow.getNormalBounds()
    const state: WindowState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      maximized: mainWindow.isMaximized()
    }
    writeFileSync(getPaths().windowStateFile, JSON.stringify(state))
  } catch (e) {
    log.warn('[window] save state failed', e)
  }
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    if (!mainWindow?.isMaximized()) saveWindowState()
  }, 400)
}

export function createMainWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
  const state = ensureVisible(readState())

  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    show: false,
    title: APP_NAME,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#f5f6f8',
    icon: resourcePath('icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      webSecurity: true
    }
  })

  mainWindow = win
  if (state.maximized) win.maximize()

  win.on('ready-to-show', () => {
    win.show()
    log.info('[window] ready')
  })

  const pushState = (): void => {
    if (win.isDestroyed()) return
    emit('evt:app:window-state', { maximized: win.isMaximized(), focused: win.isFocused() })
  }

  win.on('resize', scheduleSave)
  win.on('move', scheduleSave)
  win.on('maximize', () => {
    scheduleSave()
    pushState()
  })
  win.on('unmaximize', () => {
    scheduleSave()
    pushState()
  })
  win.on('focus', pushState)
  win.on('blur', pushState)

  // 关闭 = 隐藏到托盘；真正退出走 app:quit / 托盘退出
  win.on('close', (event) => {
    saveWindowState()
    if (!quitting) {
      event.preventDefault()
      win.hide()
      log.info('[window] hidden to tray')
    }
  })

  win.on('closed', () => {
    mainWindow = null
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    const target = process.env['ELECTRON_RENDERER_URL']
    if (target && url.startsWith(target)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

export function showMainWindow(): void {
  const win = getMainWindow() ?? createMainWindow()
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
}

export function hideMainWindow(): void {
  getMainWindow()?.hide()
}

export function setQuitting(value: boolean): void {
  quitting = value
}

export function isQuitting(): boolean {
  return quitting
}

/** 自绘标题栏：最小化 */
export function minimizeWindow(): void {
  getMainWindow()?.minimize()
}

/** 自绘标题栏：最大化/还原，返回最新状态 */
export function toggleMaximizeWindow(): boolean {
  const win = getMainWindow()
  if (!win) return false
  if (win.isMaximized()) win.unmaximize()
  else win.maximize()
  return win.isMaximized()
}

/** 自绘标题栏：关闭 = 隐藏到托盘 */
export function closeToTray(): void {
  const win = getMainWindow()
  if (!win) return
  saveWindowState()
  win.hide()
}

/** 生产环境 CSP（开发态放行 vite HMR） */
export function applyCsp(): void {
  if (!app.isPackaged) return
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'self'"
        ]
      }
    })
  })
}
