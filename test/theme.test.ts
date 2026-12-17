import { describe, expect, it } from 'vitest'
import { resolveTheme } from '../src/renderer/src/lib/theme'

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
