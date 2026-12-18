// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyTheme, resolveTheme } from '../src/renderer/src/lib/theme'

describe('resolveTheme', () => {
  it('显式偏好直接返回', () => {
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('light', true)).toBe('light')
  })
  it('system 跟随系统', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })
})

describe('applyTheme（Plan 6 T2 标题栏适配）', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'aurora')
  })

  function stubSetTheme(setTheme: (mode: 'dark' | 'light') => void): () => void {
    ;(window as unknown as { aurora: { windowApi: { setTheme: typeof setTheme } } }).aurora = {
      windowApi: { setTheme }
    }
    return setTheme as () => void
  }

  it('写入 dataset 后经 windowApi.setTheme 通知主进程同步原生按钮配色', () => {
    const setTheme = vi.fn()
    stubSetTheme(setTheme)

    applyTheme('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(setTheme).toHaveBeenCalledWith('light')

    applyTheme('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(setTheme).toHaveBeenLastCalledWith('dark')
    expect(setTheme).toHaveBeenCalledTimes(2)
  })

  it('windowApi 缺失时仅应用 dataset 不抛错（jsdom / 旧 preload 守卫）', () => {
    expect(() => applyTheme('light')).not.toThrow()
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('setTheme 抛错不阻塞主题应用', () => {
    stubSetTheme(() => {
      throw new Error('ipc unavailable')
    })
    expect(() => applyTheme('dark')).not.toThrow()
    expect(document.documentElement.dataset.theme).toBe('dark')
  })
})
