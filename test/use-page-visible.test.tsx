// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePageVisible } from '../src/renderer/src/lib/use-page-visible'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('usePageVisible', () => {
  it('初始值读 document.visibilityState；隐藏/恢复实时更新', () => {
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const { result } = renderHook(() => usePageVisible())
    expect(result.current).toBe(true)

    state.mockReturnValue('hidden')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(result.current).toBe(false)

    state.mockReturnValue('visible')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(result.current).toBe(true)
  })

  it('卸载后移除监听，不再响应 visibilitychange', () => {
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const { result, unmount } = renderHook(() => usePageVisible())
    expect(result.current).toBe(true)

    unmount()
    state.mockReturnValue('hidden')
    // 无订阅者时派发事件不应抛错，hook 状态也不再变化
    expect(() => document.dispatchEvent(new Event('visibilitychange'))).not.toThrow()
    expect(result.current).toBe(true)
  })
})
