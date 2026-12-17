import { useEffect } from 'react'
import { create } from 'zustand'
import type { ActivitySummary } from '@shared/activity'

/**
 * 仪表盘/日历/星罐共用统计状态（Plan 4 T3）：
 * - `load()`：首次挂载拉取（StrictMode 双挂载共享在途，只发一次 IPC）；
 * - `refresh()`：定时/回到可见时静默刷新（不闪 loading）；
 * - `useStatsSync()`：挂载加载 + 每 60s 刷新 + visibilitychange（可见时）刷新，
 *   清理函数在卸载时移除 interval 与监听（与 usePracticeTracker 同模式）。
 * 数据源是主进程 `activity:summary`（2s 缓存），这里不再做本地缓存。
 */

/** 定时刷新周期（毫秒） */
export const STATS_REFRESH_MS = 60_000

export interface StatsState {
  summary: ActivitySummary | null
  loading: boolean
  error: string | null
  /** 首次挂载加载：仅在没有数据时展示 loading；在途请求合并 */
  load(): Promise<void>
  /** 强制刷新：始终复读底层（在途时共享同一请求） */
  refresh(): Promise<void>
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export const useStatsStore = create<StatsState>((set, get) => {
  // StrictMode 双挂载 / 定时与可见性刷新并发时共享同一在途请求，避免重复 IPC
  let inflight: Promise<void> | null = null

  function fetchSummary(showLoading: boolean): Promise<void> {
    if (inflight !== null) return inflight
    if (showLoading && get().summary === null) set({ loading: true })
    inflight = window.aurora.activity
      .summary()
      .then((summary) => {
        set({ summary, loading: false, error: null })
      })
      .catch((err: unknown) => {
        set({ error: errorMessage(err), loading: false })
      })
      .finally(() => {
        inflight = null
      })
    return inflight
  }

  return {
    summary: null,
    loading: false,
    error: null,
    load: () => fetchSummary(true),
    refresh: () => fetchSummary(false)
  }
})

/** 仪表盘挂载同步：加载一次 + 60s 定时刷新 + 页面回到可见时刷新（卸载全清理） */
export function useStatsSync(): void {
  const load = useStatsStore((state) => state.load)
  const refresh = useStatsStore((state) => state.refresh)

  useEffect(() => {
    void load()
    const interval = window.setInterval(() => {
      void refresh()
    }, STATS_REFRESH_MS)
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [load, refresh])
}
