// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/shared/settings'

describe('useAppStore', () => {
  /** 原生标题栏配色 IPC（Plan 6 T2）：hydrate/setTheme 均应联动 */
  let nativeSetTheme: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.resetModules()
    const settings = { ...structuredClone(DEFAULT_SETTINGS) }
    nativeSetTheme = vi.fn()
    ;(globalThis as Record<string, unknown>)['window'] = {
      aurora: {
        settings: {
          get: vi.fn(async () => structuredClone(settings)),
          patch: vi.fn(async (p: Record<string, unknown>) => Object.assign(settings, p))
        },
        windowApi: { setTheme: nativeSetTheme }
      }
    }
    document.documentElement.dataset.theme = 'dark'
  })

  it('hydrate 后按设置应用主题', async () => {
    const { useAppStore } = await import('../src/renderer/src/state/app')
    await useAppStore.getState().hydrate()
    expect(useAppStore.getState().hydrated).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(nativeSetTheme).toHaveBeenCalledWith('dark')
  })

  it('setTheme 持久化并立即应用', async () => {
    const { useAppStore } = await import('../src/renderer/src/state/app')
    await useAppStore.getState().hydrate()
    await useAppStore.getState().setTheme('light')
    expect(window.aurora.settings.patch).toHaveBeenCalledWith({ theme: 'light' })
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(nativeSetTheme).toHaveBeenLastCalledWith('light')
  })

  it('hydrate 失败时回退默认设置而不阻塞启动', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    ;(globalThis as Record<string, unknown>)['window'] = {
      aurora: {
        settings: {
          get: vi.fn(async () => {
            throw new Error('boom')
          })
        }
      }
    }
    document.documentElement.dataset.theme = 'light'
    const { useAppStore } = await import('../src/renderer/src/state/app')
    await expect(useAppStore.getState().hydrate()).resolves.toBeUndefined()
    const state = useAppStore.getState()
    expect(state.hydrated).toBe(true)
    expect(state.settings).toEqual(DEFAULT_SETTINGS)
    expect(state.settings?.theme).toBe('dark')
    expect(state.settings?.language).toBe('zh-CN')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(errorSpy).toHaveBeenCalledWith('hydrate failed', expect.any(Error))
    errorSpy.mockRestore()
  })
})
