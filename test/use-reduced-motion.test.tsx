// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePrefersReducedMotion } from '../src/renderer/src/lib/use-prefers-reduced-motion'

const originalMatchMedia = window.matchMedia

afterEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    value: originalMatchMedia,
    configurable: true,
    writable: true
  })
  vi.restoreAllMocks()
})

describe('usePrefersReducedMotion', () => {
  it('matchMedia change 事件实时更新 state；卸载时移除监听', () => {
    let listener: ((event: MediaQueryListEvent) => void) | null = null
    const addEventListener = vi.fn(
      (_type: string, callback: (event: MediaQueryListEvent) => void) => {
        listener = callback
      }
    )
    const removeEventListener = vi.fn()
    window.matchMedia = vi.fn(() => ({
      matches: false,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener,
      removeEventListener
    })) as unknown as typeof window.matchMedia

    const { result, unmount } = renderHook(() => usePrefersReducedMotion())
    expect(result.current).toBe(false)
    expect(addEventListener).toHaveBeenCalledWith('change', expect.any(Function))

    act(() => listener?.({ matches: true } as MediaQueryListEvent))
    expect(result.current).toBe(true)

    act(() => listener?.({ matches: false } as MediaQueryListEvent))
    expect(result.current).toBe(false)

    unmount()
    expect(removeEventListener).toHaveBeenCalledWith('change', expect.any(Function))
  })

  it('无 matchMedia 环境按 false 处理且不订阅', () => {
    // 模拟旧环境 / 受限 webview：没有 matchMedia
    Object.defineProperty(window, 'matchMedia', { value: undefined, configurable: true })
    expect(typeof window.matchMedia).toBe('undefined')
    const { result } = renderHook(() => usePrefersReducedMotion())
    expect(result.current).toBe(false)
  })
})
