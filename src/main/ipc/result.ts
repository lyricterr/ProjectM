/**
 * IPC 统一注册与错误映射（04 §4.3）：ipcMain.handle 永远 resolve Result，绝不 throw 到渲染层。
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { ZodError, type ZodTypeAny } from 'zod'
import log from 'electron-log/main'
import { AppError, fail, ok, type Result, type ResultCode } from '@shared/types/result'
import type { ApiChannel, ApiReq, ApiRes } from '@shared/ipc-channels'

type Handler<C extends ApiChannel> = (
  req: ApiReq<C>,
  event: IpcMainInvokeEvent
) => ApiRes<C> | Promise<ApiRes<C>>

interface NodeError {
  code?: unknown
  message?: unknown
  errno?: unknown
  syscall?: unknown
}

/** 原生错误 → 业务错误码，保证 UI 文案可读 */
export function mapError(e: unknown): { code: ResultCode; message: string; detail?: string } {
  if (e instanceof AppError) {
    return { code: e.code, message: e.message, detail: e.detail }
  }
  if (e instanceof ZodError) {
    const first = e.issues[0]
    const path = first?.path?.join('.') ?? ''
    return {
      code: 'E_VALIDATION',
      message: first ? `参数校验失败：${path ? `${path} ` : ''}${first.message}` : '参数校验失败',
      detail: JSON.stringify(e.issues.slice(0, 5))
    }
  }
  const err = e as NodeError
  const code = typeof err?.code === 'string' ? err.code : ''
  const message = typeof err?.message === 'string' ? err.message : String(e)

  if (code.startsWith('SQLITE_')) {
    if (code.includes('BUSY') || code.includes('LOCKED')) return { code: 'E_BUSY', message: '数据库正忙，请稍后重试', detail: message }
    if (code === 'SQLITE_CORRUPT' || code === 'SQLITE_NOTADB') return { code: 'E_DB_CORRUPT', message: '数据库文件已损坏', detail: message }
    if (code.includes('CONSTRAINT')) return { code: 'E_DUPLICATE', message: '数据冲突：唯一键或外键约束未通过', detail: message }
    return { code: 'E_DB', message: '数据库操作失败', detail: `${code} ${message}` }
  }

  switch (code) {
    case 'ENOENT':
      return { code: 'E_PATH_MISSING', message: '文件或目录不存在', detail: message }
    case 'EACCES':
    case 'EPERM':
      return { code: 'E_PERMISSION', message: '没有访问权限（文件可能被占用或受保护）', detail: message }
    case 'EBUSY':
      return { code: 'E_FILE_LOCKED', message: '文件被其他程序占用', detail: message }
    case 'ENOSPC':
      return { code: 'E_DISK_FULL', message: '磁盘空间不足', detail: message }
    case 'EEXIST':
      return { code: 'E_CONFLICT', message: '目标已存在', detail: message }
    case 'ENAMETOOLONG':
      return { code: 'E_LONG_PATH', message: '路径超过系统长度限制', detail: message }
    case 'EXDEV':
      return { code: 'E_PATH_INVALID', message: '不允许跨盘符操作', detail: message }
    default:
      return { code: 'E_UNKNOWN', message: '操作失败，请查看日志', detail: message }
  }
}

/** 已注册通道的本地引用：供冒烟脚本（scripts/smoke）在主进程内直接调用，走同一套 zod 校验与错误映射 */
type LocalHandler = (payload: unknown, event?: IpcMainInvokeEvent) => Promise<Result<unknown>>
const localHandlers = new Map<string, LocalHandler>()

/** 冒烟测试用的伪 IPC 事件（不依赖真实 webContents） */
export function fakeIpcEvent(): IpcMainInvokeEvent {
  return {
    sender: {
      id: 0,
      isDestroyed: () => false,
      send: (): void => undefined,
      // 冒烟/自检环境没有真实 webContents，BrowserWindow.fromWebContents 会调用它
      getOwnerBrowserWindow: (): null => null
    },
    senderFrame: null
  } as unknown as IpcMainInvokeEvent
}

/** 主进程内直接调用某个已注册通道（冒烟/自检用），失败时抛出带错误码的中文异常 */
export async function invokeLocal<C extends ApiChannel>(
  channel: C,
  req: ApiReq<C>,
  event: IpcMainInvokeEvent = fakeIpcEvent()
): Promise<ApiRes<C>> {
  const handler = localHandlers.get(channel)
  if (!handler) throw new Error(`通道尚未注册：${channel}`)
  const res = (await handler(req, event)) as Result<ApiRes<C>>
  if (!res.ok) {
    throw new Error(`[${channel}] ${res.code} ${res.message}${res.detail ? `（${res.detail}）` : ''}`)
  }
  return res.data
}

/** 已注册通道清单（冒烟时核对注册完整性） */
export function listLocalChannels(): string[] {
  return Array.from(localHandlers.keys()).sort()
}

/**
 * 注册一个通道。schema 存在时先做 zod 校验（渲染层不可信）。
 */
export function handle<C extends ApiChannel>(
  channel: C,
  handler: Handler<C>,
  schema?: ZodTypeAny
): void {
  const local: LocalHandler = async (payload, event) => {
    const started = Date.now()
    try {
      let req = payload as ApiReq<C>
      if (schema) req = schema.parse(payload ?? {}) as ApiReq<C>
      const data = await handler(req, event ?? fakeIpcEvent())
      return ok(data) as Result<unknown>
    } catch (e) {
      const mapped = mapError(e)
      const elapsed = Date.now() - started
      const line = `[ipc] ${channel} failed (${elapsed}ms) ${mapped.code}: ${mapped.message}`
      if (mapped.code === 'E_UNKNOWN' || mapped.code === 'E_DB' || mapped.code === 'E_DB_CORRUPT') log.error(line, mapped.detail ?? '')
      else log.warn(line)
      return fail(mapped.code, mapped.message, mapped.detail) as Result<unknown>
    }
  }
  localHandlers.set(channel, local)
  ipcMain.handle(channel, (event, payload: unknown) => local(payload, event))
}

/** 只读通道失败时用空值兜底（列表页用） */
export function handleWithFallback<C extends ApiChannel>(
  channel: C,
  handler: Handler<C>,
  fallback: ApiRes<C>
): void {
  handle(channel, async (req, event) => {
    try {
      return await handler(req, event)
    } catch (e) {
      const mapped = mapError(e)
      log.warn(`[ipc] ${channel} fallback: ${mapped.code} ${mapped.message}`)
      return fallback
    }
  })
}
