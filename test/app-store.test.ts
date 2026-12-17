// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/shared/settings'

describe('useAppStore', () => {
  beforeEach(() => {
    vi.resetModules()
    const settings = { ...structuredClone(DEFAULT_SETTINGS) }
    ;(globalThis as Record<string, unknown>)['window'] = {
      aurora: {
        settings: {
          get: vi.fn(async () => structuredClone(settings)),
          patch: vi.fn(async (p: Record<string, unknown>) => Object.assign(settings, p))
        }
      }
    }
    document.documentElement.dataset.theme = 'dark'
  })

  it('hydrate 后按设置应用主题', async () => {
    const { useAppStore } = await import('../src/renderer/src/state/app')
    await useAppStore.getState().hydrate()
    expect(useAppStore.getState().hydrated).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('setTheme 持久化并立即应用', async () => {
    const { useAppStore } = await import('../src/renderer/src/state/app')
    await useAppStore.getState().hydrate()
    await useAppStore.getState().setTheme('light')
    expect(window.aurora.settings.patch).toHaveBeenCalledWith({ theme: 'light' })
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})
