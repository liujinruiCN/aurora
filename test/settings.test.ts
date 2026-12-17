import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, deepMerge, isPlainObject } from '../src/shared/settings'

describe('deepMerge', () => {
  it('覆盖标量并保留未触及键', () => {
    const out = deepMerge(DEFAULT_SETTINGS, { theme: 'light' })
    expect(out.theme).toBe('light')
    expect(out.language).toBe(DEFAULT_SETTINGS.language)
  })
  it('递归合并嵌套对象', () => {
    const out = deepMerge(DEFAULT_SETTINGS, { storage: { modelsDir: 'D:/models' } })
    expect(out.storage.modelsDir).toBe('D:/models')
    expect(out.storage.cacheDir).toBeNull()
  })
  it('不修改原对象', () => {
    const base = deepMerge(DEFAULT_SETTINGS, {})
    deepMerge(base, { theme: 'light' })
    expect(base.theme).toBe('dark')
  })
})

describe('isPlainObject', () => {
  it('区分对象与数组/null', () => {
    expect(isPlainObject({})).toBe(true)
    expect(isPlainObject([])).toBe(false)
    expect(isPlainObject(null)).toBe(false)
    expect(isPlainObject('x')).toBe(false)
  })
})
