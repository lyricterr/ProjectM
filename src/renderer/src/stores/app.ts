/**
 * 全局 UI 状态（zustand）：首次运行、侧栏折叠、全局搜索开关、提醒未读数
 */
import { create } from 'zustand'

interface AppState {
  ready: boolean
  firstRun: boolean
  collapsed: boolean
  searchOpen: boolean
  unreadReminders: number
  setReady: (v: boolean) => void
  setFirstRun: (v: boolean) => void
  toggleCollapsed: () => void
  setSearchOpen: (v: boolean) => void
  setUnreadReminders: (n: number) => void
}

export const useAppStore = create<AppState>((set) => ({
  ready: false,
  firstRun: false,
  collapsed: false,
  searchOpen: false,
  unreadReminders: 0,
  setReady: (v) => set({ ready: v }),
  setFirstRun: (v) => set({ firstRun: v }),
  toggleCollapsed: () => set((s) => ({ collapsed: !s.collapsed })),
  setSearchOpen: (v) => set({ searchOpen: v }),
  setUnreadReminders: (n) => set({ unreadReminders: n })
}))
