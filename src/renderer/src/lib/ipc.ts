/**
 * 渲染层 IPC 封装：统一解包 Result，失败时抛出可读错误并默认弹提示。
 */
import { message } from 'antd'
import type { ApiChannel, ApiReq, ApiRes, EventChannel, EventMap } from '@shared/ipc-channels'
import type { Result } from '@shared/types/result'

export class IpcError extends Error {
  readonly code: string

  constructor(code: string, msg: string, readonly detail?: string) {
    super(msg)
    this.name = 'IpcError'
    this.code = code
  }
}

export interface CallOptions {
  /** 失败时是否自动弹 message.error，默认 true */
  silent?: boolean
}

export async function call<C extends ApiChannel>(
  channel: C,
  payload: ApiReq<C>,
  options: CallOptions = {}
): Promise<ApiRes<C>> {
  const res = (await window.projectm.invoke(channel, payload)) as Result<ApiRes<C>>
  if (res.ok) return res.data
  if (!options.silent) message.error(res.message)
  throw new IpcError(res.code, res.message, res.detail)
}

/** 只读查询：失败时返回兜底值（页面初始化用，避免白屏） */
export async function callOr<C extends ApiChannel>(
  channel: C,
  payload: ApiReq<C>,
  fallback: ApiRes<C>
): Promise<ApiRes<C>> {
  try {
    return await call(channel, payload, { silent: false })
  } catch {
    return fallback
  }
}

export function onEvent<C extends EventChannel>(channel: C, cb: (payload: EventMap[C]) => void): () => void {
  return window.projectm.on(channel, cb as (payload: unknown) => void) as () => void
}

export const appBridge = {
  platform: window.projectm.platform,
  versions: window.projectm.versions,
  getPathForFile: (file: File): string => window.projectm.getPathForFile(file)
}
