/**
 * 提醒调度（T5-05 / T5-06）：启动立即 tick，此后每 5 分钟 tick 一次。
 *
 * 规则（04 §8 / 02 §4）：
 * - 09:00「不早于」：当天 09:00 前只落库不发 Toast；
 * - 免打扰时段只落库，不做补发；
 * - 同一 tick 最多 3 条 Toast，≥3 条合并为一条「您有 N 条新提醒」；
 * - 提醒正文不超过 60 字；
 * - 整体 try/catch，异常只记日志，不影响主进程。
 */
import { Notification } from 'electron'
import log from 'electron-log/main'
import { emit } from '@main/ipc/events'
import { getSettings, isInDnd } from '@main/services/settings.service'
import * as reminderService from '@main/services/reminder.service'
import * as weeklyReviewService from '@main/services/weeklyReview.service'
import { trayCounts } from '@main/services/todo.service'
import { updateTray } from '@main/tray'
import { showMainWindow } from '@main/window'
import { today } from '@shared/utils/date'
import type { ReminderItem } from '@shared/types/reminder'

const TICK_INTERVAL_MS = 5 * 60 * 1000
const MAX_TOAST_PER_TICK = 3

interface SchedulerState {
  day: string
  dailyDone: boolean
  lastTick: number
}

const state: SchedulerState = { day: '', dailyDone: false, lastTick: 0 }
let timer: ReturnType<typeof setInterval> | null = null
let ticking = false

function navRoute(item: ReminderItem): string {
  const projectId = item.projectId
  switch (item.refType) {
    case 'payment':
      return projectId ? `/projects/${projectId}?tab=payments&node=${item.refId ?? ''}` : '/payments'
    case 'maintenance':
      return projectId ? `/maintenance?project=${projectId}` : '/maintenance'
    case 'stage':
      return projectId ? `/projects/${projectId}?tab=stages` : '/projects'
    case 'todo':
      return item.refId ? `/todos?todo=${item.refId}` : '/todos'
    case 'system':
      // 每周复盘等系统汇总提醒（T5-07）跳转到复盘页
      return '/review'
    default:
      return '/todos'
  }
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function toast(title: string, body: string, route: string): void {
  if (!Notification.isSupported()) return
  const notification = new Notification({ title, body: truncate(body, 60), silent: false })
  notification.on('click', () => {
    try {
      showMainWindow()
      emit('evt:nav:goto', { route })
    } catch (error) {
      log.error('[提醒调度] 打开提醒失败：', error)
    }
  })
  notification.show()
}

function syncTray(): void {
  const counts = trayCounts()
  updateTray({
    todayCount: counts.todayCount,
    overdueCount: counts.overdueCount,
    unread: reminderService.unreadCount()
  })
}

/** 取当天待发 Toast 的提醒：未读、未发过、当天生成；空内容提醒直接跳过并标记已弹 */
function pendingToastItems(day: string): ReminderItem[] {
  const items = reminderService
    .list({ status: 'unread', page: 1, pageSize: 200 })
    .rows.filter((item) => {
      if (item.toastShownAt) return false
      if (item.scheduledFor !== day) return false
      return true
    })
  return items.filter((item) => {
    const body = (item.body ?? '').trim()
    const title = (item.title ?? '').trim()
    if (body.length > 0 && title.length > 0) return true
    // 历史遗留的空内容提醒：不弹窗，直接标记为已弹，避免每天重复
    reminderService.markToastShown(item.id)
    return false
  })
}

function dispatchToasts(items: ReminderItem[], settings: ReturnType<typeof getSettings>): number {
  if (items.length === 0) return 0
  if (!settings.toastEnabled) {
    for (const item of items) reminderService.markToastShown(item.id)
    return 0
  }

  let toasted = 0
  if (items.length >= MAX_TOAST_PER_TICK) {
    toast('项目管家', `您有 ${items.length} 条新提醒`, '/reminders')
    toasted = 1
  } else {
    for (const item of items.slice(0, MAX_TOAST_PER_TICK)) {
      toast(item.title, item.body ?? item.title, navRoute(item))
      toasted += 1
    }
  }
  for (const item of items) reminderService.markToastShown(item.id)
  return toasted
}

async function tick(): Promise<void> {
  if (ticking) return
  ticking = true
  try {
    const now = new Date()
    const day = today(now)

    if (state.day !== day) {
      state.day = day
      state.dailyDone = false
      state.lastTick = 0
    }
    // 系统时间回拨超过 60 秒视为异常，重新判断当日是否已生成
    if (state.lastTick > 0 && now.getTime() < state.lastTick - 60 * 1000) {
      state.dailyDone = false
    }
    state.lastTick = now.getTime()

    const settings = getSettings()
    let created = 0

    if (!state.dailyDone) {
      // 09:00 前只落库，不发 Toast（分发逻辑在下方按当前时间判断）
      try {
        const items = reminderService.generate(day)
        created = items.length
        state.dailyDone = true
        reminderService.cleanupRead(30)
      } catch (error) {
        log.error('[提醒调度] 生成提醒失败：', error)
      }
    }

    // 每周复盘（T5-07）：周一 09:00 后生成一条系统提醒，dedupe_key 保证当天最多一条。
    // 放在 dailyDone 之外：09:00 前已跑过当日提醒生成，仍需在 09:00 后补生成复盘提醒。
    try {
      const weekly = weeklyReviewService.maybeGenerateWeeklyReview(day)
      if (weekly) created += 1
    } catch (error) {
      log.error('[提醒调度] 生成每周复盘提醒失败：', error)
    }

    // 清理历史遗留的空内容提醒（如「今日 0 项待办，0 项逾期」），避免继续占据未读数
    try {
      const dismissed = reminderService.dismissEmptyReminders()
      if (dismissed > 0) log.info(`[提醒调度] 已清理 ${dismissed} 条空内容提醒`)
    } catch (error) {
      log.error('[提醒调度] 清理空内容提醒失败：', error)
    }

    if (now.getHours() >= 9 && !isInDnd(now)) {
      try {
        if (settings.remindEnabled) {
          const items = pendingToastItems(day)
          dispatchToasts(items, settings)
        } else {
          for (const item of pendingToastItems(day)) reminderService.markToastShown(item.id)
        }
      } catch (error) {
        log.error('[提醒调度] 发送通知失败：', error)
      }
    } else if (now.getHours() >= 9) {
      // 免打扰：只落库，不补发 Toast
      try {
        for (const item of pendingToastItems(day)) reminderService.markToastShown(item.id)
      } catch (error) {
        log.error('[提醒调度] 免打扰处理失败：', error)
      }
    }

    try {
      syncTray()
    } catch (error) {
      log.error('[提醒调度] 更新托盘失败：', error)
    }

    if (created > 0) {
      try {
        emit('evt:reminder:new', {
          count: created,
          unread: reminderService.unreadCount()
        })
      } catch (error) {
        log.error('[提醒调度] 广播提醒失败：', error)
      }
    }
  } catch (error) {
    log.error('[提醒调度] tick 异常：', error)
  } finally {
    ticking = false
  }
}

export function startScheduler(): void {
  if (timer) return
  log.info('[提醒调度] 启动提醒调度（每 5 分钟）')
  void tick()
  timer = setInterval(() => {
    void tick()
  }, TICK_INTERVAL_MS)
}

export function stopScheduler(): void {
  if (!timer) return
  clearInterval(timer)
  timer = null
  log.info('[提醒调度] 已停止提醒调度')
}

/** 供设置页/测试手动触发一次 */
export function runTickNow(): void {
  void tick()
}
