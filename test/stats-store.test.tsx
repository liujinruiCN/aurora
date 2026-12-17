// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivitySummary } from '../src/shared/activity'
import { STATS_REFRESH_MS, useStatsStore, useStatsSync } from '../src/renderer/src/state/stats'

function makeSummary(points: number): ActivitySummary {
  return {
    days: {},
    totals: { recognitions: 0, practices: 0, points, streakDays: 0 },
    generatedAt: points
  }
}

/** 仪表盘统计消费的 Aurora API 子集 */
function stubActivity(summary: ReturnType<typeof vi.fn>) {
  ;(window as unknown as { aurora: unknown }).aurora = { activity: { summary } }
}

function resetStore(): void {
  useStatsStore.setState({ summary: null, loading: false, error: null })
}

beforeEach(() => {
  resetStore()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useStatsStore', () => {
  it('load() 拉取一次并写入 summary（StrictMode 双挂载共享在途只发一次 IPC）', async () => {
    let settle!: (value: ActivitySummary) => void
    const summary = vi.fn(
      () => new Promise<ActivitySummary>((resolve) => (settle = resolve))
    )
    stubActivity(summary)

    const first = useStatsStore.getState().load()
    const second = useStatsStore.getState().load()
    expect(summary).toHaveBeenCalledTimes(1)
    expect(useStatsStore.getState().loading).toBe(true)

    settle(makeSummary(9))
    await Promise.all([first, second])

    expect(useStatsStore.getState().summary?.totals.points).toBe(9)
    expect(useStatsStore.getState().loading).toBe(false)
    expect(useStatsStore.getState().error).toBeNull()
  })

  it('refresh() 无视缓存重新拉取并更新 summary', async () => {
    const summary = vi
      .fn()
      .mockResolvedValueOnce(makeSummary(1))
      .mockResolvedValueOnce(makeSummary(2))
    stubActivity(summary)

    await useStatsStore.getState().load()
    expect(useStatsStore.getState().summary?.totals.points).toBe(1)

    await useStatsStore.getState().refresh()
    expect(summary).toHaveBeenCalledTimes(2)
    expect(useStatsStore.getState().summary?.totals.points).toBe(2)
  })

  it('拉取失败写入 error 且 summary 保持 null；后续 refresh 成功清除错误', async () => {
    const summary = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(makeSummary(3))
    stubActivity(summary)

    await useStatsStore.getState().load()
    expect(useStatsStore.getState().summary).toBeNull()
    expect(useStatsStore.getState().error).toBe('boom')
    expect(useStatsStore.getState().loading).toBe(false)

    await useStatsStore.getState().refresh()
    expect(useStatsStore.getState().summary?.totals.points).toBe(3)
    expect(useStatsStore.getState().error).toBeNull()
  })
})

describe('useStatsSync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('挂载即加载，之后每 60s 刷新一次', async () => {
    const summary = vi.fn(async () => makeSummary(0))
    stubActivity(summary)

    const { unmount } = renderHook(() => useStatsSync())
    await act(async () => {})
    expect(summary).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATS_REFRESH_MS)
    })
    expect(summary).toHaveBeenCalledTimes(2)

    unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATS_REFRESH_MS * 3)
    })
    expect(summary).toHaveBeenCalledTimes(2)
  })

  it('页面回到可见时刷新；隐藏时不刷新；卸载后不再响应', async () => {
    const summary = vi.fn(async () => makeSummary(0))
    stubActivity(summary)

    const { unmount } = renderHook(() => useStatsSync())
    await act(async () => {})
    expect(summary).toHaveBeenCalledTimes(1)

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(summary).toHaveBeenCalledTimes(2)

    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(summary).toHaveBeenCalledTimes(2)
    hidden.mockRestore()

    unmount()
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(summary).toHaveBeenCalledTimes(2)
  })
})
